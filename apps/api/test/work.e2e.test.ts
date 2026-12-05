import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider, type ModelRequest } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import type { ReplyDraft, SourceItem } from "@warm/contracts";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OUTBOX_PROVIDER, OutboxService, type OutboxDelivery, type OutboxProviderResult } from "../src/modules/outbox.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./work-e2e-${process.pid}.db`, import.meta.url));
const deliveries: OutboxDelivery[] = [];
const acceptedProvider = {
  send: (delivery: OutboxDelivery): Promise<OutboxProviderResult> => {
    deliveries.push(delivery);
    return Promise.resolve({ status: "accepted", providerMessageId: `test-${deliveries.length}` });
  }
};
let modelResult: string | Error | null = null;
let workGoalScript = false;
const model: ModelProvider = {
  async *stream(request: ModelRequest) {
    if (workGoalScript) {
      const toolMessages = request.messages?.filter((message) => message.role === "tool") ?? [];
      const names = new Set(toolMessages.map((message) => message.name));
      if (!names.has("task.list")) {
        yield { type: "tool.call" as const, toolCall: { id: "work-goal-list", name: "task.list", arguments: { done: false, limit: 20 } } };
        return;
      }
      if (!names.has("task.create")) {
        yield { type: "tool.call" as const, toolCall: { id: "work-goal-create", name: "task.create", arguments: { title: "核对季度预算口径", timeLabel: "今天 18:00 前" } } };
        return;
      }
      const updates = toolMessages.filter((message) => message.name === "task.update");
      const updateResults = updates.map((message) => JSON.parse(message.content) as { ok: boolean });
      if (updates.length === 0) {
        yield { type: "tool.call" as const, toolCall: { id: "work-goal-invalid-update", name: "task.update", arguments: { taskId: "待定", done: true } } };
        return;
      }
      if (updateResults.some((result) => !result.ok) && !updateResults.some((result) => result.ok)) {
        const createdMessage = toolMessages.find((message) => message.name === "task.create")!;
        const created = JSON.parse(createdMessage.content) as { result: { id: string } };
        yield { type: "tool.call" as const, toolCall: { id: "work-goal-update", name: "task.update", arguments: { taskId: created.result.id, done: true } } };
        return;
      }
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "已核对任务列表，创建“核对季度预算口径”，并在审批后将其标记完成。" };
      yield { type: "model.usage" as const, promptTokens: 180, completionTokens: 35 };
      return;
    }
    if (modelResult instanceof Error) {
      const error = modelResult;
      modelResult = null;
      throw error;
    }
    if (modelResult !== null) {
      const content = modelResult;
      modelResult = null;
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: content };
    } else if (request.responseSchema) {
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: JSON.stringify({ tasks: [{
        title: "提交季度预算", dueAt: "2026-11-20T09:00:00.000Z", timezone: "Asia/Shanghai",
        importance: 80, deadline: 90, risk: 70, relationship: 60, reason: "来源明确要求周五前提交预算"
      }] }) };
    } else {
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "收到，我会在周五前提交季度预算，并在提交前与您确认口径。" };
    }
    yield { type: "model.usage" as const, promptTokens: 100, completionTokens: 20 };
  }
};

afterEach(() => { modelResult = null; workGoalScript = false; });

