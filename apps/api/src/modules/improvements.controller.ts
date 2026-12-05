import { BadRequestException, Body, Controller, Get, Inject, Param, Post } from "@nestjs/common";
import {
  createHumanReviewSchema, createImprovementCycleSchema, createImprovementDraftSchema,
  createQualitySignalSchema, transitionImprovementCycleSchema
} from "@warm/contracts";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { ImprovementsService } from "./improvements.service.js";

@Controller("studio/improvements")
export class ImprovementsController {
  constructor(@Inject(ImprovementsService) private readonly improvements: ImprovementsService) {}

  @Get()
  overview(@CurrentUser() user: AuthenticatedUser) {
    return this.improvements.overview(user);
  }

  @Post("signals")
  createSignal(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = createQualitySignalSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.improvements.createSignal(user, parsed.data);
  }

  @Post("cycles")
  createCycle(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = createImprovementCycleSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.improvements.createCycle(user, parsed.data);
  }

  @Post("cycles/:id/draft")
  createDraft(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = createImprovementDraftSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.improvements.createDraft(user, id, parsed.data);
  }

  @Post("cycles/:id/transitions")
  transition(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = transitionImprovementCycleSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.improvements.transition(user, id, parsed.data);
  }

  @Post("cycles/:id/reviews")
  createReview(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    const parsed = createHumanReviewSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.improvements.createReview(user, id, parsed.data);
  }
}
