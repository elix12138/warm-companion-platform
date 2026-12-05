import { BadGatewayException, BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { McpClient, type McpTool } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import type { ModelTool } from "@warm/contracts";
import { AccessService } from "../auth/access.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";

export interface McpConnectionView {
  id: string;
  name: string;
  baseUrl: string;
  status: string;
  latencyMs: number | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  enabledTools: string[];
  createdAt: string;
}

@Injectable()
export class McpConnectionsService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  private toView(row: {
    id: string; name: string; baseUrl: string; status: string; latencyMs: number | null;
    lastError: string | null; lastCheckedAt: Date | null; enabledToolsJson: string; createdAt: Date
  }): McpConnectionView {
    let enabledTools: string[] = [];
    try {
      const parsed = JSON.parse(row.enabledToolsJson);
      if (Array.isArray(parsed)) enabledTools = parsed.filter((item): item is string => typeof item === "string");
    } catch { enabledTools = []; }
    return {
      id: row.id, name: row.name, baseUrl: row.baseUrl, status: row.status,
      latencyMs: row.latencyMs, lastError: row.lastError,
      lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
      enabledTools, createdAt: row.createdAt.toISOString()
    };
  }

  async list(user: AuthenticatedUser): Promise<McpConnectionView[]> {
    await this.access.authorize(user, "connection.read");
    const rows = await this.repository.prisma.mcpConnection.findMany({
      where: { workspaceId: user.workspaceId }, orderBy: { createdAt: "asc" }
    });
    return rows.map((row) => this.toView(row));
  }

  async create(user: AuthenticatedUser, input: { name: string; baseUrl: string; apiKey?: string }) {
    await this.access.authorize(user, "connection.write", { newAction: true });
    if (!input.baseUrl.startsWith("http")) throw new BadRequestException("MCP 端点必须是 http(s) URL");
    const row = await this.repository.prisma.mcpConnection.create({ data: {
      workspaceId: user.workspaceId, name: input.name, baseUrl: input.baseUrl,
      apiKey: input.apiKey ?? null
    } });
    return this.toView(row);
  }

  async remove(user: AuthenticatedUser, id: string) {
    await this.access.authorize(user, "connection.write", { newAction: true });
    const row = await this.repository.prisma.mcpConnection.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!row) throw new NotFoundException("MCP 连接不存在");
    await this.repository.prisma.mcpConnection.delete({ where: { id } });
    return { removed: true };
  }

  private client(row: { baseUrl: string; apiKey: string | null }) {
    return new McpClient({ baseUrl: row.baseUrl, apiKey: row.apiKey ?? undefined, timeoutMs: 30_000 });
  }

  /** 列出远端可用工具（不持久化 enabledTools，只是给前端看有哪些） */
  async listRemoteTools(user: AuthenticatedUser, id: string): Promise<McpTool[]> {
    await this.access.authorize(user, "connection.read");
    const row = await this.repository.prisma.mcpConnection.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!row) throw new NotFoundException("MCP 连接不存在");
    try {
      return await this.client(row).listTools();
    } catch (error) {
      throw new BadGatewayException(error instanceof Error ? error.message : "MCP 工具列表获取失败");
    }
  }

  async test(user: AuthenticatedUser, id: string) {
    await this.access.authorize(user, "connection.read", { newAction: true });
    const row = await this.repository.prisma.mcpConnection.findFirst({ where: { id, workspaceId: user.workspaceId } });
    if (!row) throw new NotFoundException("MCP 连接不存在");
    const startedAt = Date.now();
    try {
      const tools = await this.client(row).listTools();
      const latencyMs = Date.now() - startedAt;
      await this.repository.prisma.mcpConnection.update({ where: { id }, data: {
        status: "connected", latencyMs, lastError: null, lastCheckedAt: new Date()
      } });
      return { ok: true, status: "connected", latencyMs, toolCount: tools.length, error: null, checkedAt: new Date().toISOString() };
    } catch (error) {
      const latencyMs = Date.now() - startedAt;
      const message = error instanceof Error ? error.message : "MCP 连接失败";
      await this.repository.prisma.mcpConnection.update({ where: { id }, data: {
        status: "error", latencyMs, lastError: message, lastCheckedAt: new Date()
      } });
      return { ok: false, status: "error", latencyMs, toolCount: 0, error: message, checkedAt: new Date().toISOString() };
    }
  }

  /** 让某个工具对该 Agent 可用：把 mcp:conn-name:tool-name 写入 AgentToolGrant */
  async enableTool(user: AuthenticatedUser, input: { connectionId: string; toolName: string; agentId: string }) {
    await this.access.authorize(user, "connection.write", { newAction: true });
    const connection = await this.repository.prisma.mcpConnection.findFirst({
      where: { id: input.connectionId, workspaceId: user.workspaceId }
    });
    if (!connection) throw new NotFoundException("MCP 连接不存在");
    const fullName = `mcp:${connection.name}:${input.toolName}`;
    await this.repository.prisma.agentToolGrant.upsert({
      where: { agentId_toolName: { agentId: input.agentId, toolName: fullName } },
      update: { enabled: true },
      create: { agentId: input.agentId, toolName: fullName, enabled: true }
    });
    return { toolName: fullName, enabled: true };
  }

  async disableTool(user: AuthenticatedUser, input: { connectionId: string; toolName: string; agentId: string }) {
    await this.access.authorize(user, "connection.write", { newAction: true });
    const connection = await this.repository.prisma.mcpConnection.findFirst({
      where: { id: input.connectionId, workspaceId: user.workspaceId }
    });
    if (!connection) throw new NotFoundException("MCP 连接不存在");
    const fullName = `mcp:${connection.name}:${input.toolName}`;
    await this.repository.prisma.agentToolGrant.deleteMany({ where: { agentId: input.agentId, toolName: fullName } });
    return { toolName: fullName, enabled: false };
  }

  /** 运行时调用远端 MCP 工具（由 PrismaToolExecutor 回调触发） */
  async call(name: string, args: Record<string, unknown>, abortSignal?: AbortSignal): Promise<unknown> {
    const [, connectionName, ...rest] = name.split(":");
    const toolName = rest.join(":");
    const connection = await this.repository.prisma.mcpConnection.findFirst({ where: { name: connectionName } });
    if (!connection) throw new Error(`MCP 连接不存在：${connectionName}`);
    const controller = new AbortController();
    abortSignal?.addEventListener("abort", () => controller.abort(abortSignal.reason));
    try {
      const client = new McpClient({
        baseUrl: connection.baseUrl, apiKey: connection.apiKey ?? undefined, timeoutMs: 60_000
      });
      const result = await client.callTool(toolName, args);
      if (result.isError) throw new Error(`远端工具返回错误：${JSON.stringify(result.content)}`);
      return result.content;
    } finally {
      controller.abort();
    }
  }

  /** 为某个 Agent 解析当前可用的所有外部工具（用于 Run 时注入到 executor） */
  async toolsForAgent(agentId: string): Promise<ModelTool[]> {
    const grants = await this.repository.prisma.agentToolGrant.findMany({
      where: { agentId, enabled: true, toolName: { startsWith: "mcp:" } }
    });
    const connections = await this.repository.prisma.mcpConnection.findMany({
      where: { id: { not: undefined } }
    });
    const tools: ModelTool[] = [];
    for (const grant of grants) {
      const [, connectionName, ...rest] = grant.toolName.split(":");
      const toolName = rest.join(":");
      const connection = connections.find((item) => item.name === connectionName);
      if (!connection) continue;
      tools.push({
        name: grant.toolName,
        description: `外部 MCP 工具（${connectionName}/${toolName}）；调用前需要用户审批`,
        parameters: { type: "object", properties: {}, additionalProperties: true }
      });
    }
    return tools;
  }
}
