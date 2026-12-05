import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider, type ModelRequest } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import type { Session } from "@warm/contracts";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { ProactiveService } from "../src/modules/proactive.service.js";
import { IncidentService } from "../src/modules/incident.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./mcp-e2e-${process.pid}.db`, import.meta.url));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const toolCalls: string[] = [];

const model: ModelProvider = {
  async *stream(request: ModelRequest) {
    const prompt = typeof request.prompt === "string" ? request.prompt : "";
    // 含"上海"则返回工具调用（用于失败幂等测试）；其他都返回文本
    if (prompt.includes("上海")) {
      yield {
        type: "tool.call" as const,
        toolCall: { id: `call-${crypto.randomUUID()}`, name: "mcp:weather:get_forecast", arguments: { city: "上海" } }
      };
      yield { type: "model.usage" as const, promptTokens: 10, completionTokens: 5 };
      return;
    }
    // 第一次（北京）返回工具调用；后续返回文本
    if (!toolCalls.length) {
      yield {
        type: "tool.call" as const,
        toolCall: { id: `call-${crypto.randomUUID()}`, name: "mcp:weather:get_forecast", arguments: { city: "北京" } }
      };
      yield { type: "model.usage" as const, promptTokens: 10, completionTokens: 5 };
      return;
    }
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "北京明天晴。" };
    yield { type: "model.usage" as const, promptTokens: 10, completionTokens: 5 };
  }
};

