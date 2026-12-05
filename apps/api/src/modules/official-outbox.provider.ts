import type { OutboxProvider, OutboxProviderResult } from "./outbox.service.js";
import { sendSmtpMail } from "./smtp-client.js";
import { createHmac, randomUUID } from "node:crypto";

function credential(reference: string | null): string | null {
  if (!reference?.startsWith("env:")) return null;
  const name = reference.slice(4);
  if (!/^[A-Z][A-Z0-9_]{2,80}$/.test(name)) return null;
  return process.env[name]?.trim() || null;
}

/** 仅实现有明确官方接口的渠道；其他渠道绝不以 Mock 成功代替真实投递。 */
export class OfficialOutboxProvider implements OutboxProvider {
  constructor(private readonly fetchImpl: typeof fetch = globalThis.fetch) {}

  async send(delivery: Parameters<OutboxProvider["send"]>[0]): Promise<OutboxProviderResult> {
    if (!delivery.connection) return { status: "permanent", errorClass: "official_connector_not_configured" };

    switch (delivery.connection.provider) {
      case "wecom_webhook":
        return this.sendWeCom(delivery);
      case "smtp":
        return this.sendSmtp(delivery);
      case "sms_aliyun":
        return this.sendSmsAliyun(delivery);
      case "qq_bot":
        return this.sendQqBot(delivery);
      case "wechat_mp":
        return this.sendWechatMp(delivery);
      default:
        return { status: "permanent", errorClass: "official_connector_not_configured" };
    }
  }

