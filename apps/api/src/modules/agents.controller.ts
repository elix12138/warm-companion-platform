import { Controller, Get, Inject } from "@nestjs/common";
import { companionTopics } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import { AccessService } from "../auth/access.service.js";
import { Public } from "../auth/auth.guard.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { ModelConnectionsService } from "./model-connections.service.js";

@Controller()
export class AgentsController {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(ModelConnectionsService) private readonly connections: ModelConnectionsService,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  @Get("agents")
  async listAgents(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "workspace.read");
    const ids = await this.access.listAgentIds(user);
    return (await this.repository.listAgents()).filter((agent) => ids.has(agent.id));
  }

  @Get("topics")
  async listTopics(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "workspace.read");
    return companionTopics;
  }

  @Public()
  @Get("health")
  async health() {
    const checks: Record<string, "ok" | "fail"> = {};
    try {
      await this.repository.prisma.$queryRaw`SELECT 1`;
      checks.db = "ok";
    } catch {
      checks.db = "fail";
    }
    try {
      const ollamaUrl = process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434";
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(new URL("/api/tags", ollamaUrl), { signal: controller.signal });
      clearTimeout(timer);
      checks.ollama = res.ok ? "ok" : "fail";
    } catch {
      checks.ollama = "fail";
    }
    const allOk = Object.values(checks).every((v) => v === "ok");
    return { status: allOk ? "ok" : "degraded", checks };
  }

  @Get("health/details")
  healthDetails(@CurrentUser() user: AuthenticatedUser) { return this.connections.health(user); }
}
