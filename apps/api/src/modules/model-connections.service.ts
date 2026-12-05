import { BadGatewayException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { ModelProviderRegistry } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import {
  profileSchema,
  type ConnectionTestResult,
  type ModelConnection,
  type VersionTestResult
} from "@warm/contracts";
import { AccessService } from "../auth/access.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";

@Injectable()
export class ModelConnectionsService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(ModelProviderRegistry) private readonly providers: ModelProviderRegistry,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  private provider(connection: ModelConnection, model = connection.defaultModel) {
    return this.providers.ollama({
      baseUrl: connection.baseUrl, model, temperature: connection.temperature,
      topP: connection.topP, numCtx: connection.numCtx,
      timeoutMs: connection.timeoutMs, keepAlive: connection.keepAlive
    });
  }

  private async requiredConnection(id: string) {
    const connection = await this.repository.getModelConnection(id);
    if (!connection) throw new NotFoundException("模型连接不存在");
    return connection;
  }

  async models(user: AuthenticatedUser, id: string) {
    await this.access.assertConnection(user, id, "connection.read");
    const connection = await this.requiredConnection(id);
    try {
      return await this.provider(connection).listModels();
    } catch (error) {
      throw new BadGatewayException(error instanceof Error ? error.message : "读取 Ollama 模型失败");
    }
  }

  async test(user: AuthenticatedUser, id: string): Promise<ConnectionTestResult> {
    await this.access.assertConnection(user, id, "connection.read", { newAction: true });
    const connection = await this.requiredConnection(id);
    const startedAt = Date.now();
    try {
      const models = await this.provider(connection).listModels();
      const latencyMs = Date.now() - startedAt;
      await this.repository.recordConnectionHealth(id, { status: "connected", latencyMs, error: null });
      return { ok: true, status: "connected", latencyMs, models, error: null, checkedAt: new Date().toISOString() };
    } catch (reason) {
      const latencyMs = Date.now() - startedAt;
      const error = reason instanceof Error ? reason.message : "Ollama 连接失败";
      await this.repository.recordConnectionHealth(id, { status: "error", latencyMs, error });
      return { ok: false, status: "error", latencyMs, models: [], error, checkedAt: new Date().toISOString() };
    }
  }

  async testVersion(user: AuthenticatedUser, id: string): Promise<VersionTestResult> {
    await this.access.assertAgentVersion(user, id, "studio.write", { newAction: true });
    const version = await this.repository.getAgentVersion(id);
    if (!version) throw new NotFoundException("Agent 版本不存在");
    const provider = this.providers.resolve({
      provider: version.modelProvider, modelName: version.modelName, connection: version.modelConnection
    });
    const startedAt = Date.now();
    try {
      let content = "";
      for await (const chunk of provider.stream({
        prompt: "你好，请用一句话介绍你能怎样陪伴我。",
        systemPrompt: version.systemPrompt,
        messages: [{ role: "user", content: "你好，请用一句话介绍你能怎样陪伴我。" }],
        agentSlug: "studio-test", agentName: "Studio 版本测试",
        profile: profileSchema.parse(JSON.parse(version.defaultProfileJson))
      })) {
        if (chunk.type === "message.delta") content += chunk.delta;
        if (chunk.type === "tool.call") throw new Error("版本测试不执行工具调用");
      }
      if (!content.trim()) throw new Error("模型没有返回可显示的文本");
      return {
        content, modelProvider: version.modelProvider, modelName: version.modelName,
        latencyMs: Date.now() - startedAt
      };
    } catch (error) {
      throw new BadGatewayException(error instanceof Error ? error.message : "版本测试失败");
    }
  }

  async health(user: AuthenticatedUser) {
    await this.access.authorize(user, "connection.read");
    let database = "ok";
    try {
      await this.repository.prisma.$queryRaw`SELECT 1`;
    } catch {
      database = "error";
    }
    const ids = await this.access.listConnectionIds(user);
    const [connection] = (await this.repository.listModelConnections()).filter((item) => ids.has(item.id));
    const ollama = connection ? await this.test(user, connection.id) : null;
    return {
      status: database === "ok" && ollama?.ok ? "ok" : "degraded",
      provider: "ollama", database: "sqlite", databaseStatus: database,
      ollama: ollama ?? { status: "unconfigured", ok: false },
      timestamp: new Date().toISOString()
    };
  }
}
