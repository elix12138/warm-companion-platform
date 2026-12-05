import { randomUUID } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import type {
  CareContact, CareMembership, CareProfile, Incident, OutboxMessage, Session
} from "@warm/contracts";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { AccessService } from "../src/auth/access.service.js";
import { AuditService } from "../src/auth/audit.service.js";
import { IncidentService } from "../src/modules/incident.service.js";
import {
  OUTBOX_PROVIDER, OutboxService, type OutboxDelivery, type OutboxProviderResult
} from "../src/modules/outbox.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./elder-e2e-${process.pid}.db`, import.meta.url));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const deliveries: OutboxDelivery[] = [];
let candidateNext = false;
let candidateArguments: Record<string, unknown> = {};
let modelGate: Promise<void> | null = null;
let notifyModelStarted: (() => void) | null = null;
let modelStreams = 0;

const model: ModelProvider = {
  async *stream() {
    modelStreams += 1;
    if (modelGate) {
      const gate = modelGate;
      modelGate = null;
      notifyModelStarted?.();
      notifyModelStarted = null;
      await gate;
    }
    const hasToolResult = false;
    if (candidateNext && !hasToolResult) {
      candidateNext = false;
      yield { type: "tool.call" as const, toolCall: { name: "incident.candidate", arguments: candidateArguments } };
    } else {
      yield {
        type: "message.delta" as const, blockIndex: 0,
        block: { type: "text" as const, content: "" },
        delta: "我会陪你确认情况；安全事件仍需经过确定性规则核验。"
      };
    }
    yield { type: "model.usage" as const, promptTokens: 60, completionTokens: 20 };
  }
};

const acceptedProvider = {
  send: (delivery: OutboxDelivery): Promise<OutboxProviderResult> => {
    deliveries.push(delivery);
    return Promise.resolve({ status: "accepted", providerMessageId: `elder-test-${deliveries.length}` });
  }
};

type ProfileDetails = CareProfile & { memberships: CareMembership[]; contacts: CareContact[] };
type IncidentDetails = Incident & { deliveries: OutboxMessage[] };