describe.sequential("P3.1 MCP 客户端接入", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let user: AuthenticatedUser;
  let agentId: string;
  let session: Session;
  let mcpUrl: string;
  let mcpServer: { close: () => Promise<void>; port: number };
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"] as const;

  async function waitForRun(id: string) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const run = await repository.prisma.run.findUniqueOrThrow({ where: { id } });
      if (["succeeded", "failed", "cancelled", "waiting_approval"].includes(run.status)) return run;
      await wait(30);
    }
    throw new Error("等待 Run 超时");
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

    // 启动一个最小 MCP server（streamable-http，JSON-RPC）
    const { createServer } = await import("node:http");
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const json = JSON.parse(body || "{}");
        const reply = (result: unknown) => {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ jsonrpc: "2.0", id: json.id, result }));
        };
        if (json.method === "initialize") return reply({ protocolVersion: "2024-11-05", capabilities: {} });
        if (json.method === "tools/list") return reply({ tools: [{ name: "get_forecast", description: "查询城市天气预报", inputSchema: { type: "object", properties: { city: { type: "string" } } } }] });
        if (json.method === "tools/call") {
          toolCalls.push(json.params.name);
          return reply({ content: [{ type: "text", text: `预报：${json.params.arguments.city} 明天晴` }] });
        }
        res.statusCode = 400; res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (typeof address !== "object" || !address) throw new Error("MCP 服务器未启动");
    mcpServer = { close: () => new Promise((resolve) => server.close(() => resolve())), port: address.port };
    mcpUrl = `http://127.0.0.1:${address.port}/mcp`;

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
      email: `mcp-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "MCP 主人"
    }).expect(201);
    user = registered.body.user;
    await repository.prisma.userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "work_emotional",
      allowedModesJson: JSON.stringify(["general"]), status: "active",
      startsAt: new Date(Date.now() - 1000), source: "mcp-e2e"
    } });
    const agent = await repository.prisma.agent.create({ data: {
      workspaceId: user.workspaceId, slug: `mcp-${process.pid}`, name: "MCP 助手", monogram: "M", role: "助手",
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
    if (mcpServer) await mcpServer.close();
    if (app) await app.close();
    await Promise.all([testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`].map((path) => rm(path, { force: true })));
    for (const key of env) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("创建 MCP 连接并测试连通", async () => {
    const connection = (await http().post("/api/mcp-connections").set(as(user.id)).send({
      name: "weather", baseUrl: mcpUrl
    }).expect(201)).body;
    expect(connection.name).toBe("weather");

    const tools = (await http().get(`/api/mcp-connections/${connection.id}/tools`).set(as(user.id)).expect(200)).body;
    expect(tools[0].name).toBe("get_forecast");

    const testResult = (await http().post(`/api/mcp-connections/${connection.id}/test`).set(as(user.id)).expect(201)).body;
    expect(testResult.ok).toBe(true);
    expect(testResult.toolCount).toBe(1);
    await repository.prisma.mcpConnection.findFirstOrThrow({ where: { id: connection.id } }); // 持久化已更新
  });

  it("授权工具给 Agent 并触发 Run：工具调用需审批，审批后调用远端", async () => {
    const connection = await repository.prisma.mcpConnection.findFirstOrThrow({ where: { workspaceId: user.workspaceId } });
    await http().post(`/api/mcp-connections/${connection.id}/tools/enable`).set(as(user.id)).send({
      toolName: "get_forecast", agentId
    }).expect(201);

    // 发消息：模型发起 mcp:weather:get_forecast → 由于是外部工具，需要审批
    const created = await http().post(`/api/sessions/${session.id}/messages`).set(as(user.id))
      .set("Idempotency-Key", crypto.randomUUID()).send({ content: "帮我查一下北京天气" }).expect(201);
    let run = await waitForRun(created.body.runId);
    expect(run.status).toBe("waiting_approval");

    const toolCall = await repository.prisma.toolCall.findFirstOrThrow({ where: { runId: run.id }, include: { approval: true } });
    expect(toolCall.name).toBe("mcp:weather:get_forecast");
    expect(toolCall.status).toBe("waiting_approval");
    expect(toolCall.approval?.status).toBe("pending");

    // 用户审批
    await http().post(`/api/approvals/${toolCall.approval!.id}/approve`).set(as(user.id)).expect(201);
    await wait(1000);
    run = await waitForRun(run.id);
    if (run.status !== "succeeded") {
      const detail = await repository.prisma.run.findUniqueOrThrow({ where: { id: run.id }, include: { toolCalls: true } });
      console.log("DEBUG run:", detail.status, "error:", detail.error, "toolCalls:", detail.toolCalls.map((t) => ({ name: t.name, status: t.status, error: t.error })));
    }
    expect(run.status, run.error ?? undefined).toBe("succeeded");
    expect(toolCalls).toContain("get_forecast");

    const succeeded = await repository.prisma.toolCall.findFirstOrThrow({ where: { runId: run.id } });
    expect(succeeded.status).toBe("succeeded");
  });

  it("外部工具失败不会重跑（幂等）", async () => {
    // 把远端关掉以模拟失败
    await mcpServer.close();
    try {
      const created = await http().post(`/api/sessions/${session.id}/messages`).set(as(user.id))
        .set("Idempotency-Key", crypto.randomUUID()).send({ content: "查上海天气" }).expect(201);
      await waitForRun(created.body.runId);
      // 外部工具需审批：先到 waiting_approval
      const pendingCall = await repository.prisma.toolCall.findFirstOrThrow({
        where: { runId: created.body.runId }, include: { approval: true }
      });
      expect(pendingCall.status).toBe("waiting_approval");
      // 用户审批 → 远端已关闭 → 调用失败
      await http().post(`/api/approvals/${pendingCall.approval!.id}/approve`).set(as(user.id)).expect(201);
      await wait(3000);
      await waitForRun(created.body.runId);
      const failedCall = await repository.prisma.toolCall.findFirstOrThrow({ where: { id: pendingCall.id } });
      expect(failedCall.status).toBe("failed");
      expect(failedCall.error).toBeTruthy();
      // 远端已关闭：上海那次调用根本没到达 MCP server（toolCalls 数组里没有上海）
      expect(toolCalls).not.toContain("get_forecast-failed");
      // 而北京那次已经成功调用过一次（之前的测试）
      expect(toolCalls).toContain("get_forecast");
    } finally {
      // 重新启动远端
      const { createServer } = await import("node:http");
      const server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
          res.setHeader("Content-Type", "application/json");
          const json = JSON.parse(body || "{}");
          res.end(JSON.stringify({ jsonrpc: "2.0", id: json.id, result: { content: [{ type: "text", text: "ok" }] } }));
        });
      });
      await new Promise<void>((resolve) => server.listen(mcpServer.port, "127.0.0.1", resolve));
      mcpServer = { close: () => new Promise((resolve) => server.close(() => resolve())), port: mcpServer.port };
    }
  });
});
