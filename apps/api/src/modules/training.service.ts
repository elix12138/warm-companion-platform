import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import {
  trainingDatasetSplitsSchema, trainingWorkerResultSchema, trainingWorkerTaskSchema,
  type CreateTrainingDatasetInput, type CreateTrainingJobInput, type TrainingSample,
  type TrainingWorkerResult
} from "@warm/contracts";
import {
  parseJson, PlatformRepository, Prisma, toModelCandidate, toTrainingDataset, toTrainingJob, VersionStateError
} from "@warm/database";
import { TRAINING_DATA_ROOT, TRAINING_RUNNER, type TrainingRunner } from "./training-runner.js";
import { TrainingEvaluationsService } from "./training-evaluations.service.js";
import { AccessService, ConsentService } from "../auth/access.service.js";

const ACTIVE_STATUSES = ["queued", "preflight", "running", "interrupted"];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

async function fileSha256(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

function insideDirectory(root: string, path: string) {
  const relativePath = relative(resolve(root), resolve(path));
  return relativePath.length > 0 && !relativePath.startsWith("..") && !isAbsolute(relativePath);
}

export function redactTrainingText(value: string) {
  return value
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[已脱敏邮箱]")
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[已脱敏手机号]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, "Bearer [已脱敏凭据]")
    .replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, "[已脱敏证件号]");
}

export function splitTrainingSamples(samples: TrainingSample[]) {
  const sorted = [...samples].sort((left, right) => sha256(JSON.stringify(left)).localeCompare(sha256(JSON.stringify(right))));
  const splits = {
    test: sorted.slice(0, 1),
    validation: sorted.slice(1, 2),
    train: sorted.slice(2)
  };
  return trainingDatasetSplitsSchema.parse(splits);
}

