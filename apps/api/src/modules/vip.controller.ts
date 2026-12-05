import { Controller, Get, Inject } from "@nestjs/common";
import { CurrentUser } from "../auth/current-user.decorator.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { VipService } from "./vip.service.js";

@Controller("vip")
export class VipController {
  constructor(@Inject(VipService) private readonly vip: VipService) {}

  @Get("overview")
  overview(@CurrentUser() user: AuthenticatedUser) {
    return this.vip.overview(user);
  }
}
