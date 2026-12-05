import type { Prisma } from "@prisma/client";
import type { MemoryItem, MemoryKind } from "@warm/contracts";
import { toMemory } from "./mappers.js";

export class EmotionalMemoryRuleError extends Error {}

const crisisPattern = /(自杀|自残|伤害自己|结束生命|不想活了|活不下去|轻生|kill myself|self[- ]?harm|suicide)/i;

export function containsCrisisContent(value: string): boolean {
  return crisisPattern.test(value);
}

export interface EmotionalMemoryProposal {
  userId: string;
  agentId: string | null;
  kind: MemoryKind;
  content: string;
  emotion?: string | undefined;
  confidence?: number | undefined;
  actor: string;
  runId?: string | undefined;
  evidenceMessageIds: string[];
}

export async function assertSupersessionChain(
  tx: Prisma.TransactionClient, memoryId: string, versionId: string
): Promise<void> {
  const visited = new Set<string>();
  let currentId: string | null = versionId;
  while (currentId) {
    if (visited.has(currentId)) throw new EmotionalMemoryRuleError("记忆版本链存在循环，已拒绝操作");
    visited.add(currentId);
    const version: { memoryId: string; supersedesVersionId: string | null } | null = await tx.memoryVersion.findUnique({
      where: { id: currentId }, select: { memoryId: true, supersedesVersionId: true }
    });
    if (!version) throw new EmotionalMemoryRuleError("记忆版本链指向不存在的版本");
    if (version.memoryId !== memoryId) throw new EmotionalMemoryRuleError("记忆版本不能跨记忆或跨模式建立派生关系");
    currentId = version.supersedesVersionId;
  }
}

export async function validateEmotionalEvidence(
  tx: Prisma.TransactionClient, userId: string, evidenceMessageIds: string[], runId?: string, actor?: string
) {
  if (!evidenceMessageIds.length) throw new EmotionalMemoryRuleError("记忆提案至少需要一条真实消息证据");
  if (runId) {
    const run = await tx.run.findFirst({
      where: { id: runId, userId, mode: "emotional" }, select: { inputMessageId: true }
    });
    if (!run) throw new EmotionalMemoryRuleError("Run 不存在、跨用户或不属于情感模式");
    if (actor === "model" && (evidenceMessageIds.length !== 1 || evidenceMessageIds[0] !== run.inputMessageId)) {
      throw new EmotionalMemoryRuleError("模型记忆提案只能绑定当前 Run 的输入消息");
    }
  } else if (actor === "model") {
    throw new EmotionalMemoryRuleError("模型记忆提案必须绑定真实 Run");
  }
  const messages = await tx.message.findMany({
    where: {
      id: { in: evidenceMessageIds }, userId, sender: "user",
      session: { userId, mode: "emotional" }
    },
    select: { id: true, content: true }
  });
  if (messages.length !== evidenceMessageIds.length) {
    throw new EmotionalMemoryRuleError("证据必须是当前用户本人在情感会话中发送的真实消息");
  }
  if (messages.some((message: { content: string }) => containsCrisisContent(message.content))) {
    throw new EmotionalMemoryRuleError("包含危机内容的消息不能作为长期记忆证据");
  }
  return messages;
}

export async function proposeEmotionalMemory(
  tx: Prisma.TransactionClient, input: EmotionalMemoryProposal
): Promise<MemoryItem> {
  const evidenceMessageIds = [...new Set(input.evidenceMessageIds)];
  if (containsCrisisContent(input.content)) throw new EmotionalMemoryRuleError("危机内容不会写入长期记忆，请优先使用安全支持流程");
  const messages = await validateEmotionalEvidence(
    tx, input.userId, evidenceMessageIds, input.runId, input.actor
  );

  const row = await tx.memoryItem.create({
    data: {
      userId: input.userId, agentId: input.agentId, sourceMessageId: evidenceMessageIds[0]!,
      label: input.content.slice(0, 200), source: input.actor === "model" ? "AI 记忆提案" : "主人记忆提案",
      mode: "emotional", currentVersion: 1,
      versions: { create: {
        version: 1, kind: input.kind, content: input.content, emotion: input.emotion ?? null,
        confidence: input.confidence ?? null, actor: input.actor, status: "proposed", runId: input.runId ?? null,
        evidence: { create: messages.map((message: { id: string; content: string }) => ({
          messageId: message.id, userId: input.userId, mode: "emotional", excerpt: message.content.slice(0, 1000)
        })) }
      } }
    },
    include: { versions: { include: { evidence: true }, orderBy: { version: "asc" } } }
  });
  return toMemory(row);
}

export async function acceptedEmotionalMemoryVersions(
  tx: Prisma.TransactionClient, userId: string, agentId?: string, limit = 12
) {
  const rows = await tx.memoryItem.findMany({
    where: {
      userId, mode: "emotional", deletedAt: null,
      ...(agentId ? { OR: [{ agentId }, { agentId: null }] } : {})
    },
    include: { versions: { where: { status: "accepted" }, orderBy: { version: "desc" } } },
    orderBy: { createdAt: "desc" }
  });
  return rows.flatMap((memory: (typeof rows)[number]) => {
    const version = memory.versions.find((candidate: (typeof memory.versions)[number]) => candidate.version === memory.currentVersion);
    return version ? [{ memory, version }] : [];
  }).slice(0, limit);
}