describe.sequential("P7 公务来源、草稿、任务与外发闭环", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let outbox: OutboxService;
  let user: AuthenticatedUser;
  let other: AuthenticatedUser;
  let source: SourceItem;
  let sample: SourceItem;
  let draft: ReplyDraft;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"] as const;

  beforeAll(async () => {
    for (const key of env) originalEnv.set(key, process.env[key]);
    await copyFile(sourceDatabase, testDatabase);
    process.env.NODE_ENV = "test";
    process.env.DEPLOYMENT_ENV = "local";
    process.env.APP_ORIGIN = "http://localhost:5173";
    process.env.DATABASE_URL = `file:${testDatabase.replaceAll("\\", "/")}`;
    process.env.HTTPS_ENABLED = "false";
    process.env.ALLOW_TEST_USER_HEADERS = "true";
    process.env.ALLOW_LOCAL_DEMO_USER = "false";
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ModelProviderRegistry).useValue({ resolve: () => model })
      .overrideProvider(OUTBOX_PROVIDER).useValue(acceptedProvider)
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    outbox = app.get(OutboxService);
    outbox.stop();
    const registered = await http().post("/api/auth/register").send({
      email: `work-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "公务负责人"
    }).expect(201);
    user = registered.body.user;
    await repository.prisma.agent.create({ data: {
      workspaceId: user.workspaceId, slug: `work-e2e-${process.pid}`, name: "公务助手", monogram: "务", role: "公务",
      bio: "测试", status: "在线", greeting: "你好", mode: "work",
      versions: { create: {
        version: 1, status: "published", systemPrompt: "只生成可审阅草稿", modelProvider: "ollama", modelName: "qwen2.5:7b",
        modelConnectionId: "connection-local-ollama", defaultProfileJson: JSON.stringify({ gentle: 55, humor: 15, proactive: 65, detail: 70 })
      } }
    } });
    const otherRow = await repository.prisma.user.create({ data: {
      workspaceId: user.workspaceId, displayName: "同空间另一用户", memberships: { create: { workspaceId: user.workspaceId, role: "operator" } }
    } });
    other = { id: otherRow.id, email: null, displayName: otherRow.displayName, workspaceId: otherRow.workspaceId };
    await repository.prisma.userEntitlement.create({ data: {
      userId: other.id, workspaceId: user.workspaceId, planCode: "work", allowedModesJson: JSON.stringify(["work"]), status: "active", startsAt: new Date(Date.now() - 1000), source: "work-e2e"
    } });
  });

  afterAll(async () => {
    if (app) await app.close();
    await Promise.all([testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`].map((path) => rm(path, { force: true })));
    for (const key of env) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("实时检查套餐，授权后才能导入手工来源，且跨用户不可读取", async () => {
    await repository.prisma.userEntitlement.deleteMany({ where: { userId: user.id } });
    await http().get("/api/work/sources").set(as(user.id)).expect(403);
    await repository.prisma.userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "work", allowedModesJson: JSON.stringify(["work"]), status: "active", startsAt: new Date(Date.now() - 1000), source: "work-e2e"
    } });
    const consent = (await http().post("/api/work/consents").set(as(user.id)).send({
      subjectType: "user", subjectId: user.id, purpose: "chat_samples", mode: "work",
      scope: { sources: "self" }, evidence: { statement: "本人明确授权导入自己的公务聊天和邮件" }
    }).expect(201)).body;
    await http().post("/api/work/consents").set(as(user.id)).send({
      subjectType: "user", subjectId: user.id, purpose: "outbound", mode: "work",
      scope: { channels: "approved" }, evidence: { statement: "本人明确授权审批后外发" }
    }).expect(201);
    await http().post("/api/work/sources").set(as(user.id)).send({
      kind: "email", provider: "manual", content: "无授权内容", recipients: [], metadata: {}, receivedAt: new Date().toISOString()
    }).expect(400);
    sample = (await http().post("/api/work/sources").set(as(user.id)).send({
      kind: "chat_sample", provider: "manual", consentRecordId: consent.id, sender: "林夏",
      content: "好的，我会把数据口径再核对一遍，确认后给你答复。", recipients: [], metadata: {}, receivedAt: new Date().toISOString()
    }).expect(201)).body;
    source = (await http().post("/api/work/sources").set(as(user.id)).send({
      kind: "email", provider: "manual", consentRecordId: consent.id, sender: "client@example.test",
      subject: "季度预算", content: "请在 2026 年 11 月 20 日 17:00 前提交季度预算，提交前和我确认数据口径。",
      recipients: ["me@example.test"], metadata: {}, receivedAt: new Date().toISOString()
    }).expect(201)).body;
    await http().post("/api/work/drafts").set(as(other.id)).send({ sourceItemId: source.id, recipient: "x@example.test" }).expect(404);
  });

  it("发布口吻版本，真实保存模型 Run、来源证据与乐观锁修订", async () => {
    const style = (await http().post("/api/work/style-versions").set(as(user.id)).send({
      sampleIds: [sample.id], rules: { tone: "简洁、明确", greeting: false }
    }).expect(201)).body;
    await http().post(`/api/work/style-versions/${style.id}/publish`).set(as(user.id)).expect(201);
    draft = (await http().post("/api/work/drafts").set(as(user.id)).send({
      sourceItemId: source.id, recipient: "client@example.test", styleProfileVersionId: style.id
    }).expect(201)).body;
    expect(draft.currentRevision).toBe(1);
    expect(draft.revisions[0]?.evidence[0]).toMatchObject({ type: "source", sourceItemId: source.id, contentHash: source.contentHash });
    const run = await repository.prisma.run.findUniqueOrThrow({ where: { id: draft.runId! } });
    expect(run).toMatchObject({ mode: "work", purpose: "work.draft", status: "succeeded", styleProfileVersionId: style.id });
    expect(JSON.parse(run.executionSnapshotJson).toolGrants).toEqual([]);
    await http().post(`/api/work/drafts/${draft.id}/revisions`).set(as(user.id)).send({ expectedRevision: 0, body: "冲突" }).expect(409);
    await http().post(`/api/work/drafts/${draft.id}/revisions`).set(as(user.id)).send({
      expectedRevision: 1, evidence: [{ type: "source", sourceItemId: source.id, contentHash: "bad", excerpt: "季度预算" }]
    }).expect(400);
    draft = (await http().post(`/api/work/drafts/${draft.id}/revisions`).set(as(user.id)).send({
      expectedRevision: 1, summary: "季度预算回复（人工修订）", body: "收到，我会在本周五前提交预算，并提前和您确认数据口径。"
    }).expect(201)).body;
    expect(draft.currentRevision).toBe(2);
    expect(draft.revisions).toHaveLength(2);
    const concurrent = await Promise.all([
      http().post(`/api/work/drafts/${draft.id}/revisions`).set(as(user.id)).send({ expectedRevision: 2, body: "并发修订 A" }),
      http().post(`/api/work/drafts/${draft.id}/revisions`).set(as(user.id)).send({ expectedRevision: 2, body: "并发修订 B" })
    ]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([201, 409]);
    draft = (await http().get("/api/work/drafts").set(as(user.id)).expect(200)).body.find((item: ReplyDraft) => item.id === draft.id);
    expect(draft.currentRevision).toBe(3);
    expect(draft.revisions).toHaveLength(3);
  });

  it("空响应和 Ollama 异常会失败落 Run，且不产生草稿", async () => {
    const before = await repository.prisma.replyDraft.count({ where: { userId: user.id, mode: "work" } });
    modelResult = "   ";
    await http().post("/api/work/drafts").set(as(user.id)).send({ sourceItemId: source.id, recipient: "client@example.test" }).expect(502);
    const emptyRun = await repository.prisma.run.findFirstOrThrow({
      where: { userId: user.id, purpose: "work.draft" }, orderBy: { createdAt: "desc" }
    });
    expect(emptyRun).toMatchObject({ status: "failed", outputMessageId: null });
    expect(emptyRun.error).toContain("模型没有返回");

    modelResult = new Error("Ollama 连接中断");
    await http().post("/api/work/drafts").set(as(user.id)).send({ sourceItemId: source.id, recipient: "client@example.test" }).expect(502);
    const failedRun = await repository.prisma.run.findFirstOrThrow({
      where: { userId: user.id, purpose: "work.draft" }, orderBy: { createdAt: "desc" }
    });
    expect(failedRun).toMatchObject({ status: "failed", outputMessageId: null });
    expect(failedRun.error).toContain("Ollama 连接中断");
    expect(await repository.prisma.replyDraft.count({ where: { userId: user.id, mode: "work" } })).toBe(before);
  });

  it("任务结构、时区或日期非法时整批不写入，且模型 Run 标记失败", async () => {
    await http().post("/api/work/tasks/extract").set(as(other.id)).send({ sourceItemId: source.id, dedupeKey: "forbidden" }).expect(404);
    const valid = {
      title: "合法任务", dueAt: "2026-11-20T09:00:00.000Z", timezone: "Asia/Shanghai",
      importance: 80, deadline: 90, risk: 70, relationship: 60, reason: "来源明确要求"
    };
    const invalidOutputs = [
      "{not-json",
      JSON.stringify({ tasks: [valid, { ...valid, title: "非法时区任务", timezone: "Mars/Olympus" }] }),
      JSON.stringify({ tasks: [{ ...valid, dueAt: "2026-11-20T17:00:00+08:00" }] })
    ];
    const before = await repository.prisma.task.count({ where: { userId: user.id, mode: "work" } });
    for (const output of invalidOutputs) {
      modelResult = output;
      await http().post("/api/work/tasks/extract").set(as(user.id)).send({ sourceItemId: source.id, dedupeKey: `invalid-${invalidOutputs.indexOf(output)}` }).expect(502);
      const run = await repository.prisma.run.findFirstOrThrow({
        where: { userId: user.id, purpose: "work.task_extract" }, orderBy: { createdAt: "desc" }
      });
      expect(run).toMatchObject({ status: "failed", outputMessageId: null });
    }
    expect(await repository.prisma.task.count({ where: { userId: user.id, mode: "work" } })).toBe(before);
  });

  it("模型重复任务按提取幂等键去重，并记录来源 Run", async () => {
    const item = {
      title: "重复提取测试", dueAt: null, timezone: "Asia/Shanghai",
      importance: 60, deadline: 50, risk: 40, relationship: 30, reason: "验证模型重复输出"
    };
    modelResult = JSON.stringify({ tasks: [item, item] });
    const tasks = (await http().post("/api/work/tasks/extract").set(as(user.id)).send({
      sourceItemId: source.id, dedupeKey: "duplicate-model-output"
    }).expect(201)).body;
    expect(tasks).toHaveLength(1);
    const run = await repository.prisma.run.findFirstOrThrow({
      where: { userId: user.id, purpose: "work.task_extract" }, orderBy: { createdAt: "desc" }
    });
    expect(run.status).toBe("succeeded");
    expect(tasks[0]).toMatchObject({ sourceRunId: run.id, sourceMessageId: run.inputMessageId });
    expect(await repository.prisma.task.count({ where: { userId: user.id, dedupeKey: { startsWith: "duplicate-model-output:" } } })).toBe(1);
  });

  it("任务提取和人工评分都保留来源证据与版本化公式", async () => {
    const tasks = (await http().post("/api/work/tasks/extract").set(as(user.id)).send({
      sourceItemId: source.id, dedupeKey: "budget-request-v1"
    }).expect(201)).body;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      dueAt: "2026-11-20T09:00:00.000Z", timezone: "Asia/Shanghai", timeLabel: "2026/11/20 17:00:00"
    });
    expect(tasks[0].assessments[0]).toMatchObject({ totalScore: 78, version: 1, formulaVersion: "work-priority-v1" });
    const again = (await http().post("/api/work/tasks/extract").set(as(user.id)).send({
      sourceItemId: source.id, dedupeKey: "budget-request-v1"
    }).expect(201)).body;
    expect(again).toHaveLength(1);
    expect(await repository.prisma.task.count({ where: { userId: user.id, mode: "work", dedupeKey: { startsWith: "budget-request-v1:" } } })).toBe(1);
    const assessment = (await http().post(`/api/work/tasks/${tasks[0].id}/assessments`).set(as(user.id)).send({
      importance: 100, deadline: 100, risk: 100, relationship: 100, manualOffset: -10,
      reasons: { note: "负责人确认全部为最高优先级，人工下调 10 分" },
      evidence: [{ type: "source", sourceItemId: source.id, contentHash: source.contentHash, excerpt: "提交季度预算" }]
    }).expect(201)).body;
    expect(assessment).toMatchObject({ version: 2, totalScore: 90, actor: user.id });
    const concurrent = await Promise.all([
      http().post(`/api/work/tasks/${tasks[0].id}/assessments`).set(as(user.id)).send({
        importance: 100, deadline: 100, risk: 100, relationship: 100, manualOffset: -5,
        reasons: { note: "并发评分 A" }, evidence: []
      }),
      http().post(`/api/work/tasks/${tasks[0].id}/assessments`).set(as(user.id)).send({
        importance: 100, deadline: 100, risk: 100, relationship: 100, manualOffset: -15,
        reasons: { note: "并发评分 B" }, evidence: []
      })
    ]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([201, 201]);
    const versions = await repository.prisma.taskAssessment.findMany({
      where: { taskId: tasks[0].id }, orderBy: { version: "asc" }
    });
    expect(versions.map((item) => item.version)).toEqual([1, 2, 3, 4]);
    expect(versions.slice(2).map((item) => item.totalScore).sort((a, b) => a - b)).toEqual([85, 95]);
  });

  it("默认逐条审批，accepted 前不是 sent，拒绝和自动白名单均按真实状态落库", async () => {
    const revision = draft.revisions.find((item) => item.revision === draft.currentRevision)!;
    await http().post(`/api/work/drafts/${draft.id}/send`).set(as(user.id)).send({
      revisionId: revision.id, idempotencyKey: "work-manual-send-001"
    }).expect(409);
    const channel = (await http().post("/api/work/channels").set(as(user.id)).send({
      mode: "work", provider: "wecom_webhook", officialAppId: "work-test-channel", config: {},
      credentialRef: "env:WECOM_TEST_KEY", permissions: ["send"], automationPolicy: { enabled: false }
    }).expect(201)).body;
    const connected = (await http().post(`/api/work/channels/${channel.id}/test`).set(as(user.id)).expect(201)).body;
    expect(connected.status).toBe("connected");
    const sendRequests = await Promise.all([
      http().post(`/api/work/drafts/${draft.id}/send`).set(as(user.id)).send({ revisionId: revision.id, idempotencyKey: "work-manual-send-001" }),
      http().post(`/api/work/drafts/${draft.id}/send`).set(as(user.id)).send({ revisionId: revision.id, idempotencyKey: "work-manual-send-001" })
    ]);
    expect(sendRequests.map((response) => response.status).sort()).toEqual([201, 201]);
    expect(sendRequests[0].body.approval.id).toBe(sendRequests[1].body.approval.id);
    const requested = sendRequests[0].body;
    expect(requested.approval.status).toBe("pending");
    expect(requested.outbox).toBeNull();
    expect(await repository.prisma.outboxMessage.count({ where: { userId: user.id } })).toBe(0);
    const approvals = await Promise.all([
      http().post(`/api/approvals/${requested.approval.id}/approve`).set(as(user.id)),
      http().post(`/api/approvals/${requested.approval.id}/approve`).set(as(user.id))
    ]);
    expect(approvals.map((response) => response.status).sort()).toEqual([201, 201]);
    expect(await repository.prisma.outboxMessage.count({ where: { userId: user.id, idempotencyKey: "work-manual-send-001" } })).toBe(1);
    const approvalRun = await repository.prisma.run.findUniqueOrThrow({
      where: { id: requested.approval.runId }, include: { events: true, outputMessage: true }
    });
    expect(approvalRun.events.filter((event) => event.type === "tool.result")).toHaveLength(1);
    expect(approvalRun.events.filter((event) => event.type === "run.completed")).toHaveLength(1);
    const queued = await repository.prisma.outboxMessage.findFirstOrThrow({ where: { userId: user.id, idempotencyKey: "work-manual-send-001" } });
    expect(queued.status).toBe("queued");
    expect((await http().get("/api/work/drafts").set(as(user.id)).expect(200)).body[0].status).toBe("queued");
    await outbox.dispatchDue();
    expect(await repository.prisma.outboxMessage.findUniqueOrThrow({ where: { id: queued.id } })).toMatchObject({ status: "sent", retryCount: 0 });
    expect((await http().get("/api/work/drafts").set(as(user.id)).expect(200)).body[0].status).toBe("sent");
    expect(deliveries.at(-1)).toMatchObject({ content: revision.body, recipient: draft.recipient, idempotencyKey: "work-manual-send-001" });
    const duplicateSend = (await http().post(`/api/work/drafts/${draft.id}/send`).set(as(user.id)).send({
      revisionId: revision.id, idempotencyKey: "work-manual-send-001"
    }).expect(201)).body;
    expect(duplicateSend.approval.id).toBe(requested.approval.id);
    expect(duplicateSend.outbox.id).toBe(queued.id);
    expect(await repository.prisma.outboxMessage.count({ where: { userId: user.id, idempotencyKey: "work-manual-send-001" } })).toBe(1);

    const second = (await http().post("/api/work/drafts").set(as(user.id)).send({
      sourceItemId: source.id, recipient: "client@example.test"
    }).expect(201)).body as ReplyDraft;
    const rejected = (await http().post(`/api/work/drafts/${second.id}/send`).set(as(user.id)).send({
      revisionId: second.revisions[0]!.id, idempotencyKey: "work-reject-send-001"
    }).expect(201)).body;
    const rejections = await Promise.all([
      http().post(`/api/approvals/${rejected.approval.id}/reject`).set(as(user.id)),
      http().post(`/api/approvals/${rejected.approval.id}/reject`).set(as(user.id))
    ]);
    expect(rejections.map((response) => response.status).sort()).toEqual([201, 201]);
    const rejectedRun = await repository.prisma.run.findUniqueOrThrow({
      where: { id: rejected.approval.runId }, include: { events: true }
    });
    expect(rejectedRun.events.filter((event) => event.type === "run.failed")).toHaveLength(1);
    expect((await http().get("/api/work/drafts").set(as(user.id)).expect(200)).body.find((item: ReplyDraft) => item.id === second.id).status).toBe("draft");
    expect(await repository.prisma.outboxMessage.count({ where: { userId: user.id, idempotencyKey: "work-reject-send-001" } })).toBe(0);

    await http().post("/api/work/channels").set(as(user.id)).send({
      mode: "work", provider: "wecom_webhook", officialAppId: "work-test-channel", config: {},
      credentialRef: "env:WECOM_TEST_KEY", permissions: ["send"],
      automationPolicy: { enabled: true, requireApproval: false, allowedRecipients: ["whitelist@example.test"], maxContentLength: 2000 }
    }).expect(201);
    await http().post(`/api/work/channels/${channel.id}/test`).set(as(user.id)).expect(201);
    const automaticDraft = (await http().post("/api/work/drafts").set(as(user.id)).send({
      sourceItemId: source.id, recipient: "whitelist@example.test"
    }).expect(201)).body as ReplyDraft;
    const automatic = (await http().post(`/api/work/drafts/${automaticDraft.id}/send`).set(as(user.id)).send({
      revisionId: automaticDraft.revisions[0]!.id, idempotencyKey: "work-auto-send-001"
    }).expect(201)).body;
    expect(automatic.approval.status).toBe("approved");
    expect(automatic.outbox.status).toBe("queued");
    expect(await repository.prisma.approval.count({ where: { id: automatic.approval.id, status: "pending" } })).toBe(0);
  });

  it("目标驱动 work_goal Run 串联任务工具、审批恢复、最终消息与可核验记录", async () => {
    const agent = await repository.prisma.agent.findFirstOrThrow({ where: { slug: `work-e2e-${process.pid}` } });
    await repository.prisma.agentToolGrant.createMany({ data: ["task.list", "task.create", "task.update"].map((toolName) => ({
      agentId: agent.id, toolName, enabled: true
    })) });
    const goalSession = (await http().post("/api/sessions").set(as(user.id)).send({ agentId: agent.id, title: "季度预算目标" }).expect(201)).body;
    const outboxBefore = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    workGoalScript = true;
    const started = (await http().post(`/api/sessions/${goalSession.id}/messages`).set(as(user.id)).set("Idempotency-Key", `work-goal-${process.pid}`)
      .send({ content: "请创建“核对季度预算口径”任务，今天 18:00 前完成；创建后将它标记完成。" }).expect(201)).body;
    const waitFor = async (status: "waiting_approval" | "succeeded") => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await http().get(`/api/runs/${started.runId}`).set(as(user.id)).expect(200);
        if (response.body.status === status) return response.body;
        if (["failed", "cancelled"].includes(response.body.status)) throw new Error(response.body.error ?? `Run 意外进入 ${response.body.status}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`等待 Run ${status} 超时`);
    };
    const pending = await waitFor("waiting_approval");
    expect(pending).toMatchObject({ mode: "work", purpose: "work_goal", outputMessageId: null });
    expect(pending.toolCalls.map((call: { name: string }) => call.name)).toEqual(["task.list", "task.create", "task.update", "task.update"]);
    expect(pending.toolCalls.map((call: { status: string }) => call.status)).toEqual(["succeeded", "succeeded", "failed", "waiting_approval"]);
    expect(pending.toolCalls[2]).toMatchObject({ arguments: { taskId: "待定" }, error: expect.stringContaining("真实任务 ID") });
    expect(pending.approvals).toHaveLength(1);
    expect(pending.approvals[0]).toMatchObject({ status: "pending", toolName: "task.update" });
    const createdTask = await repository.prisma.task.findFirstOrThrow({ where: { userId: user.id, title: "核对季度预算口径" } });
    expect(createdTask).toMatchObject({ done: false, mode: "work", sourceRunId: started.runId, sourceMessageId: started.messageId });
    const pendingSteps = await repository.prisma.runStep.findMany({ where: { runId: started.runId }, orderBy: { ordinal: "asc" } });
    expect(pendingSteps.map((step) => step.ordinal)).toEqual([1, 2, 3, 4]);
    const recoveredSession = (await http().get(`/api/sessions/${goalSession.id}`).set(as(user.id)).expect(200)).body;
    expect(recoveredSession.latestRun).toMatchObject({ id: started.runId, purpose: "work_goal", status: "waiting_approval" });

    await http().post(`/api/approvals/${pending.approvals[0].id}/approve`).set(as(user.id)).expect(201);
    const completed = await waitFor("succeeded");
    expect(completed.outputMessage.content).toContain("审批后将其标记完成");
    expect(completed.toolCalls.map((call: { status: string }) => call.status)).toEqual(["succeeded", "succeeded", "failed", "succeeded"]);
    expect(completed.approvals[0].status).toBe("approved");
    const finalTask = await repository.prisma.task.findUniqueOrThrow({ where: { id: createdTask.id } });
    expect(finalTask).toMatchObject({ done: true, sourceRunId: started.runId, sourceMessageId: started.messageId });
    const storedRun = await repository.prisma.run.findUniqueOrThrow({
      where: { id: started.runId }, include: { steps: { orderBy: { ordinal: "asc" } }, events: { orderBy: { seq: "asc" } }, toolCalls: true }
    });
    expect(storedRun.steps.map((step) => step.ordinal)).toEqual([1, 2, 3, 4, 5]);
    expect(storedRun.steps.every((step) => step.status === "succeeded")).toBe(true);
    expect(storedRun.events.map((event) => event.type)).toEqual(expect.arrayContaining([
      "supervisor.route", "tool.call", "tool.result", "approval.requested", "approval.resolved", "run.completed"
    ]));
    expect(new Set(storedRun.events.map((event) => event.seq)).size).toBe(storedRun.events.length);
    const snapshot = JSON.parse(storedRun.executionSnapshotJson) as { mode: string; purpose: string; toolGrants: string[] };
    expect(snapshot).toMatchObject({ mode: "work", purpose: "work_goal" });
    expect([...snapshot.toolGrants].sort()).toEqual(["task.create", "task.list", "task.update"]);
    expect(storedRun.toolCalls).toHaveLength(4);
    expect((await http().get(`/api/sessions/${goalSession.id}`).set(as(user.id)).expect(200)).body.messages.at(-1)).toMatchObject({
      id: completed.outputMessageId, sender: "assistant"
    });
    expect(await repository.prisma.outboxMessage.count({ where: { userId: user.id } })).toBe(outboxBefore);
  });
});
