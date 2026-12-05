import { Inject, Injectable, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { AuthConfig } from "./auth.config.js";

@Injectable()
export class SecurityHeadersMiddleware implements NestMiddleware {
  constructor(@Inject(AuthConfig) private readonly config: AuthConfig) {}

  use(_request: Request, response: Response, next: NextFunction): void {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    response.setHeader("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    response.setHeader("Cache-Control", "no-store");
    if (this.config.secureCookie) response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    next();
  }
}
