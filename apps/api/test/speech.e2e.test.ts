import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { SPEECH_DATA_ROOT } from "../src/modules/speech.service.js";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: spawnMock }));

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./speech-e2e-${process.pid}.db`, import.meta.url));
const modelDirectory = fileURLToPath(new URL(`./speech-model-${process.pid}`, import.meta.url));
const wait = (ms: number) => new Promise((resolveWait) => setTimeout(resolveWait, ms));

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
}

type WorkerTask = {
  artifactId: string;
  kind: "asr" | "tts";
  resultPath: string;
  model: string;
  outputAudioPath?: string;
  inputAudioPath?: string;
};

function pcm16Wav(durationMs = 1000) {
  const sampleRate = 16000;
  const frames = Math.round(sampleRate * durationMs / 1000);
  const data = Buffer.alloc(frames * 2);
  const buffer = Buffer.alloc(44 + data.length);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(data.length, 40);
  data.copy(buffer, 44);
  return buffer;
}

const wav = pcm16Wav();
const audioBase64 = wav.toString("base64");
const audioHash = createHash("sha256").update(wav).digest("hex");

describe.sequential("P9 语音 API、撤销和保留期", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let elder: AuthenticatedUser;
  let family: AuthenticatedUser;
  let outsider: AuthenticatedUser;
  let profileId: string;
  let membershipId: string;
  let successfulAsrId: string;
  let avatarId: string;
  const artifactIds: string[] = [];
  const workerCalls: Array<{ args: string[]; child: FakeChild }> = [];
  const originalEnv = new Map<string, string | undefined>();
  const env = [
    "NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED",
    "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER", "SPEECH_FUNASR_MODEL", "SPEECH_COSYVOICE_MODEL"
  ] as const;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });

  async function taskFor(id: string): Promise<{ task: WorkerTask; child: FakeChild }> {
    const call = workerCalls.find((item) => item.args[2]?.includes(id));
    expect(call, `未启动 ${id} 对应的 Worker`).toBeDefined();
    return { task: JSON.parse(await readFile(call!.args[2]!, "utf8")) as WorkerTask, child: call!.child };
  }

  async function finishWorker(id: string, result: Record<string, unknown>, code = 0) {
    const { task, child } = await taskFor(id);
    await writeFile(task.resultPath, JSON.stringify(result));
    child.emit("close", code);
  }

  async function waitForArtifact(id: string, status: string) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const row = await repository.prisma.speechArtifact.findUniqueOrThrow({ where: { id } });
      if (row.status === status) return row;
      await wait(20);
    }
    throw new Error(`等待语音产物 ${status} 超时`);
  }

  async function transcribe() {
    const response = await http().post(`/api/elder/profiles/${profileId}/asr`).set(as(elder.id))
      .send({ audioBase64, mimeType: "audio/wav", durationMs: 1000 }).expect(201);
    artifactIds.push(response.body.id);
    return response.body;
  }

  beforeAll(async () => {
    for (const key of env) originalEnv.set(key, process.env[key]);
    await copyFile(sourceDatabase, testDatabase);
    await mkdir(modelDirectory, { recursive: true });
    process.env.NODE_ENV = "test";
    process.env.DEPLOYMENT_ENV = "local";
    process.env.APP_ORIGIN = "http://localhost:5173";
    process.env.DATABASE_URL = `file:${testDatabase.replaceAll("\\", "/")}`;
    process.env.HTTPS_ENABLED = "false";
    process.env.ALLOW_TEST_USER_HEADERS = "true";
    process.env.ALLOW_LOCAL_DEMO_USER = "false";
    delete process.env.SPEECH_FUNASR_MODEL;
    delete process.env.SPEECH_COSYVOICE_MODEL;
    spawnMock.mockImplementation((_command: string, args: string[]) => {
      const child = new FakeChild();
      if (args.includes("--preflight")) {
        setImmediate(() => {
          const section = { status: "blocked", ready: false, device: null, errors: ["测试预检：模型不可用"] };
          child.stdout.emit("data", JSON.stringify({ schemaVersion: 1, asr: section, tts: section }));
          child.emit("close", 0);
        });
      } else {
        workerCalls.push({ args, child });
      }
      return child;
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ModelProviderRegistry).useValue(new ModelProviderRegistry(true)).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);

    elder = (await http().post("/api/auth/register").send({
      email: `speech-elder-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "声音主人"
    }).expect(201)).body.user;
    outsider = (await http().post("/api/auth/register").send({
      email: `speech-outsider-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "其他用户"
    }).expect(201)).body.user;
    const familyRow = await repository.prisma.user.create({ data: {
      workspaceId: elder.workspaceId, displayName: "照护成员",
      memberships: { create: { workspaceId: elder.workspaceId, role: "family" } }
    } });
    family = { id: familyRow.id, email: null, displayName: familyRow.displayName, workspaceId: familyRow.workspaceId };
    for (const user of [elder, family]) {
      await repository.prisma.userEntitlement.create({ data: {
        userId: user.id, workspaceId: user.workspaceId, planCode: "elder",
        allowedModesJson: JSON.stringify(["general", "elder"]), status: "active",
        startsAt: new Date(Date.now() - 1000), source: "speech-e2e"
      } });
    }
    profileId = (await http().post("/api/elder/profiles").set(as(elder.id)).send({
      displayName: "语音测试老人", timezone: "Asia/Shanghai", policy: { audioRetentionHours: 1 }
    }).expect(201)).body.id;
    const membershipProfile = (await http().post(`/api/elder/profiles/${profileId}/memberships`).set(as(elder.id))
      .send({ userId: family.id, role: "family" }).expect(201)).body;
    membershipId = membershipProfile.memberships.find((item: { userId: string }) => item.userId === family.id).id;
  });

  afterAll(async () => {
    if (app) await app.close();
    await Promise.all([
      ...artifactIds.map((id) => rm(resolve(SPEECH_DATA_ROOT, "artifacts", id), { recursive: true, force: true })),
      ...(avatarId ? [rm(resolve(SPEECH_DATA_ROOT, "avatars", avatarId), { recursive: true, force: true })] : []),
      rm(modelDirectory, { recursive: true, force: true }),
      ...[testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`].map((path) => rm(path, { force: true }))
    ]);
    for (const key of env) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("preflight 校验 elder 授权，缺模型和非法 WAV 均真实拒绝或 blocked", async () => {
    await http().get("/api/elder/speech/preflight").set(as(outsider.id)).expect(403);
    const preflight = await http().get("/api/elder/speech/preflight").set(as(elder.id)).expect(200);
    expect(preflight.body).toMatchObject({ asr: { status: "blocked" }, tts: { status: "blocked" } });
    await http().post(`/api/elder/profiles/${profileId}/asr`).set(as(elder.id))
      .send({ audioBase64: "not-base64", mimeType: "audio/wav" }).expect(400);
    const artifact = await transcribe();
    expect(artifact).toMatchObject({
      kind: "asr", status: "blocked", transcript: null, storagePath: null,
      audioHash, durationMs: 1000
    });
    expect(artifact.error).toContain("SPEECH_FUNASR_MODEL");
    expect(workerCalls).toHaveLength(0);
  });

  it("ASR 只接受匹配的成功结果，失败不生成文本，音频按对象权限读取", async () => {
    process.env.SPEECH_FUNASR_MODEL = modelDirectory;
    const succeeded = await transcribe();
    successfulAsrId = succeeded.id;
    const { task } = await taskFor(succeeded.id);
    await finishWorker(succeeded.id, {
      schemaVersion: 1, artifactId: succeeded.id, kind: "asr", status: "succeeded",
      model: task.model, device: "cpu", error: null, latencyMs: 12,
      audioHash, durationMs: 1000, transcript: "受控 Worker 的转写结果"
    });
    expect(await waitForArtifact(succeeded.id, "succeeded")).toMatchObject({
      transcript: "受控 Worker 的转写结果", model: resolve(modelDirectory), device: "cpu"
    });
    await http().get(`/api/elder/artifacts/${succeeded.id}/audio`).set(as(elder.id))
      .expect("content-type", /audio\/wav/).expect("content-length", String(wav.length)).expect(200);
    await http().get(`/api/elder/artifacts/${succeeded.id}/audio`).set(as(family.id)).expect(200);
    await http().get(`/api/elder/artifacts/${succeeded.id}/audio`).set(as(outsider.id)).expect(404);

    const failed = await transcribe();
    await finishWorker(failed.id, {
      schemaVersion: 1, artifactId: failed.id, kind: "asr", status: "failed",
      model: task.model, device: "cpu", error: "受控 ASR 失败", latencyMs: 8,
      audioHash: null, durationMs: null, transcript: "不得入库的伪造文本"
    }, 1);
    expect(await waitForArtifact(failed.id, "failed")).toMatchObject({ transcript: null, error: "受控 ASR 失败" });
    await http().get(`/api/elder/artifacts/${failed.id}/audio`).set(as(elder.id)).expect(404);
    delete process.env.SPEECH_FUNASR_MODEL;
  });

  it("声音挑战和本人 Consent 绑定 Avatar，缺 TTS 模型时不降级生成普通音频", async () => {
    const challenge = (await http().post(`/api/elder/profiles/${profileId}/avatars/challenge`)
      .set(as(elder.id)).expect(201)).body;
    const consent = (await http().post(`/api/elder/profiles/${profileId}/consents`).set(as(elder.id)).send({
      subjectType: "user", subjectId: elder.id, purpose: "voice_clone", mode: "elder",
      scope: { careProfileId: profileId },
      evidence: { challengeText: challenge.challengeText, statement: "本人授权声音档案" }
    }).expect(201)).body;
    const avatar = (await http().post(`/api/elder/profiles/${profileId}/avatars`).set(as(elder.id))
      .set("x-voice-challenge-token", challenge.challengeToken).send({
        consentRecordId: consent.id, challengeText: challenge.challengeText,
        referenceText: challenge.challengeText, referenceAudioBase64: audioBase64, mimeType: "audio/wav"
      }).expect(201)).body;
    avatarId = avatar.id;
    expect(avatar).toMatchObject({ ownerUserId: elder.id, status: "active", referenceAudioHash: audioHash });
    expect(avatar.disclosureText).toContain("AI 合成声音");
    const tts = (await http().post(`/api/elder/profiles/${profileId}/tts`).set(as(elder.id))
      .send({ avatarProfileId: avatarId, text: "这是一段不应被合成的测试文本" }).expect(201)).body;
    artifactIds.push(tts.id);
    expect(tts).toMatchObject({ kind: "tts", status: "blocked", audioHash: null, storagePath: null });
    expect(tts.error).toContain("SPEECH_COSYVOICE_MODEL");
    await http().get(`/api/elder/artifacts/${tts.id}/audio`).set(as(elder.id)).expect(404);
  });

  it("撤销 Avatar 后迟到 TTS 结果不得恢复可用，输出文件被移除", async () => {
    process.env.SPEECH_COSYVOICE_MODEL = modelDirectory;
    const tts = (await http().post(`/api/elder/profiles/${profileId}/tts`).set(as(elder.id))
      .send({ avatarProfileId: avatarId, text: "撤销后不得使用的合成文本" }).expect(201)).body;
    artifactIds.push(tts.id);
    const { task } = await taskFor(tts.id);
    await http().post(`/api/elder/avatars/${avatarId}/revoke`).set(as(elder.id)).expect(201)
      .expect((response) => expect(response.body.status).toBe("revoked"));
    expect(await repository.prisma.speechArtifact.findUniqueOrThrow({ where: { id: tts.id } }))
      .toMatchObject({ status: "blocked", storagePath: null, transcript: null });
    expect((await repository.prisma.speechArtifact.findUniqueOrThrow({ where: { id: tts.id } })).deletedAt).not.toBeNull();

    const lateWav = pcm16Wav(250);
    await mkdir(dirname(task.outputAudioPath!), { recursive: true });
    await writeFile(task.outputAudioPath!, lateWav);
    await finishWorker(tts.id, {
      schemaVersion: 1, artifactId: tts.id, kind: "tts", status: "succeeded",
      model: task.model, device: "cpu", error: null, latencyMs: 20,
      outputAudioPath: task.outputAudioPath,
      audioHash: createHash("sha256").update(lateWav).digest("hex"), durationMs: 250
    });
    await wait(50);
    expect(await repository.prisma.speechArtifact.findUniqueOrThrow({ where: { id: tts.id } }))
      .toMatchObject({ status: "blocked", storagePath: null, transcript: null });
    expect(existsSync(task.outputAudioPath!)).toBe(false);
    await http().get(`/api/elder/artifacts/${tts.id}/audio`).set(as(elder.id)).expect(404);
    await http().post(`/api/elder/profiles/${profileId}/tts`).set(as(elder.id))
      .send({ avatarProfileId: avatarId, text: "撤销后禁止新合成" }).expect(400);
    delete process.env.SPEECH_COSYVOICE_MODEL;
  });

  it("成员撤销立即失效，保留期到期删除真实音频且不可再读取", async () => {
    await http().delete(`/api/elder/profiles/${profileId}/memberships/${membershipId}`).set(as(elder.id)).expect(200);
    await http().get(`/api/elder/artifacts/${successfulAsrId}/audio`).set(as(family.id)).expect(404);
    await repository.prisma.speechArtifact.update({
      where: { id: successfulAsrId }, data: { retentionUntil: new Date(Date.now() - 1000) }
    });
    const listed = (await http().get(`/api/elder/profiles/${profileId}/artifacts`).set(as(elder.id)).expect(200)).body;
    expect(listed.find((item: { id: string }) => item.id === successfulAsrId).deletedAt).not.toBeNull();
    expect(existsSync(resolve(SPEECH_DATA_ROOT, "artifacts", successfulAsrId, "input.wav"))).toBe(false);
    await http().get(`/api/elder/artifacts/${successfulAsrId}/audio`).set(as(elder.id)).expect(404);
  });
});
