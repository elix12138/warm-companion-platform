import { BadRequestException, Body, Controller, Delete, Get, Inject, NotFoundException, Param, Patch } from "@nestjs/common";
import { patchTaskSchema } from "@warm/contracts";
import { PlatformRepository } from "@warm/database";
import { AccessService } from "../auth/access.service.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";

@Controller()
export class MemoriesTasksController {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  @Get("me/memories")
  async memories(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "workspace.read");
    return this.repository.listMemories(user.id);
  }

  @Delete("me/memories/:id")
  async deleteMemory(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertMemory(user, id);
    const deleted = await this.repository.deleteMemory(user.id, id);
    if (!deleted) throw new NotFoundException("记忆不存在");
    return { deleted: true };
  }

  @Get("me/tasks")
  async tasks(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "workspace.read");
    return this.repository.listTasks(user.id);
  }

  @Patch("tasks/:id")
  async patchTask(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = patchTaskSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertTask(user, id);
    const task = await this.repository.patchTask(user.id, id, parsed.data.done);
    if (!task) throw new NotFoundException("任务不存在");
    return task;
  }
}
