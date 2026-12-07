import { createHash } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry } from "@warm/agent-core";
import { PlatformRepository, provisionWorkspace } from "@warm/database";
import { AppModule } from "../src/app.module.js";
import { AccessService } from "../src/auth/access.service.js";
import { AuthConfig } from "../src/auth/auth.config.js";
import { PrismaAuthStore } from "../src/auth/prisma-auth.store.js";
import { AUTH_STORE, type AuthenticatedUser } from "../src/auth/auth.types.js";

const ENV_KEYS = [
  "NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED",
  "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER"
] as const;
const password = "correct-horse-battery";
const email = `owner-${process.pid}@example.test`;
const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./auth-e2e-${process.pid}.db`, import.meta.url));
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe.sequential("真实 Prisma 认证与安全入口", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  let access: AccessService;
  let cookie = "";
  let rawToken = "";
  let user: AuthenticatedUser;
  const testStartedAt = new Date(Date.now() - 1000);
  const originalEnv = new Map<string, string | undefined>();
  const prisma = () => repository.prisma;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    for (const key of ENV_KEYS) originalEnv.set(key, process.env[key]);
    await copyFile(sourceDatabase, testDatabase);
    process.env.NODE_ENV = "test";
    process.env.DEPLOYMENT_ENV = "local";
    process.env.APP_ORIGIN = "http://localhost:5173";
    process.env.DATABASE_URL = `file:${testDatabase.replaceAll("\\", "/")}`;
    process.env.HTTPS_ENABLED = "false";
    process.env.ALLOW_TEST_USER_HEADERS = "true";
    process.env.ALLOW_LOCAL_DEMO_USER = "false";
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ModelProviderRegistry).useValue(new ModelProviderRegistry(true))
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
    access = app.get(AccessService);
    expect(app.get(AUTH_STORE)).toBeInstanceOf(PrismaAuthStore);
  });

  afterAll(async () => {
    if (app) await app.close();
    await Promise.all([testDatabase, `${testDatabase}-wal`, `${testDatabase}-shm`].map((path) => rm(path, { force: true })));
    for (const key of ENV_KEYS) {
      const value = originalEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("公开存活探针无需凭证，详细模型健康仍受认证保护", async () => {
    const response = await http().get("/api/health").expect(200);
    expect(response.body.checks.db).toBe("ok");
    expect(["ok", "fail"]).toContain(response.body.checks.ollama);
    expect(["ok", "degraded"]).toContain(response.body.status);
    await http().get("/api/health/details").expect(401);
  });

  it("注册将 scrypt、哈希 AuthSession、owner membership 和 AuditRecord 真实落库", async () => {
    await http().get("/api/auth/me").expect(401);
    await http().post("/api/auth/register").send({ email, password: "too-short", displayName: "负责人" }).expect(400);
    const response = await http().post("/api/auth/register").send({
      email: ` ${email.toUpperCase()} `, password, displayName: "负责人"
    }).expect(201);
    user = response.body.user;
    expect(user.email).toBe(email);
    expect(response.body).not.toHaveProperty("passwordHash");
    expect(response.body).not.toHaveProperty("token");
    const setCookie = response.headers["set-cookie"][0] as string;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).not.toContain("Secure");
    cookie = setCookie.split(";")[0]!;
    rawToken = cookie.slice(cookie.indexOf("=") + 1);

    const storedUser = await prisma().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(storedUser.passwordHash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(storedUser.passwordHash).not.toContain(password);
    const sessions = await prisma().authSession.findMany({ where: { userId: user.id } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(sessions[0]!.tokenHash).toBe(sha256(rawToken));
    expect(sessions[0]!.tokenHash).not.toBe(rawToken);
    expect(await prisma().workspaceMembership.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: user.workspaceId, userId: user.id } }
    })).toMatchObject({ role: "owner", revokedAt: null });
    expect(await prisma().auditRecord.findFirstOrThrow({
      where: { action: "auth.registered", actorUserId: user.id }
    })).toMatchObject({ actor: user.id, mode: "general", targetType: "user", targetId: user.id, payloadJson: "{}" });
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("DENY");
  });

  it("注册原子初始化默认套餐、真实 Ollama 陪伴、公务与老人照护 Agent，重复初始化不新增记录", async () => {
    const agents = await prisma().agent.findMany({
      where: { workspaceId: user.workspaceId }, include: { versions: true, toolGrants: true }, orderBy: { slug: "asc" }
    });
    expect(agents).toHaveLength(5);
    expect(agents.filter((agent) => agent.mode === "emotional")).toHaveLength(3);
    expect(agents.filter((agent) => agent.mode === "work")).toHaveLength(1);
    expect(agents.filter((agent) => agent.mode === "elder")).toHaveLength(1);
    for (const agent of agents) {
      expect(agent.versions).toHaveLength(1);
      expect(agent.versions[0]).toMatchObject({ status: "published", modelProvider: "ollama", modelName: "qwen2.5:7b" });
      expect(agent.toolGrants.some((grant) => grant.toolName === "task.update" && grant.enabled)).toBe(true);
    }
    const elderAgent = agents.find((agent) => agent.slug === "elder-companion");
    expect(elderAgent).toMatchObject({ mode: "elder", name: "暖伴照护" });
    expect(elderAgent?.toolGrants.filter((grant) => grant.enabled).map((grant) => grant.toolName).sort()).toEqual([
      "incident.candidate", "knowledge.search", "schedule.create", "schedule.list", "task.create", "task.list", "task.update"
    ]);
    const entitlement = await prisma().userEntitlement.findFirstOrThrow({ where: { userId: user.id } });
    expect(entitlement).toMatchObject({ planCode: "work_emotional", status: "active", source: "self-service-registration" });
    expect(JSON.parse(entitlement.allowedModesJson)).toEqual(["general", "work", "emotional"]);
    await prisma().$transaction((transaction) => provisionWorkspace(transaction, {
      workspaceId: user.workspaceId, userId: user.id, ollamaBaseUrl: "http://localhost:11434",
      modelName: "qwen2.5:7b", source: "idempotence-test"
    }));
    expect(await prisma().agent.count({ where: { workspaceId: user.workspaceId } })).toBe(5);
    expect(await prisma().agentVersion.count({ where: { agent: { workspaceId: user.workspaceId } } })).toBe(5);
    expect(await prisma().userEntitlement.count({ where: { userId: user.id } })).toBe(1);
    const response = await http().get("/api/agents").set("Cookie", cookie).expect(200);
    expect(response.body).toHaveLength(5);
  });

  it("会话 me、真实测试用户头与伪造身份边界生效", async () => {
    const me = await http().get("/api/auth/me").set("Cookie", cookie).expect(200);
    expect(me.body.user).toMatchObject({ id: user.id, email });
    await http().get("/api/auth/me").set("x-user-id", "not-a-real-user").expect(401);
    const testHeader = await http().get("/api/auth/me").set("x-user-id", user.id).expect(200);
    expect(testHeader.body.user.id).toBe(user.id);
  });

  it("Cookie 写请求校验 Origin，注销在 SQLite 撤销会话并记录审计", async () => {
    const tokenHash = sha256(rawToken);
    await http().post("/api/auth/logout").set("Cookie", cookie).expect(403);
    await http().post("/api/auth/logout").set("Cookie", cookie).set("Origin", "https://attacker.example").expect(403);
    expect((await prisma().authSession.findUniqueOrThrow({ where: { tokenHash } })).revokedAt).toBeNull();
    const logout = await http().post("/api/auth/logout")
      .set("Cookie", cookie).set("Origin", "http://localhost:5173").expect(200);
    expect(logout.headers["set-cookie"][0]).toContain("Max-Age=0");
    expect((await prisma().authSession.findUniqueOrThrow({ where: { tokenHash } })).revokedAt).toBeInstanceOf(Date);
    expect(await prisma().auditRecord.findFirstOrThrow({
      where: { action: "auth.logout", actorUserId: user.id }
    })).toMatchObject({ actor: user.id, targetType: "user", targetId: user.id });
    await http().get("/api/auth/me").set("Cookie", cookie).expect(401);
  });

  it("登录失败不区分账号，成功登录与审计真实落库且不包含秘密", async () => {
    await http().post("/api/auth/login").send({ email: "missing@example.test", password }).expect(401);
    await http().post("/api/auth/login").send({ email: user.email, password: "incorrect-password" }).expect(401);
    const login = await http().post("/api/auth/login").send({ email: user.email, password }).expect(200);
    expect(login.body.user.id).toBe(user.id);
    expect(login.headers["set-cookie"][0]).toContain("HttpOnly");
    expect(await prisma().authSession.count({ where: { userId: user.id } })).toBe(2);
    expect(await prisma().auditRecord.findFirstOrThrow({
      where: { action: "auth.login.succeeded", actorUserId: user.id }
    })).toMatchObject({ actor: user.id, targetType: "user", targetId: user.id });
    expect(await prisma().auditRecord.findFirstOrThrow({
      where: { action: "auth.login.denied", actorUserId: null, targetType: "system", targetId: "none" }
    })).toMatchObject({ actor: "system", payloadJson: JSON.stringify({ reason: "invalid_credentials" }) });
    const audits = await prisma().auditRecord.findMany({ where: { createdAt: { gte: testStartedAt } } });
    const serializedAudit = JSON.stringify(audits);
    expect(serializedAudit).not.toContain(password);
    expect(serializedAudit).not.toContain(cookie);
    expect(serializedAudit).not.toContain(rawToken);
  });

  it("Studio Run 列表和详情按用户隔离，family/caregiver 无 Studio 配置权限", async () => {
    const other = await prisma().user.create({ data: {
      email: `other-${process.pid}@example.test`, displayName: "同空间另一用户", workspaceId: user.workspaceId
    } });
    await prisma().workspaceMembership.create({ data: { workspaceId: user.workspaceId, userId: other.id, role: "owner" } });
    const agent = await prisma().agent.create({ data: {
      workspaceId: user.workspaceId, slug: `auth-e2e-studio-${process.pid}`, name: "认证隔离测试", monogram: "测",
      role: "测试", bio: "真实 Studio Run 对象范围", status: "在线", greeting: "你好",
      versions: { create: { version: 1, status: "published", systemPrompt: "测试", defaultProfileJson: "{}" } }
    } });
    const version = await prisma().agentVersion.findFirstOrThrow({ where: { agentId: agent.id } });
    const session = await prisma().session.create({ data: {
      userId: user.id, agentId: agent.id, agentVersionId: version.id, title: "本人 Run"
    } });
    const message = await prisma().message.create({ data: {
      sessionId: session.id, userId: user.id, sender: "user", content: "测试", blocksJson: "[]"
    } });
    const run = await prisma().run.create({ data: {
      sessionId: session.id, userId: user.id, agentVersionId: version.id, inputMessageId: message.id,
      effectiveProfileJson: JSON.stringify({ gentle: 80, humor: 40, proactive: 60, detail: 60 })
    } });

    await http().get(`/api/studio/runs/${run.id}`).set("x-user-id", "not-a-real-user").expect(401);
    await http().get(`/api/studio/runs/${run.id}`).set("x-user-id", other.id).expect(404);
    await http().get(`/api/studio/runs/${run.id}`).set("x-user-id", user.id).expect(200);
    const otherRuns = await http().get("/api/studio/runs").set("x-user-id", other.id).expect(200);
    expect(otherRuns.body.some((item: { id: string }) => item.id === run.id)).toBe(false);
    const ownRuns = await http().get("/api/studio/runs").set("x-user-id", user.id).expect(200);
    expect(ownRuns.body.some((item: { id: string }) => item.id === run.id)).toBe(true);
    for (const role of ["family", "caregiver"]) {
      await prisma().workspaceMembership.update({
        where: { workspaceId_userId: { workspaceId: user.workspaceId, userId: other.id } }, data: { role }
      });
      await http().get("/api/studio/agents").set("x-user-id", other.id).expect(403);
    }
  });

  it("非 general 的 Agent、Session、Run、Approval、Task 和 Memory 按对象模式实时检查套餐", async () => {
    await prisma().userEntitlement.deleteMany({ where: { userId: user.id } });
    const agent = await prisma().agent.create({ data: {
      workspaceId: user.workspaceId, slug: `auth-e2e-work-${process.pid}`, name: "公务授权测试", monogram: "务",
      role: "公务", bio: "验证对象级套餐授权", status: "在线", greeting: "你好", mode: "work",
      versions: { create: { version: 1, status: "published", systemPrompt: "测试", defaultProfileJson: "{}" } }
    } });
    const version = await prisma().agentVersion.findFirstOrThrow({ where: { agentId: agent.id } });
    const session = await prisma().session.create({ data: {
      userId: user.id, agentId: agent.id, agentVersionId: version.id, title: "公务 Session", mode: "work"
    } });
    const message = await prisma().message.create({ data: {
      sessionId: session.id, userId: user.id, sender: "user", content: "公务授权", blocksJson: "[]"
    } });
    const run = await prisma().run.create({ data: {
      sessionId: session.id, userId: user.id, agentVersionId: version.id, inputMessageId: message.id,
      effectiveProfileJson: JSON.stringify({ gentle: 80, humor: 40, proactive: 60, detail: 60 }), mode: "work"
    } });
    const step = await prisma().runStep.create({ data: { runId: run.id, ordinal: 1, inputJson: "[]" } });
    const toolCall = await prisma().toolCall.create({ data: {
      id: `auth-e2e-tool-${process.pid}`, runId: run.id, stepId: step.id, name: "task.update",
      argumentsJson: "{}", status: "waiting_approval", idempotencyKey: `auth-e2e-tool-${process.pid}`
    } });
    const approval = await prisma().approval.create({ data: {
      id: `auth-e2e-approval-${process.pid}`, runId: run.id, toolCallId: toolCall.id,
      toolName: "task.update", argumentsJson: "{}", reason: "套餐授权测试"
    } });
    const task = await prisma().task.create({ data: {
      userId: user.id, agentId: agent.id, sourceRunId: run.id, title: "公务任务", timeLabel: "待安排", mode: "work"
    } });
    const memory = await prisma().memoryItem.create({ data: {
      userId: user.id, agentId: agent.id, label: "公务记忆", source: "授权测试", mode: "work"
    } });
    const checks = [
      () => access.assertAgent(user, agent.id, "run.write", { newAction: true }),
      () => access.assertSession(user, session.id, "run.write", { newAction: true }),
      () => access.assertRun(user, run.id, "run.write", { newAction: true }),
      () => access.assertApprovalForUser(user.id, approval.id, { newAction: true }),
      () => access.assertTask(user, task.id),
      () => access.assertMemory(user, memory.id)
    ];
    for (const check of checks) await expect(check()).rejects.toThrow("套餐未授权");

    const entitlement = await prisma().userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "work", allowedModesJson: JSON.stringify(["work"]),
      status: "active", startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 60_000), source: "auth-e2e-work"
    } });
    for (const check of checks) await expect(check()).resolves.toBeUndefined();

    await prisma().userEntitlement.update({ where: { id: entitlement.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    for (const check of checks) await expect(check()).rejects.toThrow("套餐未授权");
  });

  it("RBAC、撤销 membership 与过期 entitlement 均由真实记录实时决定", async () => {
    await expect(access.assertMode(user.id, "general")).rejects.toThrow("套餐未授权");
    const entitlement = await prisma().userEntitlement.create({ data: {
      userId: user.id, workspaceId: user.workspaceId, planCode: "work", allowedModesJson: JSON.stringify(["general"]),
      status: "active", startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 60_000), source: "auth-e2e"
    } });
    await expect(access.assertMode(user.id, "general")).resolves.toBeUndefined();
    await expect(access.assertMode(user.id, "emotional")).rejects.toThrow("套餐未授权");
    await prisma().userEntitlement.update({ where: { id: entitlement.id }, data: { endsAt: new Date(Date.now() - 1000) } });
    await expect(access.assertMode(user.id, "general")).rejects.toThrow("套餐未授权");
    expect(await prisma().auditRecord.count({ where: { action: "entitlement.denied", actorUserId: user.id } })).toBeGreaterThan(0);

    const membershipWhere = { workspaceId_userId: { workspaceId: user.workspaceId, userId: user.id } };
    await prisma().workspaceMembership.update({ where: membershipWhere, data: { role: "family" } });
    await expect(access.authorize(user, "studio.read")).rejects.toThrow("角色无权");
    await prisma().workspaceMembership.update({ where: membershipWhere, data: { role: "owner", revokedAt: new Date() } });
    await expect(access.authorize(user, "workspace.read")).rejects.toThrow("有效的工作空间成员");
    expect(await prisma().auditRecord.count({ where: { action: "access.denied", actorUserId: user.id } })).toBeGreaterThan(0);
  });

  it("public 配置缺少 HTTPS/APP_ORIGIN 时拒绝启动，HTTPS Cookie 标记 Secure", () => {
    process.env.DEPLOYMENT_ENV = "public";
    process.env.ALLOW_TEST_USER_HEADERS = "false";
    process.env.HTTPS_ENABLED = "false";
    process.env.APP_ORIGIN = "https://app.example.test";
    expect(() => new AuthConfig()).toThrow("HTTPS_ENABLED");
    process.env.HTTPS_ENABLED = "true";
    delete process.env.APP_ORIGIN;
    expect(() => new AuthConfig()).toThrow("APP_ORIGIN");
    process.env.APP_ORIGIN = "https://app.example.test";
    const config = new AuthConfig();
    expect(config.secureCookie).toBe(true);
    expect(config.sessionCookie("a".repeat(43))).toContain("Secure");
    process.env.DEPLOYMENT_ENV = "local";
    process.env.APP_ORIGIN = "http://localhost:5173";
    process.env.HTTPS_ENABLED = "false";
    process.env.ALLOW_TEST_USER_HEADERS = "true";
  });
});
