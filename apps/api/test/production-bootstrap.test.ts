import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

const execute = promisify(execFile);
const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));
const prismaCli = fileURLToPath(new URL("../../../node_modules/prisma/build/index.js", import.meta.url));
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("请通过 npm test 运行生产初始化测试");
const schema = fileURLToPath(new URL("../../../packages/database/prisma/schema.prisma", import.meta.url));

describe.sequential("全新生产库初始化", () => {
  let directory: string;
  let databaseUrl: string;
  let prisma: PrismaClient;
  let baseEnv: NodeJS.ProcessEnv;

  const run = (script: string, args: string[], env: NodeJS.ProcessEnv) => execute(
    process.execPath, [script, ...args],
    { cwd: projectRoot, env: { ...process.env, ...env }, timeout: 30_000, maxBuffer: 1024 * 1024 }
  );
  const runBootstrap = (env: NodeJS.ProcessEnv = {}) => run(
    npmCli, ["run", "bootstrap:production", "--workspace", "@warm/api"], { ...baseEnv, ...env }
  );

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "warm-production-bootstrap-"));
    databaseUrl = `file:${join(directory, "fresh.db").replaceAll("\\", "/")}`;
    baseEnv = {
      NODE_ENV: "production", DEPLOYMENT_ENV: "public", DATABASE_URL: databaseUrl,
      OLLAMA_BASE_URL: "http://127.0.0.1:11434", WARM_MODEL_NAME: "qwen2.5:7b",
      BOOTSTRAP_ADMIN_EMAIL: undefined, BOOTSTRAP_ADMIN_PASSWORD: undefined, BOOTSTRAP_ADMIN_NAME: undefined
    };
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    await run(prismaCli, ["migrate", "deploy", "--schema", schema], { DATABASE_URL: databaseUrl });
  }, 60_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("空库缺少管理员环境时拒绝启动初始化", async () => {
    await expect(runBootstrap()).rejects.toThrow();
    expect(await prisma.user.count()).toBe(0);
  });

  it("首次创建真实默认资源，重复执行及无凭据核验均幂等且无演示数据", async () => {
    const password = `test-${randomBytes(24).toString("base64url")}`;
    const email = `admin-${randomBytes(6).toString("hex")}@example.test`;
    await runBootstrap({ BOOTSTRAP_ADMIN_EMAIL: email, BOOTSTRAP_ADMIN_PASSWORD: password, BOOTSTRAP_ADMIN_NAME: "部署测试管理员" });
    await runBootstrap({ BOOTSTRAP_ADMIN_EMAIL: email });
    await runBootstrap();

    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.workspaceMembership.count()).toBe(1);
    expect(await prisma.agent.count()).toBe(5);
    expect(await prisma.agentVersion.count({ where: { status: "published", modelProvider: "ollama" } })).toBe(5);
    expect(await prisma.userEntitlement.count()).toBe(1);
    expect(await prisma.task.count()).toBe(0);
    expect(await prisma.consentRecord.count()).toBe(0);
    expect(await prisma.user.count({ where: { id: { in: ["user-linxia", "user-guest"] } } })).toBe(0);
    const user = await prisma.user.findFirstOrThrow();
    expect(user.passwordHash).toMatch(/^scrypt\$/);
    expect(user.passwordHash).not.toContain(password);
  }, 60_000);
});
