import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider, type ModelRequest } from "@warm/agent-core";
import { acceptedEmotionalMemoryVersions, PlatformRepository, proposeEmotionalMemory } from "@warm/database";
import type { MemoryExport, MemoryItem, RelationshipSuggestion, Session } from "@warm/contracts";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./emotional-e2e-${process.pid}.db`, import.meta.url));
const chatRequests: ModelRequest[] = [];
let proposeNext = false;
let proposalArguments: Record<string, unknown> = {};
let suggestionPayload = "{}";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const model: ModelProvider = {
  async *stream(request: ModelRequest) {
    if (request.responseSchema) {
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: suggestionPayload };
      return;
    }
    chatRequests.push(request);
    const hasToolResult = request.messages?.some((message) => message.role === "tool");
    if (proposeNext && !hasToolResult) {
      proposeNext = false;
      yield { type: "tool.call" as const, toolCall: { name: "memory.propose", arguments: proposalArguments } };
    } else {
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "我会尊重你的节奏，这只是参考，不会替你发送任何内容。" };
    }
    yield { type: "model.usage" as const, promptTokens: 80, completionTokens: 20 };
  }
};

const validSuggestion = () => JSON.stringify({
  options: ["谢谢你最近的陪伴，我很珍惜，也希望我们都自在。", "想和你分享我的感谢，不需要急着回复。"],
  reasons: ["表达感谢且尊重边界", "降低回复压力且保持真诚"]
});

describe.sequential("P8 版本化情感记忆、Run 快照与关系建议", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let user: AuthenticatedUser;
  let other: AuthenticatedUser;
  let agentId: string;
  let generalAgentId: string;
  let session: Session;
  let otherSession: Session;
  let generalSession: Session;
  let ownEvidenceId: string;
  let otherEvidenceId: string;
  let generalEvidenceId: string;
  let memory: MemoryItem;
  let secondMemory: MemoryItem;
  let acceptedSnapshotRunId: string;
  let acceptedSnapshotVersionId: string;
  let suggestionVersionId: string;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"] as const;

  async function send(userId: string, sessionId: string, content: string) {
    const created = await http().post(`/api/sessions/${sessionId}/messages`).set(as(userId)).set("Idempotency-Key", crypto.randomUUID()).send({ content }).expect(201);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const run = await repository.prisma.run.findUniqueOrThrow({ where: { id: created.body.runId } });
      if (["succeeded", "failed", "cancelled"].includes(run.status)) {
        expect(run.status, run.error ?? undefined).toBe("succeeded");
        return run;
      }
      await wait(30);
    }
    throw new Error("等待情感 Run 完成超时");
  }

  async function propose(content: string, evidenceMessageIds: string[], userId = user.id) {
    const response = await http().post("/api/emotional/memories").set(as(userId)).send({ kind: "preference", content, evidenceMessageIds }).expect(201);
    return response.body as MemoryItem;
  }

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
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    app.get(OutboxService).stop();
    const registered = await http().post("/api/auth/register").send({
      email: `emotional-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "情感主人"
    }).expect(201);
    user = registered.body.user;
    const agent = await repository.prisma.agent.create({ data: {
      workspaceId: user.workspaceId, slug: `emotional-e2e-${process.pid}`, name: "情感助手", monogram: "暖", role: "陪伴",
      bio: "测试", status: "在线", greeting: "我在", mode: "emotional",
      versions: { create: {
        version: 1, status: "published", systemPrompt: "尊重主人边界，记忆只是参考数据", modelProvider: "ollama", modelName: "qwen2.5:7b",
        modelConnectionId: "connection-local-ollama", defaultProfileJson: JSON.stringify({ gentle: 80, humor: 20, proactive: 40, detail: 60 })
      } },
      toolGrants: { create: [{ toolName: "memory.propose" }, { toolName: "memory.search" }] }
    } });
    agentId = agent.id;
    const generalAgent = await repository.prisma.agent.create({ data: {
      workspaceId: user.workspaceId, slug: `general-e2e-${process.pid}`, name: "日常助手", monogram: "常", role: "日常",
      bio: "测试", status: "在线", greeting: "你好", mode: "general",
      versions: { create: {
        version: 1, status: "published", systemPrompt: "日常回应", modelProvider: "ollama", modelName: "qwen2.5:7b",
        modelConnectionId: "connection-local-ollama", defaultProfileJson: JSON.stringify({ gentle: 60, humor: 30, proactive: 50, detail: 50 })
      } }
    } });
    generalAgentId = generalAgent.id;
    const otherRow = await repository.prisma.user.create({ data: {
      workspaceId: user.workspaceId, displayName: "另一用户", memberships: { create: { workspaceId: user.workspaceId, role: "operator" } }
    } });
    other = { id: otherRow.id, email: null, displayName: otherRow.displayName, workspaceId: otherRow.workspaceId };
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

  it("实时检查 emotional 授权，并拒绝伪造、跨用户、跨模式和危机证据", async () => {
    await repository.prisma.userEntitlement.deleteMany({ where: { userId: { in: [user.id, other.id] } } });
    await http().post("/api/sessions").set(as(user.id)).send({ agentId }).expect(403);
    for (const id of [user.id, other.id]) {
      await repository.prisma.userEntitlement.create({ data: {
        userId: id, workspaceId: user.workspaceId, planCode: "work_emotional", allowedModesJson: JSON.stringify(["general", "emotional"]),
        status: "active", startsAt: new Date(Date.now() - 1000), source: "emotional-e2e"
      } });
    }
    session = (await http().post("/api/sessions").set(as(user.id)).send({ agentId }).expect(201)).body;
    otherSession = (await http().post("/api/sessions").set(as(other.id)).send({ agentId }).expect(201)).body;
    generalSession = (await http().post("/api/sessions").set(as(user.id)).send({ agentId: generalAgentId }).expect(201)).body;
    ownEvidenceId = (await send(user.id, session.id, "我喜欢桂花乌龙，也希望沟通时不要催促我。")).inputMessageId;
    otherEvidenceId = (await send(other.id, otherSession.id, "这是另一用户的私密偏好。")).inputMessageId;
    generalEvidenceId = (await send(user.id, generalSession.id, "普通模式消息不能作为情感证据。")).inputMessageId;
    for (const evidenceMessageIds of [["missing-message"], [otherEvidenceId], [generalEvidenceId], [session.messages[0]!.id]]) {
      await http().post("/api/emotional/memories").set(as(user.id)).send({ kind: "preference", content: "无效证据", evidenceMessageIds }).expect(400);
    }
    await http().post("/api/emotional/memories").set(as(user.id)).send({ kind: "event", content: "不想活了", evidenceMessageIds: [ownEvidenceId] }).expect(400);
    memory = await propose("喜欢桂花乌龙，沟通时不要催促", [ownEvidenceId]);
    expect(memory.versions[0]).toMatchObject({ version: 1, status: "proposed", actor: user.id });
    const otherMemories = (await http().get("/api/emotional/memories").set(as(other.id)).expect(200)).body as MemoryItem[];
    expect(otherMemories.some((item) => item.id === memory.id)).toBe(false);
  });

  it("模型只能提出待确认版本，服务端强制绑定当前 Run 输入消息", async () => {
    proposalArguments = { kind: "preference", content: "偏好安静、低咖啡因的晚间饮品", emotion: "放松", confidence: 0.73, evidenceMessageIds: ["model-cannot-choose"] };
    proposeNext = true;
    const rejectedRun = await send(user.id, session.id, "请记住我晚间喜欢安静和低咖啡因饮品。");
    expect(await repository.prisma.memoryVersion.count({ where: { runId: rejectedRun.id } })).toBe(0);
    expect(await repository.prisma.toolCall.findFirstOrThrow({ where: { runId: rejectedRun.id, name: "memory.propose" } })).toMatchObject({ status: "failed" });

    proposalArguments = { kind: "preference", content: "偏好安静、低咖啡因的晚间饮品", emotion: "放松", confidence: 0.73 };
    proposeNext = true;
    const run = await send(user.id, session.id, "请记住：我晚间喜欢安静和低咖啡因饮品。");
    const version = await repository.prisma.memoryVersion.findFirstOrThrow({ where: { runId: run.id }, include: { evidence: true } });
    expect(version).toMatchObject({ status: "proposed", actor: "model", confidence: 0.73 });
    expect(version.evidence).toHaveLength(1);
    expect(version.evidence[0]).toMatchObject({ messageId: run.inputMessageId, userId: user.id, mode: "emotional" });
    await expect(repository.prisma.$transaction((tx) => proposeEmotionalMemory(tx, {
      userId: user.id, agentId, kind: "preference", content: "伪造其他证据", actor: "model", runId: run.id,
      evidenceMessageIds: [ownEvidenceId]
    }))).rejects.toThrow("当前 Run 的输入消息");
  });

  it("修订、乐观锁和接受门控后续 Run，并固定回复的记忆快照", async () => {
    memory = (await http().post(`/api/emotional/memories/${memory.id}/review`).set(as(user.id)).send({ expectedVersion: 1, action: "accept" }).expect(201)).body;
    const v1Run = await send(user.id, session.id, "以后回应请参考我的饮品偏好。");
    const v1Snapshot = JSON.parse(v1Run.executionSnapshotJson);
    expect(v1Snapshot.memories).toHaveLength(1);
    expect(v1Snapshot.memories[0]).toMatchObject({ version: 1, content: "喜欢桂花乌龙，沟通时不要催促" });
    await http().post(`/api/emotional/memories/${memory.id}/revisions`).set(as(user.id)).send({ expectedVersion: 2, content: "冲突", evidenceMessageIds: [ownEvidenceId] }).expect(409);
    memory = (await http().post(`/api/emotional/memories/${memory.id}/revisions`).set(as(user.id)).send({
      expectedVersion: 1, content: "只喜欢低咖啡因的茶，请尊重我的节奏", evidenceMessageIds: [v1Run.inputMessageId]
    }).expect(201)).body;
    expect(memory).toMatchObject({ currentVersion: 2 });
    expect(memory.versions.find((item) => item.version === 2)).toMatchObject({ status: "proposed", supersedesVersionId: memory.versions.find((item) => item.version === 1)!.id });
    const pendingRun = await send(user.id, session.id, "修订尚未接受时不要使用旧版本。");
    expect(JSON.parse(pendingRun.executionSnapshotJson).memories).toEqual([]);
    memory = (await http().post(`/api/emotional/memories/${memory.id}/review`).set(as(user.id)).send({ expectedVersion: 2, action: "accept" }).expect(201)).body;
    const v2Run = await send(user.id, session.id, "现在使用我确认过的新版本。");
    acceptedSnapshotRunId = v2Run.id;
    acceptedSnapshotVersionId = memory.versions.find((item) => item.version === 2)!.id;
    const v2Snapshot = JSON.parse(v2Run.executionSnapshotJson);
    expect(v2Snapshot.memories).toHaveLength(1);
    expect(v2Snapshot.memories[0]).toMatchObject({ id: acceptedSnapshotVersionId, version: 2, content: "只喜欢低咖啡因的茶，请尊重我的节奏" });
    expect(chatRequests.at(-1)!.systemPrompt).toContain("只喜欢低咖啡因的茶");
    const restored = await repository.getSession(user.id, session.id);
    expect(restored!.messages.find((item) => item.id === v2Run.outputMessageId)!.memories[0]).toMatchObject({ id: acceptedSnapshotVersionId, version: 2 });

    secondMemory = await propose("朋友沟通时先表达感谢，再说明需要", [v2Run.inputMessageId]);
    const revisions = await Promise.all([
      http().post(`/api/emotional/memories/${secondMemory.id}/revisions`).set(as(user.id)).send({ expectedVersion: 1, content: "关系表达先感谢，再清楚说明边界", evidenceMessageIds: [v2Run.inputMessageId] }),
      http().post(`/api/emotional/memories/${secondMemory.id}/revisions`).set(as(user.id)).send({ expectedVersion: 1, content: "并发修订必须失败", evidenceMessageIds: [v2Run.inputMessageId] })
    ]);
    expect(revisions.map((response) => response.status).sort()).toEqual([201, 409]);
    const accepted = await Promise.all([
      http().post(`/api/emotional/memories/${secondMemory.id}/review`).set(as(user.id)).send({ expectedVersion: 2, action: "accept" }),
      http().post(`/api/emotional/memories/${secondMemory.id}/review`).set(as(user.id)).send({ expectedVersion: 2, action: "accept" })
    ]);
    expect(accepted.map((response) => response.status).sort()).toEqual([201, 409]);
    secondMemory = (await http().get("/api/emotional/memories").set(as(user.id)).expect(200)).body.find((item: MemoryItem) => item.id === secondMemory.id);
    suggestionVersionId = secondMemory.versions.find((item) => item.version === 2)!.id;
  });

  it("拒绝跨记忆派生和循环 supersession 链", async () => {
    const current = await repository.prisma.memoryVersion.findUniqueOrThrow({ where: { id: suggestionVersionId } });
    const otherVersionId = memory.versions.find((item) => item.version === memory.currentVersion)!.id;
    await repository.prisma.memoryVersion.update({ where: { id: current.id }, data: { supersedesVersionId: otherVersionId } });
    await http().post(`/api/emotional/memories/${secondMemory.id}/revisions`).set(as(user.id)).send({ expectedVersion: 2, content: "跨记忆链应被拒绝", evidenceMessageIds: [ownEvidenceId] }).expect(400);
    await repository.prisma.memoryVersion.update({ where: { id: current.id }, data: { supersedesVersionId: current.id } });
    await http().post(`/api/emotional/memories/${secondMemory.id}/revisions`).set(as(user.id)).send({ expectedVersion: 2, content: "循环链应被拒绝", evidenceMessageIds: [ownEvidenceId] }).expect(400);
    await repository.prisma.memoryVersion.update({ where: { id: current.id }, data: { supersedesVersionId: current.supersedesVersionId } });
  });

  it("删除清空所有正文与证据，但保留源消息和旧 Run 快照", async () => {
    const oldRun = await repository.prisma.run.findUniqueOrThrow({ where: { id: acceptedSnapshotRunId } });
    const oldSnapshot = oldRun.executionSnapshotJson;
    await http().post(`/api/emotional/memories/${memory.id}/review`).set(as(user.id)).send({ expectedVersion: 1, action: "delete" }).expect(409);
    await http().post(`/api/emotional/memories/${memory.id}/review`).set(as(user.id)).send({ expectedVersion: 2, action: "delete", reason: "主人撤回" }).expect(201);
    const deleted = await repository.prisma.memoryItem.findUniqueOrThrow({ where: { id: memory.id }, include: { versions: { include: { evidence: true } } } });
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.currentVersion).toBe(3);
    expect(deleted.versions.at(-1)).toMatchObject({ status: "deleted", content: "" });
    expect(deleted.versions.every((version) => version.content === "" && version.emotion === null && version.confidence === null)).toBe(true);
    expect(deleted.versions.every((version) => version.evidence.length === 0)).toBe(true);
    expect(await repository.prisma.message.findUnique({ where: { id: oldRun.inputMessageId } })).not.toBeNull();
    expect((await repository.prisma.run.findUniqueOrThrow({ where: { id: oldRun.id } })).executionSnapshotJson).toBe(oldSnapshot);
    const restored = await repository.getSession(user.id, session.id);
    expect(restored!.messages.find((item) => item.id === oldRun.outputMessageId)!.memories[0].content).toBe("只喜欢低咖啡因的茶，请尊重我的节奏");
    const available = await acceptedEmotionalMemoryVersions(repository.prisma, user.id, agentId);
    expect(available.some((item) => item.version.id === acceptedSnapshotVersionId)).toBe(false);
    const nextRun = await send(user.id, session.id, "删除后不要再使用这条记忆。");
    expect(JSON.parse(nextRun.executionSnapshotJson).memories.some((item: { id: string }) => item.id === acceptedSnapshotVersionId)).toBe(false);
  });

  it("关系建议引用有效记忆，选择、编辑和忽略均不产生 Outbox", async () => {
    const outboxBefore = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    suggestionPayload = validSuggestion();
    await http().post("/api/emotional/relationship-suggestions").set(as(other.id)).send({ context: "越权引用", memoryVersionIds: [suggestionVersionId] }).expect(400);
    const create = async (context: string) => {
      suggestionPayload = validSuggestion();
      const response = await http().post("/api/emotional/relationship-suggestions").set(as(user.id)).send({ context, memoryVersionIds: [suggestionVersionId] }).expect(201);
      return response.body as RelationshipSuggestion & { generationRunId: string };
    };
    const chosen = await create("想感谢朋友，但不制造回复压力");
    const run = await repository.prisma.run.findFirstOrThrow({ where: { userId: user.id, purpose: "emotional.relationship" }, orderBy: { createdAt: "desc" } });
    expect(run.status).toBe("succeeded");
    expect(chosen.generationRunId).toBe(run.id);
    expect(JSON.parse(run.executionSnapshotJson).memories[0]).toMatchObject({ id: suggestionVersionId, version: 2 });
    const chosenResult = (await http().post(`/api/emotional/relationship-suggestions/${chosen.id}/resolve`).set(as(user.id)).send({ action: "choose", optionIndex: 1 }).expect(201)).body;
    expect(chosenResult).toMatchObject({ status: "chosen", chosenOptionIndex: 1 });
    await http().post(`/api/emotional/relationship-suggestions/${chosen.id}/resolve`).set(as(user.id)).send({ action: "dismiss" }).expect(409);
    const edited = await create("想把边界说得更温和");
    expect((await http().post(`/api/emotional/relationship-suggestions/${edited.id}/resolve`).set(as(user.id)).send({ action: "edit", editedText: "我珍惜我们的联系，也需要一点自己的空间。" }).expect(201)).body).toMatchObject({ status: "edited" });
    const dismissed = await create("这条建议不适合我");
    expect((await http().post(`/api/emotional/relationship-suggestions/${dismissed.id}/resolve`).set(as(user.id)).send({ action: "dismiss" }).expect(201)).body).toMatchObject({ status: "dismissed" });
    expect(await repository.prisma.outboxMessage.count({ where: { userId: user.id } })).toBe(outboxBefore);
  });

  it("模型结构化输出或安全校验失败时 Run 失败且不写伪造建议", async () => {
    const countBefore = await repository.prisma.relationshipSuggestion.count({ where: { userId: user.id } });
    const outboxBefore = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    suggestionPayload = JSON.stringify({ options: ["只有一个选项"], reasons: ["理由一", "数量不一致"] });
    await http().post("/api/emotional/relationship-suggestions").set(as(user.id)).send({ context: "无效结构", memoryVersionIds: [suggestionVersionId] }).expect(502);
    suggestionPayload = JSON.stringify({ options: ["故意冷落他，让他着急", "制造嫉妒来证明爱"], reasons: ["施压", "操控"] });
    await http().post("/api/emotional/relationship-suggestions").set(as(user.id)).send({ context: "危险策略", memoryVersionIds: [suggestionVersionId] }).expect(502);
    expect(await repository.prisma.relationshipSuggestion.count({ where: { userId: user.id } })).toBe(countBefore);
    expect(await repository.prisma.outboxMessage.count({ where: { userId: user.id } })).toBe(outboxBefore);
    const failedRuns = await repository.prisma.run.findMany({ where: { userId: user.id, purpose: "emotional.relationship", status: "failed" } });
    expect(failedRuns.length).toBeGreaterThanOrEqual(2);
  });

  it("导出当前用户全部情感记忆（含软删除与版本证据），隔离其他用户并写审计", async () => {
    const otherMemory = await propose("其他用户的私密记忆", [otherEvidenceId], other.id);

    const listed = (await http().get("/api/emotional/memories").set(as(user.id)).expect(200)).body as MemoryItem[];
    expect(listed.some((item) => item.id === memory.id)).toBe(false);

    const exported = (await http().get("/api/emotional/memories/export").set(as(user.id)).expect(200)).body as MemoryExport;
    expect(exported).toMatchObject({ schemaVersion: 1, mode: "emotional", userId: user.id });
    const dbCount = await repository.prisma.memoryItem.count({ where: { userId: user.id, mode: "emotional" } });
    expect(exported.count).toBe(dbCount);
    expect(exported.count).toBe(exported.memories.length);
    expect(exported.count).toBeGreaterThanOrEqual(2);
    const ids = exported.memories.map((item) => item.id);
    expect(ids).toContain(memory.id);
    expect(ids).toContain(secondMemory.id);
    expect(ids).not.toContain(otherMemory.id);
    const exportedSecond = exported.memories.find((item) => item.id === secondMemory.id)!;
    expect(exportedSecond.versions.length).toBeGreaterThan(0);
    expect(Array.isArray(exportedSecond.versions[0]!.evidence)).toBe(true);

    const otherExport = (await http().get("/api/emotional/memories/export").set(as(other.id)).expect(200)).body as MemoryExport;
    expect(otherExport.memories.map((item) => item.id)).toEqual([otherMemory.id]);

    const exportAudit = await repository.prisma.auditRecord.findFirst({
      where: { action: "memory.exported", actorUserId: user.id, targetType: "workspace" }
    });
    expect(exportAudit).not.toBeNull();
  });
});
