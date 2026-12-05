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
const testDatabase = fileURLToPath(new URL(`./speech-cloud-e2e-${process.pid}.db`, import.meta.url));

const model: ModelProvider = {
  async *stream() {
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "好的" };
  }
};

describe.sequential("P4.3 SiliconFlow 云端 CosyVoice2 TTS", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let elder: AuthenticatedUser;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER", "SILICONFLOW_API_KEY"] as const;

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
      email: `speech-cloud-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "语音主人"
    }).expect(201);
    elder = registered.body.user;

    // 授予 elder 权限
    await repository.prisma.userEntitlement.create({ data: {
      userId: elder.id, workspaceId: elder.workspaceId, planCode: "elder",
      allowedModesJson: JSON.stringify(["general", "elder"]), status: "active",
      startsAt: new Date(Date.now() - 1000), source: "speech-cloud-e2e"
    } });

    // 创建 care profile
    await http().post("/api/elder/profiles").set(as(elder.id)).send({
      displayName: "测试老人", timezone: "Asia/Shanghai",
      policy: { verificationTimeoutMs: 1000, acknowledgementTimeoutMs: 5000, maxVerificationAttempts: 2 }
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

  it("无 SILICONFLOW_API_KEY 时 TTS preflight 为 blocked", async () => {
    delete process.env.SILICONFLOW_API_KEY;
    const response = await http().get("/api/elder/speech/preflight").set(as(elder.id)).expect(200);
    expect(response.body.tts.status).toBe("blocked");
  });

  it("有 SILICONFLOW_API_KEY 时 TTS preflight 为 ready (cloud)", async () => {
    process.env.SILICONFLOW_API_KEY = "test-cloud-key-123";
    const response = await http().get("/api/elder/speech/preflight").set(as(elder.id)).expect(200);
    expect(response.body.tts.status).toBe("ready");
    expect(response.body.tts.device).toBe("cloud");
  });

  it("清除 SILICONFLOW_API_KEY 后 TTS 回到 blocked", async () => {
    delete process.env.SILICONFLOW_API_KEY;
    const response = await http().get("/api/elder/speech/preflight").set(as(elder.id)).expect(200);
    expect(response.body.tts.status).toBe("blocked");
  });
});
