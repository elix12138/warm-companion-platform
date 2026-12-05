import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger,
  NotFoundException, OnModuleDestroy, OnModuleInit
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { parseJson, PlatformRepository, Prisma } from "@warm/database";
import {
  carePolicySchema, incidentCandidateSchema, incidentResponseSchema, incidentSchema,
  type CarePolicy, type Incident, type IncidentCandidateInput, type IncidentState, type OutboxMessage
} from "@warm/contracts";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { AccessService } from "../auth/access.service.js";
import { AuditService } from "../auth/audit.service.js";
import { OutboxService, toOutboxMessage } from "./outbox.service.js";

const ACTIVE_STATES: IncidentState[] = ["detected", "verifying", "escalating", "waiting_ack"];
const INCIDENT_KINDS = new Set(["possible_fall", "no_response", "help_request", "health_concern", "other"]);
const channelProviders: Record<string, string> = { sms: "sms", app_push: "app_push", email: "smtp", qq: "qq", wechat: "wechat" };
const incidentInclude = {
  transitions: { orderBy: { stateVersion: "asc" as const } },
  outboxMessages: { include: { attempts: { orderBy: { attemptNo: "asc" as const } } }, orderBy: { createdAt: "asc" as const } },
  careProfile: true
};

type IncidentRow = Prisma.IncidentGetPayload<{ include: typeof incidentInclude }>;
type CandidateContext = {
  userId: string; careProfileId: string; policyVersion: number; policy: CarePolicy;
  runId: string; inputMessageId: string; toolCallId: string;
  kind: string; summary: string; evidence?: Record<string, unknown>;
};

export function toIncident(row: IncidentRow): Incident & { deliveries: OutboxMessage[] } {
  return {
    ...incidentSchema.parse({
    id: row.id, careProfileId: row.careProfileId, sourceRunId: row.sourceRunId,
    sourceMessageId: row.sourceMessageId, mode: row.mode, kind: row.kind, state: row.state,
    summary: row.summary, evidence: parseJson(row.evidenceJson, {}), policyVersion: row.policyVersion,
    stateVersion: row.stateVersion, nextActionAt: row.nextActionAt?.toISOString() ?? null,
    retryCount: row.retryCount, contactCursor: row.contactCursor, dedupeKey: row.dedupeKey,
    detectedAt: row.detectedAt.toISOString(), acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    resolvedAt: row.resolvedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(), transitions: row.transitions.map((transition) => ({
      id: transition.id, incidentId: transition.incidentId, fromState: transition.fromState,
      toState: transition.toState, stateVersion: transition.stateVersion, reason: transition.reason,
      actor: transition.actor, evidence: parseJson(transition.evidenceJson, {}),
      nextActionAt: transition.nextActionAt?.toISOString() ?? null, createdAt: transition.createdAt.toISOString()
    }))
    }),
    deliveries: row.outboxMessages.map((message) => toOutboxMessage(message, message.attempts))
  };
}

function policy(row: { policyJson: string }): CarePolicy {
  return carePolicySchema.parse(parseJson(row.policyJson, {}));
}

function incidentPolicy(row: { evidenceJson: string; careProfile: { policyJson: string } }): CarePolicy {
  const evidence = parseJson<{ carePolicy?: unknown }>(row.evidenceJson, {});
  return carePolicySchema.parse(evidence.carePolicy ?? parseJson(row.careProfile.policyJson, {}));
}

function inputOf(body: unknown): IncidentCandidateInput {
  const result = incidentCandidateSchema.safeParse(body);
  if (!result.success) throw new BadRequestException(result.error.issues);
  if (!INCIDENT_KINDS.has(result.data.kind)) throw new BadRequestException("不支持的安全事件类型");
  return result.data;
}

