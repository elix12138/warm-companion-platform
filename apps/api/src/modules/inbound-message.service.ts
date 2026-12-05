import { Inject, Injectable } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { PlatformRepository } from "@warm/database";
import { RunsService } from "./runs.service.js";
import { AuditService } from "../auth/audit.service.js";

export interface InboundMessage {
  channel: "qq" | "wechat";
  externalOpenId: string;
  content: string;
  msgKey: string;
  workspaceId?: string | null;
}

/**
 * Inbound 消息处理管线：
 * 1. 通过 ChannelBinding 把外部 openid 映射到内部用户
 * 2. 找到用户的最近 session（或新建）
 * 3. 创建 message run（异步执行）
 * 4. 结果通过 Outbox 发回渠道
 *
 * 无绑定 → 诚实返回 needs_binding，不替用户猜身份
 */
@Injectable()
export class InboundMessageService {
  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(RunsService) private readonly runs: RunsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async handle(input: InboundMessage): Promise<{
    status: "accepted" | "needs_binding" | "no_connection";
    runId?: string;
    reason?: string;
  }> {
    const provider = input.channel === "qq" ? "qq_bot" : "wechat_mp";

    // 1. 查找渠道连接
    const connection = await this.repository.prisma.channelConnection.findFirst({
      where: { provider, status: { not: "disabled" } },
      orderBy: { createdAt: "desc" }
    });
    if (!connection) {
      await this.audit.record({
        action: `webhook.${input.channel}.no_connection`,
        details: { msgKey: input.msgKey, openId: input.externalOpenId }
      });
      return { status: "no_connection", reason: "未找到渠道连接" };
    }

    // 2. 查找绑定
    const binding = await this.repository.prisma.channelBinding.findUnique({
      where: {
        channelConnectionId_externalOpenId: {
          channelConnectionId: connection.id,
          externalOpenId: input.externalOpenId
        }
      },
      include: { user: true }
    });
    if (!binding) {
      await this.audit.record({
        action: `webhook.${input.channel}.needs_binding`,
        workspaceId: connection.workspaceId,
        targetType: "channel_binding",
        targetId: input.externalOpenId,
        details: { msgKey: input.msgKey, openId: input.externalOpenId }
      });
      return { status: "needs_binding", reason: `外部 openid ${input.externalOpenId} 未绑定到内部用户` };
    }

    // 3. 找到用户的 agent（取第一个可用 agent）
    const agents = await this.repository.listAgents();
    if (agents.length === 0) {
      await this.audit.record({
        action: `webhook.${input.channel}.no_agent`,
        workspaceId: connection.workspaceId,
        targetType: "user",
        targetId: binding.userId,
        details: { msgKey: input.msgKey }
      });
      return { status: "needs_binding", reason: "绑定用户无可用 Agent" };
    }
    const agent = agents[0]!;
    const agentVersionId = agent.publishedVersion?.id ?? undefined;

    // 4. 复用或新建 session
    let sessionId = binding.activeSessionId ?? undefined;
    if (!sessionId) {
      const session = await this.repository.createSession(binding.userId, agent.id, `${input.channel} inbound`);
      if (!session) return { status: "needs_binding", reason: "创建会话失败" };
      sessionId = session.id;
      await this.repository.prisma.channelBinding.update({
        where: { id: binding.id },
        data: { activeSessionId: sessionId }
      });
    }

    // 5. 创建 message run
    const key = randomUUID();
    const requestHash = createHash("sha256")
      .update(JSON.stringify({ sessionId, content: input.content, msgKey: input.msgKey }))
      .digest("hex");
    const preference = agentVersionId
      ? await this.repository.getPreference(binding.userId, agent.id, agentVersionId)
      : null;
    const result = await this.repository.createMessageRun({
      userId: binding.userId,
      sessionId,
      key,
      requestHash,
      content: input.content,
      effectiveProfile: preference?.effectiveProfile ?? { gentle: 0.5, humor: 0.5, proactive: 0.5, detail: 0.5 },
      responseKey: undefined
    });
    if (!result) {
      return { status: "needs_binding", reason: "创建 Run 失败" };
    }
    if (!result.reused) this.runs.start(result.runId);

    await this.audit.record({
      action: `webhook.${input.channel}.accepted`,
      workspaceId: connection.workspaceId,
      targetType: "run",
      targetId: result.runId,
      details: { msgKey: input.msgKey, openId: input.externalOpenId, runId: result.runId }
    });

    return { status: "accepted", runId: result.runId };
  }

  /** 手动绑定外部 openid 到内部用户 */
  async bind(input: {
    channel: "qq" | "wechat";
    externalOpenId: string;
    userId: string;
    workspaceId: string;
  }): Promise<{ id: string }> {
    const provider = input.channel === "qq" ? "qq_bot" : "wechat_mp";
    const connection = await this.repository.prisma.channelConnection.findFirst({
      where: { provider, workspaceId: input.workspaceId, status: { not: "disabled" } }
    });
    if (!connection) throw new Error("渠道连接不存在");

    const binding = await this.repository.prisma.channelBinding.upsert({
      where: {
        channelConnectionId_externalOpenId: {
          channelConnectionId: connection.id,
          externalOpenId: input.externalOpenId
        }
      },
      create: {
        channelConnectionId: connection.id,
        externalOpenId: input.externalOpenId,
        userId: input.userId
      },
      update: { userId: input.userId }
    });
    return { id: binding.id };
  }
}
