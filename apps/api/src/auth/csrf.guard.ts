import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuditService } from "./audit.service.js";
import { AuthConfig } from "./auth.config.js";
import { IS_PUBLIC_ROUTE } from "./auth.guard.js";
import type { AuthRequest } from "./auth.types.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(AuthConfig) private readonly config: AuthConfig,
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest<AuthRequest>();
    if (SAFE_METHODS.has(request.method) || request.authMethod !== "cookie") return true;
    if (request.headers.origin === this.config.appOrigin) return true;
    await this.audit.record({
      action: "security.csrf.denied", actorUserId: request.authUser?.id ?? null,
      workspaceId: request.authUser?.workspaceId ?? null, details: { reason: "origin_mismatch" }
    });
    throw new ForbiddenException("写请求 Origin 与 APP_ORIGIN 不匹配");
  }
}
