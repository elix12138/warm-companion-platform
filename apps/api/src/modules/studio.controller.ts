import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, Patch, Post } from "@nestjs/common";
import {
  createSkillSchema, patchAgentVersionSchema, patchModelConnectionSchema,
  patchSkillVersionSchema
} from "@warm/contracts";
import { PlatformRepository, VersionStateError, parseJson, toApproval, toCitation, toEvent, toRun, toToolCall } from "@warm/database";
import { AccessService } from "../auth/access.service.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { ModelConnectionsService } from "./model-connections.service.js";
import { SkillEvaluationsService } from "./skill-evaluations.service.js";
import { McpConnectionsService } from "./mcp-connections.service.js";
import { TelemetryService } from "../telemetry/telemetry.service.js";

const studioRunInclude = {
  inputMessage: true, outputMessage: { include: { citations: true } }, agentVersion: { include: { agent: true } },
  session: { include: { agent: true, user: true } }, events: { orderBy: { seq: "asc" as const } },
  toolCalls: { orderBy: { createdAt: "asc" as const } }, approvals: { orderBy: { createdAt: "desc" as const } }
};

@Controller("studio")
export class StudioController {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(ModelConnectionsService) private readonly connections: ModelConnectionsService,
    @Inject(SkillEvaluationsService) private readonly skillEvaluations: SkillEvaluationsService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(TelemetryService) private readonly telemetry: TelemetryService,
    @Inject(McpConnectionsService) private readonly mcp: McpConnectionsService
  ) {}

  private async versionAction<T>(action: () => Promise<T | null>): Promise<T> {
    try {
      const result = await action();
      if (!result) throw new NotFoundException("Agent 或版本不存在");
      return result;
    } catch (error) {
      if (error instanceof VersionStateError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Get("agents")
  async agents(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "studio.read");
    const ids = await this.access.listAgentIds(user);
    return (await this.repository.getStudioAgents()).filter((agent) => ids.has(agent.id));
  }

  @Get("connections")
  async listConnections(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "connection.read");
    const ids = await this.access.listConnectionIds(user);
    return (await this.repository.listModelConnections()).filter((connection) => ids.has(connection.id));
  }

  @Patch("connections/:id")
  async patchConnection(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = patchModelConnectionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertConnection(user, id, "connection.write", { newAction: true });
    const result = await this.repository.patchModelConnection(id, parsed.data);
    if (!result) throw new NotFoundException("模型连接不存在");
    return result;
  }

  @Get("connections/:id/models")
  models(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) { return this.connections.models(user, id); }

  @Post("connections/:id/test")
  testConnection(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) { return this.connections.test(user, id); }

  @Post("agents/:agentId/versions/:sourceId/draft")
  async createDraft(@CurrentUser() user: AuthenticatedUser, @Param("agentId") agentId: string, @Param("sourceId") sourceId: string) {
    await this.access.assertAgentVersion(user, sourceId, "studio.write", { newAction: true }, agentId);
    return this.versionAction(() => this.repository.createDraftVersion(agentId, sourceId));
  }

  @Patch("versions/:id")
  async patchVersion(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = patchAgentVersionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertAgentVersion(user, id, "studio.write", { newAction: true });
    if (parsed.data.modelConnectionId) {
      await this.access.assertConnection(user, parsed.data.modelConnectionId, "studio.write");
    }
    return this.versionAction(() => this.repository.patchDraftVersion(id, parsed.data));
  }

  @Post("versions/:id/publish")
  async publishVersion(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertAgentVersion(user, id, "studio.write", { newAction: true });
    return this.versionAction(() => this.repository.publishVersion(id));
  }

  @Post("versions/:id/archive")
  async archiveVersion(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertAgentVersion(user, id, "studio.write", { newAction: true });
    return this.versionAction(() => this.repository.archiveVersion(id));
  }

  @Post("agents/:agentId/versions/:sourceId/rollback")
  async rollback(@CurrentUser() user: AuthenticatedUser, @Param("agentId") agentId: string, @Param("sourceId") sourceId: string) {
    await this.access.assertAgentVersion(user, sourceId, "studio.write", { newAction: true }, agentId);
    return this.versionAction(() => this.repository.rollbackVersion(agentId, sourceId));
  }

  @Post("versions/:id/test")
  testVersion(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) { return this.connections.testVersion(user, id); }

  @Get("agents/:agentId/skills")
  async skills(@CurrentUser() user: AuthenticatedUser, @Param("agentId") agentId: string) {
    await this.access.assertAgent(user, agentId, "studio.read");
    const result = await this.repository.getStudioSkills(agentId);
    if (!result) throw new NotFoundException("Agent 不存在");
    return result;
  }

  @Post("agents/:agentId/skills")
  async createSkill(@CurrentUser() user: AuthenticatedUser, @Param("agentId") agentId: string, @Body() body: unknown) {
    const parsed = createSkillSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertAgent(user, agentId, "studio.write", { newAction: true });
    return this.versionAction(() => this.repository.createSkill(agentId, parsed.data));
  }

  @Patch("skill-versions/:id")
  async patchSkillVersion(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = patchSkillVersionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertSkillVersion(user, id, "studio.write", { newAction: true });
    return this.versionAction(() => this.repository.patchSkillVersion(id, parsed.data));
  }

  @Post("skill-versions/:id/evaluate")
  evaluateSkill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.skillEvaluations.evaluate(user, id);
  }

  @Get("skill-versions/:id/evaluations")
  skillEvaluationHistory(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.skillEvaluations.regressionReport(user, id);
  }

  @Post("skill-versions/:id/archive")
  async archiveSkill(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertSkillVersion(user, id, "studio.write", { newAction: true });
    return this.versionAction(() => this.repository.archiveSkillVersion(id));
  }

  @Get("runs")
  async runs(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "studio.read");
    const rows = await this.repository.prisma.run.findMany({
      where: { userId: user.id, session: { user: { workspaceId: user.workspaceId } } },
      include: studioRunInclude, orderBy: { createdAt: "desc" }, take: 100
    });
    return rows.map((row) => ({
      ...toRun(row), agentName: row.agentVersion.agent.name, agentSlug: row.agentVersion.agent.slug,
      sessionAgentName: row.session.agent.name, sessionAgentSlug: row.session.agent.slug,
      userName: row.session.user.displayName, sessionTitle: row.session.title
    }));
  }

  @Get("runs/:id")
  async run(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertStudioRun(user, id);
    const row = await this.repository.getStudioRun(id);
    if (!row) throw new NotFoundException("Run 不存在");
    const events = row.events.map(toEvent);
    const usage = this.telemetry.summarizeUsage(events);
    // 解析 Run 冻结的执行快照，提取记忆版本（用于"永不丢记忆"信任展示）
    const snapshot = parseJson<{ memories?: Array<{ id: string; version: number; content: string; contentHash: string }> }>(
      row.executionSnapshotJson, {}
    );
    return {
      ...toRun(row), agentName: row.agentVersion.agent.name, agentSlug: row.agentVersion.agent.slug,
      sessionAgentName: row.session.agent.name, sessionAgentSlug: row.session.agent.slug,
      userName: row.session.user.displayName, sessionTitle: row.session.title,
      modelProvider: row.agentVersion.modelProvider, modelName: row.agentVersion.modelName,
      systemPrompt: row.agentVersion.systemPrompt,
      memories: snapshot.memories ?? [],
      input: { content: row.inputMessage.content, createdAt: row.inputMessage.createdAt },
      output: row.outputMessage ? {
        content: row.outputMessage.content, annotation: row.outputMessage.annotation,
        citations: row.outputMessage.citations.map(toCitation)
      } : null,
      usage: {
        ...usage,
        costUsdEstimate: this.telemetry.estimateCostUsd(usage)
      },
      events,
      toolCalls: row.toolCalls.map(toToolCall), approvals: row.approvals.map(toApproval)
    };
  }

  @Post("runs/:id/export-trace")
  async exportRunTrace(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertStudioRun(user, id);
    const row = await this.repository.getStudioRun(id);
    if (!row) throw new NotFoundException("Run 不存在");
    const usage = this.telemetry.summarizeUsage(row.events.map(toEvent));
    const result = await this.telemetry.exportRun({
      runId: row.id, agentName: row.agentVersion.agent.name, mode: row.mode,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      status: row.status, usage
    });
    return result;
  }

  /** 编排视图：返回 Agent → Skills → MCP 工具 → 审批 → Outbox 的节点图 */
  @Get("flow-canvas")
  async flowCanvas(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "studio.read");
    const agentIds = await this.access.listAgentIds(user);
    const agents = (await this.repository.getStudioAgents()).filter((agent) => agentIds.has(agent.id));
    const nodes: Array<{
      id: string; label: string; type: "agent" | "skill" | "mcp" | "approval" | "outbox";
      status: string; version?: number; detail?: string;
    }> = [];
    const edges: Array<{ from: string; to: string }> = [];
    for (const agent of agents) {
      const latestVersion = agent.versions.find((v) => v.status === "published") ?? agent.versions[0];
      nodes.push({
        id: agent.id, label: agent.name, type: "agent",
        status: latestVersion?.status ?? "draft",
        version: latestVersion?.version,
        detail: latestVersion ? `${latestVersion.modelProvider}/${latestVersion.modelName}` : "未发布"
      });
      // Skills（独立端点）
      try {
        const skillsResult = await this.repository.getStudioSkills(agent.id);
        const uniqueSkills = new Map<string, { skillVersionId: string; name: string; version: number; status: string; rolloutPercent: number }>();
        for (const skill of skillsResult?.skills ?? []) {
          for (const sv of skill.versions) {
            if (!uniqueSkills.has(sv.skillVersionId)) {
              uniqueSkills.set(sv.skillVersionId, {
                skillVersionId: sv.skillVersionId, name: skill.name,
                version: sv.version, status: sv.status, rolloutPercent: sv.rolloutPercent
              });
            }
          }
        }
        for (const skill of uniqueSkills.values()) {
          nodes.push({
            id: skill.skillVersionId, label: skill.name, type: "skill",
            status: skill.status, version: skill.version,
            detail: skill.status === "canary" ? `灰度 ${skill.rolloutPercent}%` : "已发布"
          });
          edges.push({ from: agent.id, to: skill.skillVersionId });
        }
      } catch { /* 无 skills 时静默 */ }
      // MCP 工具
      if (latestVersion) {
        try {
          const mcpTools = await this.mcp.toolsForAgent(agent.id);
          for (const tool of mcpTools) {
            nodes.push({ id: tool.name, label: tool.description ?? tool.name, type: "mcp", status: "connected", detail: tool.name });
            edges.push({ from: agent.id, to: tool.name });
          }
        } catch { /* 无 MCP 连接时静默 */ }
      }
    }
    // 审批节点（全局一个）
    nodes.push({ id: "approval-gate", label: "人工审批门禁", type: "approval", status: "enabled", detail: "外发/发布前必须人工确认" });
    // Outbox 节点
    nodes.push({ id: "outbox", label: "Outbox 可控外发", type: "outbox", status: "enabled", detail: "7 态 + 5 分钟撤销窗口" });
    edges.push({ from: "approval-gate", to: "outbox" });
    return {
      nodes, edges,
      trustMarkers: {
        versionedAgents: true, canaryRollout: true, humanApproval: true, outboxCancellable: true
      }
    };
  }
}
