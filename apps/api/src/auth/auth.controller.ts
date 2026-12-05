import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { AuthService } from "./auth.service.js";
import { AuditService } from "./audit.service.js";
import { CurrentUser } from "./current-user.decorator.js";
import { Public } from "./auth.guard.js";
import type { AuthenticatedUser, AuthRequest } from "./auth.types.js";

@Controller("auth")
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  @Public()
  @Post("register")
  register(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    return this.auth.register(body, response);
  }

  @Public()
  @HttpCode(200)
  @Post("login")
  login(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    return this.auth.login(body, response);
  }

  @Public()
  @HttpCode(200)
  @Post("zero-account")
  zeroAccount(@Res({ passthrough: true }) response: Response) {
    return this.auth.zeroAccount(response);
  }

  @HttpCode(200)
  @Post("logout")
  logout(@CurrentUser() user: AuthenticatedUser, @Req() request: AuthRequest, @Res({ passthrough: true }) response: Response) {
    return this.auth.logout(user, request, response);
  }

  @Get("me")
  me(@CurrentUser() user: AuthenticatedUser) {
    return { user };
  }

  @Get("audit/export")
  exportAudit(@CurrentUser() user: AuthenticatedUser) {
    return this.audit.export(user.workspaceId);
  }
}
