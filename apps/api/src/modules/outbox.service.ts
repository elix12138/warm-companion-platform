import { createHash, randomUUID } from "node:crypto";
import {
  BadRequestException, ConflictException, Inject, Injectable, Logger,
  type OnModuleDestroy, type OnModuleInit
} from "@nestjs/common";
import { parseJson, PlatformRepository, Prisma } from "@warm/database";
import type {
  Mode, OutboxAttempt as OutboxAttemptContract, OutboxMessage as OutboxMessageContract
} from "@warm/contracts";
import { AccessService } from "../auth/access.service.js";
import { AuditService } from "../auth/audit.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";

export const OUTBOX_PROVIDER = Symbol("OUTBOX_PROVIDER");

const MAX_ATTEMPTS = 5;
const BASE_RETRY_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;
const LEASE_MS = 30_000;
const SCAN_INTERVAL_MS = 1_000;
const CANCELLABLE_STATUSES = ["queued", "retrying", "needs_reconciliation"];
const BLOCKED_RESPONSE_KEY = /password|token|cookie|secret|credential|authorization|content|body|prompt|recipient|destination|text|message/i;

type OutboxMessageRow = Prisma.OutboxMessageGetPayload<Prisma.OutboxMessageDefaultArgs>;
type OutboxAttemptRow = Prisma.OutboxAttemptGetPayload<Prisma.OutboxAttemptDefaultArgs>;

type OutboxProviderResultBase = {
  providerMessageId?: string;
  response?: Record<string, unknown>;
};

export type OutboxProviderResult = OutboxProviderResultBase & (
  | { status: "accepted" }
  | { status: "retryable"; errorClass: string; retryAfterMs?: number }
  | { status: "permanent"; errorClass: string }
  | { status: "unknown"; errorClass?: string }
);

export interface OutboxDelivery {
  id: string;
  workspaceId: string;
  userId: string;
  mode: Mode;
  draftRevisionId: string | null;
  incidentId: string | null;
  careContactId: string | null;
  recipient: string;
  content: string;
  contentHash: string;
  idempotencyKey: string;
  policyVersion: string | null;
  connection: {
    id: string;
    provider: string;
    officialAppId: string | null;
    config: Record<string, unknown>;
    credentialRef: string | null;
    permissions: string[];
    automationPolicy: Record<string, unknown>;
  } | null;
}

/** 由真实渠道 connector 实现；connector 必须把 idempotencyKey 传给支持幂等的渠道。 */
export interface OutboxProvider {
  send(delivery: OutboxDelivery): Promise<OutboxProviderResult>;
}

export interface EnqueueOutboxInput {
  mode?: Mode;
  draftRevisionId?: string;
  incidentId?: string;
  careContactId?: string;
  connectionId?: string;
  recipient: string;
  content: string;
  idempotencyKey: string;
  notBeforeAt?: Date;
  policyVersion?: string;
}

export interface EnqueueOutboxOptions {
  tx?: Prisma.TransactionClient;
  /** 仅供已在同一业务边界完成授权的内部服务使用，避免事务内跨连接审计。 */
  preauthorized?: boolean;
}

export interface OutboxDispatchSummary {
  claimed: number;
  sent: number;
  retrying: number;
  dead: number;
  needsReconciliation: number;
  blocked: number;
  recovered: number;
}

type DeliveryOutcome = "sent" | "retrying" | "dead" | "needs_reconciliation" | "blocked";

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function cancellableUntilFor(row: OutboxMessageRow): string | null {
  if (!CANCELLABLE_STATUSES.includes(row.status)) return null;
  const now = Date.now();
  const boundaries = [row.notBeforeAt, row.nextAttemptAt]
    .filter((value): value is Date => value instanceof Date && value.getTime() > now)
    .map((value) => value.getTime());
  return boundaries.length ? new Date(Math.max(...boundaries)).toISOString() : null;
}

