import { BadRequestException, ConflictException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes } from "node:crypto";
import type { Response } from "express";
import { DEFAULT_USER_ID } from "@warm/contracts";
import { AuditService } from "./audit.service.js";
import { AuthConfig } from "./auth.config.js";
import { PasswordService } from "./password.service.js";
import {
  AUTH_STORE, toAuthenticatedUser,
  type AuthenticatedUser, type AuthMethod, type AuthRequest, type AuthStore, type UserRecord
} from "./auth.types.js";

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const normalizeEmail = (email: string) => email.trim().toLowerCase();

function objectBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequestException("请求体必须是对象");
  return body as Record<string, unknown>;
}

function credentials(body: unknown): { email: string; password: string } {
  const input = objectBody(body);
  if (typeof input.email !== "string" || typeof input.password !== "string") {
    throw new BadRequestException("必须提供邮箱和密码");
  }
  const email = normalizeEmail(input.email);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException("邮箱格式无效");
  if (input.password.length < 12 || input.password.length > 128 || Buffer.byteLength(input.password, "utf8") > 256) {
    throw new BadRequestException("密码必须为 12–128 个字符");
  }
  return { email, password: input.password };
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_STORE) private readonly store: AuthStore,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(AuthConfig) private readonly config: AuthConfig,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async register(body: unknown, response: Response): Promise<{ user: AuthenticatedUser }> {
    const input = objectBody(body);
    const { email, password } = credentials(input);
    if (typeof input.displayName !== "string" || !input.displayName.trim() || input.displayName.trim().length > 80) {
      throw new BadRequestException("显示名称必须为 1–80 个字符");
    }
    const displayName = input.displayName.trim();
    if (await this.store.findUserByEmail(email)) throw new ConflictException("邮箱已注册");
    const passwordHash = await this.passwords.hash(password);
    let user: UserRecord;
    try {
      user = await this.store.register({ email, passwordHash, displayName, workspaceName: `${displayName} 的工作空间` });
    } catch (error) {
      if ((error as { code?: unknown }).code === "P2002") throw new ConflictException("邮箱已注册");
      throw error;
    }
    const authenticated = toAuthenticatedUser(user);
    await this.audit.record({ action: "auth.registered", actorUserId: user.id, workspaceId: user.workspaceId, targetType: "user", targetId: user.id });
    await this.issueSession(user.id, response);
    return { user: authenticated };
  }

  async login(body: unknown, response: Response): Promise<{ user: AuthenticatedUser }> {
    const { email, password } = credentials(body);
    const user = await this.store.findUserByEmail(email);
    const valid = user?.passwordHash
      ? await this.passwords.verify(password, user.passwordHash)
      : await this.passwords.hash(password).then(() => false);
    if (!user || !valid) {
      await this.audit.record({
        action: "auth.login.denied", workspaceId: user?.workspaceId ?? null,
        targetType: user ? "user" : null, targetId: user?.id ?? null, details: { reason: "invalid_credentials" }
      });
      throw new UnauthorizedException("邮箱或密码错误");
    }
    await this.audit.record({ action: "auth.login.succeeded", actorUserId: user.id, workspaceId: user.workspaceId, targetType: "user", targetId: user.id });
    await this.issueSession(user.id, response);
    return { user: toAuthenticatedUser(user) };
  }

  async logout(user: AuthenticatedUser, request: AuthRequest, response: Response): Promise<{ loggedOut: true }> {
    const token = this.config.sessionToken(request);
    if (token) await this.store.revokeSession(hashToken(token), new Date());
    await this.audit.record({ action: "auth.logout", actorUserId: user.id, workspaceId: user.workspaceId, targetType: "user", targetId: user.id });
    response.setHeader("Set-Cookie", this.config.clearSessionCookie());
    return { loggedOut: true };
  }

  /**
   * 零账号登录（仅 local 部署 + ALLOW_ZERO_ACCOUNT=true）
   * 查找或创建本地默认用户 zero@local.dev，自动发 session cookie
   * Electron 桌面壳启动时调用，实现"打开即用"无需注册
   */
  async zeroAccount(response: Response): Promise<{ user: AuthenticatedUser; created: boolean }> {
    if (!this.config.allowLocalZeroAccount) {
      throw new UnauthorizedException("零账号模式未启用（需 local 部署 + ALLOW_ZERO_ACCOUNT=true）");
    }
    const email = "zero@local.dev";
    let user = await this.store.findUserByEmail(email);
    let created = false;
    if (!user) {
      const passwordHash = await this.passwords.hash(randomBytes(32).toString("hex"));
      user = await this.store.register({
        email, passwordHash, displayName: "本地用户", workspaceName: "本地工作空间"
      });
      created = true;
      await this.audit.record({ action: "auth.zero_account_created", actorUserId: user.id, workspaceId: user.workspaceId, targetType: "user", targetId: user.id });
    }
    await this.issueSession(user.id, response);
    await this.audit.record({ action: "auth.zero_account_login", actorUserId: user.id, workspaceId: user.workspaceId, targetType: "user", targetId: user.id });
    return { user: toAuthenticatedUser(user), created };
  }

  async authenticate(request: AuthRequest): Promise<{ user: AuthenticatedUser; method: AuthMethod }> {
    const testHeader = request.headers["x-user-id"];
    if (this.config.allowTestHeaders && typeof testHeader === "string" && testHeader) {
      const user = await this.store.findUserById(testHeader);
      if (!user) throw new UnauthorizedException("测试用户不存在");
      return { user: toAuthenticatedUser(user), method: "test-header" };
    }
    const token = this.config.sessionToken(request);
    if (token) {
      const session = await this.store.findSession(hashToken(token));
      if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
        throw new UnauthorizedException("会话无效或已过期");
      }
      const user = await this.store.findUserById(session.userId);
      if (!user) throw new UnauthorizedException("会话用户不存在");
      return { user: toAuthenticatedUser(user), method: "cookie" };
    }
    if (this.config.allowLocalDemoUser) {
      const user = await this.store.findUserById(DEFAULT_USER_ID);
      if (!user) throw new UnauthorizedException("本地演示用户不存在");
      return { user: toAuthenticatedUser(user), method: "local-demo" };
    }
    throw new UnauthorizedException("请先登录");
  }

  private async issueSession(userId: string, response: Response): Promise<void> {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + this.config.sessionTtlSeconds * 1000);
    await this.store.createSession({ tokenHash: hashToken(token), userId, expiresAt });
    response.setHeader("Set-Cookie", this.config.sessionCookie(token));
  }
}