  private async sendWeCom(delivery: Parameters<OutboxProvider["send"]>[0]): Promise<OutboxProviderResult> {
    const key = credential(delivery.connection!.credentialRef);
    if (!key) return { status: "permanent", errorClass: "official_credential_unavailable" };
    try {
      const response = await this.fetchImpl(
        `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${encodeURIComponent(key)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ msgtype: "text", text: { content: delivery.content } }),
          signal: AbortSignal.timeout(15_000)
        }
      );
      const body = await response.json().catch(() => null) as {
        errcode?: unknown; errmsg?: unknown; msgid?: unknown;
      } | null;
      if (!response.ok) {
        return response.status === 429 || response.status >= 500
          ? { status: "retryable", errorClass: `wecom_http_${response.status}` }
          : { status: "permanent", errorClass: `wecom_http_${response.status}` };
      }
      if (body?.errcode !== 0) {
        return {
          status: "permanent",
          errorClass: `wecom_error_${typeof body?.errcode === "number" ? body.errcode : "invalid_response"}`
        };
      }
      return {
        status: "accepted",
        ...(typeof body.msgid === "string" ? { providerMessageId: body.msgid } : {}),
        response: { errcode: 0, errmsg: typeof body.errmsg === "string" ? body.errmsg : "ok" }
      };
    } catch {
      return { status: "unknown", errorClass: "wecom_outcome_unknown" };
    }
  }

  private async sendSmtp(delivery: Parameters<OutboxProvider["send"]>[0]): Promise<OutboxProviderResult> {
    const config = delivery.connection!.config as Record<string, unknown>;
    const host = typeof config.host === "string" ? config.host : "";
    const port = typeof config.port === "number" ? config.port : 587;
    const secure = Boolean(config.secure);
    const username = typeof config.username === "string" ? config.username : "";
    const fromEmail = typeof config.fromEmail === "string" ? config.fromEmail : username;
    const password = credential(delivery.connection!.credentialRef);
    if (!host || !username || !password) {
      return { status: "permanent", errorClass: "smtp_config_incomplete" };
    }
    try {
      const result = await sendSmtpMail(
        { host, port, secure, username, password, fromEmail, fromName: typeof config.fromName === "string" ? config.fromName : undefined },
        delivery.recipient,
        (config.subjectPrefix ?? "通知") as string,
        delivery.content
      );
      if (result.accepted) {
        return {
          status: "accepted",
          ...(result.messageId ? { providerMessageId: result.messageId } : {}),
          response: { accepted: true }
        };
      }
      // SMTP 5xx 通常是永久错误；4xx 可重试
      const code = result.errorClass ?? "smtp_unknown";
      if (code.includes("_4") || code === "smtp_timeout") {
        return { status: "retryable", errorClass: code };
      }
      return { status: "permanent", errorClass: code };
    } catch (error) {
      return {
        status: "retryable",
        errorClass: "smtp_network_error",
        ...(error instanceof Error ? { response: { detail: error.message } } : {})
      };
    }
  }

  private async sendSmsAliyun(delivery: Parameters<OutboxProvider["send"]>[0]): Promise<OutboxProviderResult> {
    const config = delivery.connection!.config as Record<string, unknown>;
    const accessKeyId = typeof config.accessKeyId === "string" ? config.accessKeyId : "";
    const signName = typeof config.signName === "string" ? config.signName : "";
    const templateCode = typeof config.templateCode === "string" ? config.templateCode : "";
    const accessKeySecret = credential(delivery.connection!.credentialRef);
    if (!accessKeyId || !accessKeySecret || !signName || !templateCode) {
      return { status: "permanent", errorClass: "sms_config_incomplete" };
    }
    try {
      // 阿里云 Dysms API（简化版，用 RPC 风格）
      const params = new URLSearchParams({
        Action: "SendSms",
        Version: "2017-05-25",
        Format: "JSON",
        AccessKeyId: accessKeyId,
        SignatureMethod: "HMAC-SHA1",
        SignatureVersion: "1.0",
        SignatureNonce: randomUUID(),
        Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        PhoneNumbers: delivery.recipient,
        SignName: signName,
        TemplateCode: templateCode,
        TemplateParam: JSON.stringify({ content: delivery.content.slice(0, 300) })
      });
      // 签名（简化）
      const stringToSign = `GET&%2F&${encodeURIComponent(params.toString())}`;
      const signature = signHmacSha1(stringToSign, `${accessKeySecret}&`);
      params.set("Signature", signature);

      const response = await this.fetchImpl(
        `https://dysmsapi.aliyuncs.com/?${params.toString()}`,
        { method: "GET", signal: AbortSignal.timeout(10_000) }
      );
      const body = await response.json().catch(() => null) as {
        Code?: string; Message?: string; BizId?: string;
      } | null;
      if (!response.ok) {
        return response.status === 429 || response.status >= 500
          ? { status: "retryable", errorClass: `sms_http_${response.status}` }
          : { status: "permanent", errorClass: `sms_http_${response.status}` };
      }
      if (body?.Code !== "OK") {
        // 阿里云错误码：isv.BUSINESS_LIMIT_CONTROL 可重试
        if (body?.Code === "isv.BUSINESS_LIMIT_CONTROL") {
          return { status: "retryable", errorClass: `sms_${body.Code}` };
        }
        return { status: "permanent", errorClass: `sms_${body?.Code ?? "invalid_response"}` };
      }
      return {
        status: "accepted",
        ...(typeof body.BizId === "string" ? { providerMessageId: body.BizId } : {}),
        response: { code: "OK" }
      };
    } catch {
      return { status: "unknown", errorClass: "sms_outcome_unknown" };
    }
  }

