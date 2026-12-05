import { createHash } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";
import type {
  ExecutionSnapshot,
  FeedbackKind,
  LearnedAdjustment,
  Mode,
  PersonalityProfile,
  ProfileOverride,
  Preference
} from "@warm/contracts";
import { learnedAdjustmentSchema, modelCandidateEvaluationSchema, profileOverrideSchema, profileSchema } from "@warm/contracts";
import {
  buildLearnedSkillInstructions, composeSkillSystemPrompt,
  mergeEffectiveProfile, selectActiveSkills, WarmSupervisor
} from "@warm/agent-core";
import {
  parseJson, toAgent, toApproval, toEvaluationCase, toMemory, toModelCandidate, toModelConnection,
  toSession, toSkill, toSkillEvaluation, toSkillSnapshot, toSkillVersion, toTask, toVersion
} from "./mappers.js";
import { acceptedEmotionalMemoryVersions, assertSupersessionChain } from "./emotional-memory.js";
import { appendRunEvent } from "./run-store.js";

export class IdempotencyConflictError extends Error {}
export class VersionStateError extends Error {}
export class ApprovalStateError extends Error {}

const agentInclude = { versions: { where: { status: "published" }, orderBy: { version: "desc" as const }, take: 1 } };
const skillInclude = {
  versions: {
    orderBy: { version: "desc" as const },
    include: {
      evaluations: {
        orderBy: { createdAt: "desc" as const },
        include: { results: { include: { evaluationCase: true }, orderBy: { createdAt: "asc" as const } } }
      }
    }
  }
};

export class PlatformRepository {
  readonly prisma: PrismaClient;

  constructor(databaseUrl = process.env.DATABASE_URL ?? "file:./warm.db") {
    this.prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  }

  async close() { await this.prisma.$disconnect(); }
  async onModuleDestroy() { await this.close(); }

  async getExecutionRun(runId: string) {
    return this.prisma.run.findUnique({
      where: { id: runId },
      include: {
        inputMessage: true,
        agentVersion: { include: { modelConnection: true, agent: true } },
        session: { include: { agent: true, messages: { orderBy: { createdAt: "desc" }, take: 12 } } }
      }
    });
  }

  async listAgents() {
    const rows = await this.prisma.agent.findMany({ include: agentInclude, orderBy: { createdAt: "asc" } });
    return rows.map(toAgent);
  }

  async getAgent(agentId: string) {
    const row = await this.prisma.agent.findUnique({ where: { id: agentId }, include: agentInclude });
    return row ? toAgent(row) : null;
  }

  async getStudioAgents() {
    const rows = await this.prisma.agent.findMany({ include: { versions: { orderBy: { version: "desc" } } }, orderBy: { createdAt: "asc" } });
    return rows.map((row) => {
      const publishedVersion = row.versions.find((version) => version.status === "published");
      if (!publishedVersion) throw new Error(`Agent ${row.id} 没有已发布版本`);
      return { ...toAgent({ ...row, publishedVersion }), versions: row.versions.map(toVersion) };
    });
  }

  async listModelConnections() {
    const rows = await this.prisma.modelConnection.findMany({ orderBy: { createdAt: "asc" } });
    return rows.map(toModelConnection);
  }

  async getModelConnection(id: string) {
    const row = await this.prisma.modelConnection.findUnique({ where: { id } });
    return row ? toModelConnection(row) : null;
  }

  async patchModelConnection(id: string, input: {
    name?: string; baseUrl?: string; defaultModel?: string; temperature?: number;
    topP?: number; numCtx?: number; timeoutMs?: number; keepAlive?: string;
  }) {
    const result = await this.prisma.modelConnection.updateMany({ where: { id }, data: { ...input, status: "unknown", lastError: null } });
    return result.count ? this.getModelConnection(id) : null;
  }

  async recordConnectionHealth(id: string, input: { status: "connected" | "error"; latencyMs: number | null; error: string | null }) {
    await this.prisma.modelConnection.update({
      where: { id },
      data: { status: input.status, latencyMs: input.latencyMs, lastError: input.error, lastCheckedAt: new Date() }
    });
    return this.getModelConnection(id);
  }

  async getAgentVersion(id: string) {
    return this.prisma.agentVersion.findUnique({ where: { id }, include: { modelConnection: true } });
  }

