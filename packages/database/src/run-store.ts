import type { Prisma } from "@prisma/client";
import { knowledgeSearchResultSchema, type ModelMessage, type RunEvent, type RunEventType, type RunStatus } from "@warm/contracts";
import { assertRunTransition, type ModelTurn, type RunResult, type RunStepRecord, type RunStore } from "@warm/agent-core";
import { parseJson, toEvent } from "./mappers.js";
import type { PlatformRepository } from "./repository.js";

export async function appendRunEvent(
  tx: Prisma.TransactionClient,
  runId: string,
  type: RunEventType,
  payload: Record<string, unknown>
): Promise<RunEvent> {
  const latest = await tx.runEvent.aggregate({ where: { runId }, _max: { seq: true } });
  const event = await tx.runEvent.create({
    data: { runId, seq: (latest._max.seq ?? 0) + 1, type, payloadJson: JSON.stringify(payload) }
  });
  return toEvent(event);
}

function toStep(raw: {
  id: string; runId: string; ordinal: number; status: string; outputJson: string | null;
}): RunStepRecord {
  return {
    id: raw.id,
    runId: raw.runId,
    ordinal: raw.ordinal,
    status: raw.status as RunStepRecord["status"],
    output: raw.outputJson
      ? parseJson<{ turn: ModelTurn; toolMessages: ModelMessage[] }>(raw.outputJson, { turn: { blocks: [], toolCalls: [], annotation: null }, toolMessages: [] })
      : null
  };
}

async function createKnowledgeCitations(tx: Prisma.TransactionClient, runId: string, messageId: string, content: string): Promise<number> {
  const run = await tx.run.findUniqueOrThrow({ where: { id: runId }, select: { userId: true, executionSnapshotJson: true } });
  const snapshot = parseJson<{ knowledgeBaseIds?: unknown }>(run.executionSnapshotJson, {});
  const allowedBaseIds = new Set(Array.isArray(snapshot.knowledgeBaseIds) ? snapshot.knowledgeBaseIds.filter((id): id is string => typeof id === "string") : []);
  const calls = await tx.toolCall.findMany({
    where: { runId, name: "knowledge.search", status: "succeeded" },
    select: { id: true, resultJson: true }, orderBy: { createdAt: "asc" }
  });
  const recalled = calls.flatMap((call) => {
    const parsed = knowledgeSearchResultSchema.safeParse(parseJson(call.resultJson ?? "null", null));
    return parsed.success
      ? parsed.data.hits.filter((hit) => content.includes(`[${hit.chunkId}]`)).map((hit) => ({ toolCallId: call.id, hit }))
      : [];
  });
  if (!recalled.length) return 0;
  const chunks = await tx.knowledgeChunk.findMany({
    where: { id: { in: [...new Set(recalled.map((item) => item.hit.chunkId))] } },
    include: { document: true, knowledgeBase: { select: { ownerId: true } } }
  });
  const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  const saved = new Set<string>();
  for (const { toolCallId, hit } of recalled) {
    const chunk = byId.get(hit.chunkId);
    if (!chunk || saved.has(chunk.id)) continue;
    if (chunk.knowledgeBase.ownerId !== run.userId || !allowedBaseIds.has(chunk.knowledgeBaseId)) continue;
    if (chunk.knowledgeBaseId !== hit.knowledgeBaseId || chunk.documentId !== hit.documentId) continue;
    await tx.citation.create({ data: {
      messageId, toolCallId, chunkId: chunk.id, knowledgeBaseId: chunk.knowledgeBaseId,
      documentId: chunk.documentId, title: chunk.document.title, snippet: chunk.content.slice(0, 500),
      pageNumber: chunk.pageNumber, startOffset: chunk.startOffset, endOffset: chunk.endOffset, score: hit.score
    } });
    saved.add(chunk.id);
  }
  return saved.size;
}

export class PrismaRunStore implements RunStore {
  constructor(private readonly repository: PlatformRepository) {}

  async getStatus(runId: string): Promise<RunStatus> {
    const run = await this.repository.prisma.run.findUniqueOrThrow({ where: { id: runId }, select: { status: true } });
    return run.status as RunStatus;
  }

  async transition(runId: string, next: RunStatus) {
    await this.repository.prisma.$transaction(async (tx) => {
      const run = await tx.run.findUniqueOrThrow({ where: { id: runId } });
      if (run.status === next) return;
      assertRunTransition(run.status as RunStatus, next);
      const updated = await tx.run.updateMany({ where: { id: runId, status: run.status }, data: { status: next } });
      if (!updated.count) throw new Error("Run 已被其他执行者更新");
    });
  }

  async appendEvent(runId: string, type: RunEventType, payload: Record<string, unknown>): Promise<RunEvent> {
    return this.repository.prisma.$transaction((tx) => appendRunEvent(tx, runId, type, payload));
  }

  async listSteps(runId: string): Promise<RunStepRecord[]> {
    const rows = await this.repository.prisma.runStep.findMany({ where: { runId }, orderBy: { ordinal: "asc" } });
    return rows.map(toStep);
  }

