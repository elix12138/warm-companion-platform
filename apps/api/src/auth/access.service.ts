import {
  ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException
} from "@nestjs/common";
import { PlatformRepository } from "@warm/database";
import { AuditService } from "./audit.service.js";
import {
  AUTH_STORE, toAuthenticatedUser,
  type AuthenticatedUser, type AuthStore, type EntitlementRecord
} from "./auth.types.js";

export type WorkspaceRole = "owner" | "admin" | "operator" | "caregiver" | "family";
export type AccessAction =
  | "workspace.read" | "run.read" | "run.write" | "approval.read" | "approval.write"
  | "knowledge.read" | "knowledge.write" | "training.read" | "training.write" | "training.publish"
  | "studio.read" | "studio.write" | "connection.read" | "connection.write" | "evaluation.write";

interface AccessOptions {
  newAction?: boolean;
  mode?: string;
  targetType?: string;
  targetId?: string | null;
}

const ROLES = new Set<WorkspaceRole>(["owner", "admin", "operator", "caregiver", "family"]);
const ELEVATED = new Set<WorkspaceRole>(["owner", "admin", "operator"]);
const ADMINISTRATORS = new Set<WorkspaceRole>(["owner", "admin"]);
const MODES = new Set(["general", "work", "emotional", "elder"]);

