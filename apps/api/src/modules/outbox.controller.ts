import { Controller, Get, Inject, NotFoundException, Param, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { OutboxService } from "./outbox.service.js";

@Controller("outbox")
export class OutboxController {
  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.outbox.list(user);
  }

  @Get("summary")
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.outbox.summary(user);
  }

  @Get(":id")
  async get(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    const message = await this.outbox.get(user, id);
    if (!message) throw new NotFoundException("Outbox 消息不存在");
    return message;
  }

  @Post(":id/cancel")
  async cancel(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    const message = await this.outbox.cancel(user, id);
    if (!message) throw new NotFoundException("Outbox 消息不存在");
    return message;
  }
}
