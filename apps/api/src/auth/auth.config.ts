import { Injectable } from "@nestjs/common";
import type { Request } from "express";

export const SESSION_COOKIE = "warm_session";
const DEFAULT_ORIGIN = "http://localhost:5173";

function normalizedOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error("APP_ORIGIN 必须是有效的绝对 Origin"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("APP_ORIGIN 只能包含协议、主机和可选端口");
  }
  return url.origin;
}

@Injectable()
export class AuthConfig {
  readonly nodeEnv = process.env.NODE_ENV ?? "development";
  readonly deployment: "local" | "lan" | "public";
  readonly httpsEnabled: boolean;
  readonly appOrigin: string;
  readonly secureCookie: boolean;
  readonly allowTestHeaders: boolean;
  readonly allowLocalDemoUser: boolean;
  readonly allowLocalZeroAccount: boolean;
  readonly sessionTtlSeconds: number;

  constructor() {
    const deployment = process.env.DEPLOYMENT_ENV ?? (this.nodeEnv === "production" ? "public" : "local");
    if (!["local", "lan", "public"].includes(deployment)) throw new Error("DEPLOYMENT_ENV 必须是 local、lan 或 public");
    this.deployment = deployment as "local" | "lan" | "public";
    this.httpsEnabled = process.env.HTTPS_ENABLED === "true" || process.env.HTTPS === "true";
    const configuredOrigin = process.env.APP_ORIGIN ?? process.env.WEB_ORIGIN ?? (this.deployment === "public" ? "" : DEFAULT_ORIGIN);
    if (!configuredOrigin) throw new Error("public 部署必须配置 APP_ORIGIN");
    this.appOrigin = normalizedOrigin(configuredOrigin);
    if (this.deployment === "public" && !this.httpsEnabled) throw new Error("public 部署必须显式配置 HTTPS_ENABLED=true");
    if (this.deployment === "public" && new URL(this.appOrigin).protocol !== "https:") {
      throw new Error("public 部署的 APP_ORIGIN 必须使用 HTTPS");
    }
    if ((this.nodeEnv === "production" || this.deployment === "public") && process.env.ALLOW_TEST_USER_HEADERS === "true") {
      throw new Error("生产或 public 部署禁止 ALLOW_TEST_USER_HEADERS");
    }
    if ((this.nodeEnv === "production" || this.deployment === "public") && process.env.ALLOW_LOCAL_DEMO_USER === "true") {
      throw new Error("生产或 public 部署禁止 ALLOW_LOCAL_DEMO_USER");
    }
    this.secureCookie = this.deployment === "public" && this.httpsEnabled;
    this.allowTestHeaders = this.nodeEnv === "test" && process.env.ALLOW_TEST_USER_HEADERS === "true";
    this.allowLocalDemoUser = this.deployment === "local" && this.nodeEnv === "development" && process.env.ALLOW_LOCAL_DEMO_USER === "true";
    this.allowLocalZeroAccount = this.deployment === "local" && process.env.ALLOW_ZERO_ACCOUNT === "true";
    const configuredTtl = Number(process.env.AUTH_SESSION_TTL_SECONDS ?? 7 * 24 * 60 * 60);
    if (!Number.isSafeInteger(configuredTtl) || configuredTtl < 900 || configuredTtl > 30 * 24 * 60 * 60) {
      throw new Error("AUTH_SESSION_TTL_SECONDS 必须在 900 秒到 30 天之间");
    }
    this.sessionTtlSeconds = configuredTtl;
  }

  sessionToken(request: Request): string | null {
    const header = request.headers.cookie;
    if (!header) return null;
    for (const part of header.split(";")) {
      const separator = part.indexOf("=");
      if (separator < 0 || part.slice(0, separator).trim() !== SESSION_COOKIE) continue;
      const value = part.slice(separator + 1).trim();
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
    }
    return null;
  }

  sessionCookie(token: string): string {
    return this.cookieAttributes(`${SESSION_COOKIE}=${token}`, this.sessionTtlSeconds);
  }

  clearSessionCookie(): string {
    return `${this.cookieAttributes(`${SESSION_COOKIE}=`, 0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }

  private cookieAttributes(prefix: string, maxAge: number): string {
    return `${prefix}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${this.secureCookie ? "; Secure" : ""}`;
  }
}
