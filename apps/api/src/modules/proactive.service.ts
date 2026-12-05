import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { ModelProviderRegistry, type ModelRequest } from "@warm/agent-core";
import {
  acceptedEmotionalMemoryVersions, appendRunEvent, containsCrisisContent, PlatformRepository, Prisma, PrismaRunStore
} from "@warm/database";
import {
  createProactiveScheduleSchema, profileSchema, proactiveScheduleSchema, updateProactiveScheduleSchema,
  type ExecutionSnapshot, type ProactivePurpose, type ProactiveSchedule
} from "@warm/contracts";
import { z } from "zod";
import { AccessService } from "../auth/access.service.js";
import { AuditService } from "../auth/audit.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { OutboxService } from "./outbox.service.js";
import { IncidentService } from "./incident.service.js";

const PROFILE = { gentle: 82, humor: 25, proactive: 45, detail: 60 };
const SCAN_INTERVAL_MS = 30_000;
const CANCEL_WINDOW_MS = 60_000;
const STALE_RUN_MS = 5 * 60_000;
const TERMINAL_RUN_STATUSES = ["succeeded", "failed", "cancelled"] as const;

type ProactiveVersion = Prisma.AgentVersionGetPayload<{ include: { modelConnection: true } }>;
type MemoryVersionLite = { id: string; version: number; content: string };

function parseInput<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new BadRequestException(result.error.issues);
  return result.data;
}

function modeForPurpose(purpose: ProactivePurpose): "emotional" | "elder" {
  return purpose === "emotional.proactive" ? "emotional" : "elder";
}

function defaultTitle(purpose: ProactivePurpose): string {
  return purpose === "emotional.proactive" ? "每日主动问候" : "定时健康追问";
}

function zoneOffsetMs(timeZone: string, at: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  });
  const parts = Object.fromEntries(dtf.formatToParts(at).map((part) => [part.type, part.value]));
  const hour = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hour, Number(parts.minute), Number(parts.second));
  return asUtc - at.getTime();
}

