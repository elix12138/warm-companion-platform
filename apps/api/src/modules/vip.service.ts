import { Inject, Injectable } from "@nestjs/common";
import {
  companionModeSchema,
  environmentStatusSchema,
  PLAN_CATALOG,
  userEntitlementSchema,
  type CompanionMode,
  type EnvironmentStatus,
  type UserEntitlement
} from "@warm/contracts";
import { PlatformRepository } from "@warm/database";
import { AccessService } from "../auth/access.service.js";
import { AuthConfig } from "../auth/auth.config.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";

const ENVIRONMENTS = ["local", "lan", "public"] as const;
type DeploymentEnvironment = (typeof ENVIRONMENTS)[number];

type EntitlementRow = {
  id: string;
  userId: string;
  workspaceId: string;
  planCode: string;
  allowedModesJson: string;
  status: string;
  startsAt: Date;
  endsAt: Date | null;
  source: string;
  createdAt: Date;
  updatedAt: Date;
};

export interface VipOverview {
  plans: typeof PLAN_CATALOG;
  entitlements: UserEntitlement[];
  environments: EnvironmentStatus[];
}

function allowedModes(value: string): CompanionMode[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((mode): mode is CompanionMode => companionModeSchema.safeParse(mode).success);
  } catch {
    return [];
  }
}

function toEntitlement(row: EntitlementRow): UserEntitlement {
  return userEntitlementSchema.parse({
    id: row.id,
    userId: row.userId,
    workspaceId: row.workspaceId,
    planCode: row.planCode,
    allowedModes: allowedModes(row.allowedModesJson),
    status: row.status,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt?.toISOString() ?? null,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  });
}

@Injectable()
export class VipService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AuthConfig) private readonly config: AuthConfig,
    @Inject(AccessService) private readonly access: AccessService
  ) {}

  async overview(user: AuthenticatedUser): Promise<VipOverview> {
    await this.access.authorize(user, "workspace.read", { targetType: "vip", targetId: "overview" });
    const rows = await this.repository.prisma.userEntitlement.findMany({
      where: { userId: user.id, workspaceId: user.workspaceId },
      orderBy: { createdAt: "desc" }
    });
    return {
      plans: PLAN_CATALOG,
      entitlements: rows.map(toEntitlement),
      environments: this.environmentStatuses()
    };
  }

  private environmentStatuses(): EnvironmentStatus[] {
    return ENVIRONMENTS.map((environment) => {
      if (environment !== this.config.deployment) {
        return environmentStatusSchema.parse({
          environment,
          status: "blocked",
          reasons: [
            `未部署：AuthConfig 当前环境为 ${this.config.deployment}，没有 ${environment} 部署实例`,
            `未验证：没有 ${environment} 环境的独立部署 preflight 结果`
          ]
        });
      }
      return this.currentEnvironmentStatus(environment);
    });
  }

  private currentEnvironmentStatus(environment: DeploymentEnvironment): EnvironmentStatus {
    const reasons: string[] = [];
    try {
      const origin = new URL(this.config.appOrigin);
      if (!["http:", "https:"].includes(origin.protocol)) {
        reasons.push("APP_ORIGIN 只允许 HTTP 或 HTTPS 协议");
      }
      if (origin.origin !== this.config.appOrigin) {
        reasons.push("APP_ORIGIN 必须只包含协议、主机和可选端口");
      }
    } catch {
      reasons.push("APP_ORIGIN 不是有效的绝对 Origin");
    }

    if (environment === "public") {
      if (!this.config.httpsEnabled) reasons.push("public 部署未显式启用 HTTPS_ENABLED=true");
      if (!this.config.appOrigin.startsWith("https://")) reasons.push("public 部署的 APP_ORIGIN 必须使用 HTTPS");
      if (!this.config.secureCookie) reasons.push("public 部署未启用 Secure Cookie");
      if (this.config.allowTestHeaders) reasons.push("public 部署禁止 ALLOW_TEST_USER_HEADERS");
      if (this.config.allowLocalDemoUser) reasons.push("public 部署禁止 ALLOW_LOCAL_DEMO_USER");
    }

    return environmentStatusSchema.parse({
      environment,
      status: reasons.length === 0 ? "ready" : "blocked",
      reasons
    });
  }
}
