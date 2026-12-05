import { BadRequestException, Controller, Get, Headers, Inject, MessageEvent, NotFoundException, Param, Post, Query, Sse } from "@nestjs/common";
import { isTerminalRun } from "@warm/agent-core";
import { ApprovalStateError, PlatformRepository, toApproval, toEvent, toMessage, toRun, toToolCall } from "@warm/database";
import { RunsService } from "./runs.service.js";
import type { RunStatus } from "@warm/contracts";
import { Observable } from "rxjs";
import { AccessService } from "../auth/access.service.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Controller("runs")
export class RunsController {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(RunsService) private readonly runs: RunsService,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  @Get(":id")
  async get(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertRun(user, id, "run.read");
    const run = await this.repository.getRunForUser(user.id, id);
    if (!run) throw new NotFoundException("Run 不存在");
    return {
      ...toRun(run), inputMessage: run.inputMessage, outputMessage: run.outputMessage ? toMessage(run.outputMessage) : null,
      toolCalls: run.toolCalls.map(toToolCall), approvals: run.approvals.map(toApproval)
    };
  }

  @Post(":id/cancel")
  async cancel(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    const result = await this.runs.cancel(user.id, id);
    if (!result) throw new NotFoundException("Run 不存在");
    return result;
  }

  @Post(":id/resume")
  async resume(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    try {
      const result = await this.runs.resume(user.id, id);
      if (!result) throw new NotFoundException("Run 不存在");
      return result;
    } catch (error) {
      if (error instanceof ApprovalStateError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  @Sse(":id/events")
  events(
    @CurrentUser() user: AuthenticatedUser,
    @Headers("last-event-id") lastEventId: string | undefined,
    @Param("id") id: string,
    @Query("after") after?: string
  ): Observable<MessageEvent> {
    let cursor = Math.max(0, Number(after ?? lastEventId ?? 0) || 0);
    return new Observable((subscriber) => {
      let closed = false;
      const pump = async () => {
        await this.access.assertRun(user, id, "run.read");
        const initial = await this.repository.getRunForUser(user.id, id);
        if (!initial) { subscriber.error(new NotFoundException("Run 不存在")); return; }
        let idle = false;
        while (!closed) {
          const events = await this.repository.listEvents(id, cursor);
          for (const event of events) {
            cursor = event.seq;
            subscriber.next({ id: String(event.seq), type: event.type, data: JSON.stringify(toEvent(event)) });
          }
          const run = await this.repository.getRunForUser(user.id, id);
          if (!run) { subscriber.error(new NotFoundException("Run 不存在")); return; }
          if (isTerminalRun(run.status as RunStatus) && events.length === 0) {
            subscriber.next({ id: String(cursor), type: "close", data: JSON.stringify({ status: run.status }) });
            subscriber.complete();
            return;
          }
          if (idle && events.length === 0) subscriber.next({ id: String(cursor), type: "heartbeat", data: "{}" });
          idle = !idle;
          await wait(160);
        }
      };
      void pump().catch((error) => subscriber.error(error));
      return () => { closed = true; };
    });
  }
}

@Controller()
export class ApprovalsController {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(RunsService) private readonly runs: RunsService,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  @Get("me/approvals")
  async list(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "approval.read");
    return this.repository.listApprovals(user.id);
  }

  @Post("approvals/:id/approve")
  approve(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.decide(user.id, id, "approved");
  }

  @Post("approvals/:id/reject")
  reject(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.decide(user.id, id, "rejected");
  }

  private async decide(userId: string, id: string, decision: "approved" | "rejected") {
    try {
      const result = await this.runs.decideApproval(userId, id, decision);
      if (!result) throw new NotFoundException("审批不存在");
      return result;
    } catch (error) {
      if (error instanceof ApprovalStateError) throw new BadRequestException(error.message);
      throw error;
    }
  }
}
