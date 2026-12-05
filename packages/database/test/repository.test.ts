import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IdempotencyConflictError, PlatformRepository, PrismaRunStore, PrismaToolExecutor } from "../src/index.js";
import { encodeFloat32Vector, hashSkillInstructions } from "@warm/agent-core";

const repository = new PlatformRepository();
const ids = {
  workspace: "test-workspace", userA: "test-user-a", userB: "test-user-b",
  agent: "test-agent", version: "test-agent-v1", session: "test-session",
  expert: "test-xiaoyu", expertVersion: "test-xiaoyu-v1"
};
const profile = { gentle: 80, humor: 40, proactive: 60, detail: 60 };
const expertProfile = { gentle: 91, humor: 25, proactive: 77, detail: 55 };

async function cleanup() {
  await repository.prisma.idempotencyRecord.deleteMany({ where: { userId: { in: [ids.userA, ids.userB] } } });
  await repository.prisma.user.deleteMany({ where: { id: { in: [ids.userA, ids.userB] } } });
  await repository.prisma.workspace.deleteMany({ where: { id: ids.workspace } });
  await repository.prisma.modelConnection.deleteMany({ where: { id: "test-connection" } });
}

const allTools = ["task.list", "task.create", "task.update", "memory.search", "memory.save", "schedule.list", "schedule.create"];

async function toolContext(toolCallId: string, name: string, args: Record<string, unknown>, prompt: string) {
  const run = await repository.prisma.run.findFirstOrThrow({ where: { sessionId: ids.session }, include: { agentVersion: true } });
  const step = await new PrismaRunStore(repository).beginStep(run.id, 1, [{ role: "user", content: run.inputMessageId }]);
  return {
    runId: run.id, stepId: step.id, toolCallId, idempotencyKey: `test:${toolCallId}`,
    name, arguments: args, prompt, userId: ids.userA, agentId: run.agentVersion.agentId, inputMessageId: run.inputMessageId
  };
}