function toAttempt(row: OutboxAttemptRow): OutboxAttemptContract {
  return {
    id: row.id,
    outboxMessageId: row.outboxMessageId,
    attemptNo: row.attemptNo,
    status: row.status as OutboxAttemptContract["status"],
    requestedAt: row.requestedAt.toISOString(),
    respondedAt: iso(row.respondedAt),
    providerMessageId: row.providerMessageId,
    response: row.responseJson ? parseJson<Record<string, unknown> | null>(row.responseJson, null) : null,
    errorClass: row.errorClass,
    latencyMs: row.latencyMs,
    createdAt: row.createdAt.toISOString()
  };
}

export function toOutboxMessage(row: OutboxMessageRow, attempts: OutboxAttemptRow[] = []): OutboxMessageContract {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    mode: row.mode as Mode,
    draftRevisionId: row.draftRevisionId,
    incidentId: row.incidentId,
    careContactId: row.careContactId,
    connectionId: row.connectionId,
    recipient: row.recipient,
    content: row.content,
    contentHash: row.contentHash,
    idempotencyKey: row.idempotencyKey,
    status: row.status as OutboxMessageContract["status"],
    retryCount: row.retryCount,
    notBeforeAt: iso(row.notBeforeAt),
    nextAttemptAt: iso(row.nextAttemptAt),
    cancellableUntil: cancellableUntilFor(row),
    policyVersion: row.policyVersion,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sentAt: iso(row.sentAt),
    cancelledAt: iso(row.cancelledAt),
    attempts: attempts.map(toAttempt)
  };
}

function redact(value: string, sensitiveValues: string[]): string {
  let result = value.replace(/\p{Cc}/gu, " ");
  for (const sensitive of sensitiveValues) {
    if (sensitive) result = result.split(sensitive).join("[redacted]");
  }
  return result;
}

function safeLabel(value: unknown, fallback: string, sensitiveValues: string[], maxLength = 120): string {
  const normalized = redact(typeof value === "string" && value.trim() ? value.trim() : fallback, sensitiveValues);
  return normalized.slice(0, maxLength);
}

function sanitizeValue(value: unknown, sensitiveValues: string[], depth: number): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return redact(value, sensitiveValues).slice(0, 300);
  if (depth >= 4) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeValue(item, sensitiveValues, depth + 1));
  if (typeof value !== "object") return undefined;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 40)) {
    if (BLOCKED_RESPONSE_KEY.test(key)) continue;
    const sanitized = sanitizeValue(item, sensitiveValues, depth + 1);
    if (sanitized !== undefined) result[key.slice(0, 80)] = sanitized;
  }
  return result;
}

function sanitizeResponse(response: Record<string, unknown> | undefined, sensitiveValues: string[]): string | null {
  if (!response) return null;
  const serialized = JSON.stringify(sanitizeValue(response, sensitiveValues, 0));
  return serialized.length <= 4_000 ? serialized : JSON.stringify({ result: "response_omitted" });
}

function sameRequest(row: OutboxMessageRow, input: {
  mode: Mode; recipient: string; contentHash: string; draftRevisionId: string | null;
  incidentId: string | null; careContactId: string | null; connectionId: string | null;
  notBeforeAt: Date | null; policyVersion: string | null;
}): boolean {
  return row.mode === input.mode && row.recipient === input.recipient && row.contentHash === input.contentHash
    && row.draftRevisionId === input.draftRevisionId && row.incidentId === input.incidentId
    && row.careContactId === input.careContactId && row.connectionId === input.connectionId
    && row.notBeforeAt?.getTime() === input.notBeforeAt?.getTime() && row.policyVersion === input.policyVersion;
}

