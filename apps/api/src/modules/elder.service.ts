import {
  BadRequestException, ConflictException, Inject, Injectable, NotFoundException
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { IdempotencyConflictError, parseJson, PlatformRepository, Prisma, toTask } from "@warm/database";
import {
  carePolicySchema, confirmTranscriptSchema, createCareContactSchema, createCareMembershipSchema,
  createCareProfileSchema, createConsentSchema, elderTaskExtractSchema, patchCareProfileSchema,
  type CareContact, type CareMembership, type CareProfile, type CompanionTask, type ConsentRecord,
  type TaskAssessment
} from "@warm/contracts";
import type { z } from "zod";
import { AccessService } from "../auth/access.service.js";
import { AuditService } from "../auth/audit.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { RunsService } from "./runs.service.js";

const profileInclude = {
  memberships: { orderBy: { createdAt: "asc" as const } },
  contacts: { orderBy: [{ priority: "asc" as const }, { createdAt: "asc" as const }] }
};
type ProfileRow = Prisma.CareProfileGetPayload<{ include: typeof profileInclude }>;
type AssessmentRow = Prisma.TaskAssessmentGetPayload<Prisma.TaskAssessmentDefaultArgs>;
export type ElderTask = CompanionTask & { assessments: TaskAssessment[]; dedupeKey?: string | null };

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new BadRequestException(result.error.issues);
  return result.data;
}
function validTimezone(value: string): void {
  try { new Intl.DateTimeFormat("zh-CN", { timeZone: value }); }
  catch { throw new BadRequestException("时区无效"); }
}
function toProfile(row: ProfileRow) {
  const profile: CareProfile = {
    id: row.id, workspaceId: row.workspaceId, elderUserId: row.elderUserId, mode: "elder",
    displayName: row.displayName, timezone: row.timezone, status: row.status as CareProfile["status"],
    policyVersion: row.policyVersion, policy: carePolicySchema.parse(parseJson(row.policyJson, {})),
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString()
  };
  const memberships: CareMembership[] = row.memberships.map((member) => ({
    id: member.id, careProfileId: member.careProfileId, userId: member.userId,
    role: member.role as CareMembership["role"], createdAt: member.createdAt.toISOString(),
    revokedAt: member.revokedAt?.toISOString() ?? null
  }));
  const contacts: CareContact[] = row.contacts.map((contact) => ({
    id: contact.id, careProfileId: contact.careProfileId, userId: contact.userId,
    consentRecordId: contact.consentRecordId, name: contact.name,
    channel: contact.channel as CareContact["channel"], destination: contact.destination,
    priority: contact.priority, authorizationStatus: contact.authorizationStatus as CareContact["authorizationStatus"],
    channelStatus: contact.channelStatus as CareContact["channelStatus"],
    verifiedAt: contact.verifiedAt?.toISOString() ?? null, enabled: contact.enabled,
    createdAt: contact.createdAt.toISOString(), updatedAt: contact.updatedAt.toISOString()
  }));
  return { ...profile, memberships, contacts };
}
function toConsent(row: Prisma.ConsentRecordGetPayload<Prisma.ConsentRecordDefaultArgs>): ConsentRecord {
  return {
    id: row.id, workspaceId: row.workspaceId, userId: row.userId, grantedByUserId: row.grantedByUserId,
    subjectType: row.subjectType, subjectId: row.subjectId, purpose: row.purpose as ConsentRecord["purpose"],
    mode: row.mode as ConsentRecord["mode"], scope: parseJson(row.scopeJson, {}),
    evidence: parseJson(row.evidenceJson, {}), grantedAt: row.grantedAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString()
  };
}
function toAssessment(row: AssessmentRow): TaskAssessment {
  return {
    id: row.id, taskId: row.taskId, sourceItemId: row.sourceItemId, mode: "elder", version: row.version,
    importance: row.importance, deadline: row.deadline, risk: row.risk, relationship: row.relationship,
    manualOffset: row.manualOffset, totalScore: row.totalScore, formulaVersion: row.formulaVersion,
    reasons: parseJson(row.reasonsJson, {}), evidence: [], actor: row.actor, createdAt: row.createdAt.toISOString()
  };
}
function elderScores(title: string, dueAt: string | null) {
  const health = /(吃药|服药|复诊|医院|血压|血糖|身体|检查)/.test(title);
  const family = /(家人|孩子|子女|电话|视频|联系)/.test(title);
  const hours = dueAt ? (new Date(dueAt).getTime() - Date.now()) / 3_600_000 : null;
  const importance = health ? 90 : 65;
  const deadline = hours === null ? 30 : hours <= 0 ? 100 : hours <= 24 ? 90 : hours <= 72 ? 70 : 50;
  const risk = health ? 85 : 40;
  const relationship = family ? 75 : 50;
  const totalScore = Math.max(0, Math.min(100, Math.round(
    importance * 0.35 + deadline * 0.30 + risk * 0.20 + relationship * 0.15
  )));
  return { importance, deadline, risk, relationship, manualOffset: 0, totalScore };
}