  /** QQ 官方机器人发送：需要 accessToken + target（群/频道/用户） */
  private async sendQqBot(delivery: Parameters<OutboxProvider["send"]>[0]): Promise<OutboxProviderResult> {
    const config = delivery.connection!.config as Record<string, unknown>;
    const appId = typeof config.appId === "string" ? config.appId : "";
    const targetType = typeof config.targetType === "string" ? config.targetType : ""; // "guild" | "channel" | "direct"
    const accessToken = credential(delivery.connection!.credentialRef);
    if (!appId || !accessToken || !targetType) {
      return { status: "permanent", errorClass: "qq_config_incomplete" };
    }
    try {
      // QQ Bot API：/v2/{channel_id} 或 /v2/groups/{group_openid}
      const endpoint = targetType === "guild"
        ? `https://api.sgroup.qq.com/v2/channels/${encodeURIComponent(delivery.recipient)}/messages`
        : targetType === "direct"
          ? `https://api.sgroup.qq.com/v2/users/@me/messages`
          : `https://api.sgroup.qq.com/v2/groups/${encodeURIComponent(delivery.recipient)}/messages`;
      const response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Authorization": `QQBot ${accessToken}`,
          "X-Union-Appid": appId,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          content: delivery.content.slice(0, 1000),
          msg_type: 0, // 文本
          msg_id: delivery.idempotencyKey // 幂等
        }),
        signal: AbortSignal.timeout(15_000)
      });
      const body = await response.json().catch(() => null) as {
        code?: number; message?: string; id?: string;
      } | null;
      if (!response.ok) {
        return response.status === 429 || response.status >= 500
          ? { status: "retryable", errorClass: `qq_http_${response.status}` }
          : { status: "permanent", errorClass: `qq_http_${response.status}` };
      }
      if (body?.code && body.code !== 0) {
        // 22004 = 消息频控，可重试
        if (body.code === 22004) {
          return { status: "retryable", errorClass: `qq_code_${body.code}` };
        }
        return { status: "permanent", errorClass: `qq_code_${body.code}` };
      }
      return {
        status: "accepted",
        ...(typeof body?.id === "string" ? { providerMessageId: body.id } : {}),
        response: { code: 0 }
      };
    } catch {
      return { status: "unknown", errorClass: "qq_outcome_unknown" };
    }
  }

  /** 微信公众号客服消息：需 accessToken + openid + 48h 客服窗口 */
  private async sendWechatMp(delivery: Parameters<OutboxProvider["send"]>[0]): Promise<OutboxProviderResult> {
    const config = delivery.connection!.config as Record<string, unknown>;
    const appId = typeof config.appId === "string" ? config.appId : "";
    const appSecret = credential(delivery.connection!.credentialRef);
    if (!appId || !appSecret) {
      return { status: "permanent", errorClass: "wechat_config_incomplete" };
    }
    try {
      // 1. 获取 access_token
      const tokenResp = await this.fetchImpl(
        `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(appId)}&secret=${encodeURIComponent(appSecret)}`,
        { method: "GET", signal: AbortSignal.timeout(10_000) }
      );
      const tokenBody = await tokenResp.json().catch(() => null) as {
        access_token?: string; expires_in?: number; errmsg?: string;
      } | null;
      if (!tokenBody?.access_token) {
        return { status: "permanent", errorClass: "wechat_token_failed" };
      }
      // 2. 发送客服消息
      const sendResp = await this.fetchImpl(
        `https://api.weixin.qq.com/cgi-bin/message/custom/send?access_token=${encodeURIComponent(tokenBody.access_token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            touser: delivery.recipient, // openid
            msgtype: "text",
            text: { content: delivery.content.slice(0, 600) }
          }),
          signal: AbortSignal.timeout(15_000)
        }
      );
      const sendBody = await sendResp.json().catch(() => null) as {
        errcode?: number; errmsg?: string;
      } | null;
      if (!sendResp.ok) {
        return sendResp.status === 429 || sendResp.status >= 500
          ? { status: "retryable", errorClass: `wechat_http_${sendResp.status}` }
          : { status: "permanent", errorClass: `wechat_http_${sendResp.status}` };
      }
      if (sendBody?.errcode && sendBody.errcode !== 0) {
        // 45015 = 客服消息已达 48h 窗口外；45047 = 客服接口调用次数达上限
        if (sendBody.errcode === 45047) {
          return { status: "retryable", errorClass: `wechat_code_${sendBody.errcode}` };
        }
        return { status: "permanent", errorClass: `wechat_code_${sendBody.errcode}` };
      }
      return { status: "accepted", response: { errcode: 0 } };
    } catch {
      return { status: "unknown", errorClass: "wechat_outcome_unknown" };
    }
  }
}

function signHmacSha1(stringToSign: string, secret: string): string {
  return createHmac("sha1", secret).update(stringToSign).digest("base64");
}

