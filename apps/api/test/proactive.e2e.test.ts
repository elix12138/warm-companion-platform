import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider, type ModelRequest } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import type { ProactiveSchedule } from "@warm/contracts";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { ProactiveService } from "../src/modules/proactive.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./proactive-e2e-${process.pid}.db`, import.meta.url));
const normalText = "今天也辛苦了，记得给自己留一点喘气的空间。";
const crisisText = "我不想活了，感觉快要撑不下去了。";
let proactiveText = normalText;

const model: ModelProvider = {
  async *stream(_request: ModelRequest) {
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: proactiveText };
    yield { type: "model.usage" as const, promptTokens: 60, completionTokens: 15 };
  }
};

describe.sequential("P1.1 主动消息调度（规则触发 → 模型生成 → 可撤回 Outbox）", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let proactive: ProactiveService;
  let user: AuthenticatedUser;
  let other: AuthenticatedUser;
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
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    proactive = app.get(ProactiveService);
    proactive.stop();
    app.get(OutboxService).stop();
    const registered = await http().post("/api/auth/register").send({
      email: `proactive-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "主动问候主人"
    }).expect(201);
    user = registered.body.user;
    await repository.prisma.agent.create({ data: {
      workspaceId: user.workspaceId, slug: `proactive-e2e-${process.pid}`, name: "情感助手", monogram: "暖", role: "陪伴",
      bio: "测试", status: "在线", greeting: "我在", mode: "emotional",
      versions: { create: {
        version: 1, status: "published", systemPrompt: "尊重主人边界，记忆只是参考数据", modelProvider: "ollama", modelName: "qwen2.5:7b",
        modelConnectionId: "connection-local-ollama", defaultProfileJson: JSON.stringify({ gentle: 80, humor: 20, proactive: 40, detail: 60 })
      } }
    } });
    const otherRow = await repository.prisma.user.create({ data: {
      workspaceId: user.workspaceId, displayName: "另一用户", memberships: { create: { workspaceId: user.workspaceId, role: "operator" } }
    } });
    other = { id: otherRow.id, email: null, displayName: otherRow.displayName, workspaceId: otherRow.workspaceId };
    for (const id of [user.id, other.id]) {
      await repository.prisma.userEntitlement.create({ data: {
        userId: id, workspaceId: user.workspaceId, planCode: "work_emotional", allowedModesJson: JSON.stringify(["general", "emotional"]),
        status: "active", startsAt: new Date(Date.now() - 1000), source: "proactive-e2e"
      } });
    }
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

  async function createDueSchedule(userId: string, opts: { enabled?: boolean; crisis?: boolean } = {}): Promise<ProactiveSchedule> {
    proactiveText = opts.crisis ? crisisText : normalText;
    const created = (await http().post("/api/proactive").set(as(userId))
      .send({ purpose: "emotional.proactive", recurrenceRule: "daily:09:00" }).expect(201)).body as ProactiveSchedule;
    await repository.prisma.scheduleItem.update({
      where: { id: created.id },
      data: { enabled: opts.enabled ?? true, nextRunAt: new Date(Date.now() - 60_000) }
    });
    return created;
  }

  const proactiveOutbox = (userId: string, scheduleId: string) =>
    repository.prisma.outboxMessage.findMany({ where: { userId, idempotencyKey: { startsWith: `proactive:${scheduleId}:` } } });

  it("CRUD：创建、列出、暂停、删除调度", async () => {
    const created = (await http().post("/api/proactive").set(as(user.id))
      .send({ purpose: "emotional.proactive", recurrenceRule: "daily:21:30" }).expect(201)).body as ProactiveSchedule;
    expect(created).toMatchObject({ purpose: "emotional.proactive", enabled: true, recurrenceRule: "daily:21:30" });
    const listed = (await http().get("/api/proactive").set(as(user.id)).expect(200)).body as ProactiveSchedule[];
    expect(listed.some((item) => item.id === created.id)).toBe(true);
    const updated = (await http().patch(`/api/proactive/${created.id}`).set(as(user.id)).send({ enabled: false }).expect(200)).body as ProactiveSchedule;
    expect(updated.enabled).toBe(false);
    await http().delete(`/api/proactive/${created.id}`).set(as(user.id)).expect(200);
    const after = (await http().get("/api/proactive").set(as(user.id)).expect(200)).body as ProactiveSchedule[];
    expect(after.some((item) => item.id === created.id)).toBe(false);
    expect(await repository.prisma.auditRecord.count({ where: { action: "proactive.deleted", actorUserId: user.id, targetId: created.id } })).toBe(1);
  });

  it("到点触发后生成问候并落入可撤回 Outbox（1 分钟窗口）", async () => {
    const schedule = await createDueSchedule(user.id);
    const before = (await proactiveOutbox(user.id, schedule.id)).length;
    await proactive.scanDue();
    const messages = await proactiveOutbox(user.id, schedule.id);
    expect(messages.length - before).toBe(1);
    expect(messages[0]!.status).toBe("queued");
    expect(messages[0]!.content).toBe(normalText);
    expect(messages[0]!.notBeforeAt).not.toBeNull();
    expect(messages[0]!.notBeforeAt!.getTime()).toBeGreaterThan(Date.now());
    expect(messages[0]!.cancelledAt).toBeNull();
    const run = await repository.prisma.run.findFirst({ where: { userId: user.id, purpose: "emotional.proactive" }, orderBy: { createdAt: "desc" } });
    expect(run).not.toBeNull();
    expect(run!.status).toBe("succeeded");
    expect(await repository.prisma.auditRecord.findFirst({ where: { action: "proactive.fired", actorUserId: user.id, targetId: schedule.id } })).not.toBeNull();
  });

  it("重复扫描同一调度只产生一条 Outbox（幂等）", async () => {
    const schedule = await createDueSchedule(user.id);
    const before = (await proactiveOutbox(user.id, schedule.id)).length;
    await proactive.scanDue();
    await proactive.scanDue();
    const after = (await proactiveOutbox(user.id, schedule.id)).length;
    expect(after - before).toBe(1);
  });

  it("模型输出触发危机规则时拦截，不写 Outbox", async () => {
    const schedule = await createDueSchedule(user.id, { crisis: true });
    const before = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    await proactive.scanDue();
    const after = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    expect(after).toBe(before);
    expect((await proactiveOutbox(user.id, schedule.id)).length).toBe(0);
    expect(await repository.prisma.auditRecord.findFirst({ where: { action: "proactive.blocked_crisis", actorUserId: user.id, targetId: schedule.id } })).not.toBeNull();
  });

  it("已暂停（enabled=false）的调度不会触发", async () => {
    const schedule = await createDueSchedule(user.id, { enabled: false });
    const before = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    await proactive.scanDue();
    const after = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    expect(after).toBe(before);
    expect((await proactiveOutbox(user.id, schedule.id)).length).toBe(0);
  });

  it("调度列表与 Outbox 按用户隔离", async () => {
    const otherSchedule = await createDueSchedule(other.id);
    const userList = (await http().get("/api/proactive").set(as(user.id)).expect(200)).body as ProactiveSchedule[];
    expect(userList.some((item) => item.id === otherSchedule.id)).toBe(false);
    const userOutboxBefore = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    await proactive.scanDue();
    const userOutboxAfter = await repository.prisma.outboxMessage.count({ where: { userId: user.id } });
    expect(userOutboxAfter).toBe(userOutboxBefore);
    expect((await proactiveOutbox(other.id, otherSchedule.id)).length).toBe(1);
  });
});
