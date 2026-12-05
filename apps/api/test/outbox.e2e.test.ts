import { createHash } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ForbiddenException, type INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PlatformRepository } from "@warm/database";
import { AccessService } from "../src/auth/access.service.js";
import { AuditService } from "../src/auth/audit.service.js";
import { AuthConfig } from "../src/auth/auth.config.js";
import { AuthGuard } from "../src/auth/auth.guard.js";
import { AuthService } from "../src/auth/auth.service.js";
import { PasswordService } from "../src/auth/password.service.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth.store.js";
import { AUTH_STORE, type AuthenticatedUser } from "../src/auth/auth.types.js";
import { OutboxController } from "../src/modules/outbox.controller.js";
import {
  OUTBOX_PROVIDER,
  OutboxService,
  type EnqueueOutboxInput,
  type OutboxDelivery,
  type OutboxProvider,
  type OutboxProviderResult
} from "../src/modules/outbox.service.js";

const ENV_KEYS = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"] as const;
const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./outbox-e2e-${process.pid}.db`, import.meta.url));
const workspaceId = "workspace-demo";
const connectionId = `outbox-test-connection-${process.pid}`;
const owner: AuthenticatedUser = {
  id: "user-linxia", email: null, displayName: "林夏", workspaceId
};
const other: AuthenticatedUser = {
  id: "user-guest", email: null, displayName: "第二位演示用户", workspaceId
};

type ProviderStep = OutboxProviderResult | ((delivery: OutboxDelivery) => OutboxProviderResult | Promise<OutboxProviderResult>);

// 仅作为 worker 单测替身验证状态机与副作用次数，不代表任何官方渠道发送通过。
class ExplicitTestProvider implements OutboxProvider {
  readonly calls: OutboxDelivery[] = [];
  private readonly steps: ProviderStep[] = [];
  private readonly acceptedByKey = new Map<string, OutboxProviderResult>();

  push(step: ProviderStep): void {
    this.steps.push(step);
  }

  reset(): void {
    this.calls.length = 0;
    this.steps.length = 0;
    this.acceptedByKey.clear();
  }

  async send(delivery: OutboxDelivery): Promise<OutboxProviderResult> {
    this.calls.push(delivery);
    await new Promise((resolve) => setTimeout(resolve, 15));
    const accepted = this.acceptedByKey.get(delivery.idempotencyKey);
    if (accepted) return accepted;
    const step = this.steps.shift();
    if (!step) throw new Error("测试 connector 没有为该调用声明结果");
    const result = typeof step === "function" ? await step(delivery) : step;
    if (result.status === "accepted") this.acceptedByKey.set(delivery.idempotencyKey, result);
    return result;
  }
}

describe.sequential("P0 Transactional Outbox worker（显式测试 connector）", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let outbox: OutboxService;
  let access: AccessService;
  let audit: AuditService;
  const provider = new ExplicitTestProvider();
  const entitlements = new Map<string, string>();
  const originalEnv = new Map<string, string | undefined>();
  const prisma = () => repository.prisma;
  const http = () => request(app.getHttpServer());
  const key = (name: string) => `outbox-${process.pid}-${name}`;
  const input = (name: string, overrides: Partial<EnqueueOutboxInput> = {}): EnqueueOutboxInput => ({
    idempotencyKey: key(name),
    connectionId,
    recipient: "authorized-test-recipient",
    content: `敏感正文-${name}-不得写入 Attempt 或审计`,
    mode: "general",
    policyVersion: "policy-v1",
    ...overrides
  });
  const accepted = (providerMessageId: string): OutboxProviderResult => ({
    status: "accepted", providerMessageId, response: { requestId: `request-${providerMessageId}` }
  });
  const makeDue = async (id: string) => {
    await prisma().outboxMessage.update({ where: { id }, data: { nextAttemptAt: new Date(Date.now() - 1_000) } });
  };

  beforeAll(async () => {
    for (const name of ENV_KEYS) originalEnv.set(name, process.env[name]);
    await copyFile(sourceDatabase, testDatabase);
    process.env.NODE_ENV = "test";
    process.env.DEPLOYMENT_ENV = "local";
    process.env.APP_ORIGIN = "http://localhost:5173";
    process.env.DATABASE_URL = `file:${testDatabase.replaceAll("\\", "/")}`;
    process.env.HTTPS_ENABLED = "false";
    process.env.ALLOW_TEST_USER_HEADERS = "true";
    process.env.ALLOW_LOCAL_DEMO_USER = "false";
    repository = new PlatformRepository();
    await prisma().outboxMessage.deleteMany({ where: { workspaceId } });
    await prisma().channelConnection.create({ data: {
      id: connectionId,
      workspaceId,
      mode: "general",
      provider: "explicit-test-connector",
      configJson: JSON.stringify({ endpoint: "test-only" }),
      permissionsJson: JSON.stringify(["send"]),
      automationPolicyJson: JSON.stringify({ enabled: true })
    } });
    for (const user of [owner, other]) {
      await prisma().userEntitlement.deleteMany({ where: { userId: user.id } });
      const entitlement = await prisma().userEntitlement.create({ data: {
        userId: user.id,
        workspaceId,
        planCode: "work",
        allowedModesJson: JSON.stringify(["general"]),
        status: "active",
        startsAt: new Date(Date.now() - 60_000),
        endsAt: new Date(Date.now() + 60 * 60_000),
        source: "outbox-e2e"
      } });
      entitlements.set(user.id, entitlement.id);
    }

    const module = await Test.createTestingModule({
      controllers: [OutboxController],
      providers: [
        { provide: PlatformRepository, useValue: repository },
        { provide: AUTH_STORE, useClass: PrismaAuthStore },
        { provide: OUTBOX_PROVIDER, useValue: provider },
        AuditService,
        AccessService,
        AuthConfig,
        PasswordService,
        AuthService,
        { provide: APP_GUARD, useClass: AuthGuard },
        OutboxService
      ]
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    outbox = app.get(OutboxService);
    access = app.get(AccessService);
    audit = app.get(AuditService);
    outbox.stop();
    await outbox.dispatchDue();
  });

  beforeEach(async () => {
    outbox.stop();
    await prisma().outboxMessage.deleteMany({ where: { workspaceId } });
    await prisma().auditRecord.deleteMany({ where: { targetType: "outbox_message" } });
    provider.reset();
    for (const id of entitlements.values()) {
      await prisma().userEntitlement.update({ where: { id }, data: {
        status: "active", endsAt: new Date(Date.now() + 60 * 60_000)
      } });
    }
  });

  afterAll(async () => {
    if (outbox) outbox.stop();
    if (app) await app.close();
    await Promise.all([testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`].map((path) => rm(path, { force: true })));
    for (const name of ENV_KEYS) {
      const value = originalEnv.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("幂等入队、重复调度与并发租约只产生一次 accepted，Attempt 与审计不重复正文", async () => {
    const body = input("concurrent");
    const first = await outbox.enqueue(owner, body);
    const duplicate = await outbox.enqueue(owner, body);
    expect(duplicate.id).toBe(first.id);
    expect(duplicate.contentHash).toBe(createHash("sha256").update(body.content).digest("hex"));
    expect(await prisma().outboxMessage.count({ where: { workspaceId, idempotencyKey: body.idempotencyKey } })).toBe(1);
    await expect(outbox.enqueue(owner, { ...body, content: "不同正文" })).rejects.toThrow("同一幂等键");

    provider.push((delivery) => ({
      status: "accepted",
      providerMessageId: "provider-concurrent-1",
      response: {
        requestId: "request-concurrent-1",
        content: delivery.content,
        token: "must-not-persist",
        nested: { body: delivery.content, safe: "metadata" }
      }
    }));
    const competingWorker = new OutboxService(repository, provider, access, audit);
    await Promise.all([outbox.dispatchDue(), competingWorker.dispatchDue(), outbox.dispatchDue()]);

    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]).toMatchObject({
      id: first.id,
      idempotencyKey: body.idempotencyKey,
      connection: { id: connectionId, provider: "explicit-test-connector" }
    });
    const stored = await prisma().outboxMessage.findUniqueOrThrow({
      where: { id: first.id }, include: { attempts: true }
    });
    expect(stored).toMatchObject({ status: "sent", retryCount: 0, leaseOwner: null, leaseExpiresAt: null });
    expect(stored.sentAt).toBeInstanceOf(Date);
    expect(stored.attempts).toHaveLength(1);
    expect(stored.attempts[0]).toMatchObject({
      attemptNo: 1,
      status: "succeeded",
      providerMessageId: "provider-concurrent-1",
      errorClass: null
    });
    expect(stored.attempts[0]!.requestedAt).toBeInstanceOf(Date);
    expect(stored.attempts[0]!.respondedAt).toBeInstanceOf(Date);
    expect(stored.attempts[0]!.latencyMs).toBeGreaterThanOrEqual(0);
    expect(stored.attempts[0]!.responseJson).toContain("request-concurrent-1");
    expect(stored.attempts[0]!.responseJson).not.toContain(body.content);
    expect(stored.attempts[0]!.responseJson).not.toContain("must-not-persist");

    const response = await http().get(`/api/outbox/${first.id}`).set("x-user-id", owner.id).expect(200);
    expect(response.body.status).toBe("sent");
    expect(response.body.attempts).toHaveLength(1);
    await http().post(`/api/outbox/${first.id}/cancel`).set("x-user-id", owner.id).expect(409);
    const resultAudits = await prisma().auditRecord.findMany({
      where: { targetType: "outbox_message", targetId: first.id, action: "outbox.sent" }
    });
    expect(resultAudits).toHaveLength(1);
    expect(JSON.stringify(resultAudits)).not.toContain(body.content);
  });

  it("重启只回收未发起调用的过期 sending；未决 Attempt 进入对账而不盲目重发", async () => {
    const recoverable = await outbox.enqueue(owner, input("restart-without-attempt"));
    await prisma().outboxMessage.update({ where: { id: recoverable.id }, data: {
      status: "sending", leaseOwner: "crashed-worker", leaseExpiresAt: new Date(Date.now() - 10_000)
    } });
    provider.push(accepted("provider-after-restart"));
    const restartedWorker = new OutboxService(repository, provider, access, audit);
    const recovered = await restartedWorker.dispatchDue();
    expect(recovered.recovered).toBe(1);
    expect(provider.calls).toHaveLength(1);
    expect(await prisma().outboxMessage.findUniqueOrThrow({ where: { id: recoverable.id } })).toMatchObject({
      status: "sent", retryCount: 0
    });
    expect(await prisma().outboxAttempt.count({ where: { outboxMessageId: recoverable.id } })).toBe(1);
    await new OutboxService(repository, provider, access, audit).dispatchDue();
    expect(provider.calls).toHaveLength(1);

    const unresolved = await outbox.enqueue(owner, input("restart-with-unresolved-attempt"));
    await prisma().outboxMessage.update({ where: { id: unresolved.id }, data: {
      status: "sending", leaseOwner: "crashed-during-provider", leaseExpiresAt: new Date(Date.now() - 10_000)
    } });
    await prisma().outboxAttempt.create({ data: {
      outboxMessageId: unresolved.id,
      attemptNo: 1,
      status: "unknown",
      requestedAt: new Date(Date.now() - 20_000)
    } });
    await restartedWorker.dispatchDue();
    expect(provider.calls).toHaveLength(1);
    expect(await prisma().outboxMessage.findUniqueOrThrow({ where: { id: unresolved.id } })).toMatchObject({
      status: "needs_reconciliation",
      lastError: "worker_restart_outcome_unknown",
      nextAttemptAt: null
    });
    expect(await prisma().outboxAttempt.findFirstOrThrow({ where: { outboxMessageId: unresolved.id } })).toMatchObject({
      status: "unknown", errorClass: "worker_restart_outcome_unknown", respondedAt: null
    });
    await makeDue(unresolved.id);
    await restartedWorker.dispatchDue();
    expect(provider.calls).toHaveLength(1);
  });

  it("指数退避与 connector 解析的 Retry-After 均生效，只有到期后才再次调用", async () => {
    const message = await outbox.enqueue(owner, input("retry-after"));
    provider.push({ status: "retryable", errorClass: "temporary_unavailable" });
    await outbox.dispatchDue();
    const firstFailure = await prisma().outboxMessage.findUniqueOrThrow({
      where: { id: message.id }, include: { attempts: true }
    });
    expect(firstFailure).toMatchObject({ status: "retrying", retryCount: 1, lastError: "temporary_unavailable" });
    expect(firstFailure.nextAttemptAt!.getTime() - firstFailure.attempts[0]!.respondedAt!.getTime()).toBe(1_000);

    await makeDue(message.id);
    provider.push({
      status: "retryable",
      errorClass: "rate_limited",
      retryAfterMs: 60_000,
      response: { statusCode: 429, retryAfterMs: 60_000 }
    });
    await outbox.dispatchDue();
    const secondFailure = await prisma().outboxMessage.findUniqueOrThrow({
      where: { id: message.id }, include: { attempts: { orderBy: { attemptNo: "asc" } } }
    });
    expect(secondFailure).toMatchObject({ status: "retrying", retryCount: 2, lastError: "rate_limited" });
    expect(secondFailure.nextAttemptAt!.getTime() - secondFailure.attempts[1]!.respondedAt!.getTime()).toBe(60_000);
    expect(secondFailure.attempts.map((attempt) => attempt.status)).toEqual(["failed", "failed"]);

    await outbox.dispatchDue();
    expect(provider.calls).toHaveLength(2);
    await makeDue(message.id);
    provider.push(accepted("provider-after-retry"));
    await outbox.dispatchDue();
    expect(provider.calls).toHaveLength(3);
    expect(await prisma().outboxMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({
      status: "sent", retryCount: 2, nextAttemptAt: null
    });
  });

  it("unknown 结果需要人工对账，永久失败进入 dead，二者都不会自动重发", async () => {
    const unknown = await outbox.enqueue(owner, input("unknown-result"));
    provider.push({
      status: "unknown",
      errorClass: "timeout_after_request",
      response: { requestId: "unknown-request", content: unknown.content }
    });
    await outbox.dispatchDue();
    expect(await prisma().outboxMessage.findUniqueOrThrow({ where: { id: unknown.id } })).toMatchObject({
      status: "needs_reconciliation", retryCount: 1, nextAttemptAt: null
    });
    expect(await prisma().outboxAttempt.findFirstOrThrow({ where: { outboxMessageId: unknown.id } })).toMatchObject({
      status: "unknown", errorClass: "timeout_after_request"
    });
    await makeDue(unknown.id);
    await outbox.dispatchDue();
    expect(provider.calls).toHaveLength(1);

    const dead = await outbox.enqueue(owner, input("permanent-result"));
    provider.push({ status: "permanent", errorClass: "recipient_rejected" });
    await outbox.dispatchDue();
    expect(provider.calls).toHaveLength(2);
    expect(await prisma().outboxMessage.findUniqueOrThrow({ where: { id: dead.id } })).toMatchObject({
      status: "dead", retryCount: 1, nextAttemptAt: null, lastError: "recipient_rejected"
    });
    await makeDue(dead.id);
    await outbox.dispatchDue();
    expect(provider.calls).toHaveLength(2);
  });

  it("延迟窗口可撤销，list/get/cancel 严格按当前用户隔离且不开放直接发送接口", async () => {
    const delayed = await outbox.enqueue(owner, input("delayed-cancel", {
      notBeforeAt: new Date(Date.now() + 60 * 60_000)
    }));
    await outbox.dispatchDue();
    expect(provider.calls).toHaveLength(0);

    const ownList = await http().get("/api/outbox").set("x-user-id", owner.id).expect(200);
    expect(ownList.body.map((item: { id: string }) => item.id)).toContain(delayed.id);
    const otherList = await http().get("/api/outbox").set("x-user-id", other.id).expect(200);
    expect(otherList.body.map((item: { id: string }) => item.id)).not.toContain(delayed.id);
    await http().get(`/api/outbox/${delayed.id}`).set("x-user-id", other.id).expect(404);
    await http().post(`/api/outbox/${delayed.id}/cancel`).set("x-user-id", other.id).expect(404);
    await http().post("/api/outbox").set("x-user-id", owner.id).send({ recipient: "arbitrary", content: "不允许" }).expect(404);

    const cancelled = await http().post(`/api/outbox/${delayed.id}/cancel`).set("x-user-id", owner.id).expect(201);
    expect(cancelled.body).toMatchObject({ id: delayed.id, status: "cancelled", nextAttemptAt: null });
    expect(cancelled.body.cancelledAt).toBeTruthy();
    await makeDue(delayed.id);
    await outbox.dispatchDue();
    expect(provider.calls).toHaveLength(0);
    await http().post(`/api/outbox/${delayed.id}/cancel`).set("x-user-id", owner.id).expect(409);
    const cancelAudit = await prisma().auditRecord.findFirstOrThrow({
      where: { targetType: "outbox_message", targetId: delayed.id, action: "outbox.cancelled" }
    });
    expect(cancelAudit.payloadJson).not.toContain(delayed.content);
  });

  it("enqueue 与每次投递前实时检查 entitlement，过期套餐阻止新消息和 provider 调用", async () => {
    const existing = await outbox.enqueue(owner, input("expired-existing"));
    await prisma().userEntitlement.update({ where: { id: entitlements.get(owner.id)! }, data: {
      endsAt: new Date(Date.now() - 1_000)
    } });
    await expect(outbox.enqueue(owner, input("expired-new"))).rejects.toBeInstanceOf(ForbiddenException);
    expect(await prisma().outboxMessage.count({ where: { idempotencyKey: key("expired-new") } })).toBe(0);

    provider.push(accepted("must-not-be-called"));
    const summary = await outbox.dispatchDue();
    expect(summary.blocked).toBe(1);
    expect(provider.calls).toHaveLength(0);
    const blocked = await prisma().outboxMessage.findUniqueOrThrow({
      where: { id: existing.id }, include: { attempts: true }
    });
    expect(blocked).toMatchObject({
      status: "retrying", retryCount: 0, lastError: "entitlement_unavailable",
      leaseOwner: null, leaseExpiresAt: null
    });
    expect(blocked.attempts).toHaveLength(0);
    expect(await prisma().auditRecord.count({
      where: { actorUserId: owner.id, action: "entitlement.denied" }
    })).toBeGreaterThan(0);
    await http().post(`/api/outbox/${existing.id}/cancel`).set("x-user-id", owner.id).expect(201);
  });

  it("暴露 cancellableUntil：可撤销状态返回未来投递时间，已发送/已撤销返回 null", async () => {
    const notBefore = new Date(Date.now() + 60 * 60_000);
    const queued = await outbox.enqueue(owner, input("cancellable-window", { notBeforeAt: notBefore }));
    const listed = await http().get("/api/outbox").set("x-user-id", owner.id).expect(200);
    const listedItem = listed.body.find((item: { id: string }) => item.id === queued.id);
    expect(listedItem).toBeDefined();
    expect(listedItem.status).toBe("queued");
    expect(new Date(listedItem.cancellableUntil).getTime()).toBe(notBefore.getTime());
    const fetched = await http().get(`/api/outbox/${queued.id}`).set("x-user-id", owner.id).expect(200);
    expect(new Date(fetched.body.cancellableUntil).getTime()).toBe(notBefore.getTime());

    provider.push(accepted("provider-sent-window"));
    const immediate = await outbox.enqueue(owner, input("cancellable-immediate"));
    await makeDue(immediate.id);
    await outbox.dispatchDue();
    const sent = await http().get(`/api/outbox/${immediate.id}`).set("x-user-id", owner.id).expect(200);
    expect(sent.body.status).toBe("sent");
    expect(sent.body.cancellableUntil).toBeNull();

    const cancelled = await http().post(`/api/outbox/${queued.id}/cancel`).set("x-user-id", owner.id).expect(201);
    expect(cancelled.body.status).toBe("cancelled");
    expect(cancelled.body.cancellableUntil).toBeNull();
  });
});
