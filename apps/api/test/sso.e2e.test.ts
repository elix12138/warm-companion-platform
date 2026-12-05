import { copyFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { ModelProviderRegistry } from "@warm/agent-core";
import { PlatformRepository } from "@warm/database";
import { AppModule } from "../src/app.module.js";

const ENV_KEYS = [
  "NODE_ENV", "DEPLOYMENT_ENV", "APP_ORIGIN", "DATABASE_URL", "HTTPS_ENABLED",
  "ALLOW_TEST_USER_HEADERS", "ALLOW_LOCAL_DEMO_USER", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"
] as const;

const sourceDatabase = fileURLToPath(new URL("../../../packages/database/prisma/warm.db", import.meta.url));
const testDatabase = fileURLToPath(new URL(`./sso-e2e-${process.pid}.db`, import.meta.url));

describe.sequential("SSO 最小版诚实落 blocked", () => {
  let app: INestApplication;
  let repository: PlatformRepository;
  const originalEnv = new Map<string, string | undefined>();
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
    // 刻意不设置 GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET → SSO 应 blocked
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;

    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ModelProviderRegistry).useValue(new ModelProviderRegistry(true))
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix("api");
    await app.init();
    repository = app.get(PlatformRepository);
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

  it("未配置 GitHub 凭据时 GET /api/auth/sso/github 返回 401 blocked", async () => {
    const response = await http().get("/api/auth/sso/github").expect(401);
    expect(response.body.message).toMatch(/GitHub SSO 未配置/);
  });

  it("回调缺 code / state 参数时返回 401", async () => {
    await http().get("/api/auth/sso/github/callback").expect(401);
    await http().get("/api/auth/sso/github/callback?code=fake-code").expect(401);
  });

  it("回调带 code/state 但 GitHub 凭据未配置 → 401 blocked", async () => {
    const response = await http()
      .get("/api/auth/sso/github/callback?code=fake-code&state=fake-state")
      .expect(401);
    expect(response.body.message).toMatch(/GitHub SSO 未配置/);
  });
});
