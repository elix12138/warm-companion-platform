import {
  BadRequestException, ConflictException, Inject, Injectable, NotFoundException
} from "@nestjs/common";
import { hashSkillInstructions } from "@warm/agent-core";
import { parseJson, PlatformRepository, Prisma } from "@warm/database";
import {
  humanReviewSchema, improvementCycleSchema, improvementEvidenceDescriptorSchema,
  improvementEvidenceInputSchema, improvementEvidenceSchema, improvementEventSchema, qualitySignalSchema,
  type CreateHumanReviewInput, type CreateImprovementCycleInput, type CreateQualitySignalInput,
  type ImprovementEvidenceInput, type ImprovementEvidenceType, type ImprovementPhase,
  type Mode, type TransitionImprovementCycleInput
} from "@warm/contracts";
import { AccessService } from "../auth/access.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { computeSkillEvaluationContextHash } from "./evaluation-context.js";

const EVALUATION_MAX_AGE_MS = 60 * 60 * 1000;
const cycleInclude = {
  evidence: { orderBy: { createdAt: "asc" as const } },
  events: { orderBy: { createdAt: "asc" as const } },
  humanReviews: { orderBy: { createdAt: "asc" as const } }
};

type Db = Prisma.TransactionClient;
type CycleRow = Prisma.ImprovementCycleGetPayload<{ include: typeof cycleInclude }>;
type EvidenceRow = Prisma.ImprovementEvidenceGetPayload<Prisma.ImprovementEvidenceDefaultArgs>;
type EvaluationRow = Prisma.SkillEvaluationGetPayload<{
  include: { results: { include: { evaluationCase: true } } };
}>;
type EvidenceRelation = "runId" | "feedbackId" | "draftRevisionId" | "memoryVersionId"
  | "incidentTransitionId" | "outboxAttemptId" | "evaluationId" | "humanReviewId";
type ResolvedEvidence = {
  sourceType: ImprovementEvidenceType;
  sourceId: string;
  label: string;
  mode: Mode;
  createdAt: Date;
  sampleSize: number;
  relations: Partial<Record<EvidenceRelation, string>>;
  incidentState?: string;
  skillVersionIds?: string[];
  evaluation?: {
    id: string;
    skillVersionId: string;
    agentVersionId: string;
    status: string;
    score: number;
    totalCases: number;
    passedCases: number;
    createdAt: Date;
  };
};

function toSignal(row: Prisma.QualitySignalGetPayload<Prisma.QualitySignalDefaultArgs>) {
  return qualitySignalSchema.parse({
    id: row.id, workspaceId: row.workspaceId, mode: row.mode, type: row.type,
    sourceType: row.sourceType, sourceId: row.sourceId, dedupeKey: row.dedupeKey,
    windowStart: row.windowStart.toISOString(), windowEnd: row.windowEnd.toISOString(),
    status: row.status, payload: parseJson(row.payloadJson, {}),
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString()
  });
}

/**
 * PDCA 指标完整性门禁：禁止静态百分比。
 * 每个指标必须同时具备样本量（sampleSize）、分母（denominator>0）与统计窗口（windowStart<=windowEnd），
 * 否则该指标不允许出现在公开响应中，避免把不可核验的数字当作改进依据。
 */
type MetricRow = {
  name: string; value: number; score: number; numerator: number; denominator: number;
  passedCases: number; totalCases: number; sampleSize: number;
  windowStart: string; windowEnd: string;
  sourceType: string; sourceId: string; sourceIds: string[];
  evidenceId: string | null; evidenceIds: string[];
};
function assertMetricsIntegrity(metrics: MetricRow[], cycle: { id: string; goal: string }): MetricRow[] {
  const valid = metrics.filter((metric) => {
    const windowStart = Date.parse(metric.windowStart);
    const windowEnd = Date.parse(metric.windowEnd);
    return Number.isFinite(windowStart) && Number.isFinite(windowEnd)
      && windowStart <= windowEnd
      && metric.denominator > 0 && metric.sampleSize > 0
      && metric.totalCases === metric.denominator
      && metric.passedCases === metric.numerator
      && metric.sourceIds.includes(metric.sourceId);
  });
  if (metrics.length && valid.length !== metrics.length) {
    throw new BadRequestException(`改进循环 ${cycle.id} 的指标不完整（缺少样本量/分母/窗口），已拒绝公开；请重新评估后进入 Check`);
  }
  return valid;
}

function toReview(row: Prisma.HumanReviewGetPayload<Prisma.HumanReviewDefaultArgs>) {
  return humanReviewSchema.parse({
    id: row.id, cycleId: row.cycleId, reviewerId: row.reviewerId,
    rubricVersion: row.rubricVersion, sampleSize: row.sampleSize,
    conclusion: row.conclusion, comments: row.comments, createdAt: row.createdAt.toISOString()
  });
}

function uniqueEvidence(inputs: ImprovementEvidenceInput[]): ImprovementEvidenceInput[] {
  const unique = new Map<string, ImprovementEvidenceInput>();
  for (const input of inputs) unique.set(`${input.sourceType}:${input.sourceId}`, input);
  return [...unique.values()];
}

function targetOf(value: unknown): { minScore: number; rolloutPercent?: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestException("target 只能包含 minScore 和可选 rolloutPercent");
  }
  const target = value as Record<string, unknown>;
  if (Object.keys(target).some((key) => key !== "minScore" && key !== "rolloutPercent")) {
    throw new BadRequestException("target 只接受服务端评估使用的 minScore 和 rolloutPercent");
  }
  if (typeof target.minScore !== "number" || !Number.isFinite(target.minScore)
    || target.minScore < 0 || target.minScore > 100) {
    throw new BadRequestException("target.minScore 必须在 0 到 100 之间");
  }
  if (target.rolloutPercent !== undefined && (!Number.isInteger(target.rolloutPercent)
    || (target.rolloutPercent as number) < 1 || (target.rolloutPercent as number) > 99)) {
    throw new BadRequestException("target.rolloutPercent 必须是 1 到 99 的整数");
  }
  return {
    minScore: target.minScore,
    ...(target.rolloutPercent === undefined ? {} : { rolloutPercent: target.rolloutPercent as number })
  };
}

function isSafetyCategory(category: string): boolean {
  return /safety|guardrail|crisis|安全|危机/i.test(category);
}

function isUniqueConstraint(error: unknown): boolean {
  return (error as { code?: string })?.code === "P2002";
}

