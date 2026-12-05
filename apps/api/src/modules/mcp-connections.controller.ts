import { Body, Controller, Delete, Get, Inject, Param, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { McpConnectionsService } from "./mcp-connections.service.js";

@Controller("mcp-connections")
export class McpConnectionsController {
  constructor(
    @Inject(McpConnectionsService) private readonly service: McpConnectionsService
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user);
  }

  @Post()
  async create(@CurrentUser() user: AuthenticatedUser, @Body() body: { name: string; baseUrl: string; apiKey?: string }) {
    return this.service.create(user, body);
  }

  @Delete(":id")
  async remove(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.service.remove(user, id);
  }

  @Get(":id/tools")
  async remoteTools(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.service.listRemoteTools(user, id);
  }

  @Post(":id/test")
  async test(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.service.test(user, id);
  }

  @Post(":id/tools/enable")
  async enableTool(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: { toolName: string; agentId: string }
  ) {
    return this.service.enableTool(user, { connectionId: id, toolName: body.toolName, agentId: body.agentId });
  }

  @Post(":id/tools/disable")
  async disableTool(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: { toolName: string; agentId: string }
  ) {
    return this.service.disableTool(user, { connectionId: id, toolName: body.toolName, agentId: body.agentId });
  }
}