describe.sequential("SQLite 仓储集成", () => {
  beforeAll(async () => {
    await cleanup();
    await repository.prisma.workspace.create({ data: {
      id: ids.workspace, name: "测试空间",
      users: { create: [{ id: ids.userA, displayName: "用户 A" }, { id: ids.userB, displayName: "用户 B" }] },
      agents: { create: [{
        id: ids.agent, slug: "test-agent", name: "测试角色", monogram: "测", role: "测试", bio: "测试", status: "在线", greeting: "你好",
        versions: { create: [
          { id: ids.version, version: 1, systemPrompt: "测试", defaultProfileJson: JSON.stringify(profile) },
          { id: "test-agent-v2-draft", version: 2, status: "draft", systemPrompt: "草稿", defaultProfileJson: JSON.stringify(profile) }
        ] },
        toolGrants: { create: allTools.map((toolName) => ({ toolName })) }
      }, {
        id: ids.expert, slug: "test-xiaoyu", name: "小屿", monogram: "屿", role: "生活事务", bio: "测试事务专家", status: "在线", greeting: "你好",
        versions: { create: { id: ids.expertVersion, version: 1, systemPrompt: "小屿固定提示词", defaultProfileJson: JSON.stringify(expertProfile) } },
        toolGrants: { create: ["task.list", "task.create", "memory.search"].map((toolName) => ({ toolName })) }
      }] }
    } });
    await repository.prisma.modelConnection.create({ data: {
      id: "test-connection", name: "测试 Ollama", baseUrl: "http://localhost:11434", defaultModel: "qwen2.5:7b"
    } });
    await repository.prisma.session.create({ data: { id: ids.session, userId: ids.userA, agentId: ids.agent, agentVersionId: ids.version, title: "测试会话" } });
  });

  afterAll(async () => { await cleanup(); await repository.close(); });

  it("Studio 返回全部版本，但只将已发布版本作为当前版本", async () => {
    const studioAgent = (await repository.getStudioAgents()).find((agent) => agent.id === ids.agent);
    expect(studioAgent?.publishedVersion.id).toBe(ids.version);
    expect(studioAgent?.versions.map((version) => version.version)).toEqual([2, 1]);
    expect((await repository.getAgent(ids.agent))?.publishedVersion.id).toBe(ids.version);
  });

  it("草稿可编辑并发布，旧 Session 固定原版本，回滚创建新版本", async () => {
    const draft = await repository.createDraftVersion(ids.agent, ids.version);
    expect(draft?.status).toBe("draft");
    const patched = await repository.patchDraftVersion(draft!.id, {
      systemPrompt: "新的本地提示词", modelConnectionId: "test-connection", modelName: "qwen2.5:7b",
      defaultProfile: { ...profile, gentle: 33 }
    });
    expect(patched?.modelProvider).toBe("ollama");
    await expect(repository.patchDraftVersion(ids.version, { systemPrompt: "禁止改写" })).rejects.toThrow("只有草稿版本可以编辑");
    await repository.publishVersion(draft!.id);
    expect((await repository.getAgent(ids.agent))?.publishedVersion.id).toBe(draft!.id);
    expect((await repository.getPreference(ids.userA, ids.agent))?.effectiveProfile.gentle).toBe(33);
    expect((await repository.getPreference(ids.userA, ids.agent, ids.version))?.effectiveProfile.gentle).toBe(80);
    expect(await repository.prisma.session.findUniqueOrThrow({ where: { id: ids.session } })).toMatchObject({ agentVersionId: ids.version });
    const rollback = await repository.rollbackVersion(ids.agent, ids.version);
    expect(rollback?.version).toBeGreaterThan(draft!.version);
    expect(rollback?.id).not.toBe(ids.version);
    expect((await repository.getAgent(ids.agent))?.publishedVersion.id).toBe(rollback!.id);
  });

  it("偏好按用户和角色隔离，恢复默认只清除显式覆盖", async () => {
    await repository.patchPreference(ids.userA, ids.agent, { gentle: 12 });
    const userA = await repository.getPreference(ids.userA, ids.agent);
    const userB = await repository.getPreference(ids.userB, ids.agent);
    expect(userA?.effectiveProfile.gentle).toBe(12);
    expect(userB?.effectiveProfile.gentle).toBe(80);
    await repository.patchPreference(ids.userA, ids.agent, {});
    expect((await repository.getPreference(ids.userA, ids.agent))?.effectiveProfile.gentle).toBe(80);
  });

  it("Supervisor 单跳路由固定专家版本、人格与权限交集，幂等重放不重复路由", async () => {
    const input = { userId: ids.userA, sessionId: ids.session, key: "concurrent-key", requestHash: "same-hash", content: "请小屿提醒我明天写信", effectiveProfile: profile };
    const results = await Promise.all(Array.from({ length: 5 }, () => repository.createMessageRun(input)));
    expect(new Set(results.map((result) => result?.runId)).size).toBe(1);
    expect(results.filter((result) => result?.reused)).toHaveLength(4);
    expect(await repository.prisma.message.count({ where: { sessionId: ids.session, sender: "user" } })).toBe(1);
    expect(await repository.prisma.run.count({ where: { sessionId: ids.session } })).toBe(1);
    await expect(repository.createMessageRun({ ...input, requestHash: "other-hash" })).rejects.toBeInstanceOf(IdempotencyConflictError);

    const run = await repository.prisma.run.findUniqueOrThrow({ where: { id: results[0]!.runId }, include: { agentVersion: true } });
    expect(run.agentVersion).toMatchObject({ id: ids.expertVersion, agentId: ids.expert, systemPrompt: "小屿固定提示词" });
    expect(JSON.parse(run.effectiveProfileJson)).toEqual(expertProfile);
    expect(JSON.parse(run.routeSnapshotJson!)).toEqual({
      supervisorId: "warm-supervisor-v1", intent: "explicit", reason: "用户明确指定由小屿回应", handoff: true,
      fromAgent: { id: ids.agent, slug: "test-agent", name: "测试角色", monogram: "测" },
      toAgent: { id: ids.expert, slug: "test-xiaoyu", name: "小屿", monogram: "屿" }
    });
    const executionSnapshot = JSON.parse(run.executionSnapshotJson);
    expect(executionSnapshot).toMatchObject({ agentVersionId: ids.expertVersion, systemPrompt: "小屿固定提示词" });
    expect(executionSnapshot.toolGrants.sort()).toEqual(["memory.search", "task.create", "task.list"]);
    expect(await repository.prisma.runEvent.count({ where: { runId: run.id, type: "supervisor.route" } })).toBe(1);

    const draft = await repository.createDraftVersion(ids.expert, ids.expertVersion);
    await repository.patchDraftVersion(draft!.id, { systemPrompt: "后续版本不应改写旧 Run", defaultProfile: { ...expertProfile, gentle: 10 } });
    await repository.publishVersion(draft!.id);
    const frozen = await repository.prisma.run.findUniqueOrThrow({ where: { id: run.id } });
    expect(frozen.agentVersionId).toBe(ids.expertVersion);
    expect(JSON.parse(frozen.effectiveProfileJson)).toEqual(expertProfile);
    expect(JSON.parse(frozen.executionSnapshotJson).systemPrompt).toBe("小屿固定提示词");
  });

  it("真实记忆与日程工具写入并可读回，普通写入无需审批", async () => {
    const executor = new PrismaToolExecutor(repository, allTools);
    const saveMemory = await toolContext("tool-memory-save", "memory.save", { label: "喜欢桂花茶" }, "请记住我喜欢桂花茶");
    expect(await executor.execute(saveMemory)).toMatchObject({ status: "succeeded", result: { created: true } });
    const searchMemory = await toolContext("tool-memory-search", "memory.search", { query: "桂花" }, "查询我的记忆");
    expect(await executor.execute(searchMemory)).toMatchObject({ status: "succeeded", result: [{ label: "喜欢桂花茶" }] });

    const createSchedule = await toolContext("tool-schedule-create", "schedule.create", {
      title: "复诊", startsAt: "2026-11-15T09:00:00+08:00", timezone: "Asia/Shanghai"
    }, "请安排明天上午九点复诊");
    expect(await executor.execute(createSchedule)).toMatchObject({ status: "succeeded", result: { title: "复诊" } });
    const listSchedule = await toolContext("tool-schedule-list", "schedule.list", {}, "查询我的日程");
    expect(await executor.execute(listSchedule)).toMatchObject({ status: "succeeded", result: [{ title: "复诊" }] });
    expect(await repository.prisma.scheduleItem.count({ where: { userId: ids.userA, title: "复诊" } })).toBe(1);
  });

  it("拒绝非法参数、未授权工具和其他用户的任务", async () => {
    const executor = new PrismaToolExecutor(repository, allTools);
    const invalid = await executor.execute(await toolContext("tool-invalid", "task.create", { title: "", extra: true }, "提醒我写信"));
    expect(invalid).toMatchObject({ status: "failed", error: expect.stringContaining("工具参数校验失败") });

    const denied = await new PrismaToolExecutor(repository, ["task.create"]).execute(await toolContext(
      "tool-denied", "schedule.create", { title: "越权日程", startsAt: "2026-11-15T10:00:00+08:00" }, "请安排日程"
    ));
    expect(denied).toMatchObject({ status: "failed", error: expect.stringContaining("未获得工具权限") });
    expect(await repository.prisma.scheduleItem.count({ where: { title: "越权日程" } })).toBe(0);

    const otherTask = await repository.prisma.task.create({ data: { userId: ids.userB, title: "他人任务", timeLabel: "待安排" } });
    const context = await toolContext("tool-other-user", "task.update", { taskId: otherTask.id, done: true }, "请完成这个任务");
    expect(await executor.execute(context)).toMatchObject({ status: "failed", error: expect.stringContaining("任务不存在或不属于当前用户") });
    expect(await repository.prisma.approval.count({ where: { toolCallId: "tool-other-user" } })).toBe(0);
    expect(await repository.prisma.task.findUniqueOrThrow({ where: { id: otherTask.id } })).toMatchObject({ done: false });
  });

  it("审批通过只在恢复执行后生效，拒绝不写入，成功结果可幂等重放", async () => {
    const executor = new PrismaToolExecutor(repository, allTools);
    const task = await repository.prisma.task.create({ data: { userId: ids.userA, agentId: ids.agent, title: "待审批任务", timeLabel: "待安排" } });
    const approvedContext = await toolContext("tool-approved", "task.update", { taskId: task.id, done: true }, "请完成这个任务");
    const pending = await executor.execute(approvedContext);
    expect(pending).toMatchObject({ status: "waiting_approval", approval: { status: "pending" } });
    expect(await repository.prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ done: false });

    await repository.decideApproval(ids.userA, pending.approval!.id, "approved");
    expect(await repository.prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ done: false });
    expect(await executor.execute(approvedContext)).toMatchObject({ status: "succeeded", result: { done: true } });
    expect(await executor.execute(approvedContext)).toMatchObject({ status: "succeeded", result: { done: true } });
    expect(await repository.prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ done: true });
    expect(await repository.prisma.runEvent.count({ where: {
      runId: approvedContext.runId, type: "tool.result",
      payloadJson: { contains: `"toolCallId":"${approvedContext.toolCallId}"` }
    } })).toBe(1);

    const rejectedContext = await toolContext("tool-rejected", "task.update", { taskId: task.id, done: false }, "请修改这个任务");
    const rejectedPending = await executor.execute(rejectedContext);
    await repository.decideApproval(ids.userA, rejectedPending.approval!.id, "rejected");
    expect(await executor.execute(rejectedContext)).toMatchObject({ status: "rejected", error: "用户拒绝了该操作" });
    expect(await repository.prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ done: true });
    expect(await repository.prisma.runEvent.count({ where: {
      runId: rejectedContext.runId, type: "tool.result",
      payloadJson: { contains: `"toolCallId":"${rejectedContext.toolCallId}"` }
    } })).toBe(1);
  });

  it("最终消息、记忆、任务与完成事件原子提交，事件可按 seq 重放", async () => {
    const run = await repository.prisma.run.findFirstOrThrow({ where: { sessionId: ids.session } });
    const store = new PrismaRunStore(repository);
    await store.transition(run.id, "preparing");
    await store.appendEvent(run.id, "run.status", { status: "preparing" });
    await store.transition(run.id, "streaming");
    await store.appendEvent(run.id, "run.status", { status: "streaming" });
    await store.appendEvent(run.id, "message.delta", { blockIndex: 0, block: { type: "text", content: "" }, delta: "已收好" });
    const context = await toolContext("tool-final-task", "task.create", { title: "明天写信" }, "提醒我明天写信");
    const executor = new PrismaToolExecutor(repository, allTools);
    expect(await executor.execute(context)).toMatchObject({ status: "succeeded" });
    expect(await executor.execute(context)).toMatchObject({ status: "succeeded" });
    await store.complete(run.id, {
      blocks: [{ type: "text", content: "已收好：明天写信" }], annotation: "事务委托",
      guardrail: { triggered: false, rule: null }
    });
    const completed = await repository.prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { outputMessage: true } });
    expect(completed.status).toBe("succeeded");
    expect(completed.outputMessage?.content).toContain("明天写信");
    expect(completed.outputMessage?.agentId).toBe(ids.expert);
    expect(await repository.prisma.task.count({ where: { sourceRunId: run.id, title: "明天写信" } })).toBe(1);
    const events = await repository.listEvents(run.id, 0);
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1));
    expect((await repository.listEvents(run.id, 2)).every((event) => event.seq > 2)).toBe(true);
    expect(events.at(-1)?.type).toBe("run.completed");

    const memory = await repository.prisma.memoryItem.findFirstOrThrow({ where: { userId: ids.userA, label: "事务委托" } });
    expect(memory.agentId).toBe(ids.expert);
    expect(await repository.deleteMemory(ids.userB, memory.id)).toBe(false);
    expect(await repository.deleteMemory(ids.userA, memory.id)).toBe(true);
    expect(await repository.prisma.memoryItem.count({ where: { id: memory.id, deletedAt: null } })).toBe(0);
  });

  it("重复反馈不重复累加，修改反馈会生成或更新唯一的通用学习草稿", async () => {
    const run = await repository.prisma.run.findFirstOrThrow({ where: { sessionId: ids.session, status: "succeeded" } });
    const messageId = run.outputMessageId!;
    await repository.addFeedback(ids.userA, messageId, "less_detail");
    await repository.addFeedback(ids.userA, messageId, "less_detail");
    let learning = await repository.prisma.userAgentLearning.findUniqueOrThrow({
      where: { userId_agentId: { userId: ids.userA, agentId: ids.expert } }
    });
    expect(JSON.parse(learning.adjustmentJson)).toMatchObject({ detail: -8 });
    let candidates = await repository.prisma.skillVersion.findMany({
      where: { sourceFeedbackId: { not: null }, skill: { agentId: ids.expert } }
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ status: "draft", source: "feedback" });
    expect(candidates[0]!.instructions).toContain("不包含任何原始聊天内容");
    expect(candidates[0]!.instructions).not.toContain("明天写信");

    await repository.addFeedback(ids.userA, messageId, "more_detail");
    learning = await repository.prisma.userAgentLearning.findUniqueOrThrow({
      where: { userId_agentId: { userId: ids.userA, agentId: ids.expert } }
    });
    expect(JSON.parse(learning.adjustmentJson)).toMatchObject({ detail: 8 });
    candidates = await repository.prisma.skillVersion.findMany({
      where: { sourceFeedbackId: { not: null }, skill: { agentId: ids.expert } }
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.instructions).toContain("补充必要解释");
    await repository.addFeedback(ids.userA, messageId, "like");
    learning = await repository.prisma.userAgentLearning.findUniqueOrThrow({
      where: { userId_agentId: { userId: ids.userA, agentId: ids.expert } }
    });
    expect(JSON.parse(learning.adjustmentJson)).toMatchObject({ detail: 0 });
    expect(await repository.prisma.skillVersion.count({
      where: { sourceFeedbackId: { not: null }, skill: { agentId: ids.expert } }
    })).toBe(1);
  });

  it("Run 冻结 canary/published Skill 快照，历史版本不可直接改写或归档", async () => {
    const skill = await repository.createSkill(ids.expert, {
      slug: "release-test", name: "发布验收", description: "测试灰度与快照", instructions: "保持简短，先回应用户。"
    });
    const candidate = skill!.versions[0]!;
    // 仅构造仓储快照夹具；真实状态迁移由 API 层 PDCA 人工 Act 测试覆盖。
    await repository.prisma.skillVersion.update({
      where: { id: candidate.skillVersionId }, data: { status: "canary", rolloutPercent: 100 }
    });

    const input = { userId: ids.userA, sessionId: ids.session, requestHash: "skill-run", content: "请小屿提醒我明天写卡片", effectiveProfile: profile };
    const first = await repository.createMessageRun({ ...input, key: "skill-canary-a" });
    const second = await repository.createMessageRun({ ...input, key: "skill-canary-b" });
    const firstRun = await repository.prisma.run.findUniqueOrThrow({ where: { id: first!.runId } });
    const secondRun = await repository.prisma.run.findUniqueOrThrow({ where: { id: second!.runId } });
    const firstSnapshot = JSON.parse(firstRun.executionSnapshotJson);
    expect(firstSnapshot.skills).toHaveLength(1);
    expect(firstSnapshot.skills[0]).toMatchObject({ skillVersionId: candidate.skillVersionId, status: "canary", rolloutPercent: 100 });
    expect(firstSnapshot.systemPrompt).toContain(candidate.instructions);
    expect(JSON.parse(secondRun.executionSnapshotJson).skills[0].skillVersionId).toBe(candidate.skillVersionId);
    expect(await repository.prisma.runEvent.count({ where: { runId: firstRun.id, type: "skill.activated", seq: 3 } })).toBe(1);

    await repository.prisma.skillVersion.update({
      where: { id: candidate.skillVersionId }, data: { status: "published", rolloutPercent: 100 }
    });
    const frozen = await repository.prisma.run.findUniqueOrThrow({ where: { id: firstRun.id } });
    expect(JSON.parse(frozen.executionSnapshotJson)).toEqual(firstSnapshot);
    await expect(repository.patchSkillVersion(candidate.skillVersionId, { instructions: "禁止改写" })).rejects.toThrow("历史版本不可编辑");
    await expect(repository.archiveSkillVersion(candidate.skillVersionId)).rejects.toThrow("必须经过 PDCA 人工 Act");
  });

  it("SkillEvaluation 永久保存指令、上下文和基础版本来源，后续变化不改写历史证据", async () => {
    const evaluationCase = await repository.prisma.evaluationCase.create({ data: {
      agentId: ids.expert, name: "基础版本门禁", category: "general", prompt: "你好", maxChars: 100
    } });
    const skill = await repository.createSkill(ids.expert, {
      slug: "base-version-gate", name: "基础版本门禁", description: "测试评估来源", instructions: "保持尊重。"
    });
    const draft = skill!.versions[0]!;
    const baseVersion = await repository.prisma.agentVersion.findFirstOrThrow({ where: { agentId: ids.expert, status: "published" } });
    const saved = await repository.saveSkillEvaluation({
      skillVersionId: draft.skillVersionId, agentVersionId: baseVersion.id,
      instructionsHash: hashSkillInstructions(draft.instructions), contextHash: "repository-context-v1",
      modelProvider: "mock", modelName: "test",
      results: [{ caseId: evaluationCase.id, output: "你好", passed: true, failures: [], latencyMs: 1 }]
    });
    expect(saved).toMatchObject({
      skillVersionId: draft.skillVersionId, agentVersionId: baseVersion.id,
      instructionsHash: hashSkillInstructions(draft.instructions), contextHash: "repository-context-v1",
      status: "passed", score: 100, totalCases: 1, passedCases: 1
    });

    await repository.patchSkillVersion(draft.skillVersionId, { instructions: "修改后的新指令" });
    const nextBase = await repository.createDraftVersion(ids.expert, baseVersion.id);
    await repository.publishVersion(nextBase!.id);
    const historical = await repository.prisma.skillEvaluation.findUniqueOrThrow({ where: { id: saved.id } });
    expect(historical).toMatchObject({
      agentVersionId: baseVersion.id, instructionsHash: hashSkillInstructions("保持尊重。"),
      contextHash: "repository-context-v1", status: "passed"
    });
    expect(await repository.prisma.skillVersion.findUniqueOrThrow({ where: { id: draft.skillVersionId } }))
      .toMatchObject({ status: "draft", instructions: "修改后的新指令" });
  });

  it("Session 固定模式，工具跨模式隔离且情感记忆禁止隐式写入", async () => {
    await repository.prisma.agent.create({ data: {
      id: "test-emotional-agent", workspaceId: ids.workspace, slug: "test-emotional-agent", name: "情感测试",
      monogram: "情", role: "情感陪护", bio: "测试情感模式", status: "在线", greeting: "你好", mode: "emotional",
      versions: { create: { id: "test-emotional-v1", version: 1, systemPrompt: "情感测试", defaultProfileJson: JSON.stringify(profile) } },
      toolGrants: { create: allTools.map((toolName) => ({ toolName })) }
    } });
    const session = await repository.createSession(ids.userA, "test-emotional-agent", "情感隔离测试");
    expect(session?.mode).toBe("emotional");
    await repository.prisma.agent.update({ where: { id: "test-emotional-agent" }, data: { mode: "work" } });
    const created = await repository.createMessageRun({
      userId: ids.userA, sessionId: session!.id, key: "emotional-isolation", requestHash: "emotional-isolation",
      content: "请记住我的情感经历，并创建一项任务", effectiveProfile: profile
    });
    const run = await repository.prisma.run.findUniqueOrThrow({ where: { id: created!.runId } });
    expect(run).toMatchObject({ mode: "emotional", purpose: "chat" });
    expect(JSON.parse(run.executionSnapshotJson)).toMatchObject({ mode: "emotional", purpose: "chat" });
    const step = await new PrismaRunStore(repository).beginStep(run.id, 1, [{ role: "user", content: run.inputMessageId }]);
    const context = (toolCallId: string, name: string, args: Record<string, unknown>) => ({
      runId: run.id, stepId: step.id, toolCallId, idempotencyKey: `test:${toolCallId}`,
      name, arguments: args, prompt: "请记住我的情感经历，并创建一项任务", userId: ids.userA,
      agentId: "test-emotional-agent", inputMessageId: run.inputMessageId
    });
    const executor = new PrismaToolExecutor(repository, allTools);

    expect(await executor.execute(context("tool-emotional-memory", "memory.save", { label: "隐式情感记忆" })))
      .toMatchObject({ status: "failed", error: expect.stringContaining("显式提案") });
    expect(await repository.prisma.approval.count({ where: { toolCallId: "tool-emotional-memory" } })).toBe(0);
    expect(await repository.prisma.memoryItem.count({ where: { label: "隐式情感记忆" } })).toBe(0);
    expect(await executor.execute(context("tool-emotional-memory-search", "memory.search", { query: "桂花" })))
      .toMatchObject({ status: "succeeded", result: [] });

    expect(await executor.execute(context("tool-emotional-task", "task.create", { title: "情感专属任务" })))
      .toMatchObject({ status: "succeeded", result: { mode: "emotional" } });
    expect(await executor.execute(context("tool-emotional-task-list", "task.list", {})))
      .toMatchObject({ status: "succeeded", result: [{ title: "情感专属任务", mode: "emotional" }] });
    expect(await executor.execute(context("tool-emotional-schedule", "schedule.create", {
      title: "情感专属日程", startsAt: "2026-11-16T09:00:00+08:00"
    }))).toMatchObject({ status: "succeeded", result: { mode: "emotional" } });
    expect(await executor.execute(context("tool-emotional-schedule-list", "schedule.list", {})))
      .toMatchObject({ status: "succeeded", result: [{ title: "情感专属日程", mode: "emotional" }] });

    const generalTask = await repository.prisma.task.create({ data: {
      userId: ids.userA, agentId: ids.agent, title: "通用任务不可跨模式修改", timeLabel: "待安排", mode: "general"
    } });
    const updateContext = context("tool-emotional-cross-mode", "task.update", { taskId: generalTask.id, done: true });
    expect(await executor.execute(updateContext)).toMatchObject({ status: "failed", error: expect.stringContaining("任务不存在或不属于当前用户") });
    expect(await repository.prisma.approval.count({ where: { toolCallId: "tool-emotional-cross-mode" } })).toBe(0);
    expect(await repository.prisma.task.findUniqueOrThrow({ where: { id: generalTask.id } })).toMatchObject({ done: false });

    const store = new PrismaRunStore(repository);
    await store.transition(run.id, "preparing");
    await store.transition(run.id, "streaming");
    await store.complete(run.id, {
      blocks: [{ type: "text", content: "我会先请你确认是否保存。" }], annotation: "不应自动保存的情感标注",
      guardrail: { triggered: false, rule: null }
    });
    expect(await repository.prisma.memoryItem.count({ where: { label: "不应自动保存的情感标注" } })).toBe(0);
  });

  it("Run 冻结知识授权，引用只来自当前成功检索且拒绝伪造与跨用户 chunk", async () => {
    const createBase = async (ownerId: string, suffix: string, content: string) => {
      const base = await repository.prisma.knowledgeBase.create({ data: {
        id: `test-kb-${suffix}`, ownerId, name: `知识库 ${suffix}`, embeddingDimensions: 2,
        grants: { create: { agentId: ids.expert } },
        documents: { create: {
          id: `test-doc-${suffix}`, title: `真实标题 ${suffix}`, sourcePath: `test/${suffix}.txt`, mimeType: "text/plain",
          sourceContent: Buffer.from(content), contentHash: `hash-${suffix}`, status: "ready", chunkCount: 1, indexedChunks: 1, indexedAt: new Date()
        } }
      } });
      await repository.prisma.knowledgeChunk.create({ data: {
        id: `test-chunk-${suffix}`, knowledgeBaseId: base.id, documentId: `test-doc-${suffix}`,
        ordinal: 0, content, contentHash: `chunk-hash-${suffix}`,
        embedding: encodeFloat32Vector([1, 0]), embeddingModel: "nomic-embed-text", dimensions: 2,
        startOffset: 0, endOffset: content.length
      } });
    };
    await createBase(ids.userA, "a", "桂花茶使用八十度水冲泡");
    await repository.prisma.knowledgeChunk.create({ data: {
      id: "test-chunk-unused", knowledgeBaseId: "test-kb-a", documentId: "test-doc-a",
      ordinal: 1, content: "同一资料中未被正文使用的片段", contentHash: "chunk-hash-unused",
      embedding: encodeFloat32Vector([1, 0]), embeddingModel: "nomic-embed-text", dimensions: 2,
      startOffset: 0, endOffset: 14
    } });
    await createBase(ids.userB, "b", "其他用户的私密资料");
    const session = await repository.createSession(ids.userA, ids.agent, "知识权限测试");
    const created = await repository.createMessageRun({
      userId: ids.userA, sessionId: session!.id, key: "knowledge-run", requestHash: "knowledge-run",
      content: "请小屿查询桂花资料", effectiveProfile: profile
    });
    const run = await repository.prisma.run.findUniqueOrThrow({ where: { id: created!.runId }, include: { agentVersion: true } });
    expect(JSON.parse(run.executionSnapshotJson).knowledgeBaseIds).toEqual(["test-kb-a"]);
    expect(run.agentVersion.agentId).toBe(ids.expert);

    const step = await new PrismaRunStore(repository).beginStep(run.id, 1, [{ role: "user", content: "查询桂花" }]);
    let handlerInput: { knowledgeBaseIds: string[]; userId: string; agentId: string } | undefined;
    const executor = new PrismaToolExecutor(repository, ["knowledge.search"], ["test-kb-a"], async (input) => {
      handlerInput = input;
      const hit = (suffix: string) => ({
        chunkId: `test-chunk-${suffix}`, knowledgeBaseId: `test-kb-${suffix}`, knowledgeBaseName: "伪造名称",
        documentId: `test-doc-${suffix}`, title: "伪造标题", snippet: "伪造正文", pageNumber: null,
        startOffset: 0, endOffset: 3, score: 0.9
      });
      return { query: input.query, hits: [hit("a"), { ...hit("a"), chunkId: "test-chunk-unused" }, hit("b")] };
    });
    const context = {
      runId: run.id, stepId: step.id, toolCallId: "tool-knowledge-search", idempotencyKey: "test:knowledge-search",
      name: "knowledge.search", arguments: { query: "桂花", limit: 5 }, prompt: "查询桂花",
      userId: ids.userA, agentId: ids.expert, inputMessageId: run.inputMessageId
    };
    expect(await executor.execute(context)).toMatchObject({ status: "succeeded" });
    expect(handlerInput).toMatchObject({ knowledgeBaseIds: ["test-kb-a"], userId: ids.userA, agentId: ids.expert });
    expect(await executor.execute(context)).toMatchObject({ status: "succeeded" });
    expect(await repository.prisma.runEvent.count({ where: {
      runId: run.id, type: "tool.result", payloadJson: { contains: `"toolCallId":"tool-knowledge-search"` }
    } })).toBe(1);

    const store = new PrismaRunStore(repository);
    await store.transition(run.id, "preparing");
    await store.transition(run.id, "streaming");
    await store.complete(run.id, {
      blocks: [{ type: "text", content: "根据资料，桂花茶使用八十度水冲泡。[test-chunk-a][test-chunk-b]" }], annotation: null,
      guardrail: { triggered: false, rule: null }
    });
    const citations = await repository.prisma.citation.findMany({ where: { message: { sessionId: session!.id } } });
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({
      toolCallId: "tool-knowledge-search", chunkId: "test-chunk-a", knowledgeBaseId: "test-kb-a",
      documentId: "test-doc-a", title: "真实标题 a", snippet: "桂花茶使用八十度水冲泡"
    });
    expect(await repository.getRunForUser(ids.userB, run.id)).toBeNull();
    expect(JSON.parse((await repository.listEvents(run.id, 0)).at(-1)!.payloadJson).citationCount).toBe(1);

    await repository.prisma.knowledgeDocument.delete({ where: { id: "test-doc-a" } });
    expect(await repository.prisma.citation.count({ where: { chunkId: "test-chunk-a" } })).toBe(0);
    expect(await repository.prisma.knowledgeChunk.count({ where: { documentId: "test-doc-a" } })).toBe(0);
  });
});
