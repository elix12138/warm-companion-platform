import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { Public } from "../auth/auth.guard.js";
import { WebhookService } from "./webhook.service.js";
import { InboundMessageService } from "./inbound-message.service.js";
import { PlatformRepository } from "@warm/database";

/** 从数据库 ChannelConnection 表查找指定 provider 的 credentialRef */
async function findCredentialRef(repository: PlatformRepository, provider: string): Promise<string | null> {
  const conn = await repository.prisma.channelConnection.findFirst({
    where: { provider, status: { not: "disabled" } },
    orderBy: { createdAt: "desc" },
    select: { credentialRef: true }
  });
  return conn?.credentialRef ?? null;
}

/**
 * QQ 官方机器人 webhook 接收端点
 * GET  = URL 验证（echostr 回显）
 * POST = 消息回调 → 签名校验 → 去重 → inbound pipeline
 */
@Public()
@Controller("webhook/qq")
export class QqWebhookController {
  constructor(
    @Inject(WebhookService) private readonly webhook: WebhookService,
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(InboundMessageService) private readonly inbound: InboundMessageService
  ) {}

  @Get()
  verifyUrl(@Query() query: Record<string, string>, @Res() res: Response) {
    const echostr = query.echostr;
    if (echostr) {
      res.type("text").send(echostr);
      return;
    }
    res.status(400).send("missing echostr");
  }

  @HttpCode(200)
  @Post()
  async receive(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: { event?: string; id?: string; msg?: { msg_id?: string; msg_seq?: number; content?: string }; openid?: string; author?: { user_openid?: string } }
  ) {
    const rawBody = JSON.stringify(body ?? {});
    const timestamp = (req.headers["x-qq-bot-timestamp"] as string) ?? "";
    const nonce = (req.headers["x-qq-bot-nonce"] as string) ?? "";
    const signature = (req.headers["x-qq-bot-signature"] as string) ?? "";

    const secretRef = (await findCredentialRef(this.repository, "qq_bot"))
      ?? process.env.QQ_BOT_SECRET_REF ?? null;
    const result = this.webhook.verifyQqSignature({ secretRef, timestamp, nonce, signature, body: rawBody });
    if (!result.ok) {
      await this.webhook.auditReceive("qq", body.id ?? "unknown", `rejected:${result.reason}`);
      res.status(401).json({ echo: "rejected", reason: result.reason });
      return;
    }

    const msgId = body.msg?.msg_id ? String(body.msg.msg_id) : body.id ?? crypto.randomUUID();
    const msgSeq = body.msg?.msg_seq ?? 0;
    const msgKey = `${msgId}:${msgSeq}`;
    if (this.webhook.isDuplicate("qq", msgKey)) {
      await this.webhook.auditReceive("qq", msgKey, "duplicate");
      res.json({ echo: "duplicate" });
      return;
    }

    // 提取消息内容 + 发送者 openid → inbound pipeline
    const content = body.msg?.content ?? "";
    const openid = body.author?.user_openid ?? body.openid ?? "";
    if (content && openid) {
      await this.inbound.handle({
        channel: "qq", externalOpenId: openid, content, msgKey
      });
    }

    await this.webhook.auditReceive("qq", msgKey, "accepted");
    res.json({ echo: "ok" });
  }
}

/**
 * 微信公众号 webhook 接收端点
 * GET  = URL 验证（echostr 回显）
 * POST = 消息回调 → 签名校验 → 去重 → inbound pipeline
 */
@Public()
@Controller("webhook/wechat")
export class WechatWebhookController {
  constructor(
    @Inject(WebhookService) private readonly webhook: WebhookService,
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(InboundMessageService) private readonly inbound: InboundMessageService
  ) {}

  @Get()
  async verifyUrl(
    @Query("signature") signature: string,
    @Query("timestamp") timestamp: string,
    @Query("nonce") nonce: string,
    @Query("echostr") echostr: string,
    @Res() res: Response
  ) {
    const tokenRef = (await findCredentialRef(this.repository, "wechat_mp"))
      ?? process.env.WECHAT_TOKEN_REF ?? null;
    const result = this.webhook.verifyWechatSignature({ tokenRef, timestamp, nonce, signature, echostr });
    if (!result.ok) {
      res.status(403).send("signature mismatch");
      return;
    }
    if (echostr) {
      res.type("text").send(echostr);
      return;
    }
    res.status(400).send("missing echostr");
  }

  @HttpCode(200)
  @Post()
  async receive(
    @Query("signature") signature: string,
    @Query("timestamp") timestamp: string,
    @Query("nonce") nonce: string,
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: string
  ) {
    const tokenRef = (await findCredentialRef(this.repository, "wechat_mp"))
      ?? process.env.WECHAT_TOKEN_REF ?? null;
    const result = this.webhook.verifyWechatSignature({ tokenRef, timestamp, nonce, signature });
    if (!result.ok) {
      await this.webhook.auditReceive("wechat", "unknown", `rejected:${result.reason}`);
      res.status(401).send("signature mismatch");
      return;
    }

    const raw = typeof body === "string" ? body : JSON.stringify(body ?? {});
    const msgIdMatch = raw.match(/<MsgId>(.*?)<\/MsgId>/);
    const openIdMatch = raw.match(/<FromUserName><!\[CDATA\[(.*?)\]\]><\/FromUserName>/);
    const contentMatch = raw.match(/<Content><!\[CDATA\[(.*?)\]\]><\/Content>/);
    const msgId = msgIdMatch?.[1] ?? crypto.randomUUID();
    const openId = openIdMatch?.[1] ?? "unknown";
    const content = contentMatch?.[1] ?? "";

    if (this.webhook.isDuplicate("wechat", msgId)) {
      await this.webhook.auditReceive("wechat", msgId, "duplicate");
      res.send("success");
      return;
    }

    this.webhook.recordWechatCustomerServiceWindow(openId);

    // inbound pipeline：提取文本内容 → 绑定 → 创建 run
    if (content && openId !== "unknown") {
      await this.inbound.handle({
        channel: "wechat", externalOpenId: openId, content, msgKey: msgId
      });
    }

    await this.webhook.auditReceive("wechat", msgId, "accepted");
    res.send("success");
  }
}