@Injectable()
export class AccessService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AUTH_STORE) private readonly store: AuthStore,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async authorize(user: AuthenticatedUser, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    try {
      const membership = await this.store.findMembership(user.workspaceId, user.id);
      if (!membership || membership.revokedAt || !ROLES.has(membership.role as WorkspaceRole)) {
        throw new ForbiddenException("当前用户不是有效的工作空间成员");
      }
      const role = membership.role as WorkspaceRole;
      if (!this.roleAllowed(role, action)) throw new ForbiddenException("当前工作空间角色无权执行该操作");
      if (options.newAction) await this.checkEntitlement(user.id, options.mode ?? "general");
    } catch (error) {
      await this.audit.record({
        action: "access.denied", actorUserId: user.id, workspaceId: user.workspaceId,
        targetType: options.targetType ?? null, targetId: options.targetId ?? null,
        details: { permission: action, mode: options.mode ?? null, reason: error instanceof Error ? error.message : "denied" }
      });
      throw error;
    }
    if (action !== "workspace.read" && !action.endsWith(".read")) {
      await this.audit.record({
        action: "access.granted", actorUserId: user.id, workspaceId: user.workspaceId,
        targetType: options.targetType ?? null, targetId: options.targetId ?? null,
        details: { permission: action, mode: options.mode ?? null }
      });
    }
  }

  async authorizeById(userId: string, action: AccessAction, options: AccessOptions = {}): Promise<AuthenticatedUser> {
    const user = await this.userById(userId);
    await this.authorize(user, action, options);
    return user;
  }

  async assertMode(userId: string, mode: string): Promise<void> {
    const user = await this.userById(userId);
    try {
      await this.checkEntitlement(userId, mode);
    } catch (error) {
      await this.audit.record({
        action: "entitlement.denied", actorUserId: userId, workspaceId: user.workspaceId,
        details: { mode, reason: error instanceof Error ? error.message : "denied" }
      });
      throw error;
    }
    await this.audit.record({ action: "entitlement.allowed", actorUserId: userId, workspaceId: user.workspaceId, details: { mode } });
  }

  async listAgentIds(user: AuthenticatedUser): Promise<Set<string>> {
    const rows = await this.repository.prisma.agent.findMany({
      where: { workspaceId: user.workspaceId }, select: { id: true }
    });
    return new Set(rows.map((row) => row.id));
  }

  async listConnectionIds(user: AuthenticatedUser): Promise<Set<string>> {
    const rows = await this.repository.prisma.agentVersion.findMany({
      where: { modelConnectionId: { not: null }, agent: { workspaceId: user.workspaceId } },
      select: { modelConnectionId: true }
    });
    return new Set(rows.flatMap((row) => row.modelConnectionId ? [row.modelConnectionId] : []));
  }

  async assertAgent(user: AuthenticatedUser, agentId: string, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    const agent = await this.repository.prisma.agent.findFirst({
      where: { id: agentId, workspaceId: user.workspaceId }, select: { id: true, mode: true }
    });
    if (!agent) return this.objectNotFound(user, "agent", agentId, "Agent 不存在");
    await this.authorize(user, action, {
      ...options, mode: options.mode ?? agent.mode, targetType: "agent", targetId: agentId
    });
  }

  async assertAgentForUser(userId: string, agentId: string, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    await this.assertAgent(await this.userById(userId), agentId, action, options);
  }

  async assertAgentVersion(
    user: AuthenticatedUser, versionId: string, action: AccessAction, options: AccessOptions = {}, agentId?: string
  ): Promise<void> {
    await this.authorize(user, action, { ...options, targetType: "agentVersion", targetId: versionId });
    const version = await this.repository.prisma.agentVersion.findFirst({
      where: { id: versionId, ...(agentId ? { agentId } : {}), agent: { workspaceId: user.workspaceId } }, select: { id: true }
    });
    if (!version) await this.objectNotFound(user, "agentVersion", versionId, "Agent 或版本不存在");
  }

  async assertSkillVersion(user: AuthenticatedUser, versionId: string, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    await this.authorize(user, action, { ...options, targetType: "skillVersion", targetId: versionId });
    const version = await this.repository.prisma.skillVersion.findFirst({
      where: { id: versionId, skill: { agent: { workspaceId: user.workspaceId } } }, select: { id: true }
    });
    if (!version) await this.objectNotFound(user, "skillVersion", versionId, "Skill 版本不存在");
  }

  async assertConnection(user: AuthenticatedUser, connectionId: string, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    await this.authorize(user, action, { ...options, targetType: "modelConnection", targetId: connectionId });
    const connection = await this.repository.prisma.agentVersion.findFirst({
      where: { modelConnectionId: connectionId, agent: { workspaceId: user.workspaceId } }, select: { id: true }
    });
    if (!connection) await this.objectNotFound(user, "modelConnection", connectionId, "模型连接不存在");
  }

  async assertRun(user: AuthenticatedUser, runId: string, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    const run = await this.repository.prisma.run.findFirst({
      where: { id: runId, userId: user.id }, select: { id: true, mode: true }
    });
    if (!run) return this.objectNotFound(user, "run", runId, "Run 不存在");
    await this.authorize(user, action, {
      ...options, mode: options.mode ?? run.mode, targetType: "run", targetId: runId
    });
  }

  async assertRunForUser(userId: string, runId: string, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    await this.assertRun(await this.userById(userId), runId, action, options);
  }

  async assertStudioRun(user: AuthenticatedUser, runId: string, action: AccessAction = "studio.read"): Promise<void> {
    await this.authorize(user, action, { targetType: "run", targetId: runId });
    const run = await this.repository.prisma.run.findFirst({
      where: { id: runId, userId: user.id, session: { user: { workspaceId: user.workspaceId } } }, select: { id: true }
    });
    if (!run) await this.objectNotFound(user, "run", runId, "Run 不存在");
  }

  async assertSession(user: AuthenticatedUser, sessionId: string, action: AccessAction, options: AccessOptions = {}): Promise<void> {
    const session = await this.repository.prisma.session.findFirst({
      where: { id: sessionId, userId: user.id }, select: { id: true, mode: true }
    });
    if (!session) return this.objectNotFound(user, "session", sessionId, "会话不存在");
    await this.authorize(user, action, {
      ...options, mode: options.mode ?? session.mode, targetType: "session", targetId: sessionId
    });
  }

  async assertApprovalForUser(userId: string, approvalId: string, options: AccessOptions = {}): Promise<void> {
    const user = await this.userById(userId);
    const approval = await this.repository.prisma.approval.findFirst({
      where: { id: approvalId, run: { userId } }, select: { id: true, run: { select: { mode: true } } }
    });
    if (!approval) return this.objectNotFound(user, "approval", approvalId, "审批不存在");
    await this.authorize(user, "approval.write", {
      ...options, mode: options.mode ?? approval.run.mode, targetType: "approval", targetId: approvalId
    });
  }

  async assertCareProfile(
    user: AuthenticatedUser,
    careProfileId: string,
    action: AccessAction = "run.read",
    options: AccessOptions & { admin?: boolean } = {}
  ) {
    const profile = await this.repository.prisma.careProfile.findFirst({
      where: { id: careProfileId, workspaceId: user.workspaceId, mode: "elder" },
      include: { memberships: { where: { userId: user.id, revokedAt: null } } }
    });
    if (!profile) return this.objectNotFound(user, "careProfile", careProfileId, "照护档案不存在");
    const own = profile.elderUserId === user.id;
    const membership = profile.memberships[0];
    if (!own && !membership) return this.objectNotFound(user, "careProfile", careProfileId, "照护档案不存在或未被授权");
    if (options.admin && !own && membership?.role !== "admin" && membership?.role !== "operator") {
      throw new ForbiddenException("只有老人本人或照护管理员可以修改照护设置");
    }
    await this.authorize(user, action, {
      ...options, mode: "elder", targetType: "careProfile", targetId: careProfileId
    });
    return profile;
  }

  async assertTask(user: AuthenticatedUser, taskId: string): Promise<void> {
    const task = await this.repository.prisma.task.findFirst({
      where: { id: taskId, userId: user.id }, select: { id: true, mode: true }
    });
    if (!task) return this.objectNotFound(user, "task", taskId, "任务不存在");
    await this.authorize(user, "run.write", { newAction: true, mode: task.mode, targetType: "task", targetId: taskId });
  }

  async assertMemory(user: AuthenticatedUser, memoryId: string): Promise<void> {
    const memory = await this.repository.prisma.memoryItem.findFirst({
      where: { id: memoryId, userId: user.id, deletedAt: null }, select: { id: true, mode: true }
    });
    if (!memory) return this.objectNotFound(user, "memory", memoryId, "记忆不存在");
    await this.authorize(user, "run.write", { newAction: true, mode: memory.mode, targetType: "memory", targetId: memoryId });
  }

  private async userById(userId: string): Promise<AuthenticatedUser> {
    const user = await this.store.findUserById(userId);
    if (!user) throw new UnauthorizedException("用户不存在");
    return toAuthenticatedUser(user);
  }

  private roleAllowed(role: WorkspaceRole, action: AccessAction): boolean {
    if (action === "connection.write" || action === "training.publish") return ADMINISTRATORS.has(role);
    if (action === "studio.read" || action === "studio.write" || action === "connection.read" || action === "evaluation.write") {
      return ELEVATED.has(role);
    }
    return true;
  }

  private async checkEntitlement(userId: string, mode: string): Promise<void> {
    if (!MODES.has(mode)) throw new ForbiddenException("未知运行模式");
    const entitlements = await this.store.listEntitlements(userId);
    const now = Date.now();
    if (!entitlements.some((entitlement) => this.entitlementAllows(entitlement, mode, now))) {
      throw new ForbiddenException("套餐未授权该模式或授权已过期");
    }
  }

  private entitlementAllows(entitlement: EntitlementRecord, mode: string, now: number): boolean {
    if (entitlement.status !== "active") return false;
    if (entitlement.startsAt && entitlement.startsAt.getTime() > now) return false;
    if (entitlement.endsAt && entitlement.endsAt.getTime() <= now) return false;
    try {
      const modes: unknown = JSON.parse(entitlement.allowedModesJson);
      return Array.isArray(modes) && modes.includes(mode);
    } catch {
      return false;
    }
  }

  private async objectNotFound(user: AuthenticatedUser, targetType: string, targetId: string, message: string): Promise<never> {
    await this.audit.record({
      action: "object.access.denied", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType, targetId, details: { reason: "not_in_scope" }
    });
    throw new NotFoundException(message);
  }
}

@Injectable()
export class ConsentService {
  constructor(
    @Inject(AUTH_STORE) private readonly store: AuthStore,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async assertActive(user: AuthenticatedUser, purpose: string, mode = "general"): Promise<void> {
    const consent = await this.store.findConsent(user.id, purpose, mode);
    const now = Date.now();
    const active = consent && !consent.revokedAt && consent.grantedAt.getTime() <= now
      && (!consent.expiresAt || consent.expiresAt.getTime() > now);
    if (!active) {
      await this.audit.record({
        action: "consent.denied", actorUserId: user.id, workspaceId: user.workspaceId,
        details: { purpose, mode, reason: "missing_or_inactive" }
      });
      throw new ForbiddenException("缺少有效授权或授权已撤销");
    }
    await this.audit.record({
      action: "consent.allowed", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "consent", details: { purpose, mode }
    });
  }
}