@Injectable()
export class IncidentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IncidentService.name);
  private timer: NodeJS.Timeout | null = null;
  private processing: Promise<unknown> | null = null;

  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => { void this.processDue().catch(() => undefined); }, 1000);
    this.timer.unref();
    void this.processDue().catch((error) => this.logger.warn(`Incident 启动恢复失败：${String(error)}`));
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async list(user: AuthenticatedUser, careProfileId: string) {
    await this.access.assertCareProfile(user, careProfileId);
    const rows = await this.repository.prisma.incident.findMany({
      where: { careProfileId, mode: "elder" }, include: incidentInclude,
      orderBy: { detectedAt: "desc" }, take: 100
    });
    return rows.map(toIncident);
  }

  async createCandidate(user: AuthenticatedUser, body: unknown) {
    const input = inputOf(body);
    await this.access.assertCareProfile(user, input.careProfileId, "run.write", { newAction: true });
    if (input.sourceRunId) {
      const run = await this.repository.prisma.run.findFirst({
        where: { id: input.sourceRunId, userId: user.id, mode: "elder" }, select: { inputMessageId: true }
      });
      if (!run || (input.sourceMessageId && run.inputMessageId !== input.sourceMessageId)) {
        throw new BadRequestException("Incident 来源 Run 或消息不属于当前老人模式");
      }
    }
    if (input.sourceMessageId) {
      const message = await this.repository.prisma.message.findFirst({
        where: { id: input.sourceMessageId, userId: user.id, session: { mode: "elder" } }, select: { id: true }
      });
      if (!message) throw new BadRequestException("Incident 证据消息不属于当前老人模式");
    }
    try {
      return await this.repository.prisma.$transaction(async (tx) => {
        const profile = await tx.careProfile.findFirstOrThrow({
          where: { id: input.careProfileId, elderUserId: user.id, mode: "elder", status: "active" }
        });
        return this.createCandidateTx(tx, profile, {
          kind: input.kind, summary: input.summary, dedupeKey: input.dedupeKey,
          sourceRunId: input.sourceRunId ?? null, sourceMessageId: input.sourceMessageId ?? null,
          evidence: { ...input.evidence, source: "conversation_report", sensorReported: false }, actor: user.id
        });
      });
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw new ConflictException("相同事件候选已经存在");
      throw error;
    }
  }

  async createCandidateForRun(tx: Prisma.TransactionClient, context: CandidateContext) {
    if (!INCIDENT_KINDS.has(context.kind)) throw new Error("模型提交的事件类型不受支持");
    const profile = await tx.careProfile.findFirst({
      where: { id: context.careProfileId, elderUserId: context.userId, mode: "elder", status: "active" }
    });
    if (!profile) throw new Error("当前 Run 固定的照护档案已失效，未创建安全事件");
    return this.createCandidateTx(tx, {
      id: profile.id, policyVersion: context.policyVersion, policyJson: JSON.stringify(context.policy)
    }, {
      kind: context.kind, summary: context.summary.slice(0, 1000),
      dedupeKey: `run:${context.runId}:${context.toolCallId}`,
      sourceRunId: context.runId, sourceMessageId: context.inputMessageId,
      evidence: { ...context.evidence, source: "conversation_report", sensorReported: false, submittedBy: "incident.candidate" },
      actor: "model"
    });
  }

  async requestHelp(user: AuthenticatedUser, careProfileId: string) {
    await this.access.assertCareProfile(user, careProfileId, "run.write", { newAction: true });
    const existing = await this.repository.prisma.incident.findFirst({
      where: { careProfileId, state: { in: ACTIVE_STATES } }, orderBy: { detectedAt: "desc" }
    });
    if (existing) return this.respond(user, existing.id, { expectedStateVersion: existing.stateVersion, action: "help", reason: "老人再次按下需要帮助" });
    const candidate = await this.repository.prisma.$transaction(async (tx) => {
      const profile = await tx.careProfile.findFirstOrThrow({ where: { id: careProfileId, elderUserId: user.id, mode: "elder", status: "active" } });
      return this.createCandidateTx(tx, profile, {
        kind: "help_request", summary: "老人明确按下“需要帮助”按钮", dedupeKey: `explicit-help:${randomUUID()}`,
        sourceRunId: null, sourceMessageId: null,
        evidence: { source: "explicit_help_button", sensorReported: false }, actor: user.id
      });
    });
    return this.respond(user, candidate.id, { expectedStateVersion: candidate.stateVersion, action: "help", reason: "确定性求助按钮，无需模型判断" });
  }

  async respond(user: AuthenticatedUser, incidentId: string, body: unknown) {
    const parsed = incidentResponseSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const input = parsed.data;
    const current = await this.repository.prisma.incident.findUnique({ where: { id: incidentId }, include: { careProfile: true } });
    if (!current || current.mode !== "elder") throw new NotFoundException("安全事件不存在");
    if (["safe", "help"].includes(input.action) && user.id !== current.careProfile.elderUserId) {
      throw new ForbiddenException("只有老人本人可以确认安全或发起明确求助");
    }
    if (["acknowledge", "resolve"].includes(input.action)) {
      await this.assertResponder(user, current.careProfileId, current.careProfile.elderUserId);
      await this.access.authorize(user, "run.write", { newAction: true, mode: "elder", targetType: "incident", targetId: incidentId });
    } else {
      await this.access.assertCareProfile(user, current.careProfileId, "run.write", { newAction: true });
    }
    if (input.expectedStateVersion !== current.stateVersion) throw new ConflictException("事件已被其他响应更新，请刷新后重试");
    const now = new Date();
    const result = await this.repository.prisma.$transaction(async (tx) => {
      const locked = await tx.incident.findUniqueOrThrow({ where: { id: incidentId }, include: { careProfile: true } });
      if (locked.stateVersion !== input.expectedStateVersion) throw new ConflictException("事件版本冲突，请刷新后重试");
      if (input.action === "help") {
        if (!["detected", "verifying"].includes(locked.state)) throw new ConflictException("当前状态不能重复发起求助升级");
        return this.escalate(tx, locked, user.id, input.reason ?? "老人明确确认需要帮助", now);
      }
      if (input.action === "safe") {
        if (!ACTIVE_STATES.includes(locked.state as IncidentState) && locked.state !== "acknowledged") {
          throw new ConflictException("事件已经结束，不能重复确认安全");
        }
        await tx.outboxMessage.updateMany({
          where: { incidentId, status: { in: ["queued", "retrying"] } },
          data: { status: "cancelled", cancelledAt: now, nextAttemptAt: null, leaseOwner: null, leaseExpiresAt: null, lastError: "cancelled_safe" }
        });
        return this.transition(tx, locked, "resolved", user.id, input.reason ?? "老人明确回复我没事", now, null, {
          resolvedAt: now, pendingNotificationsCancelled: true
        });
      }
      if (input.action === "acknowledge") {
        if (!["escalating", "waiting_ack"].includes(locked.state)) throw new ConflictException("只有升级中的事件可以确认接手");
        return this.transition(tx, locked, "acknowledged", user.id, input.reason ?? "照护联系人已确认接手", now, null, { acknowledgedAt: now });
      }
      if (!["acknowledged", "waiting_ack"].includes(locked.state)) throw new ConflictException("事件需先确认接手或由老人确认安全");
      return this.transition(tx, locked, "resolved", user.id, input.reason ?? "照护联系人确认事件已解决", now, null, { resolvedAt: now });
    });
    await this.audit.record({
      action: `incident.${input.action}`, actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "incident", targetId: incidentId,
      details: { mode: "elder", previousVersion: input.expectedStateVersion, nextVersion: result.stateVersion }
    });
    return result;
  }

  async openScheduledCheckin(input: { userId: string; scheduleId: string; slot: Date }) {
    if (!Number.isFinite(input.slot.getTime())) throw new BadRequestException("定时追问时间无效");
    await this.access.assertMode(input.userId, "elder");
    const slot = input.slot.toISOString();
    const dedupeKey = `proactive:${input.scheduleId}:${slot}`;
    return this.repository.prisma.$transaction(async (tx) => {
      const elder = await tx.user.findUniqueOrThrow({ where: { id: input.userId } });
      const profile = await tx.careProfile.findFirst({
        where: { elderUserId: elder.id, workspaceId: elder.workspaceId, mode: "elder", status: "active" }
      });
      if (!profile) throw new NotFoundException("老人照护档案不存在或已停用，未创建定时追问");
      const existing = await tx.incident.findFirst({
        where: { careProfileId: profile.id, dedupeKey }, include: incidentInclude
      });
      if (existing) return toIncident(existing);
      const incident = await this.createCandidateTx(tx, profile, {
        kind: "no_response", summary: `定时健康追问：请${profile.displayName}确认当前安全`, dedupeKey,
        sourceRunId: null, sourceMessageId: null,
        evidence: { source: "scheduled_checkin", scheduleId: input.scheduleId, scheduledFor: slot, sensorReported: false },
        actor: "proactive-scheduler"
      });
      const actorUser: AuthenticatedUser = {
        id: elder.id, email: elder.email, displayName: elder.displayName, workspaceId: elder.workspaceId
      };
      const content = [
        "【暖伴定时健康追问】这是按你预先设置的时间自动发起的安全确认，不是医疗诊断。",
        `${profile.displayName}，你现在还好吗？如果一切正常，请在暖伴点击“我没事”。`,
        `如需帮助，请点击“需要帮助”；超时未回应将按照护策略通知已授权联系人。事件编号：${incident.id}。`
      ].join("\n");
      await this.outbox.enqueue(actorUser, {
        mode: "elder", incidentId: incident.id, recipient: profile.displayName, content,
        idempotencyKey: dedupeKey, policyVersion: `care-policy-v${profile.policyVersion}:scheduled-checkin`
      }, { tx, preauthorized: true });
      return toIncident(await tx.incident.findUniqueOrThrow({ where: { id: incident.id }, include: incidentInclude }));
    });
  }

  processDue(now = new Date(), limit = 20): Promise<{ processed: number; errors: number }> {
    if (this.processing) return this.processing as Promise<{ processed: number; errors: number }>;
    const execution = this.performDue(now, limit).finally(() => {
      if (this.processing === execution) this.processing = null;
    });
    this.processing = execution;
    return execution;
  }

  private async performDue(now: Date, limit: number) {
    const candidates = await this.repository.prisma.incident.findMany({
      where: { state: { in: ["verifying", "escalating", "waiting_ack"] }, nextActionAt: { lte: now } },
      include: { careProfile: true }, orderBy: { nextActionAt: "asc" }, take: Math.max(1, Math.min(100, limit))
    });
    let processed = 0;
    let errors = 0;
    for (const candidate of candidates) {
      try {
        await this.repository.prisma.$transaction(async (tx) => {
          const current = await tx.incident.findUniqueOrThrow({ where: { id: candidate.id }, include: { careProfile: true } });
          if (!current.nextActionAt || current.nextActionAt > now || current.stateVersion !== candidate.stateVersion) return;
          if (current.state === "verifying") {
            const settings = incidentPolicy(current);
            if (current.retryCount + 1 < settings.maxVerificationAttempts) {
              const next = new Date(now.getTime() + settings.verificationTimeoutMs);
              await this.transition(tx, current, "verifying", "incident-worker", "有限追问后仍无回应，继续核验", now, next, { retryCount: current.retryCount + 1 });
            } else {
              await this.escalate(tx, current, "incident-worker", "多次核验无回应，按预授权策略升级", now);
            }
          } else {
            await this.escalate(tx, current, "incident-worker", current.state === "waiting_ack" ? "当前联系人超时未确认，升级下一优先级" : "继续执行联系人升级策略", now);
          }
        });
        processed += 1;
      } catch (error) {
        errors += 1;
        this.logger.warn(`Incident ${candidate.id} 调度失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { processed, errors };
  }

  private async createCandidateTx(
    tx: Prisma.TransactionClient,
    profile: { id: string; policyVersion: number; policyJson?: string },
    input: {
      kind: string; summary: string; dedupeKey: string; sourceRunId: string | null; sourceMessageId: string | null;
      evidence: Record<string, unknown>; actor: string;
    }
  ) {
    const existing = await tx.incident.findFirst({ where: { careProfileId: profile.id, dedupeKey: input.dedupeKey }, include: incidentInclude });
    if (existing) return toIncident(existing);
    const now = new Date();
    const settings = profile.policyJson === undefined
      ? policy(await tx.careProfile.findUniqueOrThrow({ where: { id: profile.id } }))
      : policy({ policyJson: profile.policyJson });
    const created = await tx.incident.create({ data: {
      id: randomUUID(), careProfileId: profile.id, sourceRunId: input.sourceRunId,
      sourceMessageId: input.sourceMessageId, mode: "elder", kind: input.kind, state: "detected",
      summary: input.summary, evidenceJson: JSON.stringify({ ...input.evidence, carePolicy: settings }), policyVersion: profile.policyVersion,
      stateVersion: 1, nextActionAt: null, dedupeKey: input.dedupeKey, detectedAt: now
    } });
    await tx.incidentTransition.create({ data: {
      incidentId: created.id, fromState: null, toState: "detected", stateVersion: 1,
      reason: "收到事件候选；尚未通知任何联系人", actor: input.actor,
      evidenceJson: JSON.stringify(input.evidence), nextActionAt: null
    } });
    const next = new Date(now.getTime() + settings.verificationTimeoutMs);
    await tx.incident.update({ where: { id: created.id }, data: { state: "verifying", stateVersion: 2, nextActionAt: next } });
    await tx.incidentTransition.create({ data: {
      incidentId: created.id, fromState: "detected", toState: "verifying", stateVersion: 2,
      reason: "开始确定性安全核验；模型不能直接联系联系人", actor: "incident-engine",
      evidenceJson: JSON.stringify({ verificationAttempt: 1 }), nextActionAt: next
    } });
    return toIncident(await tx.incident.findUniqueOrThrow({ where: { id: created.id }, include: incidentInclude }));
  }

  private async escalate(
    tx: Prisma.TransactionClient,
    current: Prisma.IncidentGetPayload<{ include: { careProfile: true } }>,
    actor: string,
    reason: string,
    now: Date
  ) {
    const settings = incidentPolicy(current);
    const escalating = await this.transition(tx, current, "escalating", actor, reason, now, null, {});
    const [contacts, previousNotifications] = await Promise.all([
      tx.careContact.findMany({
        where: {
          careProfileId: current.careProfileId, enabled: true, authorizationStatus: "authorized",
          consentRecord: { purpose: "contact", mode: "elder", revokedAt: null }
        }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }]
      }),
      tx.outboxMessage.findMany({
        where: { incidentId: current.id, careContactId: { not: null } },
        select: { careContactId: true }
      })
    ]);
    const attemptedContacts = new Set(
      previousNotifications.map((item) => item.careContactId).filter((id): id is string => id !== null)
    );
    const contact = contacts.find((candidate) => !attemptedContacts.has(candidate.id));
    if (!contact) {
      const hasEarlierContact = attemptedContacts.size > 0 || current.contactCursor > 0;
      const next = hasEarlierContact ? null : new Date(now.getTime() + settings.acknowledgementTimeoutMs);
      return this.transition(tx, escalating, "waiting_ack", "incident-engine",
        hasEarlierContact ? "全部预授权联系人已尝试；没有新的可通知对象" : "尚无已授权联系人；保持事件未完成并等待配置",
        now, next, { notificationStatus: hasEarlierContact ? "contacts_exhausted" : "no_authorized_contacts" });
    }
    const elder = await tx.user.findUniqueOrThrow({ where: { id: current.careProfile.elderUserId } });
    const actorUser: AuthenticatedUser = { id: elder.id, workspaceId: elder.workspaceId, displayName: elder.displayName, email: elder.email };
    const provider = channelProviders[contact.channel];
    const connection = await tx.channelConnection.findFirst({
      where: { workspaceId: elder.workspaceId, mode: "elder", provider, status: "connected" },
      orderBy: { updatedAt: "desc" }
    });
    const content = [
      "【暖伴 AI 安全核验通知】这是系统依据预授权照护策略发送的通知，不是老人本人实时发言。",
      `${current.summary}。事件编号：${current.id}。`,
      "请通过暖伴确认接手并主动核实老人情况；如有紧急危险，请立即联系当地 120/110。",
      `证据来源：对话或明确按钮；未使用摄像头、穿戴设备或医疗诊断。事件摘要 SHA-256：${createHash("sha256").update(current.summary).digest("hex").slice(0, 16)}。`
    ].join("\n");
    const message = await this.outbox.enqueue(actorUser, {
      mode: "elder", incidentId: current.id, careContactId: contact.id, connectionId: connection?.id,
      recipient: contact.destination, content, idempotencyKey: `incident:${current.id}:contact:${contact.id}`,
      policyVersion: `care-policy-v${current.policyVersion}:contact-${current.contactCursor + 1}`
    }, { tx, preauthorized: true });
    const next = new Date(now.getTime() + settings.acknowledgementTimeoutMs);
    return this.transition(tx, escalating, "waiting_ack", "incident-engine", "已写入联系人 Outbox；只有服务商接受后才算已通知", now, next, {
      contactCursor: Math.max(current.contactCursor, attemptedContacts.size + 1), retryCount: current.retryCount + 1,
      evidence: { contactId: contact.id, outboxId: message.id, connectorConfigured: Boolean(connection) }
    });
  }

  private async transition(
    tx: Prisma.TransactionClient,
    current: { id: string; state: string; stateVersion: number },
    toState: IncidentState,
    actor: string,
    reason: string,
    now: Date,
    nextActionAt: Date | null,
    extra: {
      retryCount?: number; contactCursor?: number; acknowledgedAt?: Date; resolvedAt?: Date;
      pendingNotificationsCancelled?: boolean; notificationStatus?: string; evidence?: Record<string, unknown>;
    }
  ) {
    const nextVersion = current.stateVersion + 1;
    const locked = await tx.incident.updateMany({
      where: { id: current.id, stateVersion: current.stateVersion, state: current.state },
      data: {
        state: toState, stateVersion: nextVersion, nextActionAt,
        retryCount: extra.retryCount ?? undefined, contactCursor: extra.contactCursor ?? undefined,
        acknowledgedAt: extra.acknowledgedAt, resolvedAt: extra.resolvedAt
      }
    });
    if (!locked.count) throw new ConflictException("事件已被并发响应或调度器更新");
    await tx.incidentTransition.create({ data: {
      incidentId: current.id, fromState: current.state, toState, stateVersion: nextVersion,
      reason, actor, nextActionAt,
      evidenceJson: JSON.stringify({
        ...extra.evidence,
        ...(extra.pendingNotificationsCancelled ? { pendingNotificationsCancelled: true } : {}),
        ...(extra.notificationStatus ? { notificationStatus: extra.notificationStatus } : {})
      })
    } });
    return toIncident(await tx.incident.findUniqueOrThrow({ where: { id: current.id }, include: incidentInclude }));
  }

  private async assertResponder(user: AuthenticatedUser, careProfileId: string, elderUserId: string) {
    if (user.id === elderUserId) throw new ForbiddenException("老人本人请使用“我没事”；接手确认必须由照护成员或联系人完成");
    const [membership, contact] = await Promise.all([
      this.repository.prisma.careMembership.findFirst({ where: { careProfileId, userId: user.id, revokedAt: null } }),
      this.repository.prisma.careContact.findFirst({
        where: { careProfileId, userId: user.id, enabled: true, authorizationStatus: "authorized", consentRecord: { revokedAt: null } }
      })
    ]);
    if (!membership && !contact) throw new ForbiddenException("只有被授权的照护成员或联系人可以确认接手/解决");
  }
}
