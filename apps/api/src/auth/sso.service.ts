import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import type { Response } from "express";
import { AUTH_STORE, type AuthStore, type UserRecord } from "../auth/auth.types.js";
import { AuthConfig } from "../auth/auth.config.js";
import { AuditService } from "../auth/audit.service.js";
import { PasswordService } from "../auth/password.service.js";
import { toAuthenticatedUser } from "../auth/auth.types.js";

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * SSO 最小版（GitHub OAuth2）
 * 无 GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET 时诚实落 blocked
 * 不 mock 任何外部 OAuth2 流程
 */
@Injectable()
export class SsoService {
  private stateStore = new Map<string, { createdAt: number; provider: string }>();
  private readonly stateTtlMs = 10 * 60 * 1000; // 10 分钟

  constructor(
    @Inject(AUTH_STORE) private readonly store: AuthStore,
    @Inject(AuthConfig) private readonly config: AuthConfig,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** 检查 GitHub SSO 是否已配置 */
  isConfigured(): boolean {
    return Boolean(process.env.GITHUB_CLIENT_ID?.trim() && process.env.GITHUB_CLIENT_SECRET?.trim());
  }

  /** 1. 发起 GitHub OAuth2 登录：生成 state + 重定向 */
  startGitHub(): { redirectUrl: string; state: string } {
    if (!this.isConfigured()) {
      throw new UnauthorizedException("GitHub SSO 未配置（需 GITHUB_CLIENT_ID + GITHUB_CLIENT_SECRET）");
    }
    const state = randomBytes(16).toString("hex");
    this.stateStore.set(state, { createdAt: Date.now(), provider: "github" });
    // 清理过期 state
    for (const [key, value] of this.stateStore) {
      if (Date.now() - value.createdAt > this.stateTtlMs) this.stateStore.delete(key);
    }

    const params = new URLSearchParams({
      client_id: process.env.GITHUB_CLIENT_ID!,
      redirect_uri: `${this.config.appOrigin}/api/auth/sso/github/callback`,
      scope: "read:user user:email",
      state
    });
    return { redirectUrl: `https://github.com/login/oauth/authorize?${params}`, state };
  }

  /** 2. GitHub 回调：验证 state → 换 token → 获取用户 → 创建/查找用户 → 发 session */
  async handleGitHubCallback(code: string, state: string, response: Response): Promise<{ user: ReturnType<typeof toAuthenticatedUser> }> {
    if (!this.isConfigured()) {
      throw new UnauthorizedException("GitHub SSO 未配置");
    }
    // 验证 state（CSRF 防护）
    const stored = this.stateStore.get(state);
    if (!stored || Date.now() - stored.createdAt > this.stateTtlMs || stored.provider !== "github") {
      throw new UnauthorizedException("state 无效或已过期");
    }
    this.stateStore.delete(state);

    // 换 access_token
    const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID!,
        client_secret: process.env.GITHUB_CLIENT_SECRET!,
        code,
        redirect_uri: `${this.config.appOrigin}/api/auth/sso/github/callback`
      })
    });
    const tokenBody = await tokenResponse.json() as { access_token?: string; error?: string };
    if (!tokenResponse.ok || !tokenBody.access_token) {
      throw new UnauthorizedException(`GitHub token 换取失败：${tokenBody.error ?? "未知"}`);
    }

    // 获取用户信息
    const userResponse = await fetch("https://api.github.com/user", {
      headers: { Authorization: `Bearer ${tokenBody.access_token}`, Accept: "application/vnd.github.v3+json" }
    });
    if (!userResponse.ok) {
      throw new UnauthorizedException("GitHub 用户信息获取失败");
    }
    const ghUser = await userResponse.json() as { id: number; login: string; email: string | null; name: string | null };

    // 获取邮箱（可能需要单独请求）
    let email = ghUser.email;
    if (!email) {
      const emailResponse = await fetch("https://api.github.com/user/emails", {
        headers: { Authorization: `Bearer ${tokenBody.access_token}`, Accept: "application/vnd.github.v3+json" }
      });
      if (emailResponse.ok) {
        const emails = await emailResponse.json() as Array<{ email: string; primary: boolean; verified: boolean }>;
        email = emails.find((e) => e.primary && e.verified)?.email ?? emails[0]?.email ?? null;
      }
    }
    if (!email) {
      throw new UnauthorizedException("GitHub 用户没有公开邮箱，无法创建账号");
    }

    // 查找或创建用户
    const normalizedEmail = email.toLowerCase().trim();
    let user: UserRecord | null = await this.store.findUserByEmail(normalizedEmail);
    if (!user) {
      const passwordHash = await this.passwords.hash(randomBytes(32).toString("hex"));
      user = await this.store.register({
        email: normalizedEmail,
        passwordHash,
        displayName: ghUser.name ?? ghUser.login,
        workspaceName: `${ghUser.login} 的工作空间`
      });
      await this.audit.record({ action: "auth.sso.github_created", actorUserId: user.id, workspaceId: user.workspaceId, targetType: "user", targetId: user.id });
    }

    // 发 session cookie
    const sessionToken = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + this.config.sessionTtlSeconds * 1000);
    await this.store.createSession({ tokenHash: hashToken(sessionToken), userId: user.id, expiresAt });
    response.setHeader("Set-Cookie", this.config.sessionCookie(sessionToken));

    await this.audit.record({ action: "auth.sso.github_login", actorUserId: user.id, workspaceId: user.workspaceId, targetType: "user", targetId: user.id });
    return { user: toAuthenticatedUser(user) };
  }
}