  async createDraftVersion(agentId: string, sourceVersionId: string) {
    return this.prisma.$transaction(async (tx) => {
      const source = await tx.agentVersion.findFirst({ where: { id: sourceVersionId, agentId } });
      if (!source) return null;
      const latest = await tx.agentVersion.aggregate({ where: { agentId }, _max: { version: true } });
      const row = await tx.agentVersion.create({ data: {
        agentId, version: (latest._max.version ?? 0) + 1, status: "draft",
        systemPrompt: source.systemPrompt, modelProvider: source.modelProvider, modelName: source.modelName,
        modelConnectionId: source.modelConnectionId, defaultProfileJson: source.defaultProfileJson
      } });
      return toVersion(row);
    });
  }

  async patchDraftVersion(id: string, input: {
    systemPrompt?: string; modelConnectionId?: string; modelName?: string; defaultProfile?: PersonalityProfile;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.agentVersion.findUnique({ where: { id } });
      if (!current) return null;
      if (current.status !== "draft") throw new VersionStateError("只有草稿版本可以编辑；发布版和归档版不可直接改写");
      let modelProvider = current.modelProvider;
      let modelName = input.modelName ?? current.modelName;
      if (input.modelConnectionId) {
        const connection = await tx.modelConnection.findUnique({ where: { id: input.modelConnectionId } });
        if (!connection) throw new VersionStateError("模型连接不存在");
        modelProvider = connection.provider;
        if (!input.modelName) modelName = connection.defaultModel;
      }
      const row = await tx.agentVersion.update({ where: { id }, data: {
        ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt }),
        ...(input.modelConnectionId === undefined ? {} : { modelConnectionId: input.modelConnectionId }),
        modelProvider, modelName,
        ...(input.defaultProfile === undefined ? {} : { defaultProfileJson: JSON.stringify(input.defaultProfile) })
      } });
      return toVersion(row);
    });
  }

  async publishVersion(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.agentVersion.findUnique({ where: { id } });
      if (!current) return null;
      if (current.status !== "draft") throw new VersionStateError("只有草稿版本可以发布");
      if (current.modelProvider === "ollama" && !current.modelConnectionId) throw new VersionStateError("发布前必须配置 Ollama 连接");
      await tx.agentVersion.updateMany({ where: { agentId: current.agentId, status: "published" }, data: { status: "archived" } });
      const updated = await tx.agentVersion.updateMany({ where: { id, status: "draft" }, data: { status: "published" } });
      if (!updated.count) throw new VersionStateError("版本已被其他操作更新，请刷新后重试");
      return toVersion(await tx.agentVersion.findUniqueOrThrow({ where: { id } }));
    });
  }

  async archiveVersion(id: string) {
    const current = await this.prisma.agentVersion.findUnique({ where: { id } });
    if (!current) return null;
    if (current.status === "published") throw new VersionStateError("当前发布版不能直接归档，请先发布另一版本");
    await this.prisma.agentVersion.update({ where: { id }, data: { status: "archived" } });
    return toVersion(await this.prisma.agentVersion.findUniqueOrThrow({ where: { id } }));
  }

  async rollbackVersion(agentId: string, sourceVersionId: string) {
    return this.prisma.$transaction(async (tx) => {
      const source = await tx.agentVersion.findFirst({ where: { id: sourceVersionId, agentId } });
      if (!source) return null;
      const latest = await tx.agentVersion.aggregate({ where: { agentId }, _max: { version: true } });
      await tx.agentVersion.updateMany({ where: { agentId, status: "published" }, data: { status: "archived" } });
      const row = await tx.agentVersion.create({ data: {
        agentId, version: (latest._max.version ?? 0) + 1, status: "published",
        systemPrompt: source.systemPrompt, modelProvider: source.modelProvider, modelName: source.modelName,
        modelConnectionId: source.modelConnectionId, defaultProfileJson: source.defaultProfileJson
      } });
      return toVersion(row);
    });
  }

  async listSessions(userId: string) {
    const rows = await this.prisma.session.findMany({
      where: { userId }, include: {
        agent: { include: agentInclude }, runs: { orderBy: { createdAt: "desc" }, take: 1 }
      }, orderBy: { updatedAt: "desc" }
    });
    return rows.map(toSession);
  }

  async getSession(userId: string, id: string) {
    const row = await this.prisma.session.findFirst({
      where: { id, userId },
      include: {
        agent: { include: agentInclude },
        messages: { orderBy: { createdAt: "asc" }, include: { agent: true, citations: true, outputRuns: { select: { executionSnapshotJson: true }, take: 1 } } },
        runs: { orderBy: { createdAt: "desc" }, take: 1 }
      }
    });
    return row ? toSession(row) : null;
  }

  async createSession(userId: string, agentId: string, title?: string) {
    const agent = await this.getAgent(agentId);
    if (!agent) return null;
    const row = await this.prisma.session.create({
      data: {
        userId, agentId, agentVersionId: agent.publishedVersion.id, mode: agent.mode, title: title ?? agent.name,
        messages: { create: { userId, sender: "assistant", content: agent.greeting, blocksJson: JSON.stringify([{ type: "text", content: agent.greeting }]) } }
      },
      include: { agent: { include: agentInclude }, messages: true }
    });
    return toSession(row);
  }

  async getPreference(userId: string, agentId: string, agentVersionId?: string): Promise<Preference | null> {
    const [agent, version] = await Promise.all([
      this.getAgent(agentId),
      agentVersionId
        ? this.prisma.agentVersion.findFirst({ where: { id: agentVersionId, agentId } })
        : Promise.resolve(null)
    ]);
    if (!agent || (agentVersionId && !version)) return null;
    const [preference, learning] = await Promise.all([
      this.prisma.userAgentPreference.findUnique({ where: { userId_agentId: { userId, agentId } } }),
      this.prisma.userAgentLearning.findUnique({ where: { userId_agentId: { userId, agentId } } })
    ]);
    const override = profileOverrideSchema.parse(parseJson(preference?.overrideJson ?? "{}", {}));
    const learned = learnedAdjustmentSchema.parse(parseJson(learning?.adjustmentJson ?? "{}", {}));
    const defaultProfile = version
      ? profileSchema.parse(JSON.parse(version.defaultProfileJson))
      : agent.publishedVersion.defaultProfile;
    return {
      userId, agentId, override, learned,
      effectiveProfile: mergeEffectiveProfile(defaultProfile, learned, override)
    };
  }

  async patchPreference(userId: string, agentId: string, override: ProfileOverride) {
    await this.prisma.userAgentPreference.upsert({
      where: { userId_agentId: { userId, agentId } },
      update: { overrideJson: JSON.stringify(override) },
      create: { userId, agentId, overrideJson: JSON.stringify(override) }
    });
    return this.getPreference(userId, agentId);
  }

  async createMessageRun(input: {
    userId: string; sessionId: string; key: string; requestHash: string;
    content: string; effectiveProfile: PersonalityProfile; responseKey?: string | undefined;
  }) {
    const existing = await this.prisma.idempotencyRecord.findUnique({ where: { userId_key: { userId: input.userId, key: input.key } } });
    if (existing) {
      if (existing.requestHash !== input.requestHash) throw new IdempotencyConflictError("同一幂等键不能用于不同请求");
      const run = await this.prisma.run.findUnique({ where: { id: existing.runId } });
      return { runId: existing.runId, messageId: run!.inputMessageId, reused: true };
    }
    const session = await this.prisma.session.findFirst({
      where: { id: input.sessionId, userId: input.userId },
      include: {
        agentVersion: { include: { modelConnection: true } },
        agent: { include: { toolGrants: { where: { enabled: true } } } }
      }
    });
    if (!session) return null;
    const candidates = await this.prisma.agent.findMany({
      where: { workspaceId: session.agent.workspaceId, mode: session.mode },
      include: {
        versions: {
          where: { status: "published" }, orderBy: { version: "desc" }, take: 1,
          include: { modelConnection: true }
        },
        toolGrants: { where: { enabled: true } }
      }
    });
    const routableAgents = candidates
      .filter((agent) => agent.versions[0] || agent.id === session.agentId)
      .map((agent) => ({ id: agent.id, slug: agent.slug, name: agent.name, monogram: agent.monogram }));
    const fromAgent = {
      id: session.agent.id, slug: session.agent.slug,
      name: session.agent.name, monogram: session.agent.monogram
    };
    const route = new WarmSupervisor().route(input.content, fromAgent, routableAgents);
    const routedCandidate = route.handoff ? candidates.find((agent) => agent.id === route.toAgent.id) : null;
    if (route.handoff && !routedCandidate?.versions[0]) throw new Error("目标 Agent 没有可执行的已发布版本");
    const routedAgent = routedCandidate ?? session.agent;
    const routedVersion = routedCandidate?.versions[0] ?? session.agentVersion;
    const targetGrants = new Set(routedAgent.toolGrants.map((grant) => grant.toolName));
    const toolGrants = session.agent.toolGrants.map((grant) => grant.toolName).filter((name) => targetGrants.has(name));
    const effectiveProfile = route.handoff
      ? (await this.getPreference(input.userId, routedAgent.id, routedVersion.id))?.effectiveProfile
      : input.effectiveProfile;
    if (!effectiveProfile) throw new Error("无法固定执行 Agent 的人格快照");
    const connection = routedVersion.modelConnection;
    const skillRows = await this.prisma.skillVersion.findMany({
      where: { skill: { agentId: routedAgent.id }, status: { in: ["published", "canary"] } },
      include: { skill: true }, orderBy: [{ skillId: "asc" }, { version: "desc" }]
    });
    const skills = selectActiveSkills(input.userId, skillRows.map(toSkillSnapshot));
    const knowledgeBaseRows = await this.prisma.knowledgeBase.findMany({
      where: { ownerId: input.userId, grants: { some: { agentId: routedAgent.id } } },
      select: { id: true }, orderBy: { createdAt: "asc" }
    });
    const knowledgeBaseIds = knowledgeBaseRows.map((row) => row.id);
    const memoryRows = session.mode === "emotional"
      ? await acceptedEmotionalMemoryVersions(this.prisma, input.userId, routedAgent.id, 12)
      : [];
    const careProfile = session.mode === "elder"
      ? await this.prisma.careProfile.findFirst({
        where: { workspaceId: session.agent.workspaceId, elderUserId: input.userId, mode: "elder", status: "active" }
      })
      : null;
    if (session.mode === "elder" && !careProfile) throw new Error("请先建立有效的老人照护档案，再发起陪伴对话");
    const memories = memoryRows.map(({ version }) => ({
      id: version.id, version: version.version, content: version.content,
      contentHash: createHash("sha256").update(version.content).digest("hex")
    }));
    const executionSnapshot: ExecutionSnapshot = {
      agentVersionId: routedVersion.id,
      mode: session.mode as Mode,
      purpose: session.mode === "work" ? "work_goal" : "chat",
      systemPrompt: composeSkillSystemPrompt(routedVersion.systemPrompt, skills),
      skills,
      modelProvider: routedVersion.modelProvider,
      modelName: routedVersion.modelName,
      modelConnection: connection ? {
        baseUrl: connection.baseUrl, defaultModel: connection.defaultModel,
        temperature: connection.temperature, topP: connection.topP, numCtx: connection.numCtx,
        timeoutMs: connection.timeoutMs, keepAlive: connection.keepAlive
      } : null,
      toolGrants, knowledgeBaseIds, memories,
      ...(careProfile ? { careProfile: {
        id: careProfile.id, policyVersion: careProfile.policyVersion, policy: parseJson(careProfile.policyJson, {})
      } } : {}),
      ...(input.responseKey ? { responseKey: input.responseKey } : {}),
      maxModelTurns: 5, maxToolCalls: 8, executionTimeoutMs: 300000
    };
    try {
      return await this.prisma.$transaction(async (tx) => {
        const message = await tx.message.create({
          data: { sessionId: input.sessionId, userId: input.userId, sender: "user", content: input.content, blocksJson: JSON.stringify([{ type: "text", content: input.content }]) }
        });
        const run = await tx.run.create({
          data: {
            sessionId: input.sessionId, userId: input.userId, agentVersionId: routedVersion.id,
            mode: session.mode, purpose: session.mode === "work" ? "work_goal" : "chat",
            inputMessageId: message.id, effectiveProfileJson: JSON.stringify(effectiveProfile),
            executionSnapshotJson: JSON.stringify(executionSnapshot), routeSnapshotJson: JSON.stringify(route)
          }
        });
        await tx.idempotencyRecord.create({ data: { userId: input.userId, sessionId: input.sessionId, key: input.key, runId: run.id, requestHash: input.requestHash } });
        await tx.runEvent.create({ data: { runId: run.id, seq: 1, type: "run.status", payloadJson: JSON.stringify({ status: "queued" }) } });
        await tx.runEvent.create({ data: {
          runId: run.id, seq: 2, type: "supervisor.route",
          payloadJson: JSON.stringify({ ...route, agentVersionId: routedVersion.id, toolGrants, knowledgeBaseIds })
        } });
        await tx.runEvent.create({ data: {
          runId: run.id, seq: 3, type: "skill.activated", payloadJson: JSON.stringify({ skills })
        } });
        await tx.session.update({ where: { id: input.sessionId }, data: { updatedAt: new Date() } });
        return { runId: run.id, messageId: message.id, reused: false };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const record = await this.prisma.idempotencyRecord.findUnique({ where: { userId_key: { userId: input.userId, key: input.key } } });
        if (record?.requestHash === input.requestHash) {
          const run = await this.prisma.run.findUnique({ where: { id: record.runId } });
          return { runId: record.runId, messageId: run!.inputMessageId, reused: true };
        }
      }
      throw error;
    }
  }

  async getRunForUser(userId: string, runId: string) {
    return this.prisma.run.findFirst({
      where: { id: runId, userId },
      include: {
        inputMessage: true, outputMessage: { include: { citations: true } }, agentVersion: true,
        session: { include: { agent: true } }, events: { orderBy: { seq: "asc" } },
        toolCalls: { orderBy: { createdAt: "asc" } }, approvals: { orderBy: { createdAt: "desc" } }
      }
    });
  }

  async getStudioRun(runId: string) {
    return this.prisma.run.findUnique({
      where: { id: runId },
      include: {
        inputMessage: true, outputMessage: { include: { citations: true } }, agentVersion: { include: { agent: true } },
        session: { include: { agent: true, user: true } }, events: { orderBy: { seq: "asc" } },
        toolCalls: { orderBy: { createdAt: "asc" } }, approvals: { orderBy: { createdAt: "desc" } }
      }
    });
  }

  async listStudioRuns() {
    return this.prisma.run.findMany({
      include: { agentVersion: { include: { agent: true } }, session: { include: { agent: true, user: true } } }, orderBy: { createdAt: "desc" }, take: 100
    });
  }

  async listEvents(runId: string, after: number) {
    return this.prisma.runEvent.findMany({ where: { runId, seq: { gt: after } }, orderBy: { seq: "asc" } });
  }

  async listApprovals(userId: string, pendingOnly = false) {
    const rows = await this.prisma.approval.findMany({
      where: { run: { userId }, ...(pendingOnly ? { status: "pending" } : {}) },
      orderBy: { createdAt: "desc" }, take: 50
    });
    return rows.map(toApproval);
  }

  async hasPendingApproval(runId: string) {
    const count = await this.prisma.approval.count({ where: { runId, status: "pending" } });
    return count > 0;
  }

  async listRecoverableRuns() {
    return this.prisma.run.findMany({
      where: { status: { in: ["queued", "preparing", "streaming", "waiting_approval"] } },
      select: { id: true }
    });
  }

  async decideApproval(userId: string, approvalId: string, decision: "approved" | "rejected") {
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.approval.findFirst({
        where: { id: approvalId, run: { userId } }, include: { run: true, toolCall: true }
      });
      if (!current) return null;
      if (["succeeded", "failed", "cancelled"].includes(current.run.status)) {
        throw new ApprovalStateError("Run 已处于终态，不能处理审批");
      }
      if (current.status !== "pending") {
        if (current.status === decision) return toApproval(current);
        throw new ApprovalStateError("审批已被其他操作处理");
      }
      const now = new Date();
      const updated = await tx.approval.update({
        where: { id: current.id }, data: { status: decision, resolvedAt: now }
      });
      await tx.toolCall.update({
        where: { id: current.toolCallId },
        data: {
          status: decision,
          ...(decision === "rejected" ? { error: "用户拒绝了该操作", completedAt: now } : {})
        }
      });
      await appendRunEvent(tx, current.runId, "approval.resolved", {
        approvalId, toolCallId: current.toolCallId, name: current.toolName, status: decision
      });
      if (decision === "rejected") {
        await appendRunEvent(tx, current.runId, "tool.result", {
          toolCallId: current.toolCallId, name: current.toolName,
          status: "rejected", error: "用户拒绝了该操作"
        });
      }
      return toApproval(updated);
    });
  }

  async addFeedback(userId: string, messageId: string, kind: FeedbackKind) {
    const run = await this.prisma.run.findFirst({ where: { outputMessageId: messageId, userId }, include: { agentVersion: true } });
    if (!run) return null;
    const responderAgentId = run.agentVersion.agentId;
    const deltas: Record<FeedbackKind, LearnedAdjustment> = {
      like: {}, less_gentle: { gentle: -6 }, more_gentle: { gentle: 6 },
      more_direct: { gentle: -5, detail: -4 }, more_detail: { detail: 8 }, less_detail: { detail: -8 }
    };
    const delta = deltas[kind];
    await this.prisma.$transaction(async (tx) => {
      const [learning, previousFeedback] = await Promise.all([
        tx.userAgentLearning.findUnique({ where: { userId_agentId: { userId, agentId: responderAgentId } } }),
        tx.feedback.findUnique({ where: { userId_messageId: { userId, messageId } } })
      ]);
      const current = parseJson<LearnedAdjustment>(learning?.adjustmentJson ?? "{}", {});
      const previousDelta = parseJson<LearnedAdjustment>(previousFeedback?.adjustmentJson ?? "{}", {});
      const keys = new Set([...Object.keys(current), ...Object.keys(previousDelta), ...Object.keys(delta)]);
      const next = Object.fromEntries([...keys].map((key) => {
        const typedKey = key as keyof LearnedAdjustment;
        const value = (current[typedKey] ?? 0) - (previousDelta[typedKey] ?? 0) + (delta[typedKey] ?? 0);
        return [typedKey, Math.max(-30, Math.min(30, value))];
      })) as LearnedAdjustment;
      const feedback = await tx.feedback.upsert({
        where: { userId_messageId: { userId, messageId } },
        update: { kind, adjustmentJson: JSON.stringify(delta) },
        create: { userId, messageId, runId: run.id, kind, adjustmentJson: JSON.stringify(delta) }
      });
      await tx.userAgentLearning.upsert({
        where: { userId_agentId: { userId, agentId: responderAgentId } },
        update: { adjustmentJson: JSON.stringify(next) },
        create: { userId, agentId: responderAgentId, adjustmentJson: JSON.stringify(next) }
      });
      if (kind !== "like") {
        const labels: Record<Exclude<FeedbackKind, "like">, string> = {
          less_gentle: "偏好更直接的表达", more_gentle: "偏好更温柔的表达", more_direct: "偏好直接清晰的回应",
          more_detail: "偏好更完整的解释", less_detail: "偏好更简短的回应"
        };
        if (run.mode === "general") {
          await tx.memoryItem.create({ data: { userId, agentId: responderAgentId, mode: run.mode, sourceMessageId: messageId, label: labels[kind], source: "回复反馈" } });
        }

        const skill = await tx.skill.upsert({
          where: { agentId_slug: { agentId: responderAgentId, slug: "learned-response-style" } },
          update: {},
          create: {
            agentId: responderAgentId, slug: "learned-response-style", name: "反馈学习 · 回应风格",
            description: "由反馈聚合成通用表达偏好；草稿必须经真实评估和灰度发布后才能生效。"
          }
        });
        const existingCandidate = await tx.skillVersion.findUnique({ where: { sourceFeedbackId: feedback.id } });
        if (existingCandidate?.status === "draft") {
          await tx.skillVersion.update({
            where: { id: existingCandidate.id }, data: { instructions: buildLearnedSkillInstructions(next) }
          });
        } else if (!existingCandidate) {
          await tx.skillVersion.updateMany({
            where: { skillId: skill.id, status: "draft", source: "feedback" }, data: { status: "archived" }
          });
          const latest = await tx.skillVersion.aggregate({ where: { skillId: skill.id }, _max: { version: true } });
          await tx.skillVersion.create({ data: {
            skillId: skill.id, version: (latest._max.version ?? 0) + 1, status: "draft",
            instructions: buildLearnedSkillInstructions(next), source: "feedback", sourceFeedbackId: feedback.id
          } });
        }
      }
    });
    return this.getPreference(userId, responderAgentId);
  }

  async getStudioSkills(agentId: string) {
    const agent = await this.prisma.agent.findUnique({ where: { id: agentId }, select: { id: true } });
    if (!agent) return null;
    const [skills, cases] = await Promise.all([
      this.prisma.skill.findMany({ where: { agentId }, include: skillInclude, orderBy: { createdAt: "asc" } }),
      this.prisma.evaluationCase.findMany({ where: { agentId }, orderBy: { createdAt: "asc" } })
    ]);
    return { skills: skills.map(toSkill), evaluationCases: cases.map(toEvaluationCase) };
  }

  async createSkill(agentId: string, input: { slug: string; name: string; description: string; instructions: string }) {
    const agent = await this.prisma.agent.findUnique({ where: { id: agentId }, select: { id: true } });
    if (!agent) return null;
    try {
      const row = await this.prisma.skill.create({
        data: {
          agentId, slug: input.slug, name: input.name, description: input.description,
          versions: { create: { version: 1, status: "draft", instructions: input.instructions, source: "manual" } }
        },
        include: skillInclude
      });
      return toSkill(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new VersionStateError("同一 Agent 下的 Skill slug 必须唯一");
      }
      throw error;
    }
  }

  async patchSkillVersion(id: string, input: { instructions: string }) {
    const current = await this.prisma.skillVersion.findUnique({ where: { id } });
    if (!current) return null;
    if (current.status !== "draft") {
      throw new VersionStateError("只有 Skill 草稿可以修改指令；历史版本不可编辑");
    }
    const row = await this.prisma.skillVersion.update({
      where: { id }, data: { instructions: input.instructions }
    });
    return toSkillVersion(row);
  }

  async getSkillEvaluationTarget(id: string) {
    return this.prisma.skillVersion.findUnique({
      where: { id },
      include: {
        skill: {
          include: {
            agent: {
              include: {
                versions: {
                  where: { status: "published" }, orderBy: { version: "desc" }, take: 1,
                  include: { modelConnection: true }
                },
                evaluationCases: { where: { enabled: true }, orderBy: { createdAt: "asc" } }
              }
            }
          }
        }
      }
    });
  }

  async saveSkillEvaluation(input: {
    skillVersionId: string; agentVersionId: string; instructionsHash: string; contextHash: string;
    evaluationSetHash?: string;
    modelProvider: string; modelName: string;
    results: Array<{ caseId: string; output: string; passed: boolean; failures: string[]; latencyMs: number }>;
  }) {
    const passedCases = input.results.filter((result) => result.passed).length;
    const totalCases = input.results.length;
    const row = await this.prisma.skillEvaluation.create({
      data: {
        skillVersionId: input.skillVersionId, agentVersionId: input.agentVersionId,
        instructionsHash: input.instructionsHash, contextHash: input.contextHash,
        evaluationSetHash: input.evaluationSetHash ?? "",
        status: totalCases > 0 && passedCases === totalCases ? "passed" : "failed",
        score: totalCases ? Math.round(passedCases / totalCases * 10000) / 100 : 0,
        totalCases, passedCases, modelProvider: input.modelProvider, modelName: input.modelName,
        results: { create: input.results.map((result) => ({
          caseId: result.caseId, output: result.output, passed: result.passed,
          failuresJson: JSON.stringify(result.failures), latencyMs: result.latencyMs
        })) }
      },
      include: { results: { include: { evaluationCase: true }, orderBy: { createdAt: "asc" } } }
    });
    return toSkillEvaluation(row);
  }

  /** 列出某 skillVersion 的所有历史评估（按时间倒序），用于回归报告 */
  async listSkillEvaluations(skillVersionId: string) {
    const rows = await this.prisma.skillEvaluation.findMany({
      where: { skillVersionId },
      include: { results: { include: { evaluationCase: true }, orderBy: { createdAt: "asc" } } },
      orderBy: { createdAt: "desc" }
    });
    return rows.map(toSkillEvaluation);
  }

  async archiveSkillVersion(id: string) {
    const current = await this.prisma.skillVersion.findUnique({ where: { id } });
    if (!current) return null;
    if (current.status !== "draft") {
      throw new VersionStateError("只有草稿可直接归档；canary 回滚与 published 替代必须经过 PDCA 人工 Act");
    }
    const row = await this.prisma.skillVersion.update({ where: { id }, data: { status: "archived" } });
    return toSkillVersion(row);
  }

  async publishModelCandidate(userId: string, candidateId: string, expectedEvaluationKey: string) {
    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.modelCandidate.findFirst({
        where: { id: candidateId, job: { datasetVersion: { dataset: { ownerId: userId } } } },
        include: { job: true }
      });
      if (!candidate) return null;
      if (candidate.status !== "ready" || candidate.evaluationStatus !== "passed") {
        throw new VersionStateError("只有就绪且评估通过的模型候选可以人工发布");
      }
      if (candidate.reviewStatus !== "approved") {
        throw new VersionStateError("模型候选尚未通过人工审核，禁止发布");
      }
      if (!candidate.evaluationJson || candidate.evaluationKey !== expectedEvaluationKey) {
        throw new VersionStateError("评估上下文已变化，请重新评估当前候选");
      }
      const evaluation = modelCandidateEvaluationSchema.parse(JSON.parse(candidate.evaluationJson));
      if (evaluation.key !== expectedEvaluationKey || evaluation.status !== "passed") {
        throw new VersionStateError("模型候选评估记录无效");
      }
      const baseVersion = await tx.agentVersion.findFirst({
        where: { id: evaluation.baseVersionId, agentId: candidate.agentId, status: "published" },
        include: { modelConnection: true }
      });
      if (!baseVersion) throw new VersionStateError("基线 AgentVersion 已变化，请基于当前发布版重新评估");
      if (!baseVersion.modelConnectionId || baseVersion.modelProvider !== "ollama") {
        throw new VersionStateError("模型候选发布需要已发布基线版本的 Ollama 连接");
      }
      const latest = await tx.agentVersion.aggregate({ where: { agentId: candidate.agentId }, _max: { version: true } });
      await tx.agentVersion.updateMany({
        where: { agentId: candidate.agentId, status: "published" }, data: { status: "archived" }
      });
      const version = await tx.agentVersion.create({ data: {
        agentId: candidate.agentId, version: (latest._max.version ?? 0) + 1, status: "published",
        systemPrompt: baseVersion.systemPrompt, modelProvider: "ollama", modelName: candidate.candidateTag,
        modelConnectionId: baseVersion.modelConnectionId, defaultProfileJson: baseVersion.defaultProfileJson
      } });
      const updated = await tx.modelCandidate.updateMany({
        where: { id: candidate.id, status: "ready", evaluationStatus: "passed", evaluationKey: expectedEvaluationKey },
        data: { status: "published", publishedVersionId: version.id }
      });
      if (!updated.count) throw new VersionStateError("候选已被其他操作更新，请刷新后重试");
      const saved = await tx.modelCandidate.findUniqueOrThrow({ where: { id: candidate.id } });
      return { version: toVersion(version), candidate: toModelCandidate(saved) };
    });
  }

  async listMemories(userId: string) {
    const rows = await this.prisma.memoryItem.findMany({
      where: { userId, deletedAt: null },
      include: { versions: { include: { evidence: true }, orderBy: { version: "asc" } } },
      orderBy: { createdAt: "desc" }
    });
    return rows.map(toMemory);
  }

  async deleteMemory(userId: string, id: string, expectedVersion?: number) {
    return this.prisma.$transaction(async (tx) => {
      const memory = await tx.memoryItem.findFirst({
        where: { id, userId, deletedAt: null, ...(expectedVersion === undefined ? {} : { currentVersion: expectedVersion }) },
        include: { versions: { orderBy: { version: "desc" } } }
      });
      if (!memory) return false;
      const current = memory.versions.find((version) => version.version === memory.currentVersion);
      if (current) await assertSupersessionChain(tx, memory.id, current.id);
      await tx.memoryVersion.create({ data: {
        memoryId: memory.id, version: memory.currentVersion + 1, kind: current?.kind ?? "preference",
        content: "", actor: userId, status: "deleted", supersedesVersionId: current?.id ?? null
      } });
      await tx.memoryItem.update({ where: { id: memory.id }, data: {
        currentVersion: memory.currentVersion + 1, deletedAt: new Date(), label: "", source: "已删除"
      } });
      await tx.memoryVersion.updateMany({ where: { memoryId: memory.id }, data: { content: "", emotion: null, confidence: null } });
      await tx.memoryEvidence.deleteMany({ where: { memoryVersion: { memoryId: memory.id } } });
      return true;
    });
  }

  async listTasks(userId: string) {
    const rows = await this.prisma.task.findMany({ where: { userId }, orderBy: [{ done: "asc" }, { createdAt: "desc" }] });
    return rows.map(toTask);
  }

  async patchTask(userId: string, id: string, done: boolean) {
    const result = await this.prisma.task.updateMany({ where: { id, userId }, data: { done } });
    if (!result.count) return null;
    return toTask(await this.prisma.task.findUniqueOrThrow({ where: { id } }));
  }
}
