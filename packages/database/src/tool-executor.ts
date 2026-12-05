import type { Prisma } from "@prisma/client";
import { executionSnapshotSchema, type ModelTool } from "@warm/contracts";
import {
  evaluateToolPolicy,
  findToolDefinition,
  localToolDefinitions,
  parseToolArguments,
  throwIfRunCancelled,
  type ToolExecutionContext,
  type ToolExecutionResult,
  type ToolExecutor
} from "@warm/agent-core";
import { proposeEmotionalMemory } from "./emotional-memory.js";
import { parseJson, toApproval, toMemory, toSchedule, toTask } from "./mappers.js";
import { appendRunEvent } from "./run-store.js";
import type { PlatformRepository } from "./repository.js";

export type IncidentCandidateHandler = (input: {
  tx: Prisma.TransactionClient;
  userId: string;
  careProfileId: string;
  policyVersion: number;
  policy: Record<string, unknown>;
  runId: string;
  inputMessageId: string;
  toolCallId: string;
  kind: string;
  summary: string;
  evidence?: Record<string, unknown> | undefined;
}) => Promise<unknown>;

export type KnowledgeSearchHandler = (input: {
  userId: string;
  agentId: string;
  knowledgeBaseIds: string[];
  query: string;
  knowledgeBaseId?: string | undefined;
  limit: number;
  abortSignal?: AbortSignal | undefined;
}) => Promise<unknown>;

export type ExternalToolCallHandler = (input: {
  /** 完整工具名，形如 mcp:connection-name:tool-name */
  name: string;
  args: Record<string, unknown>;
  abortSignal?: AbortSignal | undefined;
}) => Promise<unknown>;

export class PrismaToolExecutor implements ToolExecutor {
  readonly definitions: ModelTool[];

  constructor(
    private readonly repository: PlatformRepository,
    private readonly grants: string[],
    private readonly knowledgeBaseIds: string[] = [],
    private readonly knowledgeSearch?: KnowledgeSearchHandler,
    private readonly incidentCandidate?: IncidentCandidateHandler,
    /** 外部（MCP）工具列表，已在构造期完成授权过滤 */
    private readonly externalTools: ModelTool[] = [],
    private readonly externalCall?: ExternalToolCallHandler
  ) {
    const local = localToolDefinitions
      .filter(({ name }) => grants.includes(name))
      .map(({ name, description, parameters }) => ({ name, description, parameters }));
    this.definitions = [...local, ...externalTools.filter((tool) => grants.includes(tool.name))];
  }

