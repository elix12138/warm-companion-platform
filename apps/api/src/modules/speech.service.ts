import { spawn } from "node:child_process";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException,
  OnModuleInit, ServiceUnavailableException
} from "@nestjs/common";
import {
  carePolicySchema,
  type AvatarProfile, type CreateAvatarProfileInput, type RequestAvatarSpeechInput,
  type SpeechArtifact, type TranscribeAudioInput
} from "@warm/contracts";
import { parseJson, PlatformRepository, Prisma } from "@warm/database";
import { z } from "zod";
import { AccessService } from "../auth/access.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { SiliconFlowTtsProvider } from "./siliconflow-tts.provider.js";
import {
  inspectPcm16Wav, MAX_SPEECH_AUDIO_BYTES, parsePcm16WavBase64, SpeechAudioValidationError
} from "./speech-audio.js";

export const SPEECH_WORKER_ROOT = fileURLToPath(new URL("../../../../services/speech-worker/", import.meta.url));
export const SPEECH_DATA_ROOT = fileURLToPath(new URL("../../../../.warm/speech/", import.meta.url));
export const VOICE_DISCLOSURE = "这是 AI 合成声音，不是本人实时发言。";

const ACTIVE_STATUSES = ["queued", "processing"];
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const LOCAL_CHALLENGE_SECRET = "warm-local-voice-challenge-secret";
const CHALLENGES = [
  "暖伴正在验证我的声音，我同意仅用于陪伴对话。",
  "请用清晰自然的声音朗读这句话，并确认本人授权。",
  "这段录音用于我的声音档案，不代表实时发言。"
];
const workerResultSchema = z.object({
  schemaVersion: z.literal(1),
  artifactId: z.string(),
  kind: z.enum(["asr", "tts"]),
  status: z.enum(["succeeded", "failed", "blocked"]),
  model: z.string().nullable().optional(),
  device: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  audioHash: z.string().nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  latencyMs: z.number().int().nonnegative().nullable().optional(),
  transcript: z.string().nullable().optional(),
  outputAudioPath: z.string().nullable().optional()
}).passthrough();
const recoveryTaskSchema = z.object({
  artifactId: z.string(), kind: z.literal("tts"), text: z.string()
}).passthrough();
const preflightSectionSchema = z.object({ status: z.enum(["ready", "blocked"]) }).passthrough();
const preflightReportSchema = z.object({
  schemaVersion: z.literal(1), asr: preflightSectionSchema, tts: preflightSectionSchema
}).passthrough();

type SpeechRow = Prisma.SpeechArtifactGetPayload<Prisma.SpeechArtifactDefaultArgs>;
type AvatarRow = Prisma.AvatarProfileGetPayload<Prisma.AvatarProfileDefaultArgs>;
type WorkerResult = z.infer<typeof workerResultSchema>;
type PreflightReport = z.infer<typeof preflightReportSchema>;
type TaskCommon = {
  schemaVersion: 1;
  artifactId: string;
  outputDir: string;
  resultPath: string;
  model: string;
  device: "auto" | "cpu" | "cuda";
};
type WorkerTask = TaskCommon & (
  | { kind: "asr"; inputAudioPath: string }
  | { kind: "tts"; referenceAudioPath: string; referenceText: string; text: string; outputAudioPath: string }
);
type ChallengePayload = {
  version: 1;
  careProfileId: string;
  elderUserId: string;
  challengeText: string;
  expiresAt: number;
};

class InactiveArtifactError extends Error {}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "未知错误";
}

function toAvatar(row: AvatarRow): AvatarProfile {
  return {
    id: row.id,
    careProfileId: row.careProfileId,
    ownerUserId: row.ownerUserId,
    styleProfileVersionId: row.styleProfileVersionId,
    consentRecordId: row.consentRecordId,
    voiceVersion: row.voiceVersion,
    voiceModel: row.voiceModel,
    referenceAudioHash: row.referenceAudioHash,
    disclosureText: row.disclosureText,
    status: row.status as AvatarProfile["status"],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null
  };
}

function publicError(value: string | null) {
  if (!value) return null;
  const root = resolve(SPEECH_DATA_ROOT);
  return value.split(root).join("[speech-storage]");
}

