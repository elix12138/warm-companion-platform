import { Controller, Get, Inject, Query, Redirect, Res, UnauthorizedException } from "@nestjs/common";
import type { Response } from "express";
import { SsoService } from "./sso.service.js";
import { AuthConfig } from "./auth.config.js";
import { Public } from "./auth.guard.js";

/**
 * SSO 最小版入口
 *   GET /api/auth/sso/github            → 302 跳 GitHub 授权页
 *   GET /api/auth/sso/github/callback   → 换 token、建 session、跳回前端
 * 未配置 GITHUB_CLIENT_ID / SECRET 时诚实返回 401 blocked，不 mock。
 */
@Controller("auth/sso")
export class SsoController {
  constructor(
    @Inject(SsoService) private readonly sso: SsoService,
    @Inject(AuthConfig) private readonly config: AuthConfig
  ) {}

  @Public()
  @Get("github")
  @Redirect()
  startGitHub() {
    const { redirectUrl } = this.sso.startGitHub();
    return { url: redirectUrl, statusCode: 302 };
  }

  @Public()
  @Get("github/callback")
  @Redirect()
  async githubCallback(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Res({ passthrough: true }) response: Response
  ) {
    if (!code || !state) {
      throw new UnauthorizedException("缺少 code 或 state 参数");
    }
    await this.sso.handleGitHubCallback(code, state, response);
    return { url: `${this.config.appOrigin}/`, statusCode: 302 };
  }
}