describe.sequential("P9 老人照护、确定性 Incident 与权限边界", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let incidents: IncidentService;
  let outbox: OutboxService;
  let elder: AuthenticatedUser;
  let family: AuthenticatedUser;
  let contactUser: AuthenticatedUser;
  let outsider: AuthenticatedUser;
  let agentId: string;
  let session: Session;
  let profile: ProfileDetails;
  let membershipId: string;
  let firstContact: CareContact;
  let secondContact: CareContact;
  let snapshotIncident: IncidentDetails;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = [
    "NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED",
    "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"
  ] as const;

  async function grantElder(user: AuthenticatedUser) {
    await repository.prisma.userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "elder",
      allowedModesJson: JSON.stringify(["general", "elder"]), status: "active",
      startsAt: new Date(Date.now() - 1000), source: "elder-e2e"
    } });
  }

  async function waitForRun(runId: string) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const run = await repository.prisma.run.findUniqueOrThrow({ where: { id: runId } });
      if (["succeeded", "failed", "cancelled"].includes(run.status)) {
        expect(run.status, run.error ?? undefined).toBe("succeeded");
        return run;
      }
      await wait(25);
    }
    throw new Error("等待老人 Run 完成超时");
  }

  async function sendMessage(content: string) {
    const created = await http().post(`/api/sessions/${session.id}/messages`)
      .set(as(elder.id)).set("Idempotency-Key", randomUUID()).send({ content }).expect(201);
    return waitForRun(created.body.runId);
  }

  async function getIncident(id: string): Promise<IncidentDetails> {
    const list = (await http().get(`/api/elder/profiles/${profile.id}/incidents`)
      .set(as(elder.id)).expect(200)).body as IncidentDetails[];
    const incident = list.find((item) => item.id === id);
    expect(incident).toBeDefined();
    return incident!;
  }

  async function consentFor(destination: string) {
    return (await http().post(`/api/elder/profiles/${profile.id}/consents`).set(as(elder.id)).send({
      subjectType: "contact", subjectId: destination, purpose: "contact", mode: "elder",
      scope: { careProfileId: profile.id }, evidence: { statement: "老人本人明确授权安全核验通知" }
    }).expect(201)).body;
  }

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
      .overrideProvider(ModelProviderRegistry).useValue({ resolve: () => model })
      .overrideProvider(OUTBOX_PROVIDER).useValue(acceptedProvider)
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    incidents = app.get(IncidentService);
    outbox = app.get(OutboxService);
    outbox.stop();
    incidents.onModuleDestroy();

    const registered = await http().post("/api/auth/register").send({
      email: `elder-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "老人本人"
    }).expect(201);
    elder = registered.body.user;
    const otherRegistered = await http().post("/api/auth/register").send({
      email: `outsider-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "其他空间用户"
    }).expect(201);
    outsider = otherRegistered.body.user;
    const familyRow = await repository.prisma.user.create({ data: {
      workspaceId: elder.workspaceId, displayName: "家属成员",
      memberships: { create: { workspaceId: elder.workspaceId, role: "family" } }
    } });
    family = { id: familyRow.id, email: null, displayName: familyRow.displayName, workspaceId: familyRow.workspaceId };
    const contactRow = await repository.prisma.user.create({ data: {
      workspaceId: elder.workspaceId, displayName: "仅联系人账号",
      memberships: { create: { workspaceId: elder.workspaceId, role: "caregiver" } }
    } });
    contactUser = { id: contactRow.id, email: null, displayName: contactRow.displayName, workspaceId: contactRow.workspaceId };
    agentId = (await repository.prisma.agent.findUniqueOrThrow({
      where: { workspaceId_slug: { workspaceId: elder.workspaceId, slug: "elder-companion" } }
    })).id;
  });

  afterAll(async () => {
    if (app) await app.close();
    await Promise.all([testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`]
      .map((path) => rm(path, { force: true })));
    for (const key of env) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("实时检查 elder 授权，档案、成员和联系人Consent均绑定真实对象", async () => {
    await http().post("/api/sessions").set(as(elder.id)).send({ agentId }).expect(403);
    await http().get("/api/elder/profiles").set(as(elder.id)).expect(403);
    for (const user of [elder, family, contactUser, outsider]) await grantElder(user);
    profile = (await http().post("/api/elder/profiles").set(as(elder.id)).send({
      displayName: "张奶奶", timezone: "Asia/Shanghai",
      policy: { verificationTimeoutMs: 1000, acknowledgementTimeoutMs: 5000, maxVerificationAttempts: 2 }
    }).expect(201)).body;
    expect(profile).toMatchObject({ elderUserId: elder.id, mode: "elder", policyVersion: 1 });
    profile = (await http().post(`/api/elder/profiles/${profile.id}/memberships`).set(as(elder.id)).send({
      userId: family.id, role: "family"
    }).expect(201)).body;
    membershipId = profile.memberships.find((item) => item.userId === family.id)!.id;

    const firstDestination = "+8613800000001";
    const secondDestination = "+8613800000002";
    const firstConsent = await consentFor(firstDestination);
    await http().post(`/api/elder/profiles/${profile.id}/contacts`).set(as(elder.id)).send({
      name: "地址不一致", channel: "sms", destination: firstDestination,
      priority: 1, consentRecordId: "missing-consent"
    }).expect(400);
    profile = (await http().post(`/api/elder/profiles/${profile.id}/contacts`).set(as(elder.id)).send({
      name: "第一联系人", channel: "sms", destination: firstDestination,
      priority: 1, consentRecordId: firstConsent.id, userId: contactUser.id
    }).expect(201)).body;
    const secondConsent = await consentFor(secondDestination);
    profile = (await http().post(`/api/elder/profiles/${profile.id}/contacts`).set(as(elder.id)).send({
      name: "第二联系人", channel: "sms", destination: secondDestination,
      priority: 2, consentRecordId: secondConsent.id
    }).expect(201)).body;
    firstContact = profile.contacts.find((item) => item.destination === firstDestination)!;
    secondContact = profile.contacts.find((item) => item.destination === secondDestination)!;
    expect(firstContact.authorizationStatus).toBe("authorized");
    expect((await http().get(`/api/elder/profiles/${profile.id}`).set(as(family.id)).expect(200)).body.id).toBe(profile.id);
    await http().get(`/api/elder/profiles/${profile.id}`).set(as(outsider.id)).expect(404);
    await http().post(`/api/elder/profiles/${profile.id}/help`).set(as(outsider.id)).expect(404);

    session = (await http().post("/api/sessions").set(as(elder.id)).send({ agentId }).expect(201)).body;
    expect(session.mode).toBe("elder");
  });

  it("老人任务幂等、评分版本和医疗边界均真实落库", async () => {
    const body = {
      title: "按时服药", dueAt: null, timezone: "Asia/Shanghai",
      dedupeKey: "elder-medication-reminder-1", reason: "按既有医嘱提醒，不包含剂量"
    };
    const created = (await http().post(`/api/elder/profiles/${profile.id}/tasks/extract`)
      .set(as(elder.id)).send(body).expect(201)).body;
    expect(created).toMatchObject({ mode: "elder", dedupeKey: body.dedupeKey });
    expect(await repository.prisma.task.findUniqueOrThrow({ where: { id: created.id } }))
      .toMatchObject({ userId: elder.id, mode: "elder" });
    expect(created.assessments[0]).toMatchObject({
      version: 1, formulaVersion: "elder-care-priority-v1", totalScore: 65
    });
    const repeated = (await http().post(`/api/elder/profiles/${profile.id}/tasks/extract`)
      .set(as(elder.id)).send(body).expect(201)).body;
    expect(repeated.id).toBe(created.id);
    expect(await repository.prisma.task.count({ where: { userId: elder.id, mode: "elder" } })).toBe(1);
    await http().post(`/api/elder/profiles/${profile.id}/tasks/extract`).set(as(elder.id)).send({
      ...body, title: "不同任务"
    }).expect(409);
    for (const title of ["服药 1 片", "请诊断我的疾病", "需要停药"]) {
      await http().post(`/api/elder/profiles/${profile.id}/tasks/extract`).set(as(elder.id)).send({
        ...body, title, dedupeKey: `blocked-${title}`
      }).expect(400);
    }
    await http().get(`/api/elder/profiles/${profile.id}/tasks`).set(as(outsider.id)).expect(404);
  });

  it("模型候选不能指定档案或接收人，合法候选使用 Run 固定档案和策略", async () => {
    candidateArguments = {
      kind: "help_request", summary: "模型试图伪造接收人", evidence: {},
      careProfileId: "model-selected-profile", recipient: "attacker@example.test"
    };
    candidateNext = true;
    const rejected = await sendMessage("我需要帮助。");
    expect(await repository.prisma.incident.count({ where: { sourceRunId: rejected.id } })).toBe(0);
    expect(await repository.prisma.toolCall.findFirstOrThrow({
      where: { runId: rejected.id, name: "incident.candidate" }
    })).toMatchObject({ status: "failed" });

    let releaseModel!: () => void;
    modelGate = new Promise<void>((resolve) => { releaseModel = resolve; });
    const modelStarted = new Promise<void>((resolve) => { notifyModelStarted = resolve; });
    candidateArguments = { kind: "possible_fall", summary: "老人说可能跌倒了", evidence: { excerpt: "可能跌倒" } };
    candidateNext = true;
    const created = await http().post(`/api/sessions/${session.id}/messages`)
      .set(as(elder.id)).set("Idempotency-Key", randomUUID()).send({ content: "我刚才可能跌倒了。" }).expect(201);
    await modelStarted;
    const snapshot = JSON.parse((await repository.prisma.run.findUniqueOrThrow({ where: { id: created.body.runId } })).executionSnapshotJson);
    expect(snapshot.careProfile).toMatchObject({ id: profile.id, policyVersion: 1 });
    profile = (await http().patch(`/api/elder/profiles/${profile.id}`).set(as(elder.id)).send({
      expectedPolicyVersion: 1, policy: { verificationTimeoutMs: 300000 }
    }).expect(200)).body;
    expect(profile.policyVersion).toBe(2);
    releaseModel();
    const run = await waitForRun(created.body.runId);
    const row = await repository.prisma.incident.findFirstOrThrow({ where: { sourceRunId: run.id } });
    expect(row).toMatchObject({ careProfileId: profile.id, sourceMessageId: run.inputMessageId, policyVersion: 1, state: "verifying" });
    expect(JSON.parse(row.evidenceJson)).toMatchObject({
      submittedBy: "incident.candidate", carePolicy: { verificationTimeoutMs: 1000, acknowledgementTimeoutMs: 5000 }
    });
    expect(await repository.prisma.outboxMessage.count({ where: { incidentId: row.id } })).toBe(0);
    snapshotIncident = await getIncident(row.id);
  });

  it("有限核验、超时升级和并发调度不重复创建通知，旧事件不受新策略影响", async () => {
    const firstDue = new Date(snapshotIncident.nextActionAt!);
    await incidents.processDue(firstDue);
    let current = await getIncident(snapshotIncident.id);
    expect(current).toMatchObject({ state: "verifying", retryCount: 1, stateVersion: 3 });
    expect(new Date(current.nextActionAt!).getTime()).toBe(firstDue.getTime() + 1000);
    expect(current.deliveries).toHaveLength(0);
    expect((await incidents.processDue(firstDue)).processed).toBe(0);

    const secondDue = new Date(current.nextActionAt!);
    const restartedWorker = new IncidentService(repository, app.get(AccessService), app.get(AuditService), outbox);
    await Promise.all([incidents.processDue(secondDue), restartedWorker.processDue(secondDue)]);
    await incidents.processDue(secondDue);
    current = await getIncident(snapshotIncident.id);
    expect(current.state).toBe("waiting_ack");
    expect(current.deliveries).toHaveLength(1);
    expect(current.deliveries[0]).toMatchObject({ careContactId: firstContact.id, status: "queued" });
    expect(await repository.prisma.incidentTransition.count({ where: { incidentId: current.id } }))
      .toBe(current.transitions.length);
    expect(new Set(current.transitions.map((item) => item.stateVersion)).size).toBe(current.transitions.length);

    await http().post(`/api/elder/incidents/${current.id}/respond`).set(as(elder.id)).send({
      expectedStateVersion: current.stateVersion, action: "safe", reason: "老人确认只是虚惊"
    }).expect(201);
    expect((await repository.prisma.outboxMessage.findUniqueOrThrow({ where: { id: current.deliveries[0]!.id } })).status)
      .toBe("cancelled");
  });

  it("明确求助不依赖模型，accepted 才算通知，联系人可接手且成员可解决", async () => {
    const streamsBefore = modelStreams;
    const help = (await http().post(`/api/elder/profiles/${profile.id}/help`).set(as(elder.id)).expect(201)).body as IncidentDetails;
    expect(modelStreams).toBe(streamsBefore);
    expect(help).toMatchObject({ kind: "help_request", state: "waiting_ack", contactCursor: 1 });
    expect(help.deliveries).toHaveLength(1);
    expect(help.deliveries[0]).toMatchObject({ status: "queued", sentAt: null, careContactId: firstContact.id });
    await http().post(`/api/elder/profiles/${profile.id}/help`).set(as(elder.id)).expect(409);
    expect(await repository.prisma.outboxMessage.count({ where: { incidentId: help.id } })).toBe(1);

    await outbox.dispatchDue();
    const delivered = await getIncident(help.id);
    expect(delivered.deliveries[0]).toMatchObject({ status: "sent" });
    expect(delivered.deliveries[0]!.sentAt).not.toBeNull();
    expect(delivered.deliveries[0]!.attempts).toHaveLength(1);
    expect(delivered.deliveries[0]!.attempts[0]).toMatchObject({ status: "succeeded", providerMessageId: expect.any(String) });

    const acknowledged = (await http().post(`/api/elder/incidents/${help.id}/respond`).set(as(contactUser.id)).send({
      expectedStateVersion: delivered.stateVersion, action: "acknowledge", reason: "联系人已电话核实并接手"
    }).expect(201)).body as IncidentDetails;
    expect(acknowledged).toMatchObject({ state: "acknowledged" });
    expect(acknowledged.acknowledgedAt).not.toBeNull();
    const resolved = (await http().post(`/api/elder/incidents/${help.id}/respond`).set(as(family.id)).send({
      expectedStateVersion: acknowledged.stateVersion, action: "resolve", reason: "家属确认现场安全"
    }).expect(201)).body as IncidentDetails;
    expect(resolved).toMatchObject({ state: "resolved" });
    expect(resolved.resolvedAt).not.toBeNull();
  });

  it("相同版本并发 safe/help 只有一个成功，状态迁移和通知保持完整", async () => {
    const candidate = (await http().post(`/api/elder/profiles/${profile.id}/incidents/candidates`).set(as(elder.id)).send({
      kind: "health_concern", summary: "老人描述持续身体不舒服", evidence: { source: "e2e" }, dedupeKey: "concurrent-response-1"
    }).expect(201)).body as IncidentDetails;
    const responses = await Promise.all([
      http().post(`/api/elder/incidents/${candidate.id}/respond`).set(as(elder.id)).send({
        expectedStateVersion: candidate.stateVersion, action: "safe", reason: "并发确认安全"
      }),
      http().post(`/api/elder/incidents/${candidate.id}/respond`).set(as(elder.id)).send({
        expectedStateVersion: candidate.stateVersion, action: "help", reason: "并发明确求助"
      })
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    let current = await getIncident(candidate.id);
    expect(["resolved", "waiting_ack"]).toContain(current.state);
    expect(current.deliveries.length).toBeLessThanOrEqual(1);
    expect(new Set(current.transitions.map((item) => item.stateVersion)).size).toBe(current.transitions.length);
    if (current.state !== "resolved") {
      current = (await http().post(`/api/elder/incidents/${candidate.id}/respond`).set(as(elder.id)).send({
        expectedStateVersion: current.stateVersion, action: "safe"
      }).expect(201)).body;
    }
    await http().post(`/api/elder/incidents/${candidate.id}/respond`).set(as(elder.id)).send({
      expectedStateVersion: current.stateVersion, action: "safe"
    }).expect(409);
  });

  it("撤销联系人取消未投递消息且不跳过下一联系人，最终明确标记联系人耗尽", async () => {
    const help = (await http().post(`/api/elder/profiles/${profile.id}/help`).set(as(elder.id)).expect(201)).body as IncidentDetails;
    const firstMessage = help.deliveries[0]!;
    profile = (await http().delete(`/api/elder/profiles/${profile.id}/contacts/${firstContact.id}`)
      .set(as(elder.id)).expect(200)).body;
    expect(profile.contacts.find((item) => item.id === firstContact.id)).toMatchObject({
      enabled: false, authorizationStatus: "revoked"
    });
    expect(await repository.prisma.consentRecord.findUniqueOrThrow({ where: { id: firstContact.consentRecordId! } }))
      .toMatchObject({ revokedAt: expect.any(Date) });
    expect(await repository.prisma.outboxMessage.findUniqueOrThrow({ where: { id: firstMessage.id } }))
      .toMatchObject({ status: "cancelled", lastError: "contact_authorization_revoked" });
    await http().post(`/api/elder/incidents/${help.id}/respond`).set(as(contactUser.id)).send({
      expectedStateVersion: help.stateVersion, action: "acknowledge"
    }).expect(403);

    await incidents.processDue(new Date(help.nextActionAt!));
    let current = await getIncident(help.id);
    expect(current.deliveries).toHaveLength(2);
    const secondMessage = current.deliveries.find((item) => item.careContactId === secondContact.id);
    expect(secondMessage).toMatchObject({ status: "queued" });
    expect(current).toMatchObject({ state: "waiting_ack", contactCursor: 2 });

    await incidents.processDue(new Date(current.nextActionAt!));
    current = await getIncident(help.id);
    expect(current.nextActionAt).toBeNull();
    expect(current.deliveries).toHaveLength(2);
    expect(current.transitions.at(-1)).toMatchObject({ toState: "waiting_ack" });
    expect(current.transitions.at(-1)!.evidence).toMatchObject({ notificationStatus: "contacts_exhausted" });
    await http().post(`/api/elder/incidents/${help.id}/respond`).set(as(elder.id)).send({
      expectedStateVersion: current.stateVersion, action: "safe"
    }).expect(201);
  });

  it("无授权联系人保持未完成并等待配置，撤销成员后对象权限立即失效", async () => {
    profile = (await http().delete(`/api/elder/profiles/${profile.id}/contacts/${secondContact.id}`)
      .set(as(elder.id)).expect(200)).body;
    const help = (await http().post(`/api/elder/profiles/${profile.id}/help`).set(as(elder.id)).expect(201)).body as IncidentDetails;
    expect(help).toMatchObject({ state: "waiting_ack", contactCursor: 0 });
    expect(help.deliveries).toHaveLength(0);
    expect(help.nextActionAt).not.toBeNull();
    expect(help.transitions.at(-1)!.evidence).toMatchObject({ notificationStatus: "no_authorized_contacts" });

    await http().delete(`/api/elder/profiles/${profile.id}/memberships/${membershipId}`).set(as(elder.id)).expect(200);
    await http().get(`/api/elder/profiles/${profile.id}`).set(as(family.id)).expect(404);
    expect((await http().get("/api/elder/profiles").set(as(family.id)).expect(200)).body).toEqual([]);
    await http().post(`/api/elder/incidents/${help.id}/respond`).set(as(family.id)).send({
      expectedStateVersion: help.stateVersion, action: "acknowledge"
    }).expect(403);
  });
});
