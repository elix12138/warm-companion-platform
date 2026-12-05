import { Body, Controller, Get, Inject, Param, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { WorkService } from "./work.service.js";
import { ChannelsService } from "./channels.service.js";

@Controller("work")
export class WorkController {
  constructor(
    @Inject(WorkService) private readonly work: WorkService,
    @Inject(ChannelsService) private readonly channels: ChannelsService
  ) {}

  @Get("consents") consents(@CurrentUser() user: AuthenticatedUser) { return this.work.listConsents(user); }
  @Post("consents") grantConsent(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.work.grantConsent(user, body); }
  @Post("consents/:id/revoke") revokeConsent(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    return this.work.revokeConsent(user, id, body);
  }

  @Get("sources") sources(@CurrentUser() user: AuthenticatedUser) { return this.work.listSources(user); }
  @Post("sources") importSource(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.work.importSource(user, body); }
  @Post("sources/ask") askSources(@CurrentUser() user: AuthenticatedUser, @Body() body: { query: string }) {
    return this.work.askSources(user, body);
  }

  @Get("style-versions") styles(@CurrentUser() user: AuthenticatedUser) { return this.work.listStyles(user); }
  @Post("style-versions") createStyle(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.work.createStyle(user, body); }
  @Post("style-versions/:id/publish") publishStyle(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.work.publishStyle(user, id);
  }

  @Get("drafts") drafts(@CurrentUser() user: AuthenticatedUser) { return this.work.listDrafts(user); }
  @Post("drafts") createDraft(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.work.createDraft(user, body); }
  @Post("drafts/:id/revisions") patchDraft(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    return this.work.patchDraft(user, id, body);
  }
  @Post("drafts/:id/suggestions") suggestReplies(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.work.suggestReplies(user, id);
  }
  @Post("drafts/:id/send") send(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    return this.work.requestSend(user, id, body);
  }

  @Get("tasks") tasks(@CurrentUser() user: AuthenticatedUser) { return this.work.listTasks(user); }
  @Post("tasks/extract") extractTasks(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.work.extractTasks(user, body); }
  @Post("tasks/:id/assessments") assess(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    return this.work.assessTask(user, id, body);
  }

  @Get("channels") listChannels(@CurrentUser() user: AuthenticatedUser) { return this.channels.list(user); }
  @Post("channels") upsertChannel(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { return this.channels.upsert(user, body); }
  @Post("channels/:id/test") testChannel(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) { return this.channels.test(user, id); }
}
