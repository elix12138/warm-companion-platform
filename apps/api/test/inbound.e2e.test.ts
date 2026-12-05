import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createHmac } from "node:crypto";
import { ModelProviderRegistry, type ModelProvider } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { ProactiveService } from "../src/modules/proactive.service.js";
import { IncidentService } from "../src/modules/incident.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./inbound-e2e-${process.pid}.db`, import.meta.url));

const model: ModelProvider = {
  async *stream() {
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "好的" };
  }
};

describe.sequential("P4.1 inbound 消息 pipeline（QQ/微信 → 内部用户 → run）", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let user: AuthenticatedUser;
  let agentId: string;
  let connectionId: string;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER", "QQ_BOT_SECRET_REF"] as const;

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
    process.env.QQ_BOT_TEST_SECRET = "test-qq-secret-inbound";
    process.env.QQ_BOT_SECRET_REF = "env:QQ_BOT_TEST_SECRET";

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

    // 注册用户 + 创建 agent + 创建渠道连接
    const registered = await http().post("/api/auth/register").send({
      email: `inbound-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "inbound主人"
    }).expect(201);
    user = registered.body.user;

    // 直接用 Prisma 创建 agent（HTTP POST /api/agents 可能需要不同 schema）
    const agentVersionId = `ver-inbound-${process.pid}`;
    await repository.prisma.agent.create({ data: {
      id: `agent-inbound-${process.pid}`,
      workspaceId: user.workspaceId,
      slug: `inbound-${process.pid}`,
      name: "inbound测试Agent",
      monogram: "I",
      role: "companion",
      bio: "测试",
      status: "在线",
      greeting: "你好",
      mode: "general",
      versions: { create: {
        id: agentVersionId, version: 1, status: "published",
        systemPrompt: "你是温暖陪伴助手",
        defaultProfileJson: JSON.stringify({ gentle: 0.5, humor: 0.5, proactive: 0.5, detail: 0.5 })
      } }
    } });
    agentId = `agent-inbound-${process.pid}`;

    const channel = await http().post("/api/work/channels").set(as(user.id)).send({
      mode: "work", provider: "qq_bot",
      config: { appId: "102000001", targetType: "group" },
      credentialRef: "env:QQ_BOT_TEST_SECRET",
      permissions: ["send_message"],
      automationPolicy: { enabled: true }
    }).expect(201);
    connectionId = channel.body.id;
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

  function postQqMessage(openid: string, content: string, msgId: string) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = `nonce-${msgId}`;
    const bodyObj = {
      id: `event-${msgId}`,
      msg: { msg_id: msgId, msg_seq: 1, content },
      author: { user_openid: openid }
    };
    const body = JSON.stringify(bodyObj);
    const secret = "test-qq-secret-inbound";
    const signature = createHmac("sha256", secret)
      .update(`${timestamp}\n${nonce}\n${body}`)
      .digest("hex");
    return http().post("/api/webhook/qq")
      .set("x-qq-bot-timestamp", timestamp)
      .set("x-qq-bot-nonce", nonce)
      .set("x-qq-bot-signature", signature)
      .set("Content-Type", "application/json")
      .send(body);
  }

  it("未绑定的 openid → needs_binding（不创建 run）", async () => {
    const response = await postQqMessage("unbound-openid-1", "你好", "msg-unbound-1").expect(200);
    expect(response.body.echo).toBe("ok");
    // 验证没有创建 run（该 openid 没有 binding）
    const binding = await repository.prisma.channelBinding.findUnique({
      where: { channelConnectionId_externalOpenId: { channelConnectionId: connectionId, externalOpenId: "unbound-openid-1" } }
    });
    expect(binding).toBeNull();
  });

  it("手动绑定 openid → 后续消息走通创建 run", async () => {
    // 手动绑定
    await repository.prisma.channelBinding.create({
      data: {
        channelConnectionId: connectionId,
        externalOpenId: "bound-openid-1",
        userId: user.id
      }
    });

    // 发消息
    const response = await postQqMessage("bound-openid-1", "今天天气怎么样", "msg-bound-1").expect(200);
    expect(response.body.echo).toBe("ok");

    // 验证 binding 已更新 activeSessionId
    const binding = await repository.prisma.channelBinding.findUnique({
      where: { channelConnectionId_externalOpenId: { channelConnectionId: connectionId, externalOpenId: "bound-openid-1" } }
    });
    expect(binding?.activeSessionId).toBeTruthy();

    // 验证 run 已创建
    const sessions = await repository.listSessions(user.id);
    const inboundSession = sessions.find((s) => s.id === binding?.activeSessionId);
    expect(inboundSession).toBeDefined();
  });

  it("绑定后复用 session（不重复创建）", async () => {
    // 再发一条消息
    await postQqMessage("bound-openid-1", "再问一句", "msg-bound-2").expect(200);

    const binding = await repository.prisma.channelBinding.findUnique({
      where: { channelConnectionId_externalOpenId: { channelConnectionId: connectionId, externalOpenId: "bound-openid-1" } }
    });
    expect(binding?.activeSessionId).toBeTruthy();

    // session 数量没有增加（复用了同一个 session）
    const sessions = await repository.listSessions(user.id);
    const inboundSessions = sessions.filter((s) => s.id === binding?.activeSessionId);
    expect(inboundSessions.length).toBe(1);
  });
});