@Injectable()
export class ElderService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RunsService) private readonly runs: RunsService
  ) {}

  async listProfiles(user: AuthenticatedUser) {
    await this.access.assertMode(user.id, "elder");
    const rows = await this.repository.prisma.careProfile.findMany({
      where: {
        workspaceId: user.workspaceId, mode: "elder",
        OR: [{ elderUserId: user.id }, { memberships: { some: { userId: user.id, revokedAt: null } } }]
      },
      include: profileInclude, orderBy: { createdAt: "asc" }
    });
    return rows.map(toProfile);
  }

  async createProfile(user: AuthenticatedUser, body: unknown) {
    const input = parse(createCareProfileSchema, body);
    validTimezone(input.timezone);
    await this.access.assertMode(user.id, "elder");
    const policy = carePolicySchema.parse(input.policy ?? {});
    const existing = await this.repository.prisma.careProfile.findUnique({
      where: { workspaceId_elderUserId_mode: { workspaceId: user.workspaceId, elderUserId: user.id, mode: "elder" } }
    });
    const row = existing
      ? await this.repository.prisma.careProfile.update({
        where: { id: existing.id },
        data: {
          displayName: input.displayName, timezone: input.timezone, status: "active",
          policyJson: JSON.stringify(policy), policyVersion: existing.policyVersion + 1
        }, include: profileInclude
      })
      : await this.repository.prisma.careProfile.create({
        data: {
          workspaceId: user.workspaceId, elderUserId: user.id, mode: "elder", displayName: input.displayName,
          timezone: input.timezone, policyJson: JSON.stringify(policy), policyVersion: 1
        }, include: profileInclude
      });
    await this.audit.record({
      action: existing ? "care_profile.reactivated" : "care_profile.created", actorUserId: user.id,
      workspaceId: user.workspaceId, targetType: "careProfile", targetId: row.id,
      details: { policyVersion: row.policyVersion }
    });
    return toProfile(row);
  }

  async getProfile(user: AuthenticatedUser, id: string) {
    await this.access.assertCareProfile(user, id);
    return toProfile(await this.repository.prisma.careProfile.findUniqueOrThrow({ where: { id }, include: profileInclude }));
  }

  async patchProfile(user: AuthenticatedUser, id: string, body: unknown) {
    const input = parse(patchCareProfileSchema, body);
    if (input.timezone) validTimezone(input.timezone);
    const current = await this.access.assertCareProfile(user, id, "run.write", { newAction: true, admin: true });
    const policy = carePolicySchema.parse({ ...parseJson(current.policyJson, {}), ...input.policy });
    const updated = await this.repository.prisma.careProfile.updateMany({
      where: { id, policyVersion: input.expectedPolicyVersion },
      data: {
        ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
        ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
        ...(input.status === undefined ? {} : { status: input.status }),
        policyJson: JSON.stringify(policy), policyVersion: { increment: 1 }
      }
    });
    if (!updated.count) throw new ConflictException("照护策略已被其他人修改，请刷新后重试");
    await this.audit.record({
      action: "care_profile.policy_updated", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "careProfile", targetId: id,
      details: { previousVersion: input.expectedPolicyVersion, nextVersion: input.expectedPolicyVersion + 1 }
    });
    return this.getProfile(user, id);
  }

  async addMembership(user: AuthenticatedUser, id: string, body: unknown) {
    const input = parse(createCareMembershipSchema, body);
    const profile = await this.access.assertCareProfile(user, id, "run.write", { newAction: true, admin: true });
    if (input.userId === profile.elderUserId) throw new BadRequestException("老人本人无需添加为照护成员");
    const target = await this.repository.prisma.user.findFirst({
      where: { id: input.userId, workspaceId: user.workspaceId }, select: { id: true }
    });
    if (!target) throw new BadRequestException("照护成员必须属于当前 Workspace");
    const row = await this.repository.prisma.careMembership.upsert({
      where: { careProfileId_userId: { careProfileId: id, userId: input.userId } },
      update: { role: input.role, revokedAt: null }, create: { careProfileId: id, userId: input.userId, role: input.role }
    });
    await this.audit.record({
      action: "care_membership.granted", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "careMembership", targetId: row.id, details: { careProfileId: id, memberUserId: input.userId, role: input.role }
    });
    return this.getProfile(user, id);
  }

  async revokeMembership(user: AuthenticatedUser, id: string, membershipId: string) {
    await this.access.assertCareProfile(user, id, "run.write", { newAction: true, admin: true });
    const row = await this.repository.prisma.careMembership.findFirst({ where: { id: membershipId, careProfileId: id } });
    if (!row) throw new NotFoundException("照护成员不存在");
    await this.repository.prisma.careMembership.update({ where: { id: membershipId }, data: { revokedAt: new Date() } });
    await this.audit.record({
      action: "care_membership.revoked", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "careMembership", targetId: membershipId, details: { careProfileId: id, memberUserId: row.userId }
    });
    return this.getProfile(user, id);
  }

  async grantConsent(user: AuthenticatedUser, id: string, body: unknown) {
    const input = parse(createConsentSchema, body);
    const profile = await this.access.assertCareProfile(user, id, "run.write", { newAction: true, admin: true });
    if (input.mode !== "elder" || !["contact", "voice_clone"].includes(input.purpose)) {
      throw new BadRequestException("老人模式仅支持 contact 或 voice_clone 授权");
    }
    if (input.scope.careProfileId !== id) throw new BadRequestException("授权范围必须绑定当前照护档案");
    if (input.purpose === "voice_clone") {
      if (user.id !== profile.elderUserId || input.subjectType !== "user" || input.subjectId !== profile.elderUserId) {
        throw new BadRequestException("声音授权必须由声音主人本人授予");
      }
    } else if (input.subjectType !== "contact" || !input.subjectId.trim()) {
      throw new BadRequestException("联系人授权必须绑定具体联系人地址");
    }
    const row = await this.repository.prisma.consentRecord.create({ data: {
      workspaceId: user.workspaceId, userId: profile.elderUserId, grantedByUserId: user.id,
      subjectType: input.subjectType, subjectId: input.subjectId, purpose: input.purpose, mode: "elder",
      scopeJson: JSON.stringify(input.scope), evidenceJson: JSON.stringify(input.evidence), grantedAt: new Date()
    } });
    await this.audit.record({
      action: "consent.granted", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "consent", targetId: row.id, details: { careProfileId: id, purpose: input.purpose, mode: "elder" }
    });
    return toConsent(row);
  }

  async listConsents(user: AuthenticatedUser, id: string) {
    const profile = await this.access.assertCareProfile(user, id);
    const rows = await this.repository.prisma.consentRecord.findMany({
      where: { workspaceId: user.workspaceId, userId: profile.elderUserId, mode: "elder" },
      orderBy: { createdAt: "desc" }, take: 200
    });
    return rows.map(toConsent);
  }

  async addContact(user: AuthenticatedUser, id: string, body: unknown) {
    const input = parse(createCareContactSchema, body);
    const profile = await this.access.assertCareProfile(user, id, "run.write", { newAction: true, admin: true });
    if (input.userId) {
      const target = await this.repository.prisma.user.findFirst({ where: { id: input.userId, workspaceId: user.workspaceId }, select: { id: true } });
      if (!target) throw new BadRequestException("关联联系人账号必须属于当前 Workspace");
    }
    let consent: Prisma.ConsentRecordGetPayload<Prisma.ConsentRecordDefaultArgs> | null = null;
    if (input.consentRecordId) {
      consent = await this.repository.prisma.consentRecord.findFirst({
        where: {
          id: input.consentRecordId, workspaceId: user.workspaceId, userId: profile.elderUserId,
          subjectType: "contact", subjectId: input.destination, purpose: "contact", mode: "elder", revokedAt: null
        }
      });
      if (!consent) throw new BadRequestException("联系人授权不存在、已撤销或未绑定相同地址");
    }
    try {
      const row = await this.repository.prisma.careContact.create({ data: {
        careProfileId: id, userId: input.userId, consentRecordId: consent?.id,
        name: input.name, channel: input.channel, destination: input.destination, priority: input.priority,
        authorizationStatus: consent ? "authorized" : "pending", channelStatus: "unknown",
        verifiedAt: consent?.grantedAt ?? null
      } });
      await this.audit.record({
        action: "care_contact.created", actorUserId: user.id, workspaceId: user.workspaceId,
        targetType: "careContact", targetId: row.id,
        details: { careProfileId: id, channel: row.channel, authorizationStatus: row.authorizationStatus }
      });
      return this.getProfile(user, id);
    } catch (error) {
      if ((error as { code?: string }).code === "P2002") throw new ConflictException("相同渠道和地址的联系人已存在");
      throw error;
    }
  }

  async revokeContact(user: AuthenticatedUser, id: string, contactId: string) {
    await this.access.assertCareProfile(user, id, "run.write", { newAction: true, admin: true });
    const row = await this.repository.prisma.careContact.findFirst({ where: { id: contactId, careProfileId: id } });
    if (!row) throw new NotFoundException("联系人不存在");
    await this.repository.prisma.$transaction(async (tx) => {
      await tx.careContact.update({
        where: { id: contactId }, data: { enabled: false, authorizationStatus: "revoked", channelStatus: "unknown" }
      });
      if (row.consentRecordId) await tx.consentRecord.updateMany({
        where: { id: row.consentRecordId, revokedAt: null }, data: { revokedAt: new Date() }
      });
      await tx.outboxMessage.updateMany({
        where: { careContactId: contactId, status: { in: ["queued", "retrying"] } },
        data: { status: "cancelled", cancelledAt: new Date(), nextAttemptAt: null, leaseOwner: null, leaseExpiresAt: null, lastError: "contact_authorization_revoked" }
      });
    });
    await this.audit.record({
      action: "care_contact.revoked", actorUserId: user.id, workspaceId: user.workspaceId,
      targetType: "careContact", targetId: contactId, details: { careProfileId: id }
    });
    return this.getProfile(user, id);
  }

  async listTasks(user: AuthenticatedUser, id: string): Promise<ElderTask[]> {
    const profile = await this.access.assertCareProfile(user, id);
    const rows = await this.repository.prisma.task.findMany({
      where: { userId: profile.elderUserId, mode: "elder" },
      include: { assessments: { orderBy: { version: "desc" } } },
      orderBy: [{ done: "asc" }, { dueAt: "asc" }, { createdAt: "desc" }], take: 100
    });
    return rows.map((row) => ({ ...toTask(row), dedupeKey: row.dedupeKey, assessments: row.assessments.map(toAssessment) }));
  }

  async extractTask(user: AuthenticatedUser, id: string, body: unknown): Promise<ElderTask> {
    const input = parse(elderTaskExtractSchema, body);
    validTimezone(input.timezone);
    if (/\d+(?:\.\d+)?\s*(?:mg|g|ml|毫克|克|毫升|片|粒)|诊断|调整药量|停药|加药/i.test(input.title)) {
      throw new BadRequestException("老人任务只支持按既有医嘱提醒，不接受药物剂量、停药/加药或医疗诊断指令");
    }
    const profile = await this.access.assertCareProfile(user, id, "run.write", { newAction: true });
    const dueAt = input.dueAt ? new Date(input.dueAt) : null;
    const scores = elderScores(input.title, input.dueAt);
    try {
      const row = await this.repository.prisma.task.create({ data: {
        userId: profile.elderUserId, mode: "elder", title: input.title, dedupeKey: input.dedupeKey,
        dueAt, timezone: input.timezone, timeLabel: dueAt ? `${input.dueAt} · ${input.timezone}` : "待安排",
        assessments: { create: {
          sourceItemId: null, mode: "elder", version: 1, ...scores, formulaVersion: "elder-care-priority-v1",
          reasonsJson: JSON.stringify({
            reason: input.reason, formula: "35%重要度+30%期限+20%风险+15%关系+人工调整",
            medicalBoundary: "仅任务提醒，不含药物剂量或医疗诊断"
          }), evidenceJson: "[]", actor: user.id
        } }
      }, include: { assessments: true } });
      return { ...toTask(row), dedupeKey: row.dedupeKey, assessments: row.assessments.map(toAssessment) };
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
      const existing = await this.repository.prisma.task.findUnique({
        where: { userId_mode_dedupeKey: { userId: profile.elderUserId, mode: "elder", dedupeKey: input.dedupeKey } },
        include: { assessments: { orderBy: { version: "desc" } } }
      });
      if (!existing) throw error;
      if (existing.title !== input.title || existing.dueAt?.getTime() !== dueAt?.getTime()) {
        throw new ConflictException("相同 dedupeKey 已用于不同的老人任务");
      }
      return { ...toTask(existing), dedupeKey: existing.dedupeKey, assessments: existing.assessments.map(toAssessment) };
    }
  }

  async confirmTranscript(user: AuthenticatedUser, body: unknown) {
    const input = parse(confirmTranscriptSchema, body);
    const artifact = await this.repository.prisma.speechArtifact.findFirst({
      where: { id: input.artifactId, kind: "asr", status: "succeeded", deletedAt: null }, include: { careProfile: true }
    });
    if (!artifact?.transcript) throw new NotFoundException("可确认的真实转写不存在");
    await this.access.assertCareProfile(user, artifact.careProfileId, "run.write", { newAction: true });
    await this.access.assertSession(user, input.sessionId, "run.write", { newAction: true });
    const session = await this.repository.getSession(user.id, input.sessionId);
    if (!session || session.mode !== "elder" || artifact.careProfile.elderUserId !== user.id) {
      throw new BadRequestException("转写只能确认到当前老人的老人模式会话");
    }
    const preference = await this.repository.getPreference(user.id, session.agentId, session.agentVersionId);
    if (!preference) throw new BadRequestException("会话人格配置不存在");
    const key = `elder-asr:${artifact.id}`;
    const requestHash = createHash("sha256").update(JSON.stringify({ sessionId: input.sessionId, content: input.transcript })).digest("hex");
    try {
      const result = await this.repository.createMessageRun({
        userId: user.id, sessionId: input.sessionId, key, requestHash, content: input.transcript,
        effectiveProfile: preference.effectiveProfile
      });
      if (!result) throw new NotFoundException("会话不存在");
      if (!artifact.runId) await this.repository.prisma.speechArtifact.update({ where: { id: artifact.id }, data: { runId: result.runId } });
      if (!result.reused) this.runs.start(result.runId);
      return { ...result, artifactId: artifact.id };
    } catch (error) {
      if (error instanceof IdempotencyConflictError) throw new ConflictException("这段录音已经确认过；如需修改，请重新录音");
      throw error;
    }
  }
}