function toArtifact(row: SpeechRow): SpeechArtifact {
  return {
    id: row.id,
    careProfileId: row.careProfileId,
    avatarProfileId: row.avatarProfileId,
    runId: row.runId,
    consentRecordId: row.consentRecordId,
    kind: row.kind as SpeechArtifact["kind"],
    status: row.status as SpeechArtifact["status"],
    audioHash: row.audioHash,
    transcript: row.transcript,
    model: row.model,
    device: row.device,
    mimeType: row.mimeType,
    storagePath: null,
    sizeBytes: row.sizeBytes,
    durationMs: row.durationMs,
    latencyMs: row.latencyMs,
    error: publicError(row.error),
    retentionUntil: row.retentionUntil?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

function validId(id: string) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
}

function samePath(left: string, right: string) {
  return isAbsolute(left) && resolve(left) === resolve(right);
}

@Injectable()
export class SpeechService implements OnModuleInit {
  private readonly running = new Set<string>();

  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(SiliconFlowTtsProvider) private readonly cloudTts: SiliconFlowTtsProvider
  ) {}

  async onModuleInit() {
    await this.cleanupExpired();
    await this.recoverPending();
  }

  private artifactDir(id: string) {
    if (!validId(id)) throw new BadRequestException("语音产物 ID 无效");
    const path = resolve(SPEECH_DATA_ROOT, "artifacts", id);
    if (dirname(path) !== resolve(SPEECH_DATA_ROOT, "artifacts") || basename(path) !== id) {
      throw new BadRequestException("语音产物路径无效");
    }
    return path;
  }

  private avatarDir(id: string) {
    if (!validId(id)) throw new BadRequestException("Avatar ID 无效");
    const path = resolve(SPEECH_DATA_ROOT, "avatars", id);
    if (dirname(path) !== resolve(SPEECH_DATA_ROOT, "avatars") || basename(path) !== id) {
      throw new BadRequestException("Avatar 路径无效");
    }
    return path;
  }

  private inputPath(id: string) { return resolve(this.artifactDir(id), "input.wav"); }
  private outputPath(id: string) { return resolve(this.artifactDir(id), "speech.wav"); }
  private resultPath(id: string) { return resolve(this.artifactDir(id), "result.json"); }
  private taskPath(id: string) { return resolve(this.artifactDir(id), "task.json"); }
  private referencePath(id: string) { return resolve(this.avatarDir(id), "reference.wav"); }
  private referenceTextPath(id: string) { return resolve(this.avatarDir(id), "reference.txt"); }

  private modelFor(kind: "asr" | "tts") {
    const configured = process.env[kind === "asr" ? "SPEECH_FUNASR_MODEL" : "SPEECH_COSYVOICE_MODEL"]?.trim();
    return configured ? resolve(configured) : null;
  }

  private requestedDevice(): "auto" | "cpu" | "cuda" {
    const value = process.env.SPEECH_DEVICE?.trim() || "auto";
    if (value !== "auto" && value !== "cpu" && value !== "cuda") {
      throw new Error("SPEECH_DEVICE 只允许 auto、cpu 或 cuda");
    }
    return value;
  }

  private workerEnvironment() {
    return {
      ...process.env,
      PYTHONUNBUFFERED: "1",
      SPEECH_FUNASR_MODEL: this.modelFor("asr") ?? "",
      SPEECH_COSYVOICE_MODEL: this.modelFor("tts") ?? ""
    };
  }

  private pythonFor(kind: "asr" | "tts") {
    return (kind === "tts" ? process.env.SPEECH_TTS_PYTHON : undefined)?.trim()
      || process.env.SPEECH_PYTHON?.trim() || "python";
  }

  private runPreflightCommand(python: string): Promise<PreflightReport> {
    return new Promise((resolveReport) => {
      let stdout = "";
      let stderr = "";
      let processError = "";
      let settled = false;
      const child = spawn(python, ["-m", "speech_worker", "--preflight"], {
        cwd: SPEECH_WORKER_ROOT,
        shell: false,
        windowsHide: true,
        env: this.workerEnvironment(),
        stdio: ["ignore", "pipe", "pipe"]
      });
      const timer = setTimeout(() => {
        processError = "语音 preflight 超时";
        child.kill();
      }, 30_000);
      timer.unref();
      const blocked = (message: string): PreflightReport => {
        const section = () => ({ status: "blocked" as const, ready: false, device: null, errors: [message] });
        return { schemaVersion: 1, asr: section(), tts: section() };
      };
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (processError || code !== 0) {
          resolveReport(blocked(processError || stderr.trim() || `语音 preflight 退出码 ${code ?? "未知"}`));
          return;
        }
        try {
          resolveReport(preflightReportSchema.parse(JSON.parse(stdout)));
        } catch (error) {
          resolveReport(blocked(`语音 preflight 输出无效：${errorText(error)}`));
        }
      };
      const append = (target: "stdout" | "stderr", chunk: unknown) => {
        const next = String(chunk);
        if (stdout.length + stderr.length + next.length > 2 * 1024 * 1024) {
          processError = "语音 preflight 输出超过 2 MiB";
          child.kill();
          return;
        }
        if (target === "stdout") stdout += next;
        else stderr += next;
      };
      child.stdout.on("data", (chunk) => append("stdout", chunk));
      child.stderr.on("data", (chunk) => append("stderr", chunk));
      child.once("error", (error) => {
        processError = `无法启动语音 preflight：${error.message}`;
        finish(null);
      });
      child.once("close", (code) => finish(code));
    });
  }

  async preflight(user: AuthenticatedUser) {
    await this.access.authorize(user, "run.read", {
      newAction: true, mode: "elder", targetType: "speech", targetId: "preflight"
    });
    const primary = await this.runPreflightCommand(this.pythonFor("asr"));
    // TTS：云端 SiliconFlow 可用时直接 ready，不依赖本地 Python/GPU
    if (this.cloudTts.isAvailable()) {
      return { ...primary, tts: { status: "ready" as const, ready: true, device: "cloud", errors: [] } };
    }
    const ttsPython = this.pythonFor("tts");
    if (ttsPython === this.pythonFor("asr")) return primary;
    const secondary = await this.runPreflightCommand(ttsPython);
    return { ...primary, tts: secondary.tts };
  }

  private challengeSecret() {
    const configured = process.env.VOICE_CHALLENGE_SECRET?.trim() || process.env.AUTH_SESSION_SECRET?.trim();
    if (configured) return configured;
    if (process.env.NODE_ENV === "production" || process.env.PUBLIC_DEPLOYMENT === "true") return null;
    return LOCAL_CHALLENGE_SECRET;
  }

  private signature(payload: string, secret: string) {
    return createHmac("sha256", secret).update(payload).digest("base64url");
  }

  async challenge(user: AuthenticatedUser, careProfileId: string) {
    const profile = await this.access.assertCareProfile(user, careProfileId, "run.write", { newAction: true, admin: true });
    const secret = this.challengeSecret();
    if (!secret) throw new ServiceUnavailableException("公开部署必须配置 VOICE_CHALLENGE_SECRET 或 AUTH_SESSION_SECRET");
    const challengeText = `${CHALLENGES[randomInt(CHALLENGES.length)]} 验证码 ${randomInt(1_000_000).toString().padStart(6, "0")}`;
    const payload: ChallengePayload = {
      version: 1,
      careProfileId: profile.id,
      elderUserId: profile.elderUserId,
      challengeText,
      expiresAt: Date.now() + CHALLENGE_TTL_MS
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    return {
      challengeText,
      challengeToken: `${encoded}.${this.signature(encoded, secret)}`,
      expiresAt: new Date(payload.expiresAt).toISOString()
    };
  }

  private verifyChallenge(token: string, careProfileId: string, elderUserId: string) {
    const secret = this.challengeSecret();
    if (!secret) throw new ServiceUnavailableException("公开部署必须配置 VOICE_CHALLENGE_SECRET 或 AUTH_SESSION_SECRET");
    const [encoded, supplied, extra] = token.split(".");
    if (!encoded || !supplied || extra) throw new BadRequestException("声音挑战 token 无效");
    const expected = this.signature(encoded, secret);
    const suppliedBuffer = Buffer.from(supplied);
    const expectedBuffer = Buffer.from(expected);
    if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) {
      throw new BadRequestException("声音挑战 token 签名无效");
    }
    let payload: ChallengePayload;
    try {
      payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as ChallengePayload;
    } catch {
      throw new BadRequestException("声音挑战 token 内容无效");
    }
    if (payload.version !== 1 || payload.careProfileId !== careProfileId || payload.elderUserId !== elderUserId
      || typeof payload.challengeText !== "string" || !Number.isSafeInteger(payload.expiresAt)
      || payload.expiresAt <= Date.now() || payload.expiresAt > Date.now() + CHALLENGE_TTL_MS + 1000) {
      throw new BadRequestException("声音挑战 token 已过期或与照护档案不匹配");
    }
    return payload;
  }

  private parseAudio(value: string) {
    try {
      return parsePcm16WavBase64(value);
    } catch (error) {
      if (error instanceof SpeechAudioValidationError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private retentionUntil(policyJson: string) {
    const parsed = carePolicySchema.partial().safeParse(parseJson<Record<string, unknown>>(policyJson, {}));
    const hours = parsed.success ? parsed.data.audioRetentionHours ?? 24 : 24;
    return new Date(Date.now() + hours * 60 * 60 * 1000);
  }

  async createAvatar(user: AuthenticatedUser, careProfileId: string, input: CreateAvatarProfileInput, token: string) {
    const profile = await this.access.assertCareProfile(user, careProfileId, "run.write", { newAction: true, admin: true });
    const challenge = this.verifyChallenge(token, profile.id, profile.elderUserId);
    if (input.referenceText !== challenge.challengeText || input.challengeText !== challenge.challengeText) {
      throw new BadRequestException("朗读文本必须与未过期的声音挑战完全一致");
    }
    const consent = await this.repository.prisma.consentRecord.findFirst({
      where: {
        id: input.consentRecordId,
        workspaceId: profile.workspaceId,
        userId: profile.elderUserId,
        purpose: "voice_clone",
        mode: "elder",
        revokedAt: null,
        grantedAt: { lte: new Date() }
      }
    });
    if (!consent) throw new BadRequestException("声音克隆授权不存在、已撤销或不属于老人本人");
    const evidence = parseJson<Record<string, unknown>>(consent.evidenceJson, {});
    if (evidence.challengeText !== input.challengeText) {
      throw new BadRequestException("授权证据中的 challengeText 与本次朗读挑战不一致");
    }
    const audio = this.parseAudio(input.referenceAudioBase64);
    if (audio.sampleRate !== 16000) throw new BadRequestException("声音克隆参考音频必须是 16 kHz PCM16 WAV");
    const id = `avatar_${randomUUID()}`;
    const directory = this.avatarDir(id);
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(this.referencePath(id), audio.buffer, { mode: 0o600, flag: "wx" });
      await writeFile(this.referenceTextPath(id), input.referenceText, { mode: 0o600, flag: "wx" });
      const row = await this.repository.prisma.avatarProfile.create({ data: {
        id,
        careProfileId: profile.id,
        ownerUserId: profile.elderUserId,
        consentRecordId: consent.id,
        voiceVersion: input.voiceVersion,
        voiceModel: null,
        referenceAudioHash: audio.hash,
        disclosureText: VOICE_DISCLOSURE,
        status: "active"
      } });
      return toAvatar(row);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async listAvatars(user: AuthenticatedUser, careProfileId: string) {
    await this.access.assertCareProfile(user, careProfileId, "run.read");
    const rows = await this.repository.prisma.avatarProfile.findMany({
      where: { careProfileId }, orderBy: { createdAt: "desc" }, take: 100
    });
    return rows.map(toAvatar);
  }

  async revokeAvatar(user: AuthenticatedUser, id: string) {
    const existing = await this.repository.prisma.avatarProfile.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Avatar 不存在");
    await this.access.assertCareProfile(user, existing.careProfileId, "run.write", { newAction: true, admin: true });
    if (existing.revokedAt || existing.status === "revoked") return toAvatar(existing);
    const now = new Date();
    const artifacts = await this.repository.prisma.speechArtifact.findMany({ where: { avatarProfileId: id } });
    await this.repository.prisma.$transaction(async (tx) => {
      if (existing.consentRecordId) {
        await tx.consentRecord.updateMany({
          where: { id: existing.consentRecordId, revokedAt: null }, data: { revokedAt: now }
        });
      }
      await tx.avatarProfile.update({ where: { id }, data: { status: "revoked", revokedAt: now } });
      await tx.speechArtifact.updateMany({
        where: { avatarProfileId: id, status: { in: ACTIVE_STATUSES } },
        data: {
          status: "blocked",
          error: "声音授权已撤销；结果不可使用，运行中进程未被强制停止",
          transcript: null,
          deletedAt: now
        }
      });
      await tx.speechArtifact.updateMany({
        where: { avatarProfileId: id, deletedAt: null }, data: { deletedAt: now }
      });
    });
    await rm(this.avatarDir(id), { recursive: true, force: true });
    for (const artifact of artifacts) await this.removeArtifactAudio(artifact);
    return toAvatar(await this.repository.prisma.avatarProfile.findUniqueOrThrow({ where: { id } }));
  }

  async transcribe(user: AuthenticatedUser, careProfileId: string, input: TranscribeAudioInput) {
    const profile = await this.access.assertCareProfile(user, careProfileId, "run.write", { newAction: true });
    if (input.sessionId) {
      const session = await this.repository.prisma.session.findFirst({
        where: { id: input.sessionId, userId: profile.elderUserId, mode: "elder" }, select: { id: true }
      });
      if (!session) throw new BadRequestException("sessionId 必须属于老人本人且为 elder 会话");
    }
    await this.cleanupExpired();
    const audio = this.parseAudio(input.audioBase64);
    const id = `speech_${randomUUID()}`;
    const directory = this.artifactDir(id);
    await mkdir(directory, { recursive: true });
    await writeFile(this.inputPath(id), audio.buffer, { mode: 0o600, flag: "wx" });
    const model = this.modelFor("asr");
    let row: SpeechRow;
    try {
      row = await this.repository.prisma.speechArtifact.create({ data: {
        id,
        careProfileId,
        kind: "asr",
        status: model ? "queued" : "blocked",
        audioHash: audio.hash,
        transcript: null,
        mimeType: "audio/wav",
        storagePath: this.inputPath(id),
        sizeBytes: audio.sizeBytes,
        durationMs: audio.durationMs,
        retentionUntil: this.retentionUntil(profile.policyJson),
        error: model ? null : "未配置 SPEECH_FUNASR_MODEL，未启动 ASR worker"
      } });
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
    if (model) await this.launch(id);
    return toArtifact(await this.repository.prisma.speechArtifact.findUniqueOrThrow({ where: { id: row.id } }));
  }

  async listArtifacts(user: AuthenticatedUser, careProfileId: string) {
    await this.access.assertCareProfile(user, careProfileId, "run.read");
    await this.cleanupExpired();
    const rows = await this.repository.prisma.speechArtifact.findMany({
      where: { careProfileId }, orderBy: { createdAt: "desc" }, take: 100
    });
    return rows.map(toArtifact);
  }

  async requestSpeech(user: AuthenticatedUser, careProfileId: string, input: RequestAvatarSpeechInput) {
    const profile = await this.access.assertCareProfile(user, careProfileId, "run.write", { newAction: true });
    const avatar = await this.repository.prisma.avatarProfile.findFirst({
      where: {
        id: input.avatarProfileId,
        careProfileId,
        ownerUserId: profile.elderUserId,
        status: "active",
        revokedAt: null
      }
    });
    if (!avatar?.consentRecordId) throw new BadRequestException("Avatar 不存在、已撤销或未授权");
    const consent = await this.repository.prisma.consentRecord.findFirst({
      where: {
        id: avatar.consentRecordId,
        userId: profile.elderUserId,
        purpose: "voice_clone",
        mode: "elder",
        revokedAt: null,
        grantedAt: { lte: new Date() }
      }
    });
    if (!consent) throw new ForbiddenException("声音克隆授权已撤销或无效，禁止新合成");
    if (input.runId) {
      const run = await this.repository.prisma.run.findFirst({
        where: { id: input.runId, userId: profile.elderUserId, mode: "elder" }, select: { id: true }
      });
      if (!run) throw new BadRequestException("runId 必须属于老人本人且为 elder Run");
    }
    await this.cleanupExpired();
    const id = `speech_${randomUUID()}`;
    await mkdir(this.artifactDir(id), { recursive: true });
    const model = this.modelFor("tts");
    const row = await this.repository.prisma.speechArtifact.create({ data: {
      id,
      careProfileId,
      avatarProfileId: avatar.id,
      runId: input.runId ?? null,
      consentRecordId: consent.id,
      kind: "tts",
      status: model ? "queued" : "blocked",
      transcript: null,
      retentionUntil: this.retentionUntil(profile.policyJson),
      error: model ? null : "未配置 SPEECH_COSYVOICE_MODEL，未启动 TTS worker"
    } });
    if (model) await this.launch(id, input.text);
    return toArtifact(await this.repository.prisma.speechArtifact.findUniqueOrThrow({ where: { id: row.id } }));
  }

  async recoverPending() {
    const rows = await this.repository.prisma.speechArtifact.findMany({
      where: { status: { in: ACTIVE_STATUSES }, deletedAt: null }, orderBy: { createdAt: "asc" }
    });
    for (const row of rows) await this.launch(row.id);
  }

  private async readOrdinaryAudio(path: string, enforceDurationLimits = true) {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SPEECH_AUDIO_BYTES) {
      throw new Error("音频不是符合大小限制的普通文件");
    }
    return inspectPcm16Wav(await readFile(path), { enforceDurationLimits });
  }

  private async readResult(id: string): Promise<WorkerResult> {
    const path = this.resultPath(id);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) {
      throw new Error("result.json 不是符合大小限制的普通文件");
    }
    return workerResultSchema.parse(JSON.parse(await readFile(path, "utf8")));
  }

  private async recoveredText(id: string) {
    const task = recoveryTaskSchema.parse(JSON.parse(await readFile(this.taskPath(id), "utf8")));
    if (task.artifactId !== id) throw new Error("task.json 的 artifactId 不匹配");
    return task.text;
  }

  private async launch(id: string, initialText?: string) {
    if (this.running.has(id)) return;
    this.running.add(id);
    let started = false;
    try {
      const artifact = await this.repository.prisma.speechArtifact.findUnique({
        where: { id }, include: { avatarProfile: true, consentRecord: true }
      });
      if (!artifact || !ACTIVE_STATUSES.includes(artifact.status) || artifact.deletedAt) return;
      const kind = artifact.kind === "asr" ? "asr" : artifact.kind === "tts" ? "tts" : null;
      if (!kind) throw new Error("语音产物 kind 无效");

      // 云端 TTS 路由：有 SILICONFLOW_API_KEY 时走 SiliconFlow CosyVoice2 HTTP，无需本地 GPU
      if (kind === "tts" && this.cloudTts.isAvailable()) {
        await this.runCloudTts(id, artifact);
        this.running.delete(id);
        return;
      }

      const model = this.modelFor(kind);
      if (!model) {
        await this.failLaunch(id, "blocked", `未配置 ${kind === "asr" ? "SPEECH_FUNASR_MODEL" : "SILICONFLOW_API_KEY 或 SPEECH_COSYVOICE_MODEL"}，未启动 worker`);
        return;
      }
      const device = this.requestedDevice();
      const outputDir = this.artifactDir(id);
      await mkdir(outputDir, { recursive: true });
      let task: WorkerTask;
      if (kind === "asr") {
        const audio = await this.readOrdinaryAudio(this.inputPath(id));
        if (audio.hash !== artifact.audioHash) throw new Error("ASR 输入音频 SHA-256 已变化，拒绝处理");
        task = {
          schemaVersion: 1, artifactId: id, kind, outputDir, resultPath: this.resultPath(id), model, device,
          inputAudioPath: this.inputPath(id)
        };
      } else {
        if (!artifact.avatarProfile || !artifact.consentRecord || artifact.avatarProfile.status !== "active"
          || artifact.avatarProfile.revokedAt || artifact.consentRecord.revokedAt
          || artifact.consentRecord.grantedAt > new Date() || artifact.consentRecord.userId !== artifact.avatarProfile.ownerUserId
          || artifact.consentRecord.purpose !== "voice_clone" || artifact.consentRecord.mode !== "elder") {
          await this.failLaunch(id, "blocked", "Avatar 或声音授权已失效，禁止启动合成");
          return;
        }
        const avatarId = artifact.avatarProfile.id;
        const reference = await this.readOrdinaryAudio(this.referencePath(avatarId));
        if (reference.sampleRate !== 16000 || reference.hash !== artifact.avatarProfile.referenceAudioHash) {
          throw new Error("参考音频不是已登记的 16 kHz 原始文件");
        }
        const referenceText = await readFile(this.referenceTextPath(avatarId), "utf8");
        const text = initialText ?? await this.recoveredText(id);
        if (referenceText.trim() !== referenceText || referenceText.length < 2 || referenceText.length > 500
          || text.trim() !== text || !text || text.length > 4000) {
          throw new Error("TTS 任务文本不符合已提交契约");
        }
        task = {
          schemaVersion: 1, artifactId: id, kind, outputDir, resultPath: this.resultPath(id), model, device,
          referenceAudioPath: this.referencePath(avatarId), referenceText, text, outputAudioPath: this.outputPath(id)
        };
      }
      await writeFile(this.taskPath(id), `${JSON.stringify(task, null, 2)}\n`, { mode: 0o600 });
      const now = new Date();
      const claimed = await this.repository.prisma.speechArtifact.updateMany({
        where: {
          id,
          status: { in: ACTIVE_STATUSES },
          deletedAt: null,
          ...(kind === "tts" ? {
            avatarProfile: { status: "active", revokedAt: null },
            consentRecord: {
              revokedAt: null,
              grantedAt: { lte: now },
              purpose: "voice_clone",
              mode: "elder"
            }
          } : {})
        },
        data: { status: "processing", error: null, transcript: null }
      });
      if (!claimed.count) {
        if (kind === "tts") await unlink(this.outputPath(id)).catch(() => undefined);
        return;
      }
      const child = spawn(this.pythonFor(kind), ["-m", "speech_worker", this.taskPath(id)], {
        cwd: SPEECH_WORKER_ROOT,
        shell: false,
        windowsHide: true,
        env: this.workerEnvironment(),
        stdio: ["ignore", "pipe", "pipe"]
      });
      started = true;
      let stderr = "";
      let settled = false;
      child.stdout.on("data", () => undefined);
      child.stderr.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-4000); });
      const finish = (code: number | null, processError?: string) => {
        if (settled) return;
        settled = true;
        void this.complete(task, code, processError, stderr.trim());
      };
      child.once("error", (error) => finish(null, error.message));
      child.once("close", (code) => finish(code));
    } catch (error) {
      await this.failLaunch(id, "failed", `语音任务启动失败：${errorText(error)}`);
    } finally {
      if (!started) this.running.delete(id);
    }
  }

  /**
   * 云端 TTS：SiliconFlow CosyVoice2 HTTP API
   * 1. 校验 Avatar 授权仍有效
   * 2. 上传参考音频拿 voice_uri
   * 3. 用 voice_uri 合成目标文本
   * 4. 写入本地 WAV + 更新 SpeechArtifact
   */
  private async runCloudTts(id: string, artifact: SpeechRow & { avatarProfile: AvatarRow | null; consentRecord: { revokedAt: Date | null; grantedAt: Date; userId: string; purpose: string; mode: string } | null }) {
    const avatar = artifact.avatarProfile;
    const consent = artifact.consentRecord;
    if (!avatar || !consent || avatar.status !== "active" || avatar.revokedAt
      || consent.revokedAt || consent.grantedAt > new Date()
      || consent.userId !== avatar.ownerUserId
      || consent.purpose !== "voice_clone" || consent.mode !== "elder") {
      await this.failLaunch(id, "blocked", "Avatar 或声音授权已失效，禁止启动云端合成");
      return;
    }

    const now = new Date();
    const claimed = await this.repository.prisma.speechArtifact.updateMany({
      where: {
        id, status: { in: ACTIVE_STATUSES }, deletedAt: null,
        avatarProfile: { status: "active", revokedAt: null },
        consentRecord: { revokedAt: null, grantedAt: { lte: now }, purpose: "voice_clone", mode: "elder" }
      },
      data: { status: "processing", error: null }
    });
    if (!claimed.count) return;

    try {
      const referencePath = this.referencePath(avatar.id);
      const referenceText = await readFile(this.referenceTextPath(avatar.id), "utf8");
      const text = await this.recoveredText(id);

      const startedAt = Date.now();
      // 1. 上传参考音频
      const { voiceUri } = await this.cloudTts.uploadVoice({ audioPath: referencePath });
      // 2. 合成
      const { audioBuffer, mimeType } = await this.cloudTts.synthesize({ voiceUri, text });
      const latencyMs = Date.now() - startedAt;

      // 3. 写本地文件
      const outputPath = this.outputPath(id);
      await writeFile(outputPath, audioBuffer, { mode: 0o600 });

      // 4. 计算哈希（云端返回的是 WAV/MP3，不算 PCM16，用 SHA-256）
      const crypto = await import("node:crypto");
      const audioHash = crypto.createHash("sha256").update(audioBuffer).digest("hex");

      // 5. 入库
      await this.repository.prisma.$transaction(async (tx) => {
        const updated = await tx.speechArtifact.updateMany({
          where: {
            id, status: "processing", deletedAt: null,
            avatarProfile: { status: "active", revokedAt: null },
            consentRecord: { revokedAt: null, grantedAt: { lte: now }, purpose: "voice_clone", mode: "elder" }
          },
          data: {
            status: "succeeded",
            audioHash,
            model: "SiliconFlow/CosyVoice2-0.5B",
            device: "cloud",
            latencyMs,
            mimeType,
            storagePath: outputPath,
            sizeBytes: audioBuffer.length,
            error: null,
            transcript: null
          }
        });
        if (!updated.count) throw new InactiveArtifactError();
        await tx.avatarProfile.updateMany({
          where: { id: avatar.id, status: "active", revokedAt: null },
          data: { voiceModel: "SiliconFlow/CosyVoice2-0.5B" }
        });
      });
    } catch (error) {
      await this.failLaunch(id, "failed", `云端 TTS 失败：${errorText(error)}`);
    }
  }

  private async failLaunch(id: string, status: "failed" | "blocked", error: string) {
    await this.repository.prisma.speechArtifact.updateMany({
      where: { id, status: { in: ACTIVE_STATUSES } },
      data: { status, error: error.slice(0, 2000), transcript: null, latencyMs: null, device: null }
    }).catch(() => undefined);
  }

  private async complete(task: WorkerTask, code: number | null, processError: string | undefined, stderr: string) {
    const id = task.artifactId;
    try {
      const current = await this.repository.prisma.speechArtifact.findUnique({ where: { id } });
      if (!current || current.status !== "processing" || current.deletedAt) {
        if (task.kind === "tts") await unlink(this.outputPath(id)).catch(() => undefined);
        return;
      }
      if (processError) {
        await this.failLaunch(id, "failed", `语音 worker 进程错误：${processError}`);
        return;
      }
      let result: WorkerResult;
      try {
        result = await this.readResult(id);
      } catch (error) {
        await this.failLaunch(id, "failed", `语音 worker 未生成有效原子结果（退出码 ${code ?? "未知"}）：${errorText(error)}${stderr ? `；${stderr}` : ""}`);
        return;
      }
      if (result.artifactId !== id || result.kind !== task.kind) {
        await this.failLaunch(id, "failed", "语音结果 artifactId 或 kind 不匹配，已拒绝入库");
        return;
      }
      const resultMetadata = {
        model: result.model ?? null,
        device: result.device ?? null,
        latencyMs: result.latencyMs ?? null
      };
      if (result.status !== "succeeded") {
        const updated = await this.repository.prisma.speechArtifact.updateMany({
          where: { id, status: "processing", deletedAt: null },
          data: {
            status: result.status,
            error: result.error ?? `语音任务未成功（退出码 ${code ?? "未知"}）`,
            transcript: null,
            ...resultMetadata
          }
        });
        if (!updated.count && task.kind === "tts") await unlink(this.outputPath(id)).catch(() => undefined);
        return;
      }
      if (code !== 0) {
        await this.failLaunch(id, "failed", `worker 声明成功但退出码为 ${code ?? "未知"}`);
        return;
      }
      if (!result.model || !samePath(result.model, task.model) || result.error != null
        || (result.device !== "cpu" && result.device !== "cuda")
        || !Number.isInteger(result.latencyMs) || (result.latencyMs ?? -1) < 0) {
        await this.failLaunch(id, "failed", "语音成功结果缺少真实 model、device 或 latency");
        return;
      }
      if (task.kind === "asr") {
        if (typeof result.transcript !== "string" || result.audioHash !== current.audioHash
          || result.durationMs !== current.durationMs) {
          await this.failLaunch(id, "failed", "ASR 成功结果的音频哈希、时长或 transcript 无效");
          return;
        }
        const updated = await this.repository.prisma.speechArtifact.updateMany({
          where: { id, status: "processing", deletedAt: null },
          data: {
            status: "succeeded",
            transcript: result.transcript,
            model: result.model,
            device: result.device,
            latencyMs: result.latencyMs,
            error: null
          }
        });
        if (!updated.count) throw new InactiveArtifactError();
        return;
      }

      if (!result.outputAudioPath || !samePath(result.outputAudioPath, task.outputAudioPath)
        || !/^[a-f0-9]{64}$/.test(result.audioHash ?? "")) {
        await this.failLaunch(id, "failed", "TTS 成功结果的输出路径或 SHA-256 无效");
        return;
      }
      const audio = await this.readOrdinaryAudio(task.outputAudioPath, false);
      if (audio.hash !== result.audioHash || audio.durationMs !== result.durationMs) {
        await this.failLaunch(id, "failed", "TTS 实际音频与结果哈希或时长不一致");
        return;
      }
      const now = new Date();
      await this.repository.prisma.$transaction(async (tx) => {
        const updated = await tx.speechArtifact.updateMany({
          where: {
            id,
            status: "processing",
            deletedAt: null,
            avatarProfile: { status: "active", revokedAt: null },
            consentRecord: { revokedAt: null, grantedAt: { lte: now }, purpose: "voice_clone", mode: "elder" }
          },
          data: {
            status: "succeeded",
            audioHash: audio.hash,
            model: result.model,
            device: result.device,
            latencyMs: result.latencyMs,
            mimeType: "audio/wav",
            storagePath: task.outputAudioPath,
            sizeBytes: audio.sizeBytes,
            durationMs: audio.durationMs,
            error: null,
            transcript: null
          }
        });
        if (!updated.count) throw new InactiveArtifactError();
        if (!current.avatarProfileId) throw new InactiveArtifactError();
        const avatar = await tx.avatarProfile.updateMany({
          where: {
            id: current.avatarProfileId,
            status: "active",
            revokedAt: null,
            consentRecord: { revokedAt: null, grantedAt: { lte: now } }
          },
          data: { voiceModel: result.model }
        });
        if (!avatar.count) throw new InactiveArtifactError();
      });
    } catch (error) {
      if (error instanceof InactiveArtifactError) {
        if (task.kind === "tts") await unlink(this.outputPath(id)).catch(() => undefined);
      } else {
        await this.failLaunch(id, "failed", `语音结果入库失败：${errorText(error)}`);
      }
    } finally {
      this.running.delete(id);
    }
  }

  private async removeArtifactAudio(artifact: SpeechRow) {
    if (!artifact.storagePath) return;
    const expected = artifact.kind === "asr" ? this.inputPath(artifact.id) : this.outputPath(artifact.id);
    if (samePath(artifact.storagePath, expected)) await unlink(expected).catch(() => undefined);
  }

  async cleanupExpired() {
    const now = new Date();
    const expired = await this.repository.prisma.speechArtifact.findMany({
      where: { retentionUntil: { lte: now }, deletedAt: null }, take: 200
    });
    if (!expired.length) return;
    await this.repository.prisma.speechArtifact.updateMany({
      where: { retentionUntil: { lte: now }, deletedAt: null, status: { in: ACTIVE_STATUSES } },
      data: {
        status: "blocked",
        error: "录音保留期已结束；结果不可使用，运行中进程未被强制停止",
        transcript: null,
        deletedAt: now
      }
    });
    await this.repository.prisma.speechArtifact.updateMany({
      where: { retentionUntil: { lte: now }, deletedAt: null }, data: { deletedAt: now }
    });
    for (const artifact of expired) await this.removeArtifactAudio(artifact);
  }

  async readArtifactAudio(user: AuthenticatedUser, id: string) {
    const artifact = await this.repository.prisma.speechArtifact.findUnique({ where: { id } });
    if (!artifact) throw new NotFoundException("语音产物不存在");
    await this.access.assertCareProfile(user, artifact.careProfileId, "run.read");
    if (artifact.status !== "succeeded" || artifact.deletedAt || !artifact.storagePath
      || (artifact.retentionUntil && artifact.retentionUntil <= new Date()) || artifact.mimeType !== "audio/wav") {
      throw new NotFoundException("音频不存在、已删除或任务未成功");
    }
    const expected = artifact.kind === "asr" ? this.inputPath(id) : this.outputPath(id);
    if (!samePath(artifact.storagePath, expected)) throw new NotFoundException("音频存储位置无效");
    const stat = await lstat(expected).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink() || (artifact.sizeBytes !== null && artifact.sizeBytes !== stat.size)) {
      throw new NotFoundException("音频文件不存在或已变化");
    }
    return { stream: createReadStream(expected), sizeBytes: stat.size, id: artifact.id };
  }
}
