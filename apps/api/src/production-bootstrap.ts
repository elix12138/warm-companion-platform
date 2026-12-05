import { PlatformRepository, provisionWorkspace } from "@warm/database";
import { PasswordService } from "./auth/password.service.js";
import { PrismaAuthStore } from "./auth/prisma-auth.store.js";

const repository = new PlatformRepository();
const store = new PrismaAuthStore(repository);

function normalizedEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("BOOTSTRAP_ADMIN_EMAIL 格式无效");
  }
  return email;
}

async function alreadyInitialized(): Promise<boolean> {
  const workspace = await repository.prisma.workspace.findFirst({
    where: {
      memberships: { some: { role: "owner", revokedAt: null } },
      agents: { some: { versions: { some: { status: "published", modelProvider: "ollama" } } } }
    },
    select: { id: true }
  });
  return Boolean(workspace);
}

async function main() {
  if (process.env.NODE_ENV !== "production" || process.env.DEPLOYMENT_ENV !== "public") {
    throw new Error("生产初始化仅允许 NODE_ENV=production 且 DEPLOYMENT_ENV=public");
  }
  const configuredEmail = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim();
  if (!configuredEmail) {
    if (await alreadyInitialized()) {
      console.log("检测到既有生产工作区与已发布 Agent，无需重复初始化。");
      return;
    }
    throw new Error("全新生产库必须在环境文件配置 BOOTSTRAP_ADMIN_EMAIL 和 BOOTSTRAP_ADMIN_PASSWORD");
  }

  const email = normalizedEmail(configuredEmail);
  const existing = await repository.prisma.user.findFirst({ where: { email } });
  const ollamaBaseUrl = process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434";
  const modelName = process.env.WARM_MODEL_NAME ?? "qwen2.5:7b";
  if (existing) {
    await repository.prisma.$transaction((transaction) => provisionWorkspace(transaction, {
      workspaceId: existing.workspaceId, userId: existing.id, ollamaBaseUrl, modelName,
      source: "production-bootstrap-existing"
    }));
    console.log(`生产管理员已存在，工作区 ${existing.workspaceId} 的默认资源已幂等核验。`);
    return;
  }

  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "";
  if (password.length < 12 || password.length > 128 || Buffer.byteLength(password, "utf8") > 256) {
    throw new Error("首次初始化要求 BOOTSTRAP_ADMIN_PASSWORD 为 12–128 个字符");
  }
  const displayName = (process.env.BOOTSTRAP_ADMIN_NAME ?? "系统管理员").trim();
  if (!displayName || displayName.length > 80) throw new Error("BOOTSTRAP_ADMIN_NAME 必须为 1–80 个字符");
  const passwordHash = await new PasswordService().hash(password);
  const user = await store.register({ email, passwordHash, displayName, workspaceName: `${displayName}的工作空间` });
  console.log(`生产管理员与工作区 ${user.workspaceId} 已初始化；未写入演示用户、演示任务或演示授权。`);
}

main()
  .catch((error: unknown) => {
    console.error(`生产初始化失败：${error instanceof Error ? error.message : "未知错误"}`);
    process.exitCode = 1;
  })
  .finally(() => repository.close());
