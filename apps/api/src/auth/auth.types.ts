import type { Request } from "express";

export const AUTH_STORE = Symbol("AUTH_STORE");

export type AuthMethod = "cookie" | "test-header" | "local-demo";

export interface UserRecord {
  id: string;
  email?: string | null;
  passwordHash?: string | null;
  displayName: string;
  workspaceId: string;
}

export interface AuthenticatedUser {
  id: string;
  email: string | null;
  displayName: string;
  workspaceId: string;
}

export interface AuthSessionRecord {
  tokenHash: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface MembershipRecord {
  workspaceId: string;
  userId: string;
  role: string;
  revokedAt: Date | null;
}

export interface EntitlementRecord {
  userId: string;
  planCode: string;
  allowedModesJson: string;
  status: string;
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface ConsentRecord {
  userId: string;
  purpose: string;
  mode: string;
  grantedAt: Date;
  revokedAt: Date | null;
  expiresAt?: Date | null;
}

export type AuditDetails = Record<string, string | number | boolean | null>;

export interface AuditInput {
  action: string;
  actorUserId?: string | null;
  workspaceId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  details?: AuditDetails;
}

export interface RegisterRecordInput {
  email: string;
  passwordHash: string;
  displayName: string;
  workspaceName: string;
}

export interface AuthStore {
  findUserById(id: string): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  register(input: RegisterRecordInput): Promise<UserRecord>;
  createSession(input: { tokenHash: string; userId: string; expiresAt: Date }): Promise<void>;
  findSession(tokenHash: string): Promise<AuthSessionRecord | null>;
  revokeSession(tokenHash: string, revokedAt: Date): Promise<void>;
  findMembership(workspaceId: string, userId: string): Promise<MembershipRecord | null>;
  listEntitlements(userId: string): Promise<EntitlementRecord[]>;
  findConsent(userId: string, purpose: string, mode: string): Promise<ConsentRecord | null>;
  appendAudit(input: AuditInput): Promise<void>;
  listAudit(workspaceId: string): Promise<Array<{
    id: string; action: string; actorUserId: string | null;
    targetType: string | null; targetId: string | null;
    details: Record<string, unknown>; createdAt: Date;
  }>>;
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  authMethod?: AuthMethod;
}

export function toAuthenticatedUser(user: UserRecord): AuthenticatedUser {
  return {
    id: user.id,
    email: user.email ?? null,
    displayName: user.displayName,
    workspaceId: user.workspaceId
  };
}
