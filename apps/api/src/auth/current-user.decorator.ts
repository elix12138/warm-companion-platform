import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { AuthenticatedUser, AuthRequest } from "./auth.types.js";

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    if (!request.authUser) throw new Error("CurrentUser 必须在认证守卫之后使用");
    return request.authUser;
  }
);