@Injectable()
export class TrainingService {
  private readonly running = new Set<string>();
  private readonly logQueues = new Map<string, Promise<void>>();

  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(TRAINING_RUNNER) private readonly runner: TrainingRunner,
    @Inject(TrainingEvaluationsService) private readonly evaluations: TrainingEvaluationsService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(ConsentService) private readonly consent: ConsentService
  ) {}

  async list(userId: string) {
    await this.access.authorizeById(userId, "training.read");
    const ownership = { datasetVersion: { dataset: { ownerId: userId } } };
    const [datasets, jobs, candidates] = await Promise.all([
      this.repository.prisma.trainingDataset.findMany({
        where: { ownerId: userId }, include: { versions: { orderBy: { version: "desc" } } }, orderBy: { updatedAt: "desc" }
      }),
      this.repository.prisma.trainingJob.findMany({ where: ownership, orderBy: { createdAt: "desc" }, take: 100 }),
      this.repository.prisma.modelCandidate.findMany({ where: { job: ownership }, orderBy: { createdAt: "desc" }, take: 100 })
    ]);
    return {
      datasets: datasets.map(toTrainingDataset), jobs: jobs.map(toTrainingJob), candidates: candidates.map(toModelCandidate)
    };
  }

  async createDataset(userId: string, input: CreateTrainingDatasetInput) {
    const actor = await this.access.authorizeById(userId, "training.write", { newAction: true });
    await this.consent.assertActive(actor, "training");
    const ids = new Set<string>();
    const prompts = new Set<string>();
    let redactedSamples = 0;
    const samples = input.samples.map((sample) => {
      if (ids.has(sample.id)) throw new VersionStateError(`样本 ID 重复：${sample.id}`);
      ids.add(sample.id);
      const prompt = redactTrainingText(sample.prompt);
      const response = redactTrainingText(sample.response);
      const promptKey = prompt.toLocaleLowerCase().replace(/\s+/g, " ").trim();
      if (prompts.has(promptKey)) throw new VersionStateError("检测到重复 prompt；请先去重，避免训练与评估泄漏");
      prompts.add(promptKey);
      if (prompt !== sample.prompt || response !== sample.response) redactedSamples += 1;
      return { ...sample, prompt, response };
    });
    const splits = splitTrainingSamples(samples);
    const contentHash = sha256(JSON.stringify([...samples].sort((a, b) => a.id.localeCompare(b.id))));
    try {
      const row = await this.repository.prisma.trainingDataset.create({ data: {
        ownerId: userId, name: input.name, description: input.description,
        versions: { create: {
          version: 1, contentHash, consentRecord: input.consentRecord, samplesJson: JSON.stringify(splits),
          sampleCount: samples.length, trainCount: splits.train.length,
          validationCount: splits.validation.length, testCount: splits.test.length, redactedSamples
        } }
      }, include: { versions: true } });
      return toTrainingDataset(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new VersionStateError("同名训练数据集已存在");
      }
      throw error;
    }
  }

  async createJob(userId: string, input: CreateTrainingJobInput) {
    await this.access.authorizeById(userId, "training.write", { newAction: true, targetType: "datasetVersion", targetId: input.datasetVersionId });
    await this.access.assertAgentForUser(userId, input.agentId, "training.write");
    const [datasetVersion, agent, active] = await Promise.all([
      this.repository.prisma.trainingDatasetVersion.findFirst({
        where: { id: input.datasetVersionId, dataset: { ownerId: userId } }, include: { dataset: true }
      }),
      this.repository.prisma.agent.findFirst({
        where: { id: input.agentId }, include: { versions: { where: { status: "published" }, take: 1 } }
      }),
      this.repository.prisma.trainingJob.count({ where: { status: { in: ACTIVE_STATUSES } } })
    ]);
    if (!datasetVersion || !agent) return null;
    if (!agent.versions.length) throw new VersionStateError("目标 Agent 没有已发布基线版本");
    if (active) throw new VersionStateError("本机已有训练或待恢复任务；为避免资源争用，请先完成或恢复该任务");
    const id = `job_${randomUUID()}`;
    const candidateTag = `warm-${agent.slug}-${id.slice(-8)}:candidate`;
    const row = await this.repository.prisma.trainingJob.create({ data: {
      id, datasetVersionId: datasetVersion.id, agentId: agent.id, baseModel: input.baseModel,
      candidateTag, status: "queued", configJson: JSON.stringify(input.config)
    } });
    await this.launch(row.id);
    return toTrainingJob(await this.repository.prisma.trainingJob.findUniqueOrThrow({ where: { id: row.id } }));
  }

  private outputDir(jobId: string) { return resolve(TRAINING_DATA_ROOT, jobId); }
  private resultPath(jobId: string) { return resolve(this.outputDir(jobId), "result.json"); }

  private async launch(jobId: string) {
    const job = await this.repository.prisma.trainingJob.findUniqueOrThrow({
      where: { id: jobId }, include: { datasetVersion: true }
    });
    const outputDir = this.outputDir(jobId);
    await mkdir(outputDir, { recursive: true });
    const splits = trainingDatasetSplitsSchema.parse(parseJson(job.datasetVersion.samplesJson, {}));
    const task = trainingWorkerTaskSchema.parse({
      schemaVersion: 1, jobId, outputDir, resultPath: this.resultPath(jobId),
      baseModel: job.baseModel, candidateTag: job.candidateTag,
      datasetVersion: {
        id: job.datasetVersionId, contentHash: job.datasetVersion.contentHash,
        train: splits.train, validation: splits.validation
      },
      config: parseJson(job.configJson, {})
    });
    // 测试集永不写入 worker 任务，恢复时也复用同一切分与不可变候选标签。
    const taskPath = resolve(outputDir, "task.json");
    await writeFile(taskPath, `${JSON.stringify(task, null, 2)}\n`, { mode: 0o600 });
    await this.repository.prisma.trainingJob.update({
      where: { id: jobId },
      data: {
        status: "preflight", error: null, preflightJson: null, completedAt: null, pid: null,
        attempts: { increment: 1 }, startedAt: job.startedAt ?? new Date()
      }
    });
    this.running.add(jobId);
    try {
      const handle = await this.runner.start({
        taskPath,
        onLog: (line) => this.appendLog(jobId, line),
        onExit: (code, error) => { void this.complete(jobId, code, error); }
      });
      await this.repository.prisma.trainingJob.update({
        where: { id: jobId }, data: { status: "running", pid: handle.pid }
      });
    } catch (error) {
      this.running.delete(jobId);
      await this.repository.prisma.trainingJob.update({
        where: { id: jobId },
        data: {
          status: "failed", error: `训练 worker 启动失败：${error instanceof Error ? error.message : "未知错误"}`,
          completedAt: new Date(), pid: null
        }
      });
    }
  }

  private appendLog(jobId: string, line: string) {
    const previous = this.logQueues.get(jobId) ?? Promise.resolve();
    const next = previous.then(async () => {
      const job = await this.repository.prisma.trainingJob.findUnique({ where: { id: jobId }, select: { logsJson: true } });
      if (!job) return;
      const logs = parseJson<string[]>(job.logsJson, []);
      logs.push(`${new Date().toISOString()} ${line}`.slice(0, 2200));
      await this.repository.prisma.trainingJob.update({
        where: { id: jobId }, data: { logsJson: JSON.stringify(logs.slice(-200)) }
      });
    }).catch(() => undefined);
    this.logQueues.set(jobId, next);
    void next.finally(() => { if (this.logQueues.get(jobId) === next) this.logQueues.delete(jobId); });
  }

  private async failJob(jobId: string, error: string, preflight?: unknown) {
    this.running.delete(jobId);
    await this.repository.prisma.trainingJob.update({
      where: { id: jobId },
      data: {
        status: "failed", error, completedAt: new Date(), pid: null,
        ...(preflight === undefined ? {} : { preflightJson: JSON.stringify(preflight) })
      }
    });
  }

  private async complete(jobId: string, code: number | null, processError?: string) {
    try {
      let result: TrainingWorkerResult;
      try {
        result = trainingWorkerResultSchema.parse(JSON.parse(await readFile(this.resultPath(jobId), "utf8")));
      } catch (error) {
        await this.failJob(jobId, processError
          ? `训练 worker 进程错误：${processError}`
          : `训练 worker 未生成有效结果（退出码 ${code ?? "未知"}）：${error instanceof Error ? error.message : "未知错误"}`);
        return;
      }
      const job = await this.repository.prisma.trainingJob.findUniqueOrThrow({ where: { id: jobId } });
      if (result.jobId !== jobId) {
        await this.failJob(jobId, "训练结果 jobId 不匹配，已拒绝入库", result.preflight);
        return;
      }
      if (result.status === "blocked" || result.status === "failed") {
        this.running.delete(jobId);
        await this.repository.prisma.trainingJob.update({
          where: { id: jobId },
          data: {
            status: result.status, error: result.error ?? "训练未完成", preflightJson: JSON.stringify(result.preflight),
            completedAt: new Date(), pid: null
          }
        });
        return;
      }
      if (code !== 0) {
        await this.failJob(jobId, `worker 声明成功但进程退出码为 ${code ?? "未知"}`, result.preflight);
        return;
      }
      if (result.candidateTag !== job.candidateTag || !result.artifactPath || !/^[a-f0-9]{64}$/.test(result.artifactSha256 ?? "")) {
        await this.failJob(jobId, "训练结果缺少匹配的候选标签、GGUF 产物或 SHA-256", result.preflight);
        return;
      }
      const outputDir = this.outputDir(jobId);
      if (!insideDirectory(outputDir, result.artifactPath) || (result.modelfilePath && !insideDirectory(outputDir, result.modelfilePath))) {
        await this.failJob(jobId, "训练产物必须位于该任务的独立目录中", result.preflight);
        return;
      }
      const artifactSha256 = await fileSha256(result.artifactPath);
      if (artifactSha256 !== result.artifactSha256) {
        await this.failJob(jobId, "GGUF 实际 SHA-256 与 worker 结果不一致", result.preflight);
        return;
      }
      if (result.modelfilePath) {
        if (!result.modelfileSha256 || await fileSha256(result.modelfilePath) !== result.modelfileSha256) {
          await this.failJob(jobId, "Modelfile 实际 SHA-256 校验失败", result.preflight);
          return;
        }
      }
      await this.repository.prisma.$transaction(async (tx) => {
        const existing = await tx.modelCandidate.findUnique({ where: { jobId } });
        if (existing) throw new VersionStateError("该训练任务已经生成不可变候选，不能覆盖");
        await tx.modelCandidate.create({ data: {
          jobId, agentId: job.agentId, baseModel: job.baseModel, baseModelDigest: result.baseModelDigest,
          candidateTag: job.candidateTag, artifactPath: result.artifactPath!, artifactSha256,
          modelfilePath: result.modelfilePath, modelfileSha256: result.modelfileSha256,
          metricsJson: JSON.stringify(result.metrics)
        } });
        await tx.trainingJob.update({
          where: { id: jobId },
          data: {
            status: "succeeded", error: null, preflightJson: JSON.stringify(result.preflight),
            completedAt: new Date(), pid: null
          }
        });
      });
      this.running.delete(jobId);
    } catch (error) {
      await this.failJob(jobId, `训练结果入库失败：${error instanceof Error ? error.message : "未知错误"}`);
    }
  }

  async recover(userId: string, jobId: string) {
    await this.access.authorizeById(userId, "training.write", { newAction: true, targetType: "trainingJob", targetId: jobId });
    const job = await this.repository.prisma.trainingJob.findFirst({
      where: { id: jobId, datasetVersion: { dataset: { ownerId: userId } } }, include: { candidate: true }
    });
    if (!job) return null;
    if (!["failed", "blocked", "interrupted"].includes(job.status) || job.candidate) {
      throw new VersionStateError("只有未完成且未生成候选的失败、阻塞或中断任务可以恢复");
    }
    if (this.running.has(jobId) || (job.pid && this.processAlive(job.pid))) {
      throw new VersionStateError("旧训练 worker 仍在运行，不能重复启动");
    }
    await this.launch(jobId);
    return toTrainingJob(await this.repository.prisma.trainingJob.findUniqueOrThrow({ where: { id: jobId } }));
  }

  private processAlive(pid: number) {
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
  }

  async recoverInterrupted() {
    await this.repository.prisma.trainingJob.updateMany({
      where: { status: { in: ["queued", "preflight", "running"] } },
      data: { status: "interrupted", error: "API 重启后需要人工确认恢复；不会重复启动仍在运行的 worker" }
    });
    await this.repository.prisma.modelCandidate.updateMany({
      where: { evaluationStatus: "running" }, data: { evaluationStatus: "failed", evaluatedAt: new Date() }
    });
  }

  async evaluate(userId: string, candidateId: string) {
    await this.access.authorizeById(userId, "evaluation.write", { newAction: true, targetType: "modelCandidate", targetId: candidateId });
    return this.evaluations.evaluate(userId, candidateId);
  }

  async publish(userId: string, candidateId: string) {
    await this.access.authorizeById(userId, "training.publish", { newAction: true, targetType: "modelCandidate", targetId: candidateId });
    // 人工审核门禁：未审核通过的候选禁止发布
    const candidate = await this.repository.prisma.modelCandidate.findFirst({
      where: { id: candidateId, job: { datasetVersion: { dataset: { ownerId: userId } } } }
    });
    if (!candidate) return null;
    if (candidate.reviewStatus !== "approved") {
      throw new VersionStateError("模型候选尚未通过人工审核；请先在审核面板批准后再发布");
    }
    const key = await this.evaluations.currentKey(userId, candidateId);
    if (!key) return null;
    return this.repository.publishModelCandidate(userId, candidateId, key);
  }

  /**
   * 人工审核候选：approved / rejected。
   * 审核是发布的前置门禁；rejected 的候选永远不允许发布。
   */
  async review(userId: string, candidateId: string, input: { decision: "approved" | "rejected"; reason?: string }) {
    await this.access.authorizeById(userId, "training.write", { newAction: true, targetType: "modelCandidate", targetId: candidateId });
    const candidate = await this.repository.prisma.modelCandidate.findFirst({
      where: { id: candidateId, job: { datasetVersion: { dataset: { ownerId: userId } } } }
    });
    if (!candidate) return null;
    if (candidate.reviewStatus === "approved" && input.decision === "approved") {
      throw new VersionStateError("该候选已审核通过，不能重复审核");
    }
    if (candidate.publishedVersionId) {
      throw new VersionStateError("该候选已发布，不能修改审核结果");
    }
    if (input.decision === "rejected" && !input.reason?.trim()) {
      throw new VersionStateError("拒绝候选时必须填写原因，便于回溯");
    }
    const updated = await this.repository.prisma.modelCandidate.update({
      where: { id: candidateId },
      data: {
        reviewStatus: input.decision,
        reviewReason: input.reason?.trim() ?? null,
        reviewAt: new Date(),
        reviewByUserId: userId
      }
    });
    return toModelCandidate(updated);
  }
}