  async execute(context: ToolExecutionContext): Promise<ToolExecutionResult> {
    throwIfRunCancelled(context.abortSignal);
    const existing = await this.repository.prisma.toolCall.findUnique({
      where: { id: context.toolCallId }, include: { approval: true }
    });
    if (existing) {
      if (existing.runId !== context.runId || existing.idempotencyKey !== context.idempotencyKey) {
        throw new Error("ToolCall 幂等键或 Run 上下文不一致");
      }
      if (existing.status === "succeeded") return { status: "succeeded", result: parseJson(existing.resultJson ?? "null", null) };
      if (existing.status === "failed") return { status: "failed", error: existing.error ?? "工具执行失败" };
      if (existing.status === "rejected") return { status: "rejected", error: existing.error ?? "用户拒绝了该操作" };
      if (existing.status === "cancelled") return { status: "cancelled", error: existing.error ?? "Run 已取消" };
      if (existing.status === "waiting_approval") {
        if (!existing.approval || existing.approval.status === "pending") {
          return {
            status: "waiting_approval",
            ...(existing.approval ? { approval: toApproval(existing.approval) } : {})
          };
        }
        if (existing.approval.status === "rejected") {
          return { status: "rejected", error: existing.error ?? "用户拒绝了该操作" };
        }
        if (existing.approval.status === "cancelled") return { status: "cancelled" };
      }
      return this.perform(context, parseJson(existing.argumentsJson, {}), true);
    }

    let args = context.arguments;
    try {
      if (!context.userId || !context.agentId || !context.inputMessageId) throw new Error("工具执行缺少用户或 Agent 上下文");
      const isExternal = context.name.startsWith("mcp:");
      if (isExternal) {
        if (!this.grants.includes(context.name)) throw new Error(`Agent 未获得外部工具权限：${context.name}`);
        if (!this.externalCall) throw new Error("外部工具调用服务尚未配置");
        // 外部工具参数由远端 MCP server 自校验，本地不再用 Zod 解析。
        args = context.arguments;
      } else {
        const definition = findToolDefinition(context.name);
        if (!definition) throw new Error(`未知或尚未开放的工具：${context.name}`);
        if (!this.grants.includes(context.name)) throw new Error(`Agent 未获得工具权限：${context.name}`);
        args = parseToolArguments(definition, context.arguments);
      }
      if (context.name === "memory.save") {
        const run = await this.repository.prisma.run.findUnique({
          where: { id: context.runId }, select: { mode: true }
        });
        if (run?.mode === "emotional") {
          throw new Error("情感记忆必须通过显式提案、证据和主人确认后保存");
        }
      }
      if (context.name === "task.update") {
        const run = await this.repository.prisma.run.findUnique({
          where: { id: context.runId }, select: { mode: true }
        });
        const task = run ? await this.repository.prisma.task.findFirst({
          where: { id: String(args.taskId), userId: context.userId, mode: run.mode }, select: { id: true }
        }) : null;
        if (!task) throw new Error("任务不存在或不属于当前用户，请使用 task.list 或 task.create 返回的真实任务 ID");
      }
    } catch (error) {
      return this.fail(context, args, error instanceof Error ? error.message : "工具参数无效", false);
    }

    const policy = evaluateToolPolicy(context.name, args, context.prompt);
    if (policy.requiresApproval) {
      return this.repository.prisma.$transaction(async (tx) => {
        const call = await tx.toolCall.create({ data: {
          id: context.toolCallId, runId: context.runId, stepId: context.stepId,
          name: context.name, argumentsJson: JSON.stringify(args), status: "waiting_approval",
          idempotencyKey: context.idempotencyKey
        } });
        const approval = await tx.approval.create({ data: {
          id: `approval-${context.toolCallId}`, runId: context.runId, toolCallId: call.id,
          toolName: context.name, argumentsJson: JSON.stringify(args), reason: policy.reason
        } });
        await appendRunEvent(tx, context.runId, "tool.call", {
          toolCallId: call.id, stepId: context.stepId, name: call.name, arguments: args
        });
        await appendRunEvent(tx, context.runId, "approval.requested", {
          approvalId: approval.id, toolCallId: call.id, name: call.name, arguments: args, reason: policy.reason
        });
        return { status: "waiting_approval", approval: toApproval(approval) };
      });
    }
    return this.perform(context, args, false);
  }

  private async perform(context: ToolExecutionContext, args: Record<string, unknown>, existing: boolean): Promise<ToolExecutionResult> {
    throwIfRunCancelled(context.abortSignal);
    let knowledgeResult: unknown;
    if (context.name === "knowledge.search") {
      try {
        if (!this.knowledgeSearch) throw new Error("知识检索服务尚未配置");
        if (!this.knowledgeBaseIds.length) knowledgeResult = { query: String(args.query), hits: [] };
        else knowledgeResult = await this.knowledgeSearch({
          userId: context.userId, agentId: context.agentId, knowledgeBaseIds: this.knowledgeBaseIds,
          query: String(args.query), knowledgeBaseId: typeof args.knowledgeBaseId === "string" ? args.knowledgeBaseId : undefined,
          limit: typeof args.limit === "number" ? args.limit : 5, abortSignal: context.abortSignal
        });
        throwIfRunCancelled(context.abortSignal);
      } catch (error) {
        if (context.abortSignal?.aborted) throwIfRunCancelled(context.abortSignal);
        return this.fail(context, args, error instanceof Error ? error.message : "知识检索失败", existing);
      }
    }
    try {
      const externalPending: { pending: boolean; context: typeof context; args: typeof args } = { pending: false, context, args };
      const txResult = await this.repository.prisma.$transaction(async (tx): Promise<ToolExecutionResult & { pendingExternal?: boolean }> => {
        throwIfRunCancelled(context.abortSignal);
        const run = await tx.run.findUniqueOrThrow({ where: { id: context.runId } });
        if (["succeeded", "failed", "cancelled"].includes(run.status)) throw new Error("Run 已处于终态，拒绝执行工具");
        if (run.userId !== context.userId) throw new Error("工具用户上下文与 Run 不一致");
        if (!existing) {
          await tx.toolCall.create({ data: {
            id: context.toolCallId, runId: context.runId, stepId: context.stepId,
            name: context.name, argumentsJson: JSON.stringify(args), status: "approved",
            idempotencyKey: context.idempotencyKey
          } });
          await appendRunEvent(tx, context.runId, "tool.call", {
            toolCallId: context.toolCallId, stepId: context.stepId, name: context.name, arguments: args
          });
        }
        // 外部 MCP 调用不在 tx 内执行：远端 HTTP 不可控，避免长时间持有 SQLite 写锁。
        if (context.name.startsWith("mcp:")) {
          externalPending.pending = true;
          return { status: "succeeded", pendingExternal: true };
        }
        const result = context.name === "knowledge.search"
          ? knowledgeResult
          : await this.sideEffect(tx, context, args, run.mode, run.executionSnapshotJson);
        await tx.toolCall.update({ where: { id: context.toolCallId }, data: {
          status: "succeeded", resultJson: JSON.stringify(result ?? null), error: null, completedAt: new Date()
        } });
        await appendRunEvent(tx, context.runId, "tool.result", {
          toolCallId: context.toolCallId, name: context.name, status: "succeeded", result
        });
        return { status: "succeeded", result };
      });
      if (!externalPending.pending) return txResult;
      // tx 已提交：现在安全地调用远端，再开一个新 tx 写结果
      const externalResult = await this.callExternal(context, args);
      return this.repository.prisma.$transaction(async (tx) => {
        await tx.toolCall.update({ where: { id: context.toolCallId }, data: {
          status: "succeeded", resultJson: JSON.stringify(externalResult ?? null), error: null, completedAt: new Date()
        } });
        await appendRunEvent(tx, context.runId, "tool.result", {
          toolCallId: context.toolCallId, name: context.name, status: "succeeded", result: externalResult
        });
        return { status: "succeeded" as const, result: externalResult };
      });
    } catch (error) {
      if (context.abortSignal?.aborted) throwIfRunCancelled(context.abortSignal);
      return this.fail(context, args, error instanceof Error ? error.message : "工具执行失败", existing);
    }
  }