/** 下一个严格晚于 after 的 daily:HH:MM 触发时刻（按 schedule 时区）；规则非法返回 null。 */
function nextOccurrence(recurrenceRule: string | null, timeZone: string, after: Date): Date | null {
  const match = /^daily:(\d{2}):(\d{2})$/.exec(recurrenceRule ?? "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const tz = timeZone || "Asia/Shanghai";
  const offset = zoneOffsetMs(tz, after);
  const localAfter = new Date(after.getTime() + offset);
  const candidateLocal = new Date(localAfter);
  candidateLocal.setUTCHours(hour, minute, 0, 0);
  if (candidateLocal.getTime() <= localAfter.getTime()) {
    candidateLocal.setUTCDate(candidateLocal.getUTCDate() + 1);
  }
  const nextOffset = zoneOffsetMs(tz, new Date(candidateLocal.getTime() - offset));
  return new Date(candidateLocal.getTime() - nextOffset);
}

@Injectable()
export class ProactiveService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ProactiveService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(ModelProviderRegistry) private readonly providers: ModelProviderRegistry,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(IncidentService) private readonly incidents: IncidentService
  ) {}

  onModuleInit() { this.start(); }
  onModuleDestroy() { this.stop(); }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.scanDue().catch((error) => this.logger.error(error)), SCAN_INTERVAL_MS);
  }

  stop() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  async scanDue(now = new Date()): Promise<void> {
    const due = await this.repository.prisma.scheduleItem.findMany({
      where: { enabled: true, purpose: { not: null }, nextRunAt: { lte: now } },
      take: 50, orderBy: { nextRunAt: "asc" }
    });
    for (const row of due) {
      try {
        await this.fire(row.id);
      } catch (error) {
        this.logger.error(`proactive fire failed ${row.id}: ${error instanceof Error ? error.stack : error}`);
      }
    }
  }

  // ---- CRUD ----
  async list(user: AuthenticatedUser): Promise<ProactiveSchedule[]> {
    await this.access.authorize(user, "workspace.read");
    const rows = await this.repository.prisma.scheduleItem.findMany({
      where: { userId: user.id, purpose: { not: null } }, orderBy: { createdAt: "desc" }, take: 50
    });
    return rows.map((row) => toProactiveSchedule(row));
  }

  /** 透明的主动：聚合主动消息调度状态 + 最近审计轨迹 */
  async summary(user: AuthenticatedUser) {
    await this.access.authorize(user, "workspace.read");
    const rows = await this.repository.prisma.scheduleItem.findMany({
      where: { userId: user.id, purpose: { not: null } }, orderBy: { createdAt: "desc" }, take: 50
    });
    const enabled = rows.filter((row) => row.enabled).length;
    const disabled = rows.length - enabled;
    const nextRunAt = rows
      .filter((row) => row.enabled && row.nextRunAt)
      .map((row) => row.nextRunAt!)
      .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    const lastFiredAt = rows
      .filter((row) => row.lastRunAt)
      .map((row) => row.lastRunAt!)
      .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    return {
      total: rows.length,
      enabled, disabled,
      nextRunAt: nextRunAt?.toISOString() ?? null,
      lastFiredAt: lastFiredAt?.toISOString() ?? null,
      policy: {
        deterministicTrigger: true, // 恒为 true：由确定性调度触发，非黑盒自主
        modelOnlyGeneratesContent: true, // 恒为 true：模型只生成内容，不直接发送
        sendThroughOutbox: true, // 恒为 true：发送走审批/Outbox
        description: "主动消息由确定性调度触发，模型只生成内容，发送走审批/Outbox，全程可撤销可追溯"
      }
    };
  }

  async create(user: AuthenticatedUser, body: unknown): Promise<ProactiveSchedule> {
    const input = parseInput(createProactiveScheduleSchema, body);
    const mode = modeForPurpose(input.purpose);
    await this.access.authorize(user, "run.write", { newAction: true, mode });
    if (input.purpose === "elder.checkin") {
      const profile = await this.repository.prisma.careProfile.findFirst({
        where: { elderUserId: user.id, workspaceId: user.workspaceId, mode: "elder", status: "active" }, select: { id: true }
      });
      if (!profile) throw new BadRequestException("请先创建并启用老人照护档案，再设置定时追问");
    }
    const timezone = input.timezone ?? "Asia/Shanghai";
    const nextRunAt = nextOccurrence(input.recurrenceRule, timezone, new Date());
    if (!nextRunAt) throw new BadRequestException("重复规则无效");
    const row = await this.repository.prisma.scheduleItem.create({ data: {
      userId: user.id, agentId: input.agentId ?? null, title: input.title ?? defaultTitle(input.purpose),
      mode, startsAt: new Date(), timezone, purpose: input.purpose, enabled: true,
      recurrenceRule: input.recurrenceRule, nextRunAt
    } });
    await this.audit.record({ action: "proactive.created", actorUserId: user.id, targetType: "schedule", targetId: row.id, details: { purpose: input.purpose, recurrenceRule: input.recurrenceRule } });
    return toProactiveSchedule(row);
  }

  async update(user: AuthenticatedUser, id: string, body: unknown): Promise<ProactiveSchedule> {
    const input = parseInput(updateProactiveScheduleSchema, body);
    const existing = await this.repository.prisma.scheduleItem.findFirst({ where: { id, userId: user.id, purpose: { not: null } } });
    if (!existing) throw new NotFoundException("主动调度不存在");
    await this.access.authorize(user, "run.write", { newAction: true, mode: modeForPurpose(existing.purpose as ProactivePurpose) });
    const recurrenceRule = input.recurrenceRule ?? existing.recurrenceRule;
    const timezone = input.timezone ?? existing.timezone;
    let nextRunAt = existing.nextRunAt;
    if (existing.enabled && (input.recurrenceRule !== undefined || input.timezone !== undefined)) {
      const recomputed = nextOccurrence(recurrenceRule, timezone, new Date());
      if (!recomputed) throw new BadRequestException("重复规则无效");
      nextRunAt = recomputed;
    }
    const row = await this.repository.prisma.scheduleItem.update({ where: { id }, data: {
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      recurrenceRule, timezone, nextRunAt
    } });
    await this.audit.record({ action: "proactive.updated", actorUserId: user.id, targetType: "schedule", targetId: id, details: { enabled: input.enabled ?? null, recurrenceRule: input.recurrenceRule ?? null } });
    return toProactiveSchedule(row);
  }

  async remove(user: AuthenticatedUser, id: string): Promise<void> {
    const existing = await this.repository.prisma.scheduleItem.findFirst({ where: { id, userId: user.id, purpose: { not: null } } });
    if (!existing) throw new NotFoundException("主动调度不存在");
    await this.access.authorize(user, "run.write", { newAction: true, mode: modeForPurpose(existing.purpose as ProactivePurpose) });
    await this.repository.prisma.scheduleItem.delete({ where: { id } });
    await this.audit.record({ action: "proactive.deleted", actorUserId: user.id, targetType: "schedule", targetId: id, details: { purpose: existing.purpose } });
  }

  // ---- scheduler core ----
  async fire(scheduleId: string): Promise<void> {
    const claimed = await this.repository.prisma.$transaction(async (tx) => {
      const row = await tx.scheduleItem.findUnique({ where: { id: scheduleId } });
      if (!row || !row.enabled || !row.purpose || !row.nextRunAt) return null;
      if (row.lastRunId) {
        const run = await tx.run.findUnique({ where: { id: row.lastRunId } });
        const terminal = !run || (TERMINAL_RUN_STATUSES as readonly string[]).includes(run.status);
        const stale = !!run && !terminal && run.updatedAt.getTime() < Date.now() - STALE_RUN_MS;
        if (!terminal && !stale) return null;
        if (stale) await tx.run.updateMany({ where: { id: run.id, status: run.status }, data: { status: "failed" } });
      }
      const slot = row.nextRunAt;
      const runId = randomUUID();
      const next = nextOccurrence(row.recurrenceRule, row.timezone, row.nextRunAt);
      const updated = await tx.scheduleItem.updateMany({
        where: { id: row.id, lastRunId: row.lastRunId },
        data: { lastRunId: runId, lastRunAt: new Date(), nextRunAt: next }
      });
      if (!updated.count) return null;
      return { row, runId, slot };
    });
    if (!claimed) return;
    const { row, runId, slot } = claimed;
    const purpose = row.purpose as ProactivePurpose;
    try {
      if (purpose === "emotional.proactive") {
        await this.generateEmotionalProactive(row.userId, row.agentId, runId, slot, row.id);
      } else {
        const incident = await this.incidents.openScheduledCheckin({ userId: row.userId, scheduleId: row.id, slot });
        await this.audit.record({
          action: "proactive.fired", actorUserId: row.userId, targetType: "schedule", targetId: row.id,
          details: { purpose, incidentId: incident.id, idempotencyKey: `proactive:${row.id}:${slot.toISOString()}` }
        });
      }
    } catch (error) {
      this.logger.error(`proactive ${purpose} failed ${row.id}: ${error instanceof Error ? error.stack : error}`);
      await this.audit.record({ action: "proactive.failed", targetType: "schedule", targetId: row.id, details: { purpose, reason: error instanceof Error ? error.message : "unknown" } }).catch(() => undefined);
    }
  }

  private async loadUser(userId: string): Promise<AuthenticatedUser | null> {
    const user = await this.repository.prisma.user.findUnique({
      where: { id: userId }, select: { id: true, email: true, displayName: true, workspaceId: true }
    });
    return user ? { id: user.id, email: user.email, displayName: user.displayName, workspaceId: user.workspaceId } : null;
  }

  private async generateEmotionalProactive(userId: string, agentId: string | null, runId: string, slot: Date, scheduleId: string): Promise<void> {
    const user = await this.loadUser(userId);
    if (!user) return;
    const version = await this.emotionalVersion(user);
    const accepted = await acceptedEmotionalMemoryVersions(this.repository.prisma, user.id, agentId ?? undefined);
    const selected: MemoryVersionLite[] = accepted.map((item) => ({ id: item.version.id, version: item.version.version, content: item.version.content }));
    const snapshot = this.snapshot(version, selected);
    const memoryLines = selected.map((memory, index) => `${index + 1}. ${memory.content}`).join("\n");
    const prompt = [
      "你是主人的情感陪伴伙伴。请基于以下已确认的主人记忆，生成一条温暖、自然的中文主动问候或轻量提醒。",
      `记忆：\n${memoryLines || "（暂无已确认记忆）"}`,
      "要求：1) 不超过 80 字；2) 不得编造未在记忆中出现的事实；3) 不施压、不追问敏感信息；4) 语气亲切，像日常问候；5) 只输出问候正文，不要前缀、编号或解释。"
    ].join("\n\n");

    const content = await this.executeHeadlessRun(user, version, runId, snapshot, prompt);
    const idempotencyKey = `proactive:${scheduleId}:${slot.toISOString()}`;
    if (!content.trim()) {
      await this.audit.record({ action: "proactive.skipped", actorUserId: user.id, targetType: "schedule", targetId: scheduleId, details: { purpose: "emotional.proactive", reason: "empty content", runId } });
      return;
    }
    if (containsCrisisContent(content)) {
      await this.audit.record({ action: "proactive.blocked_crisis", actorUserId: user.id, targetType: "schedule", targetId: scheduleId, details: { purpose: "emotional.proactive", runId } });
      return;
    }
    await this.outbox.enqueue(user, {
      mode: "emotional",
      recipient: user.displayName || "主人",
      content,
      idempotencyKey,
      notBeforeAt: new Date(Date.now() + CANCEL_WINDOW_MS)
    });
    await this.audit.record({ action: "proactive.fired", actorUserId: user.id, targetType: "schedule", targetId: scheduleId, details: { purpose: "emotional.proactive", runId, idempotencyKey } });
  }

  private async executeHeadlessRun(user: AuthenticatedUser, version: ProactiveVersion, runId: string, snapshot: ExecutionSnapshot, prompt: string): Promise<string> {
    const provider = this.providers.resolve({
      provider: version.modelProvider, modelName: version.modelName, connection: snapshot.modelConnection
    });
    await this.repository.prisma.$transaction(async (tx) => {
      const session = await tx.session.create({ data: {
        id: randomUUID(), userId: user.id, agentId: version.agentId, agentVersionId: version.id,
        title: "主动问候", mode: "emotional"
      } });
      const input = await tx.message.create({ data: {
        sessionId: session.id, userId: user.id, sender: "user", content: prompt,
        blocksJson: JSON.stringify([{ type: "text", content: prompt }])
      } });
      await tx.run.create({ data: {
        id: runId, sessionId: session.id, userId: user.id, agentVersionId: version.id,
        inputMessageId: input.id, mode: "emotional", purpose: "emotional.proactive",
        effectiveProfileJson: JSON.stringify(PROFILE), executionSnapshotJson: JSON.stringify(snapshot)
      } });
      await appendRunEvent(tx, runId, "run.status", { status: "queued" });
    });
    const store = new PrismaRunStore(this.repository);
    let content = "";
    try {
      await store.transition(runId, "preparing");
      const step = await store.beginStep(runId, 1, [{ role: "user", content: prompt }]);
      await store.transition(runId, "streaming");
      const request: ModelRequest = {
        prompt, systemPrompt: version.systemPrompt, messages: [{ role: "user", content: prompt }],
        agentSlug: "emotional-companion", agentName: "情感陪伴助手",
        profile: profileSchema.parse(PROFILE), userId: user.id, agentId: version.agentId, inputMessageId: undefined
      };
      for await (const chunk of provider.stream(request)) {
        if (chunk.type === "message.delta") content += chunk.delta;
        if (chunk.type === "tool.call") throw new Error("主动问候 Run 禁止工具调用");
      }
      const trimmed = content.trim();
      if (!trimmed) throw new Error("模型未返回有效文本");
      if (containsCrisisContent(trimmed)) {
        await store.fail(runId, "主动内容触发危机规则，已拦截");
        return trimmed;
      }
      const turn = { blocks: [{ index: 0, block: { type: "text" as const, content: trimmed } }], toolCalls: [], annotation: null };
      await store.saveModelTurn(step.id, turn);
      await store.finishStep(step.id, turn, []);
      await store.complete(runId, { blocks: [{ type: "text", content: trimmed }], annotation: null, guardrail: { triggered: false, rule: null } });
      return trimmed;
    } catch (error) {
      await store.fail(runId, error instanceof Error ? error.message : "主动问候模型执行失败");
      throw error;
    }
  }

  private snapshot(version: ProactiveVersion, memories: MemoryVersionLite[]): ExecutionSnapshot {
    const connection = version.modelConnection!;
    return {
      agentVersionId: version.id, mode: "emotional", purpose: "emotional.proactive",
      systemPrompt: version.systemPrompt, modelProvider: version.modelProvider, modelName: version.modelName,
      modelConnection: {
        baseUrl: connection.baseUrl, defaultModel: connection.defaultModel, temperature: connection.temperature,
        topP: connection.topP, numCtx: connection.numCtx, timeoutMs: connection.timeoutMs, keepAlive: connection.keepAlive
      },
      memories: memories.map((memory) => ({
        id: memory.id, version: memory.version, content: memory.content,
        contentHash: createHash("sha256").update(memory.content).digest("hex")
      })),
      toolGrants: [], knowledgeBaseIds: [], skills: [], maxModelTurns: 1, maxToolCalls: 0, executionTimeoutMs: 300000
    };
  }

  private async emotionalVersion(user: AuthenticatedUser): Promise<ProactiveVersion> {
    const version = await this.repository.prisma.agentVersion.findFirst({
      where: { status: "published", agent: { workspaceId: user.workspaceId, mode: "emotional" } },
      include: { modelConnection: true }, orderBy: { version: "desc" }
    });
    if (!version || version.modelProvider !== "ollama" || !version.modelConnection) {
      throw new ConflictException("情感 Agent 未配置真实 Ollama 模型连接，当前 blocked");
    }
    return version;
  }
}

function toProactiveSchedule(row: Prisma.ScheduleItemGetPayload<Prisma.ScheduleItemDefaultArgs>): ProactiveSchedule {
  return proactiveScheduleSchema.parse({
    id: row.id, userId: row.userId, agentId: row.agentId, title: row.title, mode: row.mode,
    purpose: row.purpose, enabled: row.enabled, recurrenceRule: row.recurrenceRule,
    nextRunAt: row.nextRunAt?.toISOString() ?? null, lastRunAt: row.lastRunAt?.toISOString() ?? null,
    lastRunId: row.lastRunId, startsAt: row.startsAt.toISOString(), timezone: row.timezone,
    note: row.note, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString()
  });
}
