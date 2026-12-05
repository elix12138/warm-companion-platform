import { Body, Controller, Get, Inject, Param, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { EmotionalService } from "./emotional.service.js";

@Controller("emotional")
export class EmotionalController {
  constructor(@Inject(EmotionalService) private readonly emotional: EmotionalService) {}

  @Get("memories") memories(@CurrentUser() user: AuthenticatedUser) {
    return this.emotional.listMemories(user);
  }

  @Get("memories/export") exportMemories(@CurrentUser() user: AuthenticatedUser) {
    return this.emotional.exportMemories(user);
  }

  @Post("memories") proposeMemory(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.emotional.proposeMemory(user, body);
  }

  @Post("memories/:id/revisions") reviseMemory(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.emotional.reviseMemory(user, id, body);
  }

  @Post("memories/:id/review") reviewMemory(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.emotional.reviewMemory(user, id, body);
  }

  @Get("relationship-suggestions") suggestions(@CurrentUser() user: AuthenticatedUser) {
    return this.emotional.listSuggestions(user);
  }

  @Post("relationship-suggestions") createSuggestion(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.emotional.createSuggestion(user, body);
  }

  @Post("relationship-suggestions/:id/resolve") resolveSuggestion(
    @CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown
  ) {
    return this.emotional.resolveSuggestion(user, id, body);
  }
}
