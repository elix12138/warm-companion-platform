import {
  CanActivate, ExecutionContext, Inject, Injectable, SetMetadata, UnauthorizedException
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuditService } from "./audit.service.js";
import { AuthService } from "./auth.service.js";
import type { AuthRequest } from "./auth.types.js";

export const IS_PUBLIC_ROUTE = "auth:is-public";
export const Public = () => SetMetadata(IS_PUBLIC_ROUTE, true);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_ROUTE, [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest<AuthRequest>();
    try {
      const authenticated = await this.auth.authenticate(request);
      request.authUser = authenticated.user;
      request.authMethod = authenticated.method;
      return true;
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        await this.audit.record({ action: "auth.request.denied", details: { reason: "authentication_failed" } });
      }
      throw error;
    }
  }
}
