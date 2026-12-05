import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, Patch, Post } from "@nestjs/common";
import { feedbackSchema, patchPreferenceSchema } from "@warm/contracts";
import { PlatformRepository } from "@warm/database";
import { AccessService } from "../auth/access.service.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";

@Controller()
export class PreferencesController {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  @Get("me/agents/:id/preference")
  async get(@CurrentUser() user: AuthenticatedUser, @Param("id") agentId: string) {
    await this.access.assertAgent(user, agentId, "run.read");
    const preference = await this.repository.getPreference(user.id, agentId);
    if (!preference) throw new NotFoundException("Agent 不存在");
    return preference;
  }

  @Patch("me/agents/:id/preference")
  async patch(@CurrentUser() user: AuthenticatedUser, @Param("id") agentId: string, @Body() body: unknown) {
    const parsed = patchPreferenceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertAgent(user, agentId, "run.write", { newAction: true });
    const preference = await this.repository.patchPreference(user.id, agentId, parsed.data.override);
    if (!preference) throw new NotFoundException("Agent 不存在");
    return preference;
  }

  @Post("messages/:id/feedback")
  async feedback(@CurrentUser() user: AuthenticatedUser, @Param("id") messageId: string, @Body() body: unknown) {
    const parsed = feedbackSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.authorize(user, "run.write", { newAction: true, targetType: "message", targetId: messageId });
    const preference = await this.repository.addFeedback(user.id, messageId, parsed.data.kind);
    if (!preference) throw new NotFoundException("只能反馈当前用户的助手回复");
    return preference;
  }
}
