import {
  BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, Post
} from "@nestjs/common";
import { createTrainingDatasetSchema, createTrainingJobSchema } from "@warm/contracts";
import { VersionStateError } from "@warm/database";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { TrainingService } from "./training.service.js";

@Controller("studio/training")
export class TrainingController {
  constructor(@Inject(TrainingService) private readonly training: TrainingService) {}

  private async action<T>(operation: () => Promise<T | null>, missing: string): Promise<T> {
    try {
      const result = await operation();
      if (!result) throw new NotFoundException(missing);
      return result;
    } catch (error) {
      if (error instanceof VersionStateError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.training.list(user.id);
  }

  @Post("datasets")
  createDataset(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = createTrainingDatasetSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.action(() => this.training.createDataset(user.id, parsed.data), "数据集不存在");
  }

  @Post("jobs")
  createJob(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = createTrainingJobSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.action(() => this.training.createJob(user.id, parsed.data), "数据集版本或 Agent 不存在");
  }

  @Post("jobs/:id/recover")
  recover(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.action(() => this.training.recover(user.id, id), "训练任务不存在");
  }

  @Post("candidates/:id/evaluate")
  evaluate(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.action(() => this.training.evaluate(user.id, id), "模型候选不存在");
  }

  @Post("candidates/:id/publish")
  publish(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.action(() => this.training.publish(user.id, id), "模型候选不存在");
  }

  @Post("candidates/:id/review")
  review(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() body: { decision?: "approved" | "rejected"; reason?: string }
  ) {
    if (body?.decision !== "approved" && body?.decision !== "rejected") {
      throw new BadRequestException("decision 必须是 approved 或 rejected");
    }
    return this.action(() => this.training.review(user.id, id, { decision: body.decision ?? "approved", reason: body.reason }), "模型候选不存在");
  }
}
