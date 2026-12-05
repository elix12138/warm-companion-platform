import { describe, expect, it } from "vitest";
import { OfficialOutboxProvider } from "../src/modules/official-outbox.provider.js";
import type { OutboxDelivery } from "../src/modules/outbox.service.js";

const delivery: OutboxDelivery = {
  id: "message-1", workspaceId: "workspace-1", userId: "user-1", mode: "work",
  draftRevisionId: "revision-1", incidentId: null, careContactId: null,
  recipient: "group", content: "审阅后的正文", contentHash: "hash", idempotencyKey: "key-1", policyVersion: null,
  connection: {
    id: "connection-1", provider: "wecom_webhook", officialAppId: "official", config: {},
    credentialRef: "env:WECOM_PROVIDER_TEST", permissions: ["send"], automationPolicy: { enabled: false }
  }
};

describe("企业微信官方 Outbox Provider", () => {
  it("只有官方 errcode=0 才返回 accepted，并传递已审阅正文", async () => {
    process.env.WECOM_PROVIDER_TEST = "official-key";
    let requestBody = "";
    const provider = new OfficialOutboxProvider(async (url, init) => {
      expect(String(url)).toContain("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=official-key");
      requestBody = String(init?.body);
      return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
    });
    await expect(provider.send(delivery)).resolves.toMatchObject({ status: "accepted" });
    expect(JSON.parse(requestBody).text.content).toBe("审阅后的正文");
  });

  it("业务拒绝为 permanent，限流可重试，网络结果为 unknown 而非盲目重发", async () => {
    process.env.WECOM_PROVIDER_TEST = "official-key";
    const rejected = new OfficialOutboxProvider(async () => new Response(JSON.stringify({ errcode: 93000 }), { status: 200 }));
    await expect(rejected.send(delivery)).resolves.toMatchObject({ status: "permanent", errorClass: "wecom_error_93000" });
    const limited = new OfficialOutboxProvider(async () => new Response("limited", { status: 429 }));
    await expect(limited.send(delivery)).resolves.toMatchObject({ status: "retryable", errorClass: "wecom_http_429" });
    const unknown = new OfficialOutboxProvider(async () => { throw new Error("socket closed"); });
    await expect(unknown.send(delivery)).resolves.toMatchObject({ status: "unknown", errorClass: "wecom_outcome_unknown" });
  });

  it("无凭据或不支持的渠道诚实 blocked，不产生成功结果", async () => {
    delete process.env.WECOM_PROVIDER_TEST;
    const provider = new OfficialOutboxProvider();
    await expect(provider.send(delivery)).resolves.toMatchObject({ status: "permanent", errorClass: "official_credential_unavailable" });
    await expect(provider.send({ ...delivery, connection: null })).resolves.toMatchObject({ status: "permanent", errorClass: "official_connector_not_configured" });
    await expect(provider.send({ ...delivery, connection: { ...delivery.connection!, provider: "personal_wechat" } }))
      .resolves.toMatchObject({ status: "permanent", errorClass: "official_connector_not_configured" });
  });
});