  private async callExternal(context: ToolExecutionContext, args: Record<string, unknown>): Promise<unknown> {
    if (!this.externalCall) throw new Error("外部工具调用服务尚未配置");
    return this.externalCall({ name: context.name, args, abortSignal: context.abortSignal });
  }

  private async fail(
    context: ToolExecutionContext,
    args: Record<string, unknown>,
    error: string,
    existing: boolean
  ): Promise<ToolExecutionResult> {
    return this.repository.prisma.$transaction(async (tx) => {
      const current = await tx.toolCall.findUnique({ where: { id: context.toolCallId } });
      if (current?.status === "succeeded") return { status: "succeeded", result: parseJson(current.resultJson ?? "null", null) };
      if (!current) {
        await tx.toolCall.create({ data: {
          id: context.toolCallId, runId: context.runId, stepId: context.stepId,
          name: context.name, argumentsJson: JSON.stringify(args), status: "failed", error,
          idempotencyKey: context.idempotencyKey, completedAt: new Date()
        } });
      } else {
        await tx.toolCall.update({ where: { id: context.toolCallId }, data: { status: "failed", error, completedAt: new Date() } });
      }
      if (!current && !existing) {
        await appendRunEvent(tx, context.runId, "tool.call", {
          toolCallId: context.toolCallId, stepId: context.stepId, name: context.name, arguments: args
        });
      }
      await appendRunEvent(tx, context.runId, "tool.result", {
        toolCallId: context.toolCallId, name: context.name, status: "failed", error
      });
      return { status: "failed", error };
    });
  }

