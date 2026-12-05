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
const testDatabase = fileURLToPath(new URL(`./work-ask-e2e-${process.pid}.db`, import.meta.url));

const model: ModelProvider = {
  async *stream(request: { prompt?: string | undefined; messages?: Array<{ role: string; content: string }> }) {
    const full = `${request.prompt ?? ""} ${request.messages?.[0]?.content ?? ""}`;
    if (full.includes("公务来源问答助手")) {
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "根据 [来源src1]，截止日期是 2026-12-15。" };
      return;
    }
    if (full.includes("公务回复改写助手")) {
      yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" },
        delta: JSON.stringify({
          suggestions: [
            { tone: "concise", body: "好的，12月15日前回复。" },
            { tone: "polite", body: "您好，收到您的邮件，我们将在12月15日前回复您。" },
            { tone: "action", body: "下一步：12月10日前准备材料，12月15日前发出回复。" }
          ]
        })
      };
      return;
    }
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "默认回复" };
  }
};

describe.sequential("P3.2 自然语言问来源与建议回复", () => {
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
      email: `workask-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "公务主人"
    }).expect(201);
    user = registered.body.user;
    await repository.prisma.userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "work_general",
      allowedModesJson: JSON.stringify(["general", "work"]), status: "active",
      startsAt: new Date(Date.now() - 1000), source: "work-ask-e2e"
    } });
    // 授权
    await http().post("/api/work/consents").set(as(user.id)).send({
      subjectType: "user", subjectId: user.id, purpose: "chat_samples", mode: "work",
      scope: { sources: "self" }, evidence: { statement: "测试授权" }
    }).expect(201);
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

  it("导入来源后用自然语言提问，回答带引用", async () => {
    const source = await http().post("/api/work/sources").set(as(user.id)).send({
      kind: "email", provider: "manual", consentRecordId: (await repository.prisma.consentRecord.findFirstOrThrow({ where: { userId: user.id } })).id,
      sender: "客户", subject: "季度预算", content: "请在 2026-12-15 前回复季度预算确认。", metadata: {}, receivedAt: new Date().toISOString()
    }).expect(201);
    const result = (await http().post("/api/work/sources/ask").set(as(user.id)).send({
      query: "预算确认"
    }).expect(201)).body;
    expect(result.answer).toContain("2026-12-15");
    expect(result.citations.length).toBeGreaterThan(0);
    expect(result.citations[0].sourceId).toBe(source.body.id);
  });

  it("找不到匹配时诚实返回空引用", async () => {
    const result = (await http().post("/api/work/sources/ask").set(as(user.id)).send({
      query: "完全无关的关键词 xyzabc"
    }).expect(201)).body;
    expect(result.answer).toContain("没有");
    expect(result.citations).toHaveLength(0);
  });

  it("草稿生成后能获取 3 个建议回复", async () => {
    const source = await repository.prisma.sourceItem.findFirstOrThrow({ where: { userId: user.id } });
    const draft = await http().post("/api/work/drafts").set(as(user.id)).send({
      sourceItemId: source.id, recipient: "client@example.com"
    }).expect(201);
    const suggestions = (await http().post(`/api/work/drafts/${draft.body.id}/suggestions`).set(as(user.id)).expect(201)).body;
    expect(suggestions.suggestions).toHaveLength(3);
    expect(suggestions.suggestions[0].tone).toBe("concise");
  });
});
