import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import type { Session } from "@warm/contracts";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { TelemetryService } from "../src/telemetry/telemetry.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./telemetry-e2e-${process.pid}.db`, import.meta.url));
const otlpFilePath = fileURLToPath(new URL(`./telemetry-e2e-${process.pid}.ndjson`, import.meta.url));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const model: ModelProvider = {
  async *stream() {
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "今天也慢慢来，我在这儿陪你。" };
    yield { type: "model.usage" as const, promptTokens: 123, completionTokens: 45 };
  }
};

describe.sequential("P2.1 Run 指标归因与 OTLP 文件导出", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let telemetry: TelemetryService;
  let user: AuthenticatedUser;
  let agentId: string;
  let session: Session;
  let runId: string;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER", "TELEMETRY_OTLP_FILE"] as const;

  async function waitForRun(id: string) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const run = await repository.prisma.run.findUniqueOrThrow({ where: { id } });
      if (["succeeded", "failed", "cancelled"].includes(run.status)) return run;
      await wait(30);
    }
    throw new Error("等待 Run 完成超时");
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
    process.env.TELEMETRY_OTLP_FILE = otlpFilePath;
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ModelProviderRegistry).useValue({ resolve: () => model })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    telemetry = app.get(TelemetryService);
    app.get(OutboxService).stop();
    const registered = await http().post("/api/auth/register").send({
      email: `telemetry-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "观测主人"
    }).expect(201);
    user = registered.body.user;
    await repository.prisma.userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "work_emotional",
      allowedModesJson: JSON.stringify(["general", "emotional"]), status: "active",
      startsAt: new Date(Date.now() - 1000), source: "telemetry-e2e"
    } });
    const agent = await repository.prisma.agent.create({ data: {
      workspaceId: user.workspaceId, slug: `telemetry-e2e-${process.pid}`, name: "观测助手", monogram: "测", role: "陪伴",
      bio: "测试", status: "在线", greeting: "我在", mode: "general",
      versions: { create: {
        version: 1, status: "published", systemPrompt: "温暖、真实地回应", modelProvider: "ollama", modelName: "qwen2.5:7b",
        modelConnectionId: "connection-local-ollama", defaultProfileJson: JSON.stringify({ gentle: 70, humor: 30, proactive: 50, detail: 50 })
      } }
    } });
    agentId = agent.id;
    session = (await http().post("/api/sessions").set(as(user.id)).send({ agentId }).expect(201)).body;
  });

  afterAll(async () => {
    if (app) await app.close();
    await Promise.all([testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`, otlpFilePath, `${otlpFilePath}-wal`].map((path) => rm(path, { force: true })));
    for (const key of env) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("真实 Run 完成后 Studio 详情返回非零 token、延迟与参考成本", async () => {
    const created = await http().post(`/api/sessions/${session.id}/messages`).set(as(user.id))
      .set("Idempotency-Key", crypto.randomUUID()).send({ content: "今天有点累，随便聊聊" }).expect(201);
    const finished = await waitForRun(created.body.runId);
    expect(finished.status, finished.error ?? undefined).toBe("succeeded");
    runId = finished.id;

    const detail = (await http().get(`/api/studio/runs/${runId}`).set(as(user.id)).expect(200)).body;
    expect(detail.usage).toMatchObject({
      promptTokens: 123, completionTokens: 45, turnCount: 1
    });
    expect(typeof detail.usage.latencyMs).toBe("number");
    expect(detail.usage.latencyMs).toBeGreaterThanOrEqual(0);
    expect(typeof detail.usage.costUsdEstimate).toBe("number");
    expect(detail.usage.costUsdEstimate).toBeGreaterThan(0);

    const usageEvents = repository.prisma.runEvent.findMany({ where: { runId, type: "model.usage" } });
    expect((await usageEvents)).toHaveLength(1);
  });

  it("导出 OTLP 文件成功且记录符合 NDJSON/OTLP 形状", async () => {
    const result = (await http().post(`/api/studio/runs/${runId}/export-trace`).set(as(user.id)).expect(201)).body;
    expect(result).toMatchObject({ exported: true, reason: "ok" });
    const { readFile } = await import("node:fs/promises");
    const content = await readFile(otlpFilePath, "utf8");
    const line = JSON.parse(content.trim().split("\n").at(-1)!);
    expect(line.resourceSpans[0].scopeSpans[0].spans[0].name).toBe("run/观测助手");
    const metricNames = line.resourceMetrics[0].scopeMetrics[0].metrics.map((metric: { name: string }) => metric.name);
    expect(metricNames).toContain("warm.run.prompt_tokens");
    expect(metricNames).toContain("warm.run.completion_tokens");
    expect(metricNames).toContain("warm.run.model_latency_ms");
  });

  it("模型未返回 usage 时显式标 N/A 而不是编造数字", async () => {
    const summary = telemetry.summarizeUsage([
      { type: "model.usage", payload: { stepId: null, ordinal: 1, promptTokens: null, completionTokens: null, latencyMs: 12 } }
    ]);
    expect(summary).toMatchObject({ promptTokens: null, completionTokens: null, turnCount: 1 });
    expect(summary.latencyMs).toBe(12);
    expect(telemetry.estimateCostUsd(summary)).toBeNull();
  });

  it("未配置导出路径时导出为 blocked 而不是写文件", async () => {
    const previous = process.env.TELEMETRY_OTLP_FILE;
    delete process.env.TELEMETRY_OTLP_FILE;
    try {
      const result = await telemetry.exportRun({
        runId, agentName: "观测助手", mode: "general", createdAt: new Date().toISOString(),
        completedAt: null, status: "succeeded",
        usage: { promptTokens: 1, completionTokens: 1, latencyMs: 1, turnCount: 1 }
      });
      expect(result.exported).toBe(false);
      expect(result.reason).toContain("blocked");
    } finally {
      process.env.TELEMETRY_OTLP_FILE = previous ?? "";
    }
  });
});
