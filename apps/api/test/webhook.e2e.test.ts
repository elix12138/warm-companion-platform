import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createHmac, createHash } from "node:crypto";
import { ModelProviderRegistry, type ModelProvider } from "@warm/agent-core";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { ProactiveService } from "../src/modules/proactive.service.js";
import { IncidentService } from "../src/modules/incident.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./webhook-e2e-${process.pid}.db`, import.meta.url));

const model: ModelProvider = {
  async *stream() {
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "好的" };
  }
};

describe.sequential("P4.1 QQ/微信 webhook 连接器", () => {
  let app: INestApplication;
  let user: AuthenticatedUser;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER", "QQ_BOT_SECRET_REF", "WECHAT_TOKEN_REF"] as const;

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

    // 设置测试用 secret/token（指向环境变量）
    process.env.QQ_BOT_TEST_SECRET = "test-qq-secret-123";
    process.env.WECHAT_TEST_TOKEN = "test-wechat-token-456";
    process.env.QQ_BOT_SECRET_REF = "env:QQ_BOT_TEST_SECRET";
    process.env.WECHAT_TOKEN_REF = "env:WECHAT_TEST_TOKEN";

    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ModelProviderRegistry).useValue({ resolve: () => model })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    app.get(OutboxService).stop();
    app.get(ProactiveService).stop();
    await app.get(IncidentService).onModuleDestroy();

    const registered = await http().post("/api/auth/register").send({
      email: `webhook-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "webhook主人"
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

  it("QQ URL 验证：GET /webhook/qq 回显 echostr", async () => {
    const response = await http().get("/api/webhook/qq?echostr=hello-world").expect(200);
    expect(response.text).toBe("hello-world");
  });

  it("QQ 签名错误：POST /webhook/qq 401", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({ id: "event-1", msg: { msg_id: "msg-001", msg_seq: 1 } });
    const response = await http().post("/api/webhook/qq")
      .set("x-qq-bot-timestamp", timestamp)
      .set("x-qq-bot-nonce", "nonce-123")
      .set("x-qq-bot-signature", "wrong-signature")
      .send(body)
      .expect(401);
    expect(response.body.reason).toBe("signature_mismatch");
  });

  it("QQ 正确签名：POST /webhook/qq 200 + echo ok", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = "nonce-abc";
    const bodyObj = { id: "event-2", msg: { msg_id: "msg-002", msg_seq: 1 } };
    const body = JSON.stringify(bodyObj);
    const secret = "test-qq-secret-123";
    const signature = createHmac("sha256", secret)
      .update(`${timestamp}\n${nonce}\n${body}`)
      .digest("hex");
    const response = await http().post("/api/webhook/qq")
      .set("x-qq-bot-timestamp", timestamp)
      .set("x-qq-bot-nonce", nonce)
      .set("x-qq-bot-signature", signature)
      .set("Content-Type", "application/json")
      .send(body)
      .expect(200);
    expect(response.body.echo).toBe("ok");
  });

  it("QQ 重复 msg_id：第二次 POST 返回 duplicate", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = "nonce-def";
    const bodyObj = { id: "event-3", msg: { msg_id: "msg-003", msg_seq: 1 } };
    const body = JSON.stringify(bodyObj);
    const secret = "test-qq-secret-123";
    const signature = createHmac("sha256", secret)
      .update(`${timestamp}\n${nonce}\n${body}`)
      .digest("hex");
    // 第一次
    await http().post("/api/webhook/qq")
      .set("x-qq-bot-timestamp", timestamp)
      .set("x-qq-bot-nonce", nonce)
      .set("x-qq-bot-signature", signature)
      .set("Content-Type", "application/json")
      .send(body)
      .expect(200);
    // 第二次（同 msg_id+msg_seq）
    const dupResponse = await http().post("/api/webhook/qq")
      .set("x-qq-bot-timestamp", timestamp)
      .set("x-qq-bot-nonce", nonce)
      .set("x-qq-bot-signature", signature)
      .set("Content-Type", "application/json")
      .send(body)
      .expect(200);
    expect(dupResponse.body.echo).toBe("duplicate");
  });

  it("微信 URL 验证：GET /webhook/wechat 签名正确回显 echostr", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = "wx-nonce-1";
    const token = "test-wechat-token-456";
    const arr = [token, timestamp, nonce].sort();
    const signature = createHash("sha1").update(arr.join("")).digest("hex");
    const response = await http().get(`/api/webhook/wechat?signature=${signature}&timestamp=${timestamp}&nonce=${nonce}&echostr=wx-echostr`)
      .expect(200);
    expect(response.text).toBe("wx-echostr");
  });

  it("微信签名错误：GET /webhook/wechat 403", async () => {
    const response = await http().get("/api/webhook/wechat?signature=wrong&timestamp=123&nonce=x&echostr=y")
      .expect(403);
  });

  it("渠道创建：允许 qq_bot / wechat_mp provider", async () => {
    await http().post("/api/work/channels").set(as(user.id)).send({
      mode: "work", provider: "qq_bot",
      config: { appId: "102000001", targetType: "group" },
      credentialRef: "env:QQ_BOT_TEST_SECRET",
      permissions: ["send_message"],
      automationPolicy: { enabled: true }
    }).expect(201);
    await http().post("/api/work/channels").set(as(user.id)).send({
      mode: "work", provider: "wechat_mp",
      config: { appId: "wx1234567890" },
      credentialRef: "env:WECHAT_APP_SECRET",
      permissions: ["customer_service"],
      automationPolicy: { enabled: false }
    }).expect(201);
  });

  it("渠道创建：拒绝未知 provider", async () => {
    await http().post("/api/work/channels").set(as(user.id)).send({
      mode: "work", provider: "unknown_channel",
      config: {}, permissions: [], automationPolicy: { enabled: false }
    }).expect(400);
  });
});