@Injectable()
export class OutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxService.name);
  private readonly workerId = `outbox-${randomUUID()}`;
  private timer: NodeJS.Timeout | null = null;
  private currentDispatch: Promise<OutboxDispatchSummary> | null = null;

  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(OUTBOX_PROVIDER) private readonly provider: OutboxProvider,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  onModuleInit(): void {
    this.start();
  }

  async onModuleDestroy(): Promise<void> {
    this.stop();
    await this.currentDispatch?.catch(() => undefined);
  }

  start(intervalMs = SCAN_INTERVAL_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.dispatchDue().catch(() => this.logger.warn("Outbox 扫描失败，将在下个周期重试"));
    }, intervalMs);
    this.timer.unref();
    void this.dispatchDue().catch(() => this.logger.warn("Outbox 启动恢复失败，将在下个周期重试"));
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async enqueue(
    user: AuthenticatedUser,
    input: EnqueueOutboxInput,
    options: EnqueueOutboxOptions = {}
  ): Promise<OutboxMessageContract> {
    const recipient = input.recipient.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    const mode = input.mode ?? "general";
    if (!recipient || recipient.length > 500) throw new BadRequestException("收件人必须为 1–500 字符");
    if (!input.content || input.content.length > 50_000) throw new BadRequestException("内容必须为 1–50000 字符");
    if (!idempotencyKey || idempotencyKey.length > 128) throw new BadRequestException("幂等键必须为 1–128 字符");
    if (input.policyVersion !== undefined && input.policyVersion.length > 100) {
      throw new BadRequestException("policyVersion 不能超过 100 字符");
    }
    if (input.notBeforeAt && !Number.isFinite(input.notBeforeAt.getTime())) {
      throw new BadRequestException("notBeforeAt 必须是有效日期");
    }
    if (!options.preauthorized) await this.access.assertMode(user.id, mode);

    const normalized = {
      mode,
      draftRevisionId: input.draftRevisionId ?? null,
      incidentId: input.incidentId ?? null,
      careContactId: input.careContactId ?? null,
      connectionId: input.connectionId ?? null,
      recipient,
      contentHash: createHash("sha256").update(input.content).digest("hex"),
      notBeforeAt: input.notBeforeAt ?? null,
      policyVersion: input.policyVersion ?? null
    };
    const db = options.tx ?? this.repository.prisma;
    if (normalized.draftRevisionId) {
      const revision = await db.replyDraftRevision.findFirst({
        where: { id: normalized.draftRevisionId, draft: { userId: user.id, mode } }, select: { id: true }
      });
      if (!revision) throw new BadRequestException("草稿版本不存在或不在当前用户作用域");
    }
    if (normalized.incidentId) {
      const incident = await db.incident.findFirst({
        where: { id: normalized.incidentId, mode, careProfile: { workspaceId: user.workspaceId, mode } }, select: { id: true }
      });
      if (!incident) throw new BadRequestException("Incident 不存在或不在当前工作空间");
    }
    if (normalized.careContactId) {
      const contact = await db.careContact.findFirst({
        where: { id: normalized.careContactId, careProfile: { workspaceId: user.workspaceId, mode } }, select: { id: true }
      });
      if (!contact) throw new BadRequestException("联系人不存在或不在当前工作空间");
    }
    if (normalized.connectionId) {
      const connection = await db.channelConnection.findFirst({
        where: { id: normalized.connectionId, workspaceId: user.workspaceId, mode }, select: { id: true }
      });
      if (!connection) throw new BadRequestException("渠道连接不存在或不在当前工作空间");
    }

    const row = await db.outboxMessage.upsert({
      where: { workspaceId_idempotencyKey: { workspaceId: user.workspaceId, idempotencyKey } },
      update: {},
      create: {
        workspaceId: user.workspaceId,
        userId: user.id,
        ...normalized,
        content: input.content,
        idempotencyKey,
        status: "queued",
        nextAttemptAt: normalized.notBeforeAt ?? new Date()
      },
      include: { attempts: { orderBy: { attemptNo: "asc" } } }
    });
    if (!sameRequest(row, normalized)) throw new ConflictException("同一幂等键不能用于不同的 Outbox 请求");
    return toOutboxMessage(row, row.attempts);
  }

  async list(user: AuthenticatedUser): Promise<OutboxMessageContract[]> {
    const rows = await this.repository.prisma.outboxMessage.findMany({
      where: { id: { not: "" }, userId: user.id, workspaceId: user.workspaceId },
      orderBy: { createdAt: "desc" }, take: 100
    });
    return rows.map((row) => toOutboxMessage(row));
  }

  /** 可控外发聚合：7 态计数、可撤销窗口、最近审计轨迹 */
  async summary(user: AuthenticatedUser) {
    const rows = await this.repository.prisma.outboxMessage.findMany({
      where: { userId: user.id, workspaceId: user.workspaceId },
      orderBy: { createdAt: "desc" }, take: 100
    });
    const counts: Record<string, number> = {
      queued: 0, sending: 0, sent: 0, retrying: 0, dead: 0, needs_reconciliation: 0, cancelled: 0
    };
    let cancellableNow = 0;
    const now = Date.now();
    for (const row of rows) {
      counts[row.status] = (counts[row.status] ?? 0) + 1;
      const cancellableUntil = cancellableUntilFor(row);
      if (["queued", "retrying", "needs_reconciliation"].includes(row.status) &&
          cancellableUntil && new Date(cancellableUntil).getTime() > now) {
        cancellableNow++;
      }
    }
    // 最近 5 条审计轨迹（带 attempts）
    const recent = rows.slice(0, 5).map((row) => {
      const cancellableUntil = cancellableUntilFor(row);
      return {
        id: row.id, status: row.status, recipient: row.recipient,
        createdAt: row.createdAt.toISOString(), sentAt: row.sentAt?.toISOString() ?? null,
        cancellableUntil: cancellableUntil ? new Date(cancellableUntil).toISOString() : null,
        lastError: row.lastError
      };
    });
    return {
      total: rows.length,
      counts,
      cancellableNow,
      recent,
      policy: {
        modelDirectSend: false, // 恒为 false：模型绝不直接外发
        cancelWindowMinutes: 5, // 默认撤销窗口
        description: "所有外发必须经过审批 + Outbox + 真实渠道投递，模型不直接发送"
      }
    };
  }

  async get(user: AuthenticatedUser, id: string): Promise<OutboxMessageContract | null> {
    const row = await this.repository.prisma.outboxMessage.findFirst({
      where: { id, userId: user.id, workspaceId: user.workspaceId },
      include: { attempts: { orderBy: { attemptNo: "asc" } } }
    });
    return row ? toOutboxMessage(row, row.attempts) : null;
  }

  async cancel(user: AuthenticatedUser, id: string): Promise<OutboxMessageContract | null> {
    const existing = await this.repository.prisma.outboxMessage.findFirst({
      where: { id, userId: user.id, workspaceId: user.workspaceId }
    });
    if (!existing) return null;
    if (!CANCELLABLE_STATUSES.includes(existing.status)) {
      throw new ConflictException("当前 Outbox 状态不可取消；发送中或已结束的消息不能撤销");
    }
    const cancelledAt = new Date();
    const updated = await this.repository.prisma.outboxMessage.updateMany({
      where: {
        id, userId: user.id, workspaceId: user.workspaceId, status: { in: CANCELLABLE_STATUSES }
      },
      data: {
        status: "cancelled", cancelledAt, nextAttemptAt: null,
        leaseOwner: null, leaseExpiresAt: null, lastError: null
      }
    });
    if (!updated.count) throw new ConflictException("Outbox 已开始投递，无法撤销");
    await this.audit.record({
      action: "outbox.cancelled", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "outbox_message", targetId: id,
      details: { mode: existing.mode, previousStatus: existing.status }
    });
    return this.get(user, id);
  }

  dispatchDue(limit = 25): Promise<OutboxDispatchSummary> {
    if (this.currentDispatch) return this.currentDispatch;
    const dispatch = this.performDispatch(limit).finally(() => {
      if (this.currentDispatch === dispatch) this.currentDispatch = null;
    });
    this.currentDispatch = dispatch;
    return dispatch;
  }

  private async performDispatch(limit: number): Promise<OutboxDispatchSummary> {
    const summary: OutboxDispatchSummary = {
      claimed: 0, sent: 0, retrying: 0, dead: 0, needsReconciliation: 0, blocked: 0, recovered: 0
    };
    await this.recoverExpiredSending(summary);
    const now = new Date();
    const candidates = await this.repository.prisma.outboxMessage.findMany({
      where: this.dueFilter(now),
      orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
      take: Math.max(1, Math.min(100, Math.floor(limit)))
    });
    for (const candidate of candidates) {
      const message = await this.claim(candidate.id, now);
      if (!message) continue;
      summary.claimed += 1;
      const outcome = await this.deliver(message);
      if (outcome === "sent") summary.sent += 1;
      else if (outcome === "retrying") summary.retrying += 1;
      else if (outcome === "dead") summary.dead += 1;
      else if (outcome === "needs_reconciliation") summary.needsReconciliation += 1;
      else summary.blocked += 1;
    }
    return summary;
  }

  private dueFilter(now: Date): Prisma.OutboxMessageWhereInput {
    return {
      status: { in: ["queued", "retrying"] },
      AND: [
        { OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
        { OR: [{ notBeforeAt: null }, { notBeforeAt: { lte: now } }] },
        { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }
      ]
    };
  }

  private async claim(id: string, now: Date): Promise<OutboxMessageRow | null> {
    const result = await this.repository.prisma.outboxMessage.updateMany({
      where: { id, ...this.dueFilter(now) },
      data: {
        status: "sending", leaseOwner: this.workerId,
        leaseExpiresAt: new Date(now.getTime() + LEASE_MS), lastError: null
      }
    });
    if (!result.count) return null;
    return this.repository.prisma.outboxMessage.findFirst({ where: { id, status: "sending", leaseOwner: this.workerId } });
  }

  private async recoverExpiredSending(summary: OutboxDispatchSummary): Promise<void> {
    const rows = await this.repository.prisma.outboxMessage.findMany({
      where: { status: "sending", leaseExpiresAt: { lte: new Date() } },
      include: { attempts: { orderBy: { attemptNo: "desc" }, take: 1 } }
    });
    for (const row of rows) {
      const attempt = row.attempts[0];
      const hasCurrentAttempt = attempt !== undefined && attempt.attemptNo > row.retryCount;
      if (!hasCurrentAttempt) {
        const recovered = await this.repository.prisma.outboxMessage.updateMany({
          where: { id: row.id, status: "sending", leaseOwner: row.leaseOwner, leaseExpiresAt: { lte: new Date() } },
          data: {
            status: "queued", nextAttemptAt: new Date(), leaseOwner: null,
            leaseExpiresAt: null, lastError: null
          }
        });
        if (recovered.count) summary.recovered += 1;
        continue;
      }

      if (attempt.status === "succeeded" && attempt.respondedAt) {
        const sent = await this.repository.prisma.outboxMessage.updateMany({
          where: { id: row.id, status: "sending", leaseOwner: row.leaseOwner, leaseExpiresAt: { lte: new Date() } },
          data: {
            status: "sent", sentAt: attempt.respondedAt, nextAttemptAt: null,
            leaseOwner: null, leaseExpiresAt: null, lastError: null
          }
        });
        if (sent.count) {
          summary.sent += 1;
          await this.recordResult(row, "outbox.sent", { status: "accepted", attemptNo: attempt.attemptNo, recovered: true });
        }
        continue;
      }

      await this.repository.prisma.$transaction(async (tx) => {
        if (!attempt.respondedAt) {
          await tx.outboxAttempt.update({
            where: { id: attempt.id },
            data: { status: "unknown", errorClass: "worker_restart_outcome_unknown" }
          });
        }
        const reconciled = await tx.outboxMessage.updateMany({
          where: { id: row.id, status: "sending", leaseOwner: row.leaseOwner, leaseExpiresAt: { lte: new Date() } },
          data: {
            status: "needs_reconciliation", nextAttemptAt: null,
            leaseOwner: null, leaseExpiresAt: null, lastError: "worker_restart_outcome_unknown"
          }
        });
        if (!reconciled.count) throw new Error("outbox_lease_lost");
      });
      summary.needsReconciliation += 1;
      await this.recordResult(row, "outbox.needs_reconciliation", {
        status: "unknown", attemptNo: attempt.attemptNo, reason: "worker_restart_outcome_unknown"
      });
    }
  }

  private async deliver(message: OutboxMessageRow): Promise<DeliveryOutcome> {
    try {
      await this.access.assertMode(message.userId, message.mode);
    } catch {
      const nextAttemptAt = new Date(Date.now() + BASE_RETRY_MS);
      await this.repository.prisma.outboxMessage.updateMany({
        where: { id: message.id, status: "sending", leaseOwner: this.workerId },
        data: {
          status: "retrying", nextAttemptAt, leaseOwner: null,
          leaseExpiresAt: null, lastError: "entitlement_unavailable"
        }
      });
      await this.recordResult(message, "outbox.delivery_blocked", { status: "retrying", reason: "entitlement_unavailable" });
      return "blocked";
    }

    const stored = await this.repository.prisma.outboxMessage.findUnique({
      where: { id: message.id }, include: { connection: true }
    });
    if (!stored) return "blocked";
    if (stored.connectionId && !stored.connection) {
      await this.finishWithoutProvider(stored, "connection_not_found");
      return "dead";
    }

    const requestedAt = new Date();
    const attemptNo = message.retryCount + 1;
    await this.repository.prisma.$transaction(async (tx) => {
      const leased = await tx.outboxMessage.updateMany({
        where: {
          id: message.id, status: "sending", leaseOwner: this.workerId,
          leaseExpiresAt: { gt: new Date() }
        },
        data: { leaseExpiresAt: new Date(Date.now() + LEASE_MS) }
      });
      if (!leased.count) throw new Error("outbox_lease_lost");
      await tx.outboxAttempt.create({
        data: { outboxMessageId: message.id, attemptNo, status: "unknown", requestedAt }
      });
    });

    const result = await this.callProvider(stored);
    const respondedAt = new Date();
    const sensitiveValues = [stored.content, stored.recipient];
    const responseJson = sanitizeResponse(result.response, sensitiveValues);
    const providerMessageId = result.providerMessageId
      ? safeLabel(result.providerMessageId, "", sensitiveValues, 300)
      : null;
    const errorClass = result.status === "accepted" ? null : safeLabel(
      "errorClass" in result ? result.errorClass : undefined,
      result.status === "unknown" ? "outcome_unknown" : result.status,
      sensitiveValues
    );
    const retryCount = result.status === "accepted" ? message.retryCount : message.retryCount + 1;
    let status: "sent" | "retrying" | "dead" | "needs_reconciliation";
    let nextAttemptAt: Date | null = null;
    if (result.status === "accepted") status = "sent";
    else if (result.status === "unknown") status = "needs_reconciliation";
    else if (result.status === "permanent" || retryCount >= MAX_ATTEMPTS) status = "dead";
    else {
      status = "retrying";
      const exponential = Math.min(MAX_BACKOFF_MS, BASE_RETRY_MS * 2 ** (retryCount - 1));
      const retryAfter = result.retryAfterMs !== undefined && Number.isFinite(result.retryAfterMs)
        ? Math.max(0, result.retryAfterMs)
        : 0;
      nextAttemptAt = new Date(respondedAt.getTime() + Math.max(exponential, retryAfter));
    }

    await this.repository.prisma.$transaction(async (tx) => {
      await tx.outboxAttempt.update({
        where: { outboxMessageId_attemptNo: { outboxMessageId: message.id, attemptNo } },
        data: {
          status: result.status === "accepted" ? "succeeded" : result.status === "unknown" ? "unknown" : "failed",
          respondedAt,
          providerMessageId,
          responseJson,
          errorClass,
          latencyMs: Math.max(0, respondedAt.getTime() - requestedAt.getTime())
        }
      });
      const finalized = await tx.outboxMessage.updateMany({
        where: { id: message.id, status: "sending", leaseOwner: this.workerId },
        data: {
          status,
          retryCount,
          nextAttemptAt,
          sentAt: status === "sent" ? respondedAt : null,
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: errorClass
        }
      });
      if (!finalized.count) throw new Error("outbox_lease_lost");
      if (status === "sent" && message.draftRevisionId) {
        const revision = await tx.replyDraftRevision.findUnique({
          where: { id: message.draftRevisionId }, select: { draftId: true }
        });
        if (revision) {
          await tx.replyDraft.update({ where: { id: revision.draftId }, data: { status: "sent" } });
        }
      }
    });

    const action = status === "sent" ? "outbox.sent"
      : status === "retrying" ? "outbox.retry_scheduled"
        : status === "dead" ? "outbox.dead" : "outbox.needs_reconciliation";
    await this.recordResult(message, action, {
      status: result.status,
      attemptNo,
      ...(providerMessageId ? { providerMessageId } : {}),
      ...(errorClass ? { errorClass } : {}),
      ...(nextAttemptAt ? { nextAttemptAt: nextAttemptAt.toISOString() } : {})
    });
    return status;
  }

  private async callProvider(message: OutboxMessageRow & {
    connection: Prisma.ChannelConnectionGetPayload<Prisma.ChannelConnectionDefaultArgs> | null;
  }): Promise<OutboxProviderResult> {
    try {
      const result: unknown = await this.provider.send({
        id: message.id,
        workspaceId: message.workspaceId,
        userId: message.userId,
        mode: message.mode as Mode,
        draftRevisionId: message.draftRevisionId,
        incidentId: message.incidentId,
        careContactId: message.careContactId,
        recipient: message.recipient,
        content: message.content,
        contentHash: message.contentHash,
        idempotencyKey: message.idempotencyKey,
        policyVersion: message.policyVersion,
        connection: message.connection ? {
          id: message.connection.id,
          provider: message.connection.provider,
          officialAppId: message.connection.officialAppId,
          config: parseJson<Record<string, unknown>>(message.connection.configJson, {}),
          credentialRef: message.connection.credentialRef,
          permissions: parseJson<unknown[]>(message.connection.permissionsJson, [])
            .filter((item): item is string => typeof item === "string"),
          automationPolicy: parseJson<Record<string, unknown>>(message.connection.automationPolicyJson, {})
        } : null
      });
      if (result && typeof result === "object" && "status" in result
        && ["accepted", "retryable", "permanent", "unknown"].includes(String(result.status))) {
        return result as OutboxProviderResult;
      }
      return { status: "unknown", errorClass: "invalid_provider_result" };
    } catch (error) {
      return {
        status: "unknown",
        errorClass: error instanceof Error ? error.name : "provider_error"
      };
    }
  }

  private async finishWithoutProvider(message: OutboxMessageRow, errorClass: string): Promise<void> {
    const updated = await this.repository.prisma.outboxMessage.updateMany({
      where: { id: message.id, status: "sending", leaseOwner: this.workerId },
      data: {
        status: "dead", retryCount: message.retryCount + 1, nextAttemptAt: null,
        leaseOwner: null, leaseExpiresAt: null, lastError: errorClass
      }
    });
    if (updated.count) await this.recordResult(message, "outbox.dead", { status: "permanent", errorClass });
  }

  private async recordResult(
    message: OutboxMessageRow,
    action: string,
    details: Record<string, string | number | boolean | null>
  ): Promise<void> {
    await this.audit.record({
      action,
      actorUserId: message.userId,
      workspaceId: message.workspaceId,
      targetType: "outbox_message",
      targetId: message.id,
      details: { mode: message.mode, ...details }
    });
  }
}
