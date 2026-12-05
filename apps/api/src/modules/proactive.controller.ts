import { Body, Controller, Delete, Get, Inject, Param, Patch, Post } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { ProactiveService } from "./proactive.service.js";

@Controller("proactive")
export class ProactiveController {
  constructor(@Inject(ProactiveService) private readonly proactive: ProactiveService) {}

  @Get() list(@CurrentUser() user: AuthenticatedUser) {
    return this.proactive.list(user);
  }

  @Get("summary")
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.proactive.summary(user);
  }

  @Post() create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.proactive.create(user, body);
  }

  @Patch(":id") update(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string, @Body() body: unknown) {
    return this.proactive.update(user, id, body);
  }

  @Delete(":id") remove(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.proactive.remove(user, id);
  }
}
