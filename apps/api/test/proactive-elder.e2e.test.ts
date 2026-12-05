import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry, type ModelProvider } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import type {
  CareContact, CareMembership, CareProfile, Incident, OutboxMessage, ProactiveSchedule
} from "@warm/contracts";
import { AppModule } from "../src/app.module.js";
import type { AuthenticatedUser } from "../src/auth/auth.types.js";
import { IncidentService } from "../src/modules/incident.service.js";
import { OutboxService } from "../src/modules/outbox.service.js";
import { ProactiveService } from "../src/modules/proactive.service.js";

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./proactive-elder-e2e-${process.pid}.db`, import.meta.url));
let modelStreams = 0;

const model: ModelProvider = {
  async *stream() {
    modelStreams += 1;
    yield { type: "message.delta" as const, blockIndex: 0, block: { type: "text" as const, content: "" }, delta: "不应调用模型" };
  }
};

type ProfileDetails = CareProfile & { memberships: CareMembership[]; contacts: CareContact[] };
type IncidentDetails = Incident & { deliveries: OutboxMessage[] };

describe.sequential("P1.2 老人定时追问与超时升级", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let proactive: ProactiveService;
  let incidents: IncidentService;
  let elder: AuthenticatedUser;
  let other: AuthenticatedUser;
  let profile: ProfileDetails;
  let contact: CareContact;
  const http = () => request(app.getHttpServer());
  const as = (id: string) => ({ "x-user-id": id });
  const originalEnv = new Map<string, string | undefined>();
  const env = ["NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED", "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"] as const;

  async function grantElder(user: AuthenticatedUser) {
    await repository.prisma.userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "elder",
      allowedModesJson: JSON.stringify(["general", "elder"]), status: "active",
      startsAt: new Date(Date.now() - 1000), source: "proactive-elder-e2e"
    } });
  }

  async function createProfile(user: AuthenticatedUser, displayName: string) {
    return (await http().post("/api/elder/profiles").set(as(user.id)).send({
      displayName, timezone: "Asia/Shanghai",
      policy: { verificationTimeoutMs: 1000, acknowledgementTimeoutMs: 5000, maxVerificationAttempts: 1 }
    }).expect(201)).body as ProfileDetails;
  }

  async function createDueSchedule(userId: string, enabled = true) {
    const schedule = (await http().post("/api/proactive").set(as(userId))
      .send({ purpose: "elder.checkin", recurrenceRule: "daily:08:30" }).expect(201)).body as ProactiveSchedule;
    const slot = new Date(Date.now() - 60_000);
    await repository.prisma.scheduleItem.update({ where: { id: schedule.id }, data: { enabled, nextRunAt: slot } });
    return { schedule, slot };
  }

  const dedupeKey = (scheduleId: string, slot: Date) => `proactive:${scheduleId}:${slot.toISOString()}`;
  const findIncident = (careProfileId: string, key: string) => repository.prisma.incident.findFirst({
    where: { careProfileId, dedupeKey: key }, include: { transitions: true, outboxMessages: true }
  });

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
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    proactive = app.get(ProactiveService);
    incidents = app.get(IncidentService);
    proactive.stop();
    incidents.onModuleDestroy();
    app.get(OutboxService).stop();

    const elderRegistered = await http().post("/api/auth/register").send({
      email: `proactive-elder-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "定时追问老人"
    }).expect(201);
    elder = elderRegistered.body.user;
    const otherRegistered = await http().post("/api/auth/register").send({
      email: `proactive-elder-other-${process.pid}@example.test`, password: "correct-horse-battery", displayName: "另一空间老人"
    }).expect(201);
    other = otherRegistered.body.user;
    await grantElder(elder);
    await grantElder(other);
    profile = await createProfile(elder, "张奶奶");
    const destination = "+8613800000999";
    const consent = (await http().post(`/api/elder/profiles/${profile.id}/consents`).set(as(elder.id)).send({
      subjectType: "contact", subjectId: destination, purpose: "contact", mode: "elder",
      scope: { careProfileId: profile.id }, evidence: { statement: "老人本人明确授权定时追问超时后的安全通知" }
    }).expect(201)).body;
    profile = (await http().post(`/api/elder/profiles/${profile.id}/contacts`).set(as(elder.id)).send({
      name: "第一联系人", channel: "sms", destination, priority: 1, consentRecordId: consent.id
    }).expect(201)).body;
    contact = profile.contacts[0]!;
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

  it("到点创建 verifying Incident 和一条老人追问，重复触发幂等且不调用模型", async () => {
    const { schedule, slot } = await createDueSchedule(elder.id);
    await proactive.scanDue();
    await proactive.scanDue();
    const key = dedupeKey(schedule.id, slot);
    await incidents.openScheduledCheckin({ userId: elder.id, scheduleId: schedule.id, slot });
    const incident = await findIncident(profile.id, key);
    expect(incident).not.toBeNull();
    expect(incident).toMatchObject({ kind: "no_response", state: "verifying", retryCount: 0, sourceRunId: null });
    expect(incident!.nextActionAt).not.toBeNull();
    expect(incident!.transitions.map((item) => item.toState)).toEqual(["detected", "verifying"]);
    expect(incident!.outboxMessages).toHaveLength(1);
    expect(incident!.outboxMessages[0]).toMatchObject({
      careContactId: null, recipient: "张奶奶", status: "queued", notBeforeAt: null, idempotencyKey: key
    });
    expect(incident!.outboxMessages[0]!.content).toContain("【暖伴定时健康追问】");
    expect(modelStreams).toBe(0);
    expect(await repository.prisma.auditRecord.findFirst({
      where: { action: "proactive.fired", actorUserId: elder.id, targetId: schedule.id }
    })).not.toBeNull();
  });

  it("老人确认安全后解决事件并取消未投递追问", async () => {
    const { schedule, slot } = await createDueSchedule(elder.id);
    await proactive.scanDue();
    const incident = await findIncident(profile.id, dedupeKey(schedule.id, slot));
    expect(incident).not.toBeNull();
    const resolved = (await http().post(`/api/elder/incidents/${incident!.id}/respond`).set(as(elder.id)).send({
      expectedStateVersion: incident!.stateVersion, action: "safe", reason: "老人本人回复定时追问：我没事"
    }).expect(201)).body as IncidentDetails;
    expect(resolved).toMatchObject({ state: "resolved" });
    expect(resolved.resolvedAt).not.toBeNull();
    expect((await repository.prisma.outboxMessage.findUniqueOrThrow({ where: { id: incident!.outboxMessages[0]!.id } })).status).toBe("cancelled");
  });

  it("超时未回应复用 Incident 状态机升级第一授权联系人", async () => {
    const { schedule, slot } = await createDueSchedule(elder.id);
    await proactive.scanDue();
    const incident = await findIncident(profile.id, dedupeKey(schedule.id, slot));
    expect(incident).not.toBeNull();
    const due = new Date(incident!.nextActionAt!);
    await incidents.processDue(due);
    const escalated = (await http().get(`/api/elder/profiles/${profile.id}/incidents`).set(as(elder.id)).expect(200)).body
      .find((item: IncidentDetails) => item.id === incident!.id) as IncidentDetails;
    expect(escalated).toMatchObject({ state: "waiting_ack", contactCursor: 1 });
    expect(escalated.deliveries).toHaveLength(2);
    const contactMessage = escalated.deliveries.find((item) => item.careContactId === contact.id);
    expect(contactMessage).toMatchObject({ status: "queued", idempotencyKey: `incident:${incident!.id}:contact:${contact.id}` });
    expect(escalated.transitions.map((item) => item.toState)).toEqual(["detected", "verifying", "escalating", "waiting_ack"]);
    expect((await incidents.processDue(due)).processed).toBe(0);
  });

  it("暂停调度不触发，无照护档案的用户不能配置追问", async () => {
    await http().post("/api/proactive").set(as(other.id))
      .send({ purpose: "elder.checkin", recurrenceRule: "daily:08:30" }).expect(400);
    const { schedule, slot } = await createDueSchedule(elder.id, false);
    await proactive.scanDue();
    expect(await findIncident(profile.id, dedupeKey(schedule.id, slot))).toBeNull();
    expect(await repository.prisma.outboxMessage.count({ where: { idempotencyKey: dedupeKey(schedule.id, slot) } })).toBe(0);
  });

  it("调度列表、Incident 和追问 Outbox 按用户隔离", async () => {
    const otherProfile = await createProfile(other, "李爷爷");
    const { schedule, slot } = await createDueSchedule(other.id);
    const elderSchedules = (await http().get("/api/proactive").set(as(elder.id)).expect(200)).body as ProactiveSchedule[];
    expect(elderSchedules.some((item) => item.id === schedule.id)).toBe(false);
    const elderIncidentsBefore = await repository.prisma.incident.count({ where: { careProfileId: profile.id } });
    await proactive.scanDue();
    expect(await repository.prisma.incident.count({ where: { careProfileId: profile.id } })).toBe(elderIncidentsBefore);
    const otherIncident = await findIncident(otherProfile.id, dedupeKey(schedule.id, slot));
    expect(otherIncident).not.toBeNull();
    expect(otherIncident!.outboxMessages).toHaveLength(1);
    expect(otherIncident!.outboxMessages[0]).toMatchObject({ userId: other.id, recipient: "李爷爷" });
  });
});
