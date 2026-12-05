import { Inject, Injectable } from "@nestjs/common";
import { PlatformRepository, provisionWorkspace } from "@warm/database";
import type {
  AuditInput, AuthSessionRecord, AuthStore, ConsentRecord, EntitlementRecord,
  MembershipRecord, RegisterRecordInput, UserRecord
} from "./auth.types.js";

const SECRET_KEY = /password|token|cookie|secret|credential|authorization/i;

@Injectable()
export class PrismaAuthStore implements AuthStore {
  constructor(@Inject(PlatformRepository) private readonly repository: PlatformRepository) {}

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.repository.prisma.user.findUnique({ where: { id } });
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return this.repository.prisma.user.findFirst({ where: { email } });
  }

  async register(input: RegisterRecordInput): Promise<UserRecord> {
    return this.repository.prisma.$transaction(async (transaction) => {
      const workspace = await transaction.workspace.create({ data: { name: input.workspaceName }, select: { id: true } });
      const user = await transaction.user.create({ data: {
        email: input.email, passwordHash: input.passwordHash,
        displayName: input.displayName, workspaceId: workspace.id
      } });
      await transaction.workspaceMembership.create({ data: {
        workspaceId: workspace.id, userId: user.id, role: "owner"
      } });
      await provisionWorkspace(transaction, {
        workspaceId: workspace.id, userId: user.id,
        ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
        modelName: process.env.WARM_MODEL_NAME ?? "qwen2.5:7b",
        source: "self-service-registration"
      });
      return user;
    });
  }

  async createSession(input: { tokenHash: string; userId: string; expiresAt: Date }): Promise<void> {
    await this.repository.prisma.authSession.create({ data: input });
  }

  async findSession(tokenHash: string): Promise<AuthSessionRecord | null> {
    return this.repository.prisma.authSession.findUnique({ where: { tokenHash } });
  }

  async revokeSession(tokenHash: string, revokedAt: Date): Promise<void> {
    await this.repository.prisma.authSession.updateMany({ where: { tokenHash, revokedAt: null }, data: { revokedAt } });
  }

  async findMembership(workspaceId: string, userId: string): Promise<MembershipRecord | null> {
    return this.repository.prisma.workspaceMembership.findFirst({ where: { workspaceId, userId } });
  }

  async listEntitlements(userId: string): Promise<EntitlementRecord[]> {
    return this.repository.prisma.userEntitlement.findMany({ where: { userId } });
  }

  async findConsent(userId: string, purpose: string, mode: string): Promise<ConsentRecord | null> {
    return this.repository.prisma.consentRecord.findFirst({
      where: { userId, purpose, mode, revokedAt: null }, orderBy: { grantedAt: "desc" }
    });
  }

  async appendAudit(input: AuditInput): Promise<void> {
    const payload: NonNullable<AuditInput["details"]> = {};
    for (const [key, value] of Object.entries(input.details ?? {}).slice(0, 24)) {
      if (SECRET_KEY.test(key)) continue;
      payload[key] = typeof value === "string" ? value.slice(0, 300) : value;
    }
    await this.repository.prisma.auditRecord.create({ data: {
      actor: input.actorUserId ?? "system",
      actorUserId: input.actorUserId ?? null,
      workspaceId: input.workspaceId ?? null,
      action: input.action,
      mode: typeof input.details?.mode === "string" ? input.details.mode : "general",
      targetType: input.targetType ?? "system",
      targetId: input.targetId ?? "none",
      payloadJson: JSON.stringify(payload)
    } });
  }

  async listAudit(workspaceId: string) {
    const rows = await this.repository.prisma.auditRecord.findMany({
      where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 200
    });
    return rows.map((row) => ({
      id: row.id, action: row.action, actorUserId: row.actorUserId,
      targetType: row.targetType, targetId: row.targetId,
      details: JSON.parse(row.payloadJson) as Record<string, unknown>,
      createdAt: row.createdAt
    }));
  }
}
