import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { parseJson, PlatformRepository } from "@warm/database";
import { upsertChannelConnectionSchema, type ChannelConnection } from "@warm/contracts";
import { AccessService } from "../auth/access.service.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { OUTBOX_PROVIDER, type OutboxProvider } from "./outbox.service.js";

type ChannelRow = {
  id: string; workspaceId: string; mode: string; provider: string; officialAppId: string | null;
  configJson: string; credentialRef: string | null; permissionsJson: string; automationPolicyJson: string;
  status: string; lastError: string | null; lastCheckedAt: Date | null; createdAt: Date; updatedAt: Date;
};

function toChannel(row: ChannelRow): ChannelConnection {
  return {
    id: row.id, workspaceId: row.workspaceId, mode: row.mode as ChannelConnection["mode"],
    provider: row.provider, officialAppId: row.officialAppId,
    config: parseJson<Record<string, unknown>>(row.configJson, {}), hasCredential: Boolean(row.credentialRef),
    permissions: parseJson<unknown[]>(row.permissionsJson, []).filter((item): item is string => typeof item === "string"),
    automationPolicy: parseJson<Record<string, unknown>>(row.automationPolicyJson, { enabled: false }),
    status: row.status as ChannelConnection["status"], lastError: row.lastError,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString()
  };
}

@Injectable()
export class ChannelsService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(OUTBOX_PROVIDER) private readonly provider: OutboxProvider
  ) {}

  async list(user: AuthenticatedUser): Promise<ChannelConnection[]> {
    await this.access.assertMode(user.id, "work");
    const rows = await this.repository.prisma.channelConnection.findMany({
      where: { workspaceId: user.workspaceId, mode: "work" }, orderBy: { createdAt: "desc" }
    });
    return rows.map(toChannel);
  }

  async upsert(user: AuthenticatedUser, body: unknown): Promise<ChannelConnection> {
    const input = upsertChannelConnectionSchema.parse(body);
    if (input.mode !== "work") throw new BadRequestException("该入口仅管理公务渠道");
    const allowed = new Set(["wecom_webhook", "qq_bot", "wechat_mp"]);
    if (!allowed.has(input.provider)) {
      throw new BadRequestException(`不支持的渠道：${input.provider}；当前支持 wecom_webhook / qq_bot / wechat_mp`);
    }
    if (input.credentialRef && !/^env:[A-Z][A-Z0-9_]{2,80}$/.test(input.credentialRef)) {
      throw new BadRequestException("credentialRef 仅接受 env:环境变量名，禁止在网页或数据库保存密钥");
    }
    await this.access.authorize(user, "connection.write", { newAction: true, mode: "work", targetType: "channelConnection" });
    const existing = await this.repository.prisma.channelConnection.findFirst({
      where: { workspaceId: user.workspaceId, mode: "work", provider: input.provider, officialAppId: input.officialAppId ?? null }
    });
    const data = {
      officialAppId: input.officialAppId ?? null,
      configJson: JSON.stringify(input.config), credentialRef: input.credentialRef ?? null,
      permissionsJson: JSON.stringify(input.permissions), automationPolicyJson: JSON.stringify(input.automationPolicy),
      status: "unknown", lastError: null, lastCheckedAt: null
    };
    const row = existing
      ? await this.repository.prisma.channelConnection.update({ where: { id: existing.id }, data })
      : await this.repository.prisma.channelConnection.create({ data: {
        id: randomUUID(), workspaceId: user.workspaceId, mode: "work", provider: input.provider, ...data
      } });
    return toChannel(row);
  }

  async test(user: AuthenticatedUser, id: string): Promise<ChannelConnection> {
    await this.access.authorize(user, "connection.write", { newAction: true, mode: "work", targetType: "channelConnection", targetId: id });
    const row = await this.repository.prisma.channelConnection.findFirst({
      where: { id, workspaceId: user.workspaceId, mode: "work" }
    });
    if (!row) throw new NotFoundException("公务渠道不存在");
    const result = await this.provider.send({
      id: `channel-test-${randomUUID()}`, workspaceId: user.workspaceId, userId: user.id, mode: "work",
      draftRevisionId: null, incidentId: null, careContactId: null,
      recipient: "connection_verification", content: "暖伴公务助手：官方渠道连接验证。",
      contentHash: createHash("sha256").update("channel-verification").digest("hex"),
      idempotencyKey: `channel-test-${randomUUID()}`, policyVersion: null,
      connection: {
        id: row.id, provider: row.provider, officialAppId: row.officialAppId,
        config: parseJson<Record<string, unknown>>(row.configJson, {}), credentialRef: row.credentialRef,
        permissions: parseJson<unknown[]>(row.permissionsJson, []).filter((item): item is string => typeof item === "string"),
        automationPolicy: parseJson<Record<string, unknown>>(row.automationPolicyJson, {})
      }
    });
    const connected = result.status === "accepted";
    const updated = await this.repository.prisma.channelConnection.update({
      where: { id: row.id },
      data: {
        status: connected ? "connected" : "blocked",
        lastError: connected ? null : "errorClass" in result ? result.errorClass : "official_verification_unknown",
        lastCheckedAt: new Date()
      }
    });
    return toChannel(updated);
  }
}
