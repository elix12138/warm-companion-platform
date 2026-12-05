import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { ProactiveService } from "../src/modules/proactive.service.js";
import { IncidentService } from "../src/modules/incident.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./outbox-summary-e2e-${process.pid}.db`, import.meta.url));

const model: ModelProvider = {
  async *stream() {
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "好的" };
  }
};

describe.sequential("P5.2.2 可控外发标识", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let user: AuthenticatedUser;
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
    app.get(OutboxService).stop();
    app.get(ProactiveService).stop();
    await app.get(IncidentService).onModuleDestroy();

    const registered = await http().post("/api/auth/register").send({
      email: `outbox-sum-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "外发主人"
    }).expect(201);
    user = registered.body.user;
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

  it("空外发列表：summary 返回零计数 + 策略说明", async () => {
    const summary = await http().get("/api/outbox/summary").set(as(user.id)).expect(200);
    expect(summary.body.total).toBe(0);
    expect(summary.body.counts.queued).toBe(0);
    expect(summary.body.counts.sent).toBe(0);
    expect(summary.body.policy.modelDirectSend).toBe(false);
    expect(summary.body.policy.description).toContain("模型不直接发送");
  });

  it("直接插入一条 queued 外发后：counts.queued=1 + cancellableNow=1", async () => {
    const future = new Date(Date.now() + 5 * 60 * 1000);
    await repository.prisma.outboxMessage.create({ data: {
      workspaceId: user.workspaceId, userId: user.id, mode: "general",
      recipient: "test@example.com", content: "测试", contentHash: "hash",
      idempotencyKey: `idem-${process.pid}-1`, status: "queued",
      notBeforeAt: future
    } });
    const summary = await http().get("/api/outbox/summary").set(as(user.id)).expect(200);
    expect(summary.body.total).toBe(1);
    expect(summary.body.counts.queued).toBe(1);
    expect(summary.body.cancellableNow).toBe(1);
    expect(summary.body.recent).toHaveLength(1);
    expect(summary.body.recent[0].status).toBe("queued");
  });
});
