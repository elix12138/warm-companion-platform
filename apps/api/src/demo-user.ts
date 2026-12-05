import { BadRequestException } from "@nestjs/common";
import { DEFAULT_USER_ID, DEMO_USER_IDS } from "@warm/contracts";

/** 仅用于本地演示的显式用户边界，不代表生产鉴权。 */
export function demoUserId(header?: string): string {
  const userId = header || DEFAULT_USER_ID;
  if (!(DEMO_USER_IDS as readonly string[]).includes(userId)) {
    throw new BadRequestException("未知的本地演示用户");
  }
  return userId;
}
