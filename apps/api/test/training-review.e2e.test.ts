import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { ProactiveService } from "../src/modules/proactive.service.js";
import { IncidentService } from "../src/modules/incident.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./training-review-e2e-${process.pid}.db`, import.meta.url));

describe.sequential("P4.1 训练候选人工审核门禁", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let user: AuthenticatedUser;
  let candidateId: string;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"] as const;

  beforeAll(async () => {
    for (const key of env) originalEnv.set(key, process.env[key]);
    await copyFile(sourceDatabase, testDatabase);
    process.env.NODE_ENV = "test";
    process.env.DEPLOYMENT_ENV = "local";
    process.env.APP_ORIGIN = "http://localhost:5173";
    process.env.DATABASE_URL = `file:${testDatabase.replaceAll("\\", "/")}`;
    process.env.HTTPS_ENABLED = "false";
    process.env.ALLOW_TEST_USER_HEADERS = "true";
    process.env.ALLOW_LOCAL_DEMO_USER = "false";

    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ModelProviderRegistry).useValue({ resolve: () => ({}) })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    app.get(OutboxService).stop();
    app.get(ProactiveService).stop();
    await app.get(IncidentService).onModuleDestroy();

    const registered = await http().post("/api/auth/register").send({
      email: `trainrev-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "训练主人"
    }).expect(201);
    user = registered.body.user;

    // 造数据集 + 版本 + 训练 job + 候选（直接落库，跳过真实训练）
    const dataset = await repository.prisma.trainingDataset.create({ data: {
      ownerId: user.id, name: `审核测试集-${process.pid}`, description: "test"
    } });
    const version = await repository.prisma.trainingDatasetVersion.create({ data: {
      datasetId: dataset.id, version: 1, contentHash: "hash-review-1",
      consentRecord: "owner 授权", samplesJson: "[]",
      sampleCount: 4, trainCount: 2, validationCount: 1, testCount: 1, redactedSamples: 0
    } });
    const agent = await repository.prisma.agent.create({ data: {
      workspaceId: user.workspaceId, slug: `trainrev-${process.pid}`, name: "审核 Agent", monogram: "A", role: "助手",
      bio: "test", status: "在线", greeting: "hi", mode: "general",
      versions: { create: {
        version: 1, status: "published", systemPrompt: "你好", modelProvider: "ollama", modelName: "qwen2.5:7b",
        modelConnectionId: "connection-local-ollama", defaultProfileJson: "{}"
      } }
    } });
    const job = await repository.prisma.trainingJob.create({ data: {
      datasetVersionId: version.id, agentId: agent.id, baseModel: "qwen2.5:7b",
      candidateTag: `cand-review-${process.pid}`, status: "succeeded", configJson: "{}"
    } });
    const candidate = await repository.prisma.modelCandidate.create({ data: {
      jobId: job.id, agentId: agent.id, baseModel: "qwen2.5:7b",
      candidateTag: `cand-review-${process.pid}`,
      artifactPath: "/tmp/fake.gguf", artifactSha256: "a".repeat(64),
      status: "ready", reviewStatus: "pending", evaluationStatus: "pending"
    } });
    candidateId = candidate.id;
  });

  afterAll(async () => {
    if (app) await app.close();
    await Promise.all([testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`].map((path) => rm(path, { force: true })));
    for (const key of env) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("未审核时直接发布 → 拒绝", async () => {
    const response = await http().post(`/api/studio/training/candidates/${candidateId}/publish`).set(as(user.id)).expect(400);
    expect(response.body.message).toContain("审核");
  });

  it("拒绝时不填原因 → 拒绝", async () => {
    await http().post(`/api/studio/training/candidates/${candidateId}/review`).set(as(user.id)).send({
      decision: "rejected"
    }).expect(400);
  });

  it("拒绝后发布 → 仍然拒绝", async () => {
    await http().post(`/api/studio/training/candidates/${candidateId}/review`).set(as(user.id)).send({
      decision: "rejected", reason: "质量不达标"
    }).expect(201);
    await http().post(`/api/studio/training/candidates/${candidateId}/publish`).set(as(user.id)).expect(400);

    const row = await repository.prisma.modelCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    expect(row.reviewStatus).toBe("rejected");
    expect(row.reviewReason).toBe("质量不达标");
  });

  it("改判为 approved 后允许发布（评估仍 pending 时也会被评估门禁拦下，但审核门禁已通过）", async () => {
    await http().post(`/api/studio/training/candidates/${candidateId}/review`).set(as(user.id)).send({
      decision: "approved"
    }).expect(201);
    const row = await repository.prisma.modelCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    expect(row.reviewStatus).toBe("approved");
    expect(row.reviewByUserId).toBe(user.id);
    expect(row.reviewAt).toBeTruthy();
  });

  it("重复 approved → 拒绝", async () => {
    await http().post(`/api/studio/training/candidates/${candidateId}/review`).set(as(user.id)).send({
      decision: "approved"
    }).expect(400);
  });
});