  private async sideEffect(
    tx: Prisma.TransactionClient,
    context: ToolExecutionContext,
    args: Record<string, unknown>,
    mode: string,
    executionSnapshotJson: string
  ): Promise<unknown> {
    const limit = typeof args.limit === "number" ? args.limit : 20;
    if (context.name === "task.list") {
      const rows = await tx.task.findMany({
        where: { userId: context.userId, mode, ...(typeof args.done === "boolean" ? { done: args.done } : {}) },
        orderBy: [{ done: "asc" }, { createdAt: "desc" }], take: limit
      });
      return rows.map(toTask);
    }
    if (context.name === "task.create") {
      const dueAt = typeof args.dueAt === "string" ? new Date(args.dueAt) : null;
      const timezone = typeof args.timezone === "string" ? args.timezone : null;
      const row = await tx.task.create({ data: {
        userId: context.userId, agentId: context.agentId, sourceRunId: context.runId, mode,
        sourceMessageId: context.inputMessageId, title: String(args.title), dueAt, timezone,
        timeLabel: typeof args.timeLabel === "string"
          ? args.timeLabel
          : dueAt ? `${dueAt.toISOString()}${timezone ? ` · ${timezone}` : ""}` : "待安排"
      } });
      return toTask(row);
    }
    if (context.name === "task.update") {
      const updated = await tx.task.updateMany({
        where: { id: String(args.taskId), userId: context.userId, mode },
        data: {
          ...(typeof args.title === "string" ? { title: args.title } : {}),
          ...(typeof args.done === "boolean" ? { done: args.done } : {}),
          ...(typeof args.timeLabel === "string" ? { timeLabel: args.timeLabel } : {}),
          ...(typeof args.timezone === "string" ? { timezone: args.timezone } : {}),
          ...(typeof args.dueAt === "string" ? { dueAt: new Date(args.dueAt) } : {})
        }
      });
      if (!updated.count) throw new Error("任务不存在或不属于当前用户");
      return toTask(await tx.task.findUniqueOrThrow({ where: { id: String(args.taskId) } }));
    }
    if (context.name === "memory.search") {
      const rows = await tx.memoryItem.findMany({
        where: {
          userId: context.userId, mode, deletedAt: null,
          OR: [{ agentId: context.agentId }, { agentId: null }]
        },
        include: { versions: { where: { status: "accepted" }, include: { evidence: true }, orderBy: { version: "desc" } } },
        orderBy: { createdAt: "desc" }
      });
      const query = String(args.query).toLocaleLowerCase();
      return rows.filter((memory) => {
        const current = memory.versions.find((version) => version.version === memory.currentVersion);
        return current?.content.toLocaleLowerCase().includes(query);
      }).slice(0, limit).map(toMemory);
    }
    if (context.name === "incident.candidate") {
      if (mode !== "elder") throw new Error("incident.candidate 仅可用于老人模式");
      if (!this.incidentCandidate) throw new Error("安全事件服务尚未配置");
      const snapshot = executionSnapshotSchema.parse(parseJson(executionSnapshotJson, {}));
      if (!snapshot.careProfile) throw new Error("当前 Run 没有固定照护档案，拒绝创建安全事件");
      return this.incidentCandidate({
        tx, userId: context.userId, careProfileId: snapshot.careProfile.id,
        policyVersion: snapshot.careProfile.policyVersion, policy: snapshot.careProfile.policy,
        runId: context.runId, inputMessageId: context.inputMessageId, toolCallId: context.toolCallId,
        kind: String(args.kind), summary: String(args.summary),
        evidence: args.evidence as Record<string, unknown> | undefined
      });
    }
    if (context.name === "memory.propose") {
      if (mode !== "emotional") throw new Error("memory.propose 仅可用于情感模式");
      const memory = await proposeEmotionalMemory(tx, {
        userId: context.userId, agentId: context.agentId, kind: args.kind as "preference" | "event" | "boundary" | "relationship",
        content: String(args.content), emotion: typeof args.emotion === "string" ? args.emotion : undefined,
        confidence: typeof args.confidence === "number" ? args.confidence : undefined,
        actor: "model", runId: context.runId, evidenceMessageIds: [context.inputMessageId]
      });
      return { created: true, status: "proposed", memory };
    }
    if (context.name === "memory.save") {
      if (mode === "emotional") throw new Error("情感记忆必须通过显式提案、证据和主人确认后保存");
      const label = String(args.label);
      const current = await tx.memoryItem.findFirst({
        where: { userId: context.userId, agentId: context.agentId, mode, label, deletedAt: null }
      });
      if (current) return { created: false, memory: toMemory(current) };
      const row = await tx.memoryItem.create({
        data: {
          userId: context.userId, agentId: context.agentId, sourceMessageId: context.inputMessageId, mode,
          label, source: "对话记忆",
          versions: { create: { version: 1, kind: "preference", content: label, actor: "user_via_model", status: "accepted" } }
        },
        include: { versions: { include: { evidence: true } } }
      });
      return { created: true, memory: toMemory(row) };
    }
    if (context.name === "schedule.list") {
      const rows = await tx.scheduleItem.findMany({
        where: { userId: context.userId, mode }, orderBy: { startsAt: "asc" }, take: limit
      });
      return rows.map(toSchedule);
    }
    if (context.name === "schedule.create") {
      const row = await tx.scheduleItem.create({ data: {
        userId: context.userId, agentId: context.agentId, sourceRunId: context.runId, mode,
        sourceMessageId: context.inputMessageId, title: String(args.title),
        startsAt: new Date(String(args.startsAt)),
        timezone: typeof args.timezone === "string" ? args.timezone : "Asia/Shanghai",
        note: typeof args.note === "string" ? args.note : null
      } });
      return toSchedule(row);
    }
    throw new Error(`工具尚未实现：${context.name}`);
  }
}
