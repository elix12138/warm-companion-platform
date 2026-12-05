import { BadRequestException, Body, Controller, Get, Headers, Inject, NotFoundException, Param, Post } from "@nestjs/common";
import { createSessionSchema, sendMessageSchema } from "@warm/contracts";
import { IdempotencyConflictError, PlatformRepository } from "@warm/database";
import { createHash } from "node:crypto";
import { AccessService } from "../auth/access.service.js";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { RunsService } from "./runs.service.js";

@Controller("sessions")
export class SessionsController {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(RunsService) private readonly runs: RunsService,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser) {
    await this.access.authorize(user, "workspace.read");
    return this.repository.listSessions(user.id);
  }

  @Post()
  async create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = createSessionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertAgent(user, parsed.data.agentId, "run.write", { newAction: true });
    const session = await this.repository.createSession(user.id, parsed.data.agentId, parsed.data.title);
    if (!session) throw new NotFoundException("Agent 不存在");
    return session;
  }

  @Get(":id")
  async get(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    await this.access.assertSession(user, id, "run.read");
    const session = await this.repository.getSession(user.id, id);
    if (!session) throw new NotFoundException("会话不存在");
    return session;
  }

  @Post(":id/messages")
  async send(
    @CurrentUser() user: AuthenticatedUser,
    @Headers("idempotency-key") key: string | undefined,
    @Param("id") id: string,
    @Body() body: unknown
  ) {
    if (!key || key.length > 128) throw new BadRequestException("必须提供 1–128 字符的 Idempotency-Key");
    const parsed = sendMessageSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    await this.access.assertSession(user, id, "run.write", { newAction: true });
    const session = await this.repository.getSession(user.id, id);
    if (!session) throw new NotFoundException("会话不存在");
    const preference = await this.repository.getPreference(user.id, session.agentId, session.agentVersionId);
    const requestHash = createHash("sha256").update(JSON.stringify({ sessionId: id, ...parsed.data })).digest("hex");
    try {
      const result = await this.repository.createMessageRun({
        userId: user.id, sessionId: id, key, requestHash, content: parsed.data.content,
        effectiveProfile: preference!.effectiveProfile, responseKey: parsed.data.responseKey
      });
      if (!result) throw new NotFoundException("会话不存在");
      if (!result.reused) this.runs.start(result.runId);
      return result;
    } catch (error) {
      if (error instanceof IdempotencyConflictError) throw new BadRequestException(error.message);
      throw error;
    }
  }
}
