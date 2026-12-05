import { Inject, Injectable } from "@nestjs/common";
import { AUTH_STORE, type AuditDetails, type AuditInput, type AuthStore } from "./auth.types.js";

const SECRET_KEY = /password|token|cookie|secret|credential|authorization/i;

@Injectable()
export class AuditService {
  constructor(@Inject(AUTH_STORE) private readonly store: AuthStore) {}

  async record(input: AuditInput): Promise<void> {
    const details: AuditDetails = {};
    for (const [key, value] of Object.entries(input.details ?? {}).slice(0, 24)) {
      if (SECRET_KEY.test(key)) continue;
      details[key] = typeof value === "string" ? value.slice(0, 300) : value;
    }
    await this.store.appendAudit({
      action: input.action.slice(0, 120),
      actorUserId: input.actorUserId ?? null,
      workspaceId: input.workspaceId ?? null,
      targetType: input.targetType?.slice(0, 80) ?? null,
      targetId: input.targetId?.slice(0, 160) ?? null,
      details
    });
  }

  /** 审计日志导出（企业合规）：返回当前工作区所有审计记录 */
  async export(workspaceId: string) {
    const rows = await this.store.listAudit(workspaceId);
    return rows.map((row) => ({
      id: row.id, action: row.action, actorUserId: row.actorUserId,
      targetType: row.targetType, targetId: row.targetId,
      details: row.details, createdAt: row.createdAt.toISOString()
    }));
  }
}