  async beginStep(runId: string, ordinal: number, messages: ModelMessage[]): Promise<RunStepRecord> {
    return this.repository.prisma.$transaction(async (tx) => {
      const existing = await tx.runStep.findUnique({ where: { runId_ordinal: { runId, ordinal } } });
      if (existing) return toStep(existing);
      const row = await tx.runStep.create({ data: { runId, ordinal, inputJson: JSON.stringify(messages) } });
      await appendRunEvent(tx, runId, "model.started", { stepId: row.id, ordinal });
      await appendRunEvent(tx, runId, "run.step", { stepId: row.id, ordinal, status: "running" });
      return toStep(row);
    });
  }

  async saveModelTurn(stepId: string, turn: ModelTurn): Promise<RunStepRecord> {
    return this.repository.prisma.$transaction(async (tx) => {
      const current = await tx.runStep.findUniqueOrThrow({ where: { id: stepId } });
      const row = await tx.runStep.update({
        where: { id: stepId },
        data: { outputJson: JSON.stringify({ turn, toolMessages: [] }) }
      });
      await appendRunEvent(tx, current.runId, "model.completed", {
        stepId, ordinal: current.ordinal, toolCalls: turn.toolCalls.length
      });
      return toStep(row);
    });
  }

  async finishStep(stepId: string, turn: ModelTurn, toolMessages: ModelMessage[]): Promise<void> {
    await this.repository.prisma.$transaction(async (tx) => {
      const current = await tx.runStep.findUniqueOrThrow({ where: { id: stepId } });
      await tx.runStep.update({
        where: { id: stepId },
        data: { status: "succeeded", outputJson: JSON.stringify({ turn, toolMessages }) }
      });
      await appendRunEvent(tx, current.runId, "run.step", {
        stepId, ordinal: current.ordinal, status: "succeeded", toolCalls: turn.toolCalls.length
      });
    });
  }

  async complete(runId: string, result: RunResult) {
    await this.repository.prisma.$transaction(async (tx) => {
      const run = await tx.run.findUniqueOrThrow({ where: { id: runId }, include: { session: true, inputMessage: true, agentVersion: true } });
      if (run.status === "succeeded" || run.status === "cancelled") return;
      assertRunTransition(run.status as RunStatus, "succeeded");
      const content = result.blocks.filter((block) => block.type === "text").map((block) => block.content).join("\n\n");
      const output = await tx.message.create({
        data: {
          sessionId: run.sessionId, userId: run.userId, sender: "assistant", content,
          blocksJson: JSON.stringify(result.blocks), annotation: result.annotation, agentId: run.agentVersion.agentId
        }
      });
      if (result.annotation && run.mode === "general") {
        const existing = await tx.memoryItem.findFirst({ where: { userId: run.userId, agentId: run.agentVersion.agentId, mode: run.mode, label: result.annotation, deletedAt: null } });
        if (!existing) {
          await tx.memoryItem.create({ data: { userId: run.userId, agentId: run.agentVersion.agentId, mode: run.mode, sourceMessageId: run.inputMessageId, label: result.annotation, source: "对话标注" } });
        }
      }
      const citationCount = await createKnowledgeCitations(tx, runId, output.id, content);
      await tx.run.update({ where: { id: runId }, data: { status: "succeeded", outputMessageId: output.id, completedAt: new Date() } });
      await tx.session.update({ where: { id: run.sessionId }, data: { updatedAt: new Date() } });
      await appendRunEvent(tx, runId, "run.completed", { status: "succeeded", outputMessageId: output.id, citationCount });
    });
  }

  async cancel(runId: string, reason = "用户取消运行"): Promise<void> {
    await this.repository.prisma.$transaction(async (tx) => {
      const run = await tx.run.findUnique({ where: { id: runId } });
      if (!run || ["succeeded", "failed", "cancelled"].includes(run.status)) return;
      assertRunTransition(run.status as RunStatus, "cancelled");
      const now = new Date();
      const calls = await tx.toolCall.findMany({ where: { runId, status: { in: ["waiting_approval", "approved"] } } });
      await tx.approval.updateMany({ where: { runId, status: "pending" }, data: { status: "cancelled", resolvedAt: now } });
      await tx.toolCall.updateMany({
        where: { runId, status: { in: ["waiting_approval", "approved"] } },
        data: { status: "cancelled", error: reason, completedAt: now }
      });
      await tx.run.update({ where: { id: runId }, data: { status: "cancelled", error: reason, completedAt: now } });
      for (const call of calls) {
        await appendRunEvent(tx, runId, "tool.result", { toolCallId: call.id, name: call.name, status: "cancelled", error: reason });
      }
      await appendRunEvent(tx, runId, "run.cancelled", { status: "cancelled", reason });
    });
  }

  async fail(runId: string, error: string) {
    await this.repository.prisma.$transaction(async (tx) => {
      const run = await tx.run.findUnique({ where: { id: runId } });
      if (!run || ["succeeded", "failed", "cancelled"].includes(run.status)) return;
      assertRunTransition(run.status as RunStatus, "failed");
      await tx.run.update({ where: { id: runId }, data: { status: "failed", error, completedAt: new Date() } });
      await appendRunEvent(tx, runId, "run.failed", { status: "failed", error });
    });
  }
}