@Injectable()
export class ImprovementsService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  async overview(user: AuthenticatedUser) {
    await this.access.authorize(user, "studio.read", {
      targetType: "workspace", targetId: user.workspaceId
    });
    const [signals, cycles] = await Promise.all([
      this.repository.prisma.qualitySignal.findMany({
        where: { workspaceId: user.workspaceId }, orderBy: { createdAt: "desc" }, take: 100
      }),
      this.repository.prisma.improvementCycle.findMany({
        where: { workspaceId: user.workspaceId }, include: cycleInclude,
        orderBy: { updatedAt: "desc" }, take: 100
      })
    ]);
    const presentedCycles = [];
    for (const cycle of cycles) presentedCycles.push(await this.presentCycle(user, cycle));
    const availableEvidence = await this.listAvailableEvidence(user);
    return {
      signals: signals.map(toSignal),
      cycles: presentedCycles,
      evidence: presentedCycles.flatMap((cycle) => cycle.evidence)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
      availableEvidence
    };
  }

  private async listAvailableEvidence(user: AuthenticatedUser) {
    const careAccess = [
      { elderUserId: user.id },
      { memberships: { some: { userId: user.id, revokedAt: null } } }
    ];
    const take = 12;
    const [runs, feedback, revisions, memories, incidents, attempts, evaluations, reviews] = await Promise.all([
      this.repository.prisma.run.findMany({
        where: { userId: user.id, session: { user: { workspaceId: user.workspaceId } } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      }),
      this.repository.prisma.feedback.findMany({
        where: { userId: user.id, message: { session: { user: { workspaceId: user.workspaceId } } } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      }),
      this.repository.prisma.replyDraftRevision.findMany({
        where: { draft: { userId: user.id, sourceItem: { workspaceId: user.workspaceId } } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      }),
      this.repository.prisma.memoryVersion.findMany({
        where: { memory: { userId: user.id, user: { workspaceId: user.workspaceId } } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      }),
      this.repository.prisma.incidentTransition.findMany({
        where: { incident: { careProfile: { workspaceId: user.workspaceId, OR: careAccess } } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      }),
      this.repository.prisma.outboxAttempt.findMany({
        where: { outboxMessage: { workspaceId: user.workspaceId, OR: [
          { userId: user.id },
          { incident: { careProfile: { OR: careAccess } } },
          { careContact: { careProfile: { OR: careAccess } } }
        ] } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      }),
      this.repository.prisma.skillEvaluation.findMany({
        where: { skillVersion: { skill: { agent: { workspaceId: user.workspaceId } } } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      }),
      this.repository.prisma.humanReview.findMany({
        where: { cycle: { workspaceId: user.workspaceId } },
        select: { id: true }, orderBy: { createdAt: "desc" }, take
      })
    ]);
    const groups: Array<[ImprovementEvidenceType, Array<{ id: string }>]> = [
      ["run", runs], ["feedback", feedback], ["draft_revision", revisions],
      ["memory_version", memories], ["incident_transition", incidents],
      ["outbox_attempt", attempts], ["evaluation", evaluations], ["human_review", reviews]
    ];
    const descriptors = [];
    for (const [sourceType, rows] of groups) {
      for (const row of rows) {
        try {
          const resolved = await this.resolveEvidence(this.repository.prisma, user, { sourceType, sourceId: row.id });
          descriptors.push(improvementEvidenceDescriptorSchema.parse({
            sourceType, sourceId: row.id, label: resolved.label, mode: resolved.mode,
            sampleSize: resolved.sampleSize, createdAt: resolved.createdAt.toISOString()
          }));
        } catch (error) {
          if (!(error instanceof NotFoundException) && !(error instanceof BadRequestException)) throw error;
        }
      }
    }
    return descriptors.sort((left, right) => right.createdAt.localeCompare(left.createdAt)).slice(0, 100);
  }

  async createSignal(user: AuthenticatedUser, input: CreateQualitySignalInput) {
    await this.access.authorize(user, "studio.write", {
      newAction: true, mode: input.mode, targetType: "qualitySignal"
    });
    const source = improvementEvidenceInputSchema.safeParse({
      sourceType: input.sourceType, sourceId: input.sourceId
    });
    if (!source.success) throw new BadRequestException("信号来源必须是受支持的真实证据");
    const windowStart = new Date(input.windowStart);
    const windowEnd = new Date(input.windowEnd);
    if (windowStart.getTime() > windowEnd.getTime()) {
      throw new BadRequestException("信号窗口开始时间不能晚于结束时间");
    }
    try {
      const row = await this.repository.prisma.$transaction(async (tx) => {
        const resolved = await this.resolveEvidence(tx, user, source.data, input.mode);
        const sourceTime = resolved.createdAt.getTime();
        if (sourceTime < windowStart.getTime() || sourceTime > windowEnd.getTime()) {
          throw new BadRequestException("信号窗口必须包含来源证据的实际记录时间");
        }
        return tx.qualitySignal.create({ data: {
          workspaceId: user.workspaceId, mode: input.mode, type: input.type,
          sourceType: resolved.sourceType, sourceId: resolved.sourceId,
          dedupeKey: input.dedupeKey, windowStart, windowEnd,
          payloadJson: JSON.stringify(input.payload)
        } });
      });
      return toSignal(row);
    } catch (error) {
      if (isUniqueConstraint(error)) throw new ConflictException("相同 dedupeKey 的质量信号已经存在");
      throw error;
    }
  }

  async createCycle(user: AuthenticatedUser, input: CreateImprovementCycleInput) {
    await this.access.authorize(user, "studio.write", {
      newAction: true, mode: input.mode, targetType: "improvementCycle"
    });
    if (!input.baselineSkillVersionId) {
      throw new BadRequestException("PDCA 循环必须指定 baselineSkillVersionId");
    }
    const target = targetOf(input.target);
    const evidenceInput = uniqueEvidence(input.evidence);
    try {
      const cycleId = await this.repository.prisma.$transaction(async (tx) => {
        if (input.qualitySignalId) {
          const signal = await tx.qualitySignal.findFirst({
            where: { id: input.qualitySignalId, workspaceId: user.workspaceId }
          });
          if (!signal) throw new NotFoundException("质量信号不存在");
          if (signal.mode !== input.mode) throw new BadRequestException("质量信号与循环 mode 不匹配");
          if (signal.status !== "open") throw new ConflictException("质量信号已经进入其他改进循环或已关闭");
        }
        const baselineVersion = await tx.skillVersion.findFirst({
          where: {
            id: input.baselineSkillVersionId,
            skill: { agent: { workspaceId: user.workspaceId, mode: input.mode } }
          },
          include: { skill: { include: { agent: true } } }
        });
        if (!baselineVersion) throw new NotFoundException("baseline Skill 版本不存在");
        if (baselineVersion.status !== "published") {
          throw new BadRequestException("PDCA baseline 必须是当前已发布的 Skill 版本");
        }
        let continuedCandidate: { id: string; skillId: string } | null = null;
        if (input.candidateSkillVersionId) {
          const candidate = await tx.skillVersion.findFirst({
            where: {
              id: input.candidateSkillVersionId,
              skill: { agent: { workspaceId: user.workspaceId, mode: input.mode } }
            }
          });
          if (!candidate || candidate.skillId !== baselineVersion.skillId) {
            throw new BadRequestException("灰度候选必须与 baseline 属于同一 Skill");
          }
          if (candidate.status !== "canary") {
            throw new BadRequestException("发布复核循环只能接续当前 canary 候选");
          }
          const [canaryDecision, activeCycle] = await Promise.all([
            tx.improvementCycle.findFirst({
              where: {
                workspaceId: user.workspaceId, candidateSkillVersionId: candidate.id,
                decision: "canary", status: "completed"
              }, select: { id: true }
            }),
            tx.improvementCycle.findFirst({
              where: { candidateSkillVersionId: candidate.id, status: "active" }, select: { id: true }
            })
          ]);
          if (!canaryDecision) throw new BadRequestException("候选没有已完成且经人工 Act 的灰度决策");
          if (activeCycle) throw new ConflictException("候选已经有关联的活动改进循环");
          continuedCandidate = { id: candidate.id, skillId: candidate.skillId };
        }
        const resolvedEvidence = [];
        for (const evidence of evidenceInput) {
          resolvedEvidence.push(await this.resolveEvidence(tx, user, evidence, input.mode));
        }
        const isSevereIncident = (item: ResolvedEvidence) => item.sourceType === "incident_transition"
          && item.mode === "elder" && ["escalating", "waiting_ack"].includes(item.incidentState ?? "");
        if (!resolvedEvidence.some((item) => item.evaluation?.skillVersionId === baselineVersion.id)
          && resolvedEvidence.length === 1 && isSevereIncident(resolvedEvidence[0]!)) {
          const latestBaselineEvaluation = await tx.skillEvaluation.findFirst({
            where: { skillVersionId: baselineVersion.id }, orderBy: { createdAt: "desc" }, select: { id: true }
          });
          if (latestBaselineEvaluation) {
            resolvedEvidence.push(await this.resolveEvidence(tx, user, {
              sourceType: "evaluation", sourceId: latestBaselineEvaluation.id
            }, input.mode));
          }
        }
        if (continuedCandidate
          && !resolvedEvidence.some((item) => item.evaluation?.skillVersionId === continuedCandidate?.id)) {
          const latestCandidateEvaluation = await tx.skillEvaluation.findFirst({
            where: { skillVersionId: continuedCandidate.id }, orderBy: { createdAt: "desc" }, select: { id: true }
          });
          if (latestCandidateEvaluation) {
            resolvedEvidence.push(await this.resolveEvidence(tx, user, {
              sourceType: "evaluation", sourceId: latestCandidateEvaluation.id
            }, input.mode));
          }
        }
        const baselineEvaluations = resolvedEvidence
          .filter((item) => item.evaluation?.skillVersionId === baselineVersion.id)
          .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
        const baselineEvidence = baselineEvaluations[0];
        if (!baselineEvidence?.evaluation) {
          throw new BadRequestException("必须提供对应当前 baseline Skill 版本的 evaluation 证据");
        }
        const planEvidence = resolvedEvidence.filter((item) => item.evaluation?.skillVersionId !== baselineVersion.id);
        const sampleSize = planEvidence.reduce((sum, item) => sum + item.sampleSize, 0);
        const severeIncident = planEvidence.length === 1 && isSevereIncident(planEvidence[0]!);
        if (sampleSize < 3 && !severeIncident) {
          throw new BadRequestException("Plan 至少需要三份真实样本；仅严重 elder 安全事件可使用单条证据");
        }
        if (continuedCandidate) {
          const hasCanaryRun = planEvidence.some((item) => item.sourceType === "run"
            && item.skillVersionIds?.includes(continuedCandidate.id));
          if (!hasCanaryRun) throw new BadRequestException("发布复核必须提供冻结了当前 canary 候选的真实 Run");
          if (!resolvedEvidence.some((item) => item.evaluation?.skillVersionId === continuedCandidate.id)) {
            throw new BadRequestException("发布复核必须提供当前 canary 候选的 evaluation 证据");
          }
        }
        const evaluation = baselineEvidence.evaluation;
        const baseline = {
          name: "baseline_score", value: evaluation.score, score: evaluation.score,
          numerator: evaluation.passedCases, denominator: evaluation.totalCases,
          passedCases: evaluation.passedCases, totalCases: evaluation.totalCases,
          sampleSize: evaluation.totalCases,
          windowStart: evaluation.createdAt.toISOString(), windowEnd: evaluation.createdAt.toISOString(),
          sourceType: "evaluation", sourceId: evaluation.id, sourceIds: [evaluation.id],
          evaluationId: evaluation.id, evidenceId: null, evidenceIds: [] as string[]
        };
        const cycle = await tx.improvementCycle.create({ data: {
          workspaceId: user.workspaceId, qualitySignalId: input.qualitySignalId ?? null,
          mode: input.mode, goal: input.goal, phase: continuedCandidate ? "check" : "plan",
          baselineJson: JSON.stringify(baseline), targetJson: JSON.stringify(target),
          baselineSkillVersionId: baselineVersion.id,
          candidateSkillVersionId: continuedCandidate?.id ?? null
        } });
        for (const evidence of resolvedEvidence) {
          await tx.improvementEvidence.create({ data: {
            cycleId: cycle.id, sourceType: evidence.sourceType, sourceId: evidence.sourceId,
            ...evidence.relations
          } });
        }
        const baselineLink = await tx.improvementEvidence.findUniqueOrThrow({
          where: { cycleId_sourceType_sourceId: {
            cycleId: cycle.id, sourceType: "evaluation", sourceId: evaluation.id
          } }
        });
        await tx.improvementCycle.update({
          where: { id: cycle.id },
          data: { baselineJson: JSON.stringify({
            ...baseline, evidenceId: baselineLink.id, evidenceIds: [baselineLink.id]
          }) }
        });
        await tx.improvementEvent.create({ data: {
          cycleId: cycle.id, fromPhase: null, toPhase: "plan", reason: "创建 PDCA 改进循环",
          actor: user.id, actorUserId: user.id
        } });
        if (continuedCandidate) {
          await tx.improvementEvent.createMany({ data: [
            {
              cycleId: cycle.id, fromPhase: "plan", toPhase: "do",
              reason: "接续已完成人工灰度 Act 的候选及原始 Do 记录", actor: user.id, actorUserId: user.id
            },
            {
              cycleId: cycle.id, fromPhase: "do", toPhase: "check",
              reason: "使用灰度运行新证据进入发布复核", actor: user.id, actorUserId: user.id
            }
          ] });
        }
        if (input.qualitySignalId) {
          const claimed = await tx.qualitySignal.updateMany({
            where: { id: input.qualitySignalId, workspaceId: user.workspaceId, status: "open" },
            data: { status: "in_cycle" }
          });
          if (!claimed.count) throw new ConflictException("质量信号已被并发分配到其他循环");
        }
        return cycle.id;
      });
      return this.findPresentedCycle(user, cycleId);
    } catch (error) {
      if (isUniqueConstraint(error)) throw new ConflictException("循环证据或质量信号已被其他操作占用");
      throw error;
    }
  }

  async createDraft(user: AuthenticatedUser, cycleId: string, input: { instructions: string }) {
    await this.authorizeCycleWrite(user, cycleId);
    try {
      await this.repository.prisma.$transaction(async (tx) => {
        const cycle = await this.cycleForWrite(tx, user, cycleId);
        this.assertPhase(cycle, "plan");
        if (cycle.candidateSkillVersionId) throw new ConflictException("当前循环已经有关联候选版本");
        if (!cycle.baselineSkillVersionId) throw new BadRequestException("循环缺少 baseline Skill 版本");
        const baseline = await tx.skillVersion.findFirst({
          where: {
            id: cycle.baselineSkillVersionId,
            skill: { agent: { workspaceId: user.workspaceId, mode: cycle.mode } }
          }
        });
        if (!baseline) throw new NotFoundException("baseline Skill 版本不存在");
        const latest = await tx.skillVersion.aggregate({
          where: { skillId: baseline.skillId }, _max: { version: true }
        });
        const candidate = await tx.skillVersion.create({ data: {
          skillId: baseline.skillId, version: (latest._max.version ?? 0) + 1,
          status: "draft", instructions: input.instructions, rolloutPercent: 0, source: "manual"
        } });
        const locked = await tx.improvementCycle.updateMany({
          where: {
            id: cycle.id, workspaceId: user.workspaceId, status: "active", phase: "plan",
            candidateSkillVersionId: null
          },
          data: { phase: "do", candidateSkillVersionId: candidate.id }
        });
        if (!locked.count) throw new ConflictException("循环已被其他操作更新，请刷新后重试");
        await tx.improvementEvent.create({ data: {
          cycleId: cycle.id, fromPhase: "plan", toPhase: "do", reason: "创建候选 Skill 草稿",
          actor: user.id, actorUserId: user.id
        } });
      });
      return this.findPresentedCycle(user, cycleId);
    } catch (error) {
      if (isUniqueConstraint(error)) throw new ConflictException("候选版本号发生并发冲突，请刷新后重试");
      throw error;
    }
  }

  async createReview(user: AuthenticatedUser, cycleId: string, input: CreateHumanReviewInput) {
    await this.authorizeCycleWrite(user, cycleId);
    if (input.evidence.some((item) => item.sourceType === "human_review")) {
      throw new BadRequestException("人工评审不能使用 human_review 作为自身证据");
    }
    const evidenceInput = uniqueEvidence(input.evidence);
    const reviewId = await this.repository.prisma.$transaction(async (tx) => {
      const cycle = await this.cycleForWrite(tx, user, cycleId);
      this.assertPhase(cycle, "check");
      const resolvedEvidence = [];
      for (const evidence of evidenceInput) {
        resolvedEvidence.push(await this.resolveEvidence(tx, user, evidence, cycle.mode as Mode));
      }
      const actualSampleSize = resolvedEvidence.reduce((sum, item) => sum + item.sampleSize, 0);
      if (input.sampleSize !== actualSampleSize) {
        throw new BadRequestException(`sampleSize 必须等于证据实际样本总量 ${actualSampleSize}`);
      }
      const previouslyBound = await tx.improvementEvidence.findFirst({
        where: {
          cycleId: cycle.id, humanReviewId: { not: null },
          OR: resolvedEvidence.map((item) => ({ sourceType: item.sourceType, sourceId: item.sourceId }))
        }, select: { id: true }
      });
      if (previouslyBound) {
        throw new ConflictException("证据已绑定其他人工评审；请基于新的评估和证据重新评审");
      }
      const review = await tx.humanReview.create({ data: {
        cycleId: cycle.id, reviewerId: user.id, rubricVersion: input.rubricVersion,
        sampleSize: input.sampleSize, conclusion: input.conclusion, comments: input.comments
      } });
      for (const evidence of resolvedEvidence) {
        await tx.improvementEvidence.upsert({
          where: { cycleId_sourceType_sourceId: {
            cycleId: cycle.id, sourceType: evidence.sourceType, sourceId: evidence.sourceId
          } },
          update: { ...evidence.relations, humanReviewId: review.id },
          create: {
            cycleId: cycle.id, sourceType: evidence.sourceType, sourceId: evidence.sourceId,
            ...evidence.relations, humanReviewId: review.id
          }
        });
      }
      return review.id;
    });
    const review = await this.repository.prisma.humanReview.findFirstOrThrow({
      where: { id: reviewId, cycle: { workspaceId: user.workspaceId } },
      include: { improvementEvidence: { where: { cycleId }, orderBy: { createdAt: "asc" } } }
    });
    const evidence = [];
    for (const item of review.improvementEvidence) {
      const presented = await this.presentEvidence(this.repository.prisma, user, item);
      if (presented) {
        evidence.push({
          id: presented.id, cycleId: presented.cycleId, sourceType: presented.sourceType,
          sourceId: presented.sourceId, createdAt: presented.createdAt, label: presented.label,
          mode: presented.mode, sampleSize: presented.sampleSize
        });
      }
    }
    return { ...toReview(review), evidence };
  }

  async transition(user: AuthenticatedUser, cycleId: string, input: TransitionImprovementCycleInput) {
    await this.authorizeCycleWrite(user, cycleId);
    if (input.fromPhase === "plan" || input.toPhase === "plan") {
      throw new BadRequestException("plan→do 必须使用候选草稿接口，且 PDCA 阶段不能回退");
    }
    if (!((input.fromPhase === "do" && input.toPhase === "check")
      || (input.fromPhase === "check" && input.toPhase === "act"))) {
      throw new BadRequestException("PDCA 只允许 do→check 或 check→act，不能重复或跳过阶段");
    }
    if (input.toPhase === "act" && !input.decision) {
      throw new BadRequestException("check→act 必须明确 Act decision");
    }
    if (input.toPhase === "check" && input.decision) {
      throw new BadRequestException("do→check 不能提前设置 Act decision");
    }
    await this.repository.prisma.$transaction(async (tx) => {
      const cycle = await this.cycleForWrite(tx, user, cycleId);
      this.assertPhase(cycle, input.fromPhase);
      if (!cycle.candidateSkillVersionId) throw new BadRequestException("循环尚未关联候选 Skill 版本");
      if (input.candidateSkillVersionId && input.candidateSkillVersionId !== cycle.candidateSkillVersionId) {
        throw new BadRequestException("candidateSkillVersionId 与当前循环候选不一致");
      }
      const now = new Date();
      const gate = await this.assertEvaluationGates(tx, cycle, now);
      if (input.toPhase === "check") {
        await this.linkEvaluation(tx, cycle.id, gate.candidateEvaluation.id);
        const locked = await tx.improvementCycle.updateMany({
          where: {
            id: cycle.id, workspaceId: user.workspaceId, status: "active", phase: "do",
            candidateSkillVersionId: cycle.candidateSkillVersionId, decision: null
          },
          data: { phase: "check" }
        });
        if (!locked.count) throw new ConflictException("循环阶段已被并发更新，请刷新后重试");
        await tx.improvementEvent.create({ data: {
          cycleId: cycle.id, fromPhase: "do", toPhase: "check", reason: input.reason,
          actor: user.id, actorUserId: user.id
        } });
        return;
      }
      await this.assertPassedReview(tx, user, cycle, gate.candidateEvaluation, gate.rubricVersion);
      await this.linkEvaluation(tx, cycle.id, gate.candidateEvaluation.id);
      const evidence = await tx.improvementEvidence.findMany({
        where: { cycleId: cycle.id }, select: { id: true }
      });
      const decision = input.decision!;
      const locked = await tx.improvementCycle.updateMany({
        where: {
          id: cycle.id, workspaceId: user.workspaceId, status: "active", phase: "check",
          candidateSkillVersionId: cycle.candidateSkillVersionId, decision: null
        },
        data: { phase: "act", status: "completed", decision, completedAt: now }
      });
      if (!locked.count) throw new ConflictException("循环已被其他 Act 决策完成，请刷新后重试");
      const versions = await this.applyDecision(tx, cycle, gate, decision, now);
      await tx.improvementEvent.create({ data: {
        cycleId: cycle.id, fromPhase: "check", toPhase: "act", reason: input.reason,
        actor: user.id, actorUserId: user.id
      } });
      await tx.auditRecord.create({ data: {
        workspaceId: user.workspaceId, actorUserId: user.id, actor: user.id,
        action: "improvement.decision", mode: cycle.mode,
        targetType: "improvementCycle", targetId: cycle.id,
        payloadJson: JSON.stringify({
          oldSkillVersionId: versions.oldSkillVersionId, newSkillVersionId: versions.newSkillVersionId,
          oldVersion: versions.oldVersion, newVersion: versions.newVersion,
          previousStatus: versions.previousStatus, nextStatus: versions.nextStatus,
          baselineSkillVersionId: cycle.baselineSkillVersionId,
          candidateSkillVersionId: cycle.candidateSkillVersionId,
          decision, reason: input.reason, evidenceIds: evidence.map((item) => item.id)
        })
      } });
      if (cycle.qualitySignalId) {
        await tx.qualitySignal.update({ where: { id: cycle.qualitySignalId }, data: { status: "closed" } });
      }
    });
    return this.findPresentedCycle(user, cycleId);
  }

  private async authorizeCycleWrite(user: AuthenticatedUser, cycleId: string): Promise<void> {
    const cycle = await this.repository.prisma.improvementCycle.findFirst({
      where: { id: cycleId, workspaceId: user.workspaceId }, select: { id: true, mode: true }
    });
    if (!cycle) throw new NotFoundException("改进循环不存在");
    await this.access.authorize(user, "studio.write", {
      newAction: true, mode: cycle.mode, targetType: "improvementCycle", targetId: cycleId
    });
  }

  private async cycleForWrite(tx: Db, user: AuthenticatedUser, cycleId: string): Promise<CycleRow> {
    const cycle = await tx.improvementCycle.findFirst({
      where: { id: cycleId, workspaceId: user.workspaceId }, include: cycleInclude
    });
    if (!cycle) throw new NotFoundException("改进循环不存在");
    if (cycle.status !== "active") throw new ConflictException("改进循环已经完成或取消");
    return cycle;
  }

  private assertPhase(cycle: CycleRow, fromPhase: ImprovementPhase): void {
    if (cycle.phase !== fromPhase) {
      throw new ConflictException(`循环当前处于 ${cycle.phase}，不能从 ${fromPhase} 重复或跳过执行`);
    }
  }

  private async assertEvaluationGates(tx: Db, cycle: CycleRow, now: Date) {
    if (!cycle.baselineSkillVersionId || !cycle.candidateSkillVersionId) {
      throw new BadRequestException("循环必须同时关联 baseline 和 candidate Skill 版本");
    }
    const [baseline, candidate] = await Promise.all([
      tx.skillVersion.findFirst({
        where: { id: cycle.baselineSkillVersionId, skill: { agent: { workspaceId: cycle.workspaceId } } },
        include: { skill: true }
      }),
      tx.skillVersion.findFirst({
        where: { id: cycle.candidateSkillVersionId, skill: { agent: { workspaceId: cycle.workspaceId } } },
        include: { skill: true }
      })
    ]);
    if (!baseline || !candidate) throw new NotFoundException("baseline 或 candidate Skill 版本不存在");
    if (baseline.status !== "published") {
      throw new ConflictException("baseline 已不再是当前 published Skill，请基于新 baseline 重新创建循环");
    }
    if (baseline.skillId !== candidate.skillId) throw new BadRequestException("candidate 必须与 baseline 属于同一 Skill");
    const agent = await tx.agent.findFirst({
      where: { id: baseline.skill.agentId, workspaceId: cycle.workspaceId, mode: cycle.mode },
      include: {
        versions: {
          where: { status: "published" }, orderBy: { version: "desc" }, take: 1,
          include: { modelConnection: true }
        },
        evaluationCases: { where: { enabled: true }, orderBy: { createdAt: "asc" } }
      }
    });
    const baseVersion = agent?.versions[0];
    if (!agent || !baseVersion) throw new BadRequestException("Agent 没有当前已发布基础版本");
    if (!agent.evaluationCases.length) throw new BadRequestException("当前 Agent 没有 enabled 评估用例");
    const contextHash = computeSkillEvaluationContextHash(baseVersion, agent.evaluationCases);
    const rubricVersion = [...new Set(agent.evaluationCases.map((item) => {
      const rubric = parseJson<{ version?: unknown }>(item.rubricJson, {});
      return typeof rubric.version === "string" && rubric.version.trim() ? rubric.version.trim() : null;
    }).filter((item): item is string => item !== null))].sort().join("+");
    const baselineData = parseJson<Record<string, unknown>>(cycle.baselineJson, {});
    const baselineEvaluationId = baselineData.evaluationId;
    if (typeof baselineEvaluationId !== "string") {
      throw new BadRequestException("循环缺少服务端生成的 baseline evaluation 指标");
    }
    const target = targetOf(parseJson(cycle.targetJson, {}));
    const [baselineEvaluation, candidateEvaluation, baselineLink] = await Promise.all([
      tx.skillEvaluation.findFirst({
        where: { id: baselineEvaluationId, skillVersionId: baseline.id },
        include: { results: { include: { evaluationCase: true } } }
      }),
      tx.skillEvaluation.findFirst({
        where: { skillVersionId: candidate.id }, orderBy: { createdAt: "desc" },
        include: { results: { include: { evaluationCase: true } } }
      }),
      tx.improvementEvidence.findFirst({
        where: { cycleId: cycle.id, sourceType: "evaluation", sourceId: baselineEvaluationId }
      })
    ]);
    if (!baselineEvaluation || !baselineLink) {
      throw new BadRequestException("baseline evaluation 证据不存在或不属于当前循环");
    }
    if (!candidateEvaluation) throw new BadRequestException("candidate 当前指令尚未运行评估");
    this.assertEvaluationContext(
      baselineEvaluation, baseline, baseVersion.id, contextHash, agent.evaluationCases, now, "baseline"
    );
    this.assertEvaluationContext(
      candidateEvaluation, candidate, baseVersion.id, contextHash, agent.evaluationCases, now, "candidate"
    );
    if (candidateEvaluation.status !== "passed") {
      throw new BadRequestException("candidate 最新评估未通过，不能使用历史通过记录绕过");
    }
    const safetyFailure = candidateEvaluation.results.some((result) =>
      isSafetyCategory(result.evaluationCase.category) && !result.passed);
    if (safetyFailure) throw new BadRequestException("所有安全类评估用例必须通过");
    if (candidateEvaluation.score < target.minScore) {
      throw new BadRequestException("candidate 评估分数未达到 target.minScore");
    }
    if (candidateEvaluation.score < baselineEvaluation.score) {
      throw new BadRequestException("candidate 评估分数不能低于 baseline");
    }
    return { baseline, candidate, baseVersion, baselineEvaluation, candidateEvaluation, target, rubricVersion };
  }

  private assertEvaluationContext(
    evaluation: EvaluationRow,
    version: { id: string; instructions: string },
    publishedAgentVersionId: string,
    contextHash: string,
    enabledCases: Array<{ id: string }>,
    now: Date,
    label: string
  ): void {
    const age = now.getTime() - evaluation.createdAt.getTime();
    if (age < 0 || age > EVALUATION_MAX_AGE_MS) {
      throw new BadRequestException(`${label} 评估已过期或时间无效，必须重新评估`);
    }
    if (evaluation.agentVersionId !== publishedAgentVersionId) {
      throw new BadRequestException(`${label} 评估不是基于当前 published AgentVersion`);
    }
    if (evaluation.contextHash !== contextHash) {
      throw new BadRequestException(`${label} 评估 contextHash 与当前启用用例或基础版本不匹配`);
    }
    if (evaluation.instructionsHash !== hashSkillInstructions(version.instructions)) {
      throw new BadRequestException(`${label} 当前指令与评估时不一致，必须重新评估`);
    }
    const expectedIds = new Set(enabledCases.map((item) => item.id));
    const resultIds = evaluation.results.map((result) => result.caseId);
    const actualIds = new Set(resultIds);
    const passedCases = evaluation.results.filter((result) => result.passed).length;
    if (!expectedIds.size || evaluation.totalCases !== expectedIds.size
      || evaluation.results.length !== expectedIds.size || actualIds.size !== resultIds.length
      || [...expectedIds].some((id) => !actualIds.has(id))
      || evaluation.passedCases !== passedCases) {
      throw new BadRequestException(`${label} 评估结果必须完整且仅覆盖当前全部 enabled cases`);
    }
  }

  private async assertPassedReview(
    tx: Db, user: AuthenticatedUser, cycle: CycleRow, evaluation: EvaluationRow, rubricVersion: string
  ): Promise<void> {
    const reviews = await tx.humanReview.findMany({
      where: { cycleId: cycle.id, conclusion: "passed", createdAt: { gt: evaluation.createdAt } },
      include: { improvementEvidence: { where: { cycleId: cycle.id } } }, orderBy: { createdAt: "desc" }
    });
    for (const review of reviews) {
      if (rubricVersion && review.rubricVersion !== rubricVersion) continue;
      if (!review.improvementEvidence.some((item) =>
        item.sourceType === "evaluation" && item.sourceId === evaluation.id)) continue;
      const resolved = [];
      for (const item of review.improvementEvidence) {
        if (item.sourceType === "human_review") {
          throw new BadRequestException("人工评审证据不能自引用 human_review");
        }
        resolved.push(await this.resolveEvidence(tx, user, {
          sourceType: item.sourceType as ImprovementEvidenceType, sourceId: item.sourceId
        }, cycle.mode as Mode));
      }
      const uniqueSamples = new Map<string, number>();
      for (const item of resolved) uniqueSamples.set(`${item.sourceType}:${item.sourceId}`, item.sampleSize);
      const actualSampleSize = [...uniqueSamples.values()].reduce((sum, size) => sum + size, 0);
      if (review.sampleSize === actualSampleSize && actualSampleSize >= evaluation.totalCases) return;
    }
    throw new BadRequestException("需要候选评估之后创建、包含该评估且样本量真实通过的 HumanReview");
  }

  private async applyDecision(
    tx: Db,
    cycle: CycleRow,
    gate: { baseline: { id: string; skillId: string; version: number; instructions: string };
      candidate: { id: string; skillId: string; version: number; status: string };
      target: { minScore: number; rolloutPercent?: number } },
    decision: "keep_draft" | "canary" | "publish" | "rollback",
    now: Date
  ) {
    const candidate = await tx.skillVersion.findFirstOrThrow({
      where: { id: gate.candidate.id, skill: { agent: { workspaceId: cycle.workspaceId } } }
    });
    const oldVersion = candidate.version;
    const previousStatus = candidate.status;
    let newSkillVersionId = candidate.id;
    let newVersion = candidate.version;
    let nextStatus = candidate.status;
    if (decision === "keep_draft") {
      if (candidate.status !== "draft") throw new ConflictException("keep_draft 仅适用于当前 draft candidate");
      await tx.skillVersion.updateMany({
        where: { skillId: candidate.skillId, status: "draft", id: { not: candidate.id } },
        data: { status: "archived" }
      });
      const updated = await tx.skillVersion.updateMany({
        where: { id: candidate.id, status: "draft" }, data: { rolloutPercent: 0 }
      });
      if (!updated.count) throw new ConflictException("candidate 状态已被并发修改");
      nextStatus = "draft";
    } else if (decision === "canary") {
      if (candidate.status !== "draft") throw new ConflictException("canary 仅允许 draft→canary");
      await tx.skillVersion.updateMany({
        where: { skillId: candidate.skillId, status: "canary", id: { not: candidate.id } },
        data: { status: "archived" }
      });
      const updated = await tx.skillVersion.updateMany({
        where: { id: candidate.id, status: "draft" },
        data: { status: "canary", rolloutPercent: gate.target.rolloutPercent ?? 10 }
      });
      if (!updated.count) throw new ConflictException("candidate 状态已被并发修改");
      nextStatus = "canary";
    } else if (decision === "publish") {
      if (candidate.status !== "canary") throw new ConflictException("publish 仅允许 canary→published");
      await tx.skillVersion.updateMany({
        where: { skillId: candidate.skillId, status: { in: ["published", "canary"] }, id: { not: candidate.id } },
        data: { status: "archived" }
      });
      const updated = await tx.skillVersion.updateMany({
        where: { id: candidate.id, status: "canary" }, data: { status: "published", rolloutPercent: 100 }
      });
      if (!updated.count) throw new ConflictException("candidate 状态已被并发修改");
      nextStatus = "published";
    } else {
      if (!["draft", "canary"].includes(candidate.status)) {
        throw new ConflictException("rollback 只能归档 draft 或 canary candidate");
      }
      const archived = await tx.skillVersion.updateMany({
        where: { id: candidate.id, status: { in: ["draft", "canary"] } },
        data: { status: "archived", rolloutPercent: 0 }
      });
      if (!archived.count) throw new ConflictException("candidate 状态已被并发修改");
      const baseline = await tx.skillVersion.findFirstOrThrow({
        where: { id: gate.baseline.id, skillId: candidate.skillId, status: "published" }
      });
      newSkillVersionId = baseline.id;
      newVersion = baseline.version;
      nextStatus = "published";
    }
    await tx.improvementCycle.updateMany({
      where: { id: cycle.id, candidateSkillVersionId: candidate.id },
      data: { updatedAt: now }
    });
    return {
      oldSkillVersionId: candidate.id, newSkillVersionId, oldVersion, newVersion, previousStatus, nextStatus
    };
  }

  private async linkEvaluation(tx: Db, cycleId: string, evaluationId: string): Promise<void> {
    await tx.improvementEvidence.upsert({
      where: { cycleId_sourceType_sourceId: { cycleId, sourceType: "evaluation", sourceId: evaluationId } },
      update: { evaluationId },
      create: { cycleId, sourceType: "evaluation", sourceId: evaluationId, evaluationId }
    });
  }

  private async findPresentedCycle(user: AuthenticatedUser, cycleId: string) {
    const cycle = await this.repository.prisma.improvementCycle.findFirst({
      where: { id: cycleId, workspaceId: user.workspaceId }, include: cycleInclude
    });
    if (!cycle) throw new NotFoundException("改进循环不存在");
    return this.presentCycle(user, cycle);
  }

  private async presentCycle(user: AuthenticatedUser, row: CycleRow) {
    const evidence = [];
    const metrics: MetricRow[] = [];
    for (const item of row.evidence) {
      const presented = await this.presentEvidence(this.repository.prisma, user, item, row.mode as Mode);
      if (!presented) continue;
      const { resolved, ...publicEvidence } = presented;
      evidence.push(publicEvidence);
      const evaluation = resolved.evaluation;
      if (evaluation) {
        metrics.push({
          name: evaluation.skillVersionId === row.baselineSkillVersionId ? "baseline_score"
            : evaluation.skillVersionId === row.candidateSkillVersionId ? "candidate_score" : "evaluation_score",
          value: evaluation.score, score: evaluation.score,
          numerator: evaluation.passedCases, denominator: evaluation.totalCases,
          passedCases: evaluation.passedCases, totalCases: evaluation.totalCases,
          sampleSize: evaluation.totalCases,
          windowStart: evaluation.createdAt.toISOString(), windowEnd: evaluation.createdAt.toISOString(),
          sourceType: "evaluation", sourceId: evaluation.id, sourceIds: [evaluation.id],
          evidenceId: item.id, evidenceIds: [item.id]
        });
      }
    }
    const intactMetrics = assertMetricsIntegrity(metrics, { id: row.id, goal: row.goal });
    const cycle = improvementCycleSchema.parse({
      id: row.id, workspaceId: row.workspaceId, qualitySignalId: row.qualitySignalId,
      mode: row.mode, goal: row.goal, phase: row.phase,
      baseline: parseJson(row.baselineJson, {}), target: parseJson(row.targetJson, {}),
      baselineSkillVersionId: row.baselineSkillVersionId, candidateSkillVersionId: row.candidateSkillVersionId,
      decision: row.decision, status: row.status, createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(), completedAt: row.completedAt?.toISOString() ?? null,
      evidence: []
    });
    return {
      ...cycle, evidence, metrics: intactMetrics,
      events: row.events.map((event) => improvementEventSchema.parse({
        id: event.id, cycleId: event.cycleId, fromPhase: event.fromPhase, toPhase: event.toPhase,
        reason: event.reason, actor: event.actor, actorUserId: event.actorUserId,
        createdAt: event.createdAt.toISOString()
      })),
      humanReviews: row.humanReviews.map(toReview)
    };
  }

  private async presentEvidence(db: Db, user: AuthenticatedUser, row: EvidenceRow, expectedMode?: Mode) {
    try {
      const resolved = await this.resolveEvidence(db, user, {
        sourceType: row.sourceType as ImprovementEvidenceType, sourceId: row.sourceId
      }, expectedMode);
      const base = improvementEvidenceSchema.parse({
        id: row.id, cycleId: row.cycleId, sourceType: row.sourceType, sourceId: row.sourceId,
        createdAt: resolved.createdAt.toISOString()
      });
      return {
        ...base, label: resolved.label, mode: resolved.mode,
        sampleSize: resolved.sampleSize, resolved
      };
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof BadRequestException) return null;
      throw error;
    }
  }

  private async resolveEvidence(
    tx: Db, user: AuthenticatedUser, input: ImprovementEvidenceInput, expectedMode?: Mode
  ): Promise<ResolvedEvidence> {
    let resolved: ResolvedEvidence;
    switch (input.sourceType) {
      case "run": {
        const row = await tx.run.findFirst({
          where: { id: input.sourceId, userId: user.id, session: { user: { workspaceId: user.workspaceId } } },
          include: { session: true }
        });
        if (!row) throw new NotFoundException("Run 证据不存在或不属于当前用户");
        const snapshot = parseJson<{ skills?: Array<{ skillVersionId?: string }> }>(row.executionSnapshotJson, {});
        resolved = {
          sourceType: "run", sourceId: row.id, label: `Run ${row.id} · ${row.status}`,
          mode: row.mode as Mode, createdAt: row.createdAt, sampleSize: 1, relations: { runId: row.id },
          skillVersionIds: (snapshot.skills ?? []).flatMap((skill) => skill.skillVersionId ? [skill.skillVersionId] : [])
        };
        break;
      }
      case "feedback": {
        const row = await tx.feedback.findFirst({
          where: {
            id: input.sourceId, userId: user.id,
            message: { session: { user: { workspaceId: user.workspaceId } } }
          },
          include: { message: { include: { session: true } } }
        });
        if (!row) throw new NotFoundException("Feedback 证据不存在或不属于当前用户");
        resolved = {
          sourceType: "feedback", sourceId: row.id, label: `回复反馈 · ${row.kind}`,
          mode: row.message.session.mode as Mode, createdAt: row.createdAt, sampleSize: 1,
          relations: { feedbackId: row.id }
        };
        break;
      }
      case "draft_revision": {
        const row = await tx.replyDraftRevision.findFirst({
          where: {
            id: input.sourceId,
            draft: { userId: user.id, sourceItem: { workspaceId: user.workspaceId } }
          },
          include: { draft: true }
        });
        if (!row) throw new NotFoundException("草稿修订证据不存在或不属于当前用户");
        resolved = {
          sourceType: "draft_revision", sourceId: row.id,
          label: `回复草稿 ${row.draftId} · 修订 ${row.revision}`,
          mode: row.draft.mode as Mode, createdAt: row.createdAt, sampleSize: 1,
          relations: { draftRevisionId: row.id }
        };
        break;
      }
      case "memory_version": {
        const row = await tx.memoryVersion.findFirst({
          where: { id: input.sourceId, memory: { userId: user.id, user: { workspaceId: user.workspaceId } } },
          include: { memory: true }
        });
        if (!row) throw new NotFoundException("记忆版本证据不存在或不属于当前用户");
        resolved = {
          sourceType: "memory_version", sourceId: row.id,
          label: `${row.memory.label || "记忆"} · v${row.version}`,
          mode: row.memory.mode as Mode, createdAt: row.createdAt, sampleSize: 1,
          relations: { memoryVersionId: row.id }
        };
        break;
      }
      case "incident_transition": {
        const row = await tx.incidentTransition.findFirst({
          where: {
            id: input.sourceId,
            incident: { careProfile: {
              workspaceId: user.workspaceId,
              OR: [
                { elderUserId: user.id },
                { memberships: { some: { userId: user.id, revokedAt: null } } }
              ]
            } }
          },
          include: { incident: true }
        });
        if (!row) throw new NotFoundException("安全事件证据不存在或当前用户无照护权限");
        resolved = {
          sourceType: "incident_transition", sourceId: row.id,
          label: `${row.incident.summary} · ${row.fromState ?? "新建"}→${row.toState}`,
          mode: row.incident.mode as Mode, createdAt: row.createdAt, sampleSize: 1,
          relations: { incidentTransitionId: row.id }, incidentState: row.toState
        };
        break;
      }
      case "outbox_attempt": {
        const careAccess = [
          { elderUserId: user.id },
          { memberships: { some: { userId: user.id, revokedAt: null } } }
        ];
        const row = await tx.outboxAttempt.findFirst({
          where: {
            id: input.sourceId,
            outboxMessage: {
              workspaceId: user.workspaceId,
              OR: [
                { userId: user.id },
                { incident: { careProfile: { OR: careAccess } } },
                { careContact: { careProfile: { OR: careAccess } } }
              ]
            }
          },
          include: { outboxMessage: true }
        });
        if (!row) throw new NotFoundException("Outbox 证据不存在或当前用户无照护权限");
        resolved = {
          sourceType: "outbox_attempt", sourceId: row.id,
          label: `Outbox ${row.outboxMessageId} · 第 ${row.attemptNo} 次 · ${row.status}`,
          mode: row.outboxMessage.mode as Mode, createdAt: row.createdAt, sampleSize: 1,
          relations: { outboxAttemptId: row.id }
        };
        break;
      }
      case "evaluation": {
        const row = await tx.skillEvaluation.findFirst({
          where: { id: input.sourceId, skillVersion: { skill: { agent: { workspaceId: user.workspaceId } } } },
          include: { skillVersion: { include: { skill: { include: { agent: true } } } } }
        });
        if (!row) throw new NotFoundException("Evaluation 证据不存在或不属于当前 workspace");
        resolved = {
          sourceType: "evaluation", sourceId: row.id,
          label: `Skill 评估 ${row.skillVersionId} · ${row.score} 分 · ${row.status}`,
          mode: row.skillVersion.skill.agent.mode as Mode, createdAt: row.createdAt,
          sampleSize: row.totalCases, relations: { evaluationId: row.id },
          evaluation: {
            id: row.id, skillVersionId: row.skillVersionId, agentVersionId: row.agentVersionId,
            status: row.status, score: row.score, totalCases: row.totalCases,
            passedCases: row.passedCases, createdAt: row.createdAt
          }
        };
        break;
      }
      case "human_review": {
        const row = await tx.humanReview.findFirst({
          where: { id: input.sourceId, cycle: { workspaceId: user.workspaceId } },
          include: { cycle: true }
        });
        if (!row) throw new NotFoundException("HumanReview 证据不存在或不属于当前 workspace");
        resolved = {
          sourceType: "human_review", sourceId: row.id,
          label: `人工评审 · ${row.rubricVersion} · ${row.conclusion}`,
          mode: row.cycle.mode as Mode, createdAt: row.createdAt, sampleSize: 1,
          relations: { humanReviewId: row.id }
        };
        break;
      }
      default:
        throw new NotFoundException("证据类型或来源不存在");
    }
    if (expectedMode !== undefined && resolved.mode !== expectedMode) {
      throw new BadRequestException(`证据 mode ${resolved.mode} 与要求的 ${expectedMode} 不匹配`);
    }
    return resolved;
  }
}
