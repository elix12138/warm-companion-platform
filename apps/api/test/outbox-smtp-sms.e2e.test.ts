import { describe, expect, it } from "vitest";
import { OfficialOutboxProvider } from "../src/modules/official-outbox.provider.js";
import type { OutboxDelivery } from "../src/modules/outbox.service.js";

function delivery(overrides: Partial<OutboxDelivery["connection"]> & { provider: string }): OutboxDelivery {
  return {
    id: "outbox-test",
    workspaceId: "ws",
    userId: "user",
    mode: "general",
    draftRevisionId: null,
    incidentId: null,
    careContactId: null,
    recipient: "test@example.com",
    content: "你好",
    contentHash: "hash",
    idempotencyKey: "idem",
    policyVersion: null,
    connection: {
      id: "conn",
      provider: overrides.provider,
      officialAppId: null,
      config: overrides.config ?? {},
      credentialRef: overrides.credentialRef ?? null,
      permissions: [],
      automationPolicy: { enabled: false }
    }
  };
}

describe("P4.3 SMTP / SMS 阻塞态", () => {
  it("SMTP 无 host → permanent smtp_config_incomplete", async () => {
    const provider = new OfficialOutboxProvider();
    const result = await provider.send(delivery({ provider: "smtp", config: {}, credentialRef: null }));
    expect(result.status).toBe("permanent");
    if (result.status === "permanent") expect(result.errorClass).toBe("smtp_config_incomplete");
  });

  it("SMTP 有 host 但无密码 → permanent smtp_config_incomplete", async () => {
    const provider = new OfficialOutboxProvider();
    const result = await provider.send(delivery({
      provider: "smtp",
      config: { host: "smtp.example.com", port: 587, username: "user" },
      credentialRef: null
    }));
    expect(result.status).toBe("permanent");
    if (result.status === "permanent") expect(result.errorClass).toBe("smtp_config_incomplete");
  });

  it("SMS 无 accessKeyId → permanent sms_config_incomplete", async () => {
    const provider = new OfficialOutboxProvider();
    const result = await provider.send(delivery({ provider: "sms_aliyun", config: {}, credentialRef: null }));
    expect(result.status).toBe("permanent");
    if (result.status === "permanent") expect(result.errorClass).toBe("sms_config_incomplete");
  });

  it("SMS 有 accessKeyId 但无密钥 → permanent sms_config_incomplete", async () => {
    const provider = new OfficialOutboxProvider();
    const result = await provider.send(delivery({
      provider: "sms_aliyun",
      config: { accessKeyId: "LTAIxxx", signName: "签名", templateCode: "SMS_123" },
      credentialRef: null
    }));
    expect(result.status).toBe("permanent");
    if (result.status === "permanent") expect(result.errorClass).toBe("sms_config_incomplete");
  });

  it("未知 provider → permanent official_connector_not_configured", async () => {
    const provider = new OfficialOutboxProvider();
    const result = await provider.send(delivery({ provider: "telegram_bot", config: {} }));
    expect(result.status).toBe("permanent");
    if (result.status === "permanent") expect(result.errorClass).toBe("official_connector_not_configured");
  });

  it("连接缺失 → permanent official_connector_not_configured", async () => {
    const provider = new OfficialOutboxProvider();
    const result = await provider.send({
      ...delivery({ provider: "smtp" }),
      connection: null
    });
    expect(result.status).toBe("permanent");
    if (result.status === "permanent") expect(result.errorClass).toBe("official_connector_not_configured");
  });
});
