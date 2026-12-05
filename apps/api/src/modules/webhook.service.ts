import { Inject, Injectable } from "@nestjs/common";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { PlatformRepository } from "@warm/database";
import { AuditService } from "../auth/audit.service.js";

type WebhookConfig = {
  token: string | null;       // env:TOKEN_NAME — 验证 token（微信）/ secret（QQ）
  timestampTtlSec: number;     // 重放防护窗口，默认 300s
};

/**
 * QQ 官方机器人 webhook 签名校验（HMAC-SHA256）
 * 微信公众号 webhook 签名校验（SHA1 sort(token,timestamp,nonce)）
 * 通用：msg_id 去重 + timestamp 重放防护
 */
@Injectable()
export class WebhookService {
  /** msg_id → 处理时间戳（ms），内存去重，TTL 24h */
  private readonly dedup = new Map<string, number>();
  private readonly dedupTtlMs = 24 * 60 * 60 * 1000;

  constructor(
    @Inject(PlatformRepository) private readonly repository: PlatformRepository,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private credential(reference: string | null): string | null {
    if (!reference?.startsWith("env:")) return null;
    const name = reference.slice(4);
    if (!/^[A-Z][A-Z0-9_]{2,80}$/.test(name)) return null;
    return process.env[name]?.trim() || null;
  }

  /** 清理过期去重记录（每次调用顺手做） */
  private gc() {
    const now = Date.now();
    for (const [key, ts] of this.dedup) {
      if (now - ts > this.dedupTtlMs) this.dedup.delete(key);
    }
  }

  /**
   * 校验 QQ 官方机器人 webhook 签名
   * QQ Bot API：signature = HMAC_SHA256(secret, timestamp + "\n" + nonce + "\n" + body)
   */
  verifyQqSignature(input: {
    secretRef: string | null;
    timestamp: string; nonce: string; signature: string; body: string;
  }): { ok: boolean; reason: string } {
    this.gc();
    const secret = this.credential(input.secretRef);
    if (!secret) return { ok: false, reason: "qq_secret_missing" };
    // 重放防护：timestamp 必须是 Unix 秒
    const ts = Number(input.timestamp);
    if (!ts || Math.abs(Date.now() / 1000 - ts) > 300) {
      return { ok: false, reason: "replay_window_exceeded" };
    }
    const expected = createHmac("sha256", secret)
      .update(`${input.timestamp}\n${input.nonce}\n${input.body}`)
      .digest("hex");
    if (expected !== input.signature) return { ok: false, reason: "signature_mismatch" };
    return { ok: true, reason: "ok" };
  }

  /**
   * 校验微信公众号 webhook 签名
   * 微信：signature = SHA1(sort([token, timestamp, nonce]).join(""))
   */
  verifyWechatSignature(input: {
    tokenRef: string | null;
    timestamp: string; nonce: string; signature: string; echostr?: string;
  }): { ok: boolean; reason: string; echostr?: string } {
    this.gc();
    const token = this.credential(input.tokenRef);
    if (!token) return { ok: false, reason: "wechat_token_missing" };
    const ts = Number(input.timestamp);
    if (!ts || Math.abs(Date.now() / 1000 - ts) > 300) {
      return { ok: false, reason: "replay_window_exceeded" };
    }
    const arr = [token, input.timestamp, input.nonce].sort();
    const expected = createHash("sha1").update(arr.join("")).digest("hex");
    if (expected !== input.signature) return { ok: false, reason: "signature_mismatch" };
    return { ok: true, reason: "ok", echostr: input.echostr };
  }

  /**
   * msg_id + msg_seq 去重（QQ）/ MsgId 去重（微信）
   * 返回 true = 已处理过（拒绝重复），false = 首次处理
   */
  isDuplicate(channel: string, msgKey: string): boolean {
    this.gc();
    const key = `${channel}:${msgKey}`;
    if (this.dedup.has(key)) return true;
    this.dedup.set(key, Date.now());
    return false;
  }

  /**
   * 微信 48 小时客服消息记账
   * 用户在 48 小时内与公众号有过交互，客服消息才可发送
   */
  recordWechatCustomerServiceWindow(openId: string): void {
    const key = `wechat_window:${openId}`;
    this.dedup.set(key, Date.now());
  }

  /** 检查微信客服消息窗口是否有效（48h 内） */
  isWechatCustomerServiceWindowOpen(openId: string): boolean {
    const key = `wechat_window:${openId}`;
    const ts = this.dedup.get(key);
    if (!ts) return false;
    return Date.now() - ts < 48 * 60 * 60 * 1000;
  }

  /** 记录 webhook 接收事件（审计） */
  async auditReceive(channel: string, msgKey: string, result: string, workspaceId?: string | null): Promise<void> {
    await this.audit.record({
      action: `webhook.${channel}.receive`,
      workspaceId: workspaceId ?? undefined,
      targetType: "webhook",
      targetId: msgKey.slice(0, 160),
      details: { result, channel, msgKey: msgKey.slice(0, 80) }
    });
  }
}
