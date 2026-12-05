import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, CheckCircle2, ChevronRight, FileAudio, HeartHandshake, LoaderCircle,
  RefreshCw, ShieldCheck, UserPlus, Users, Volume2, XCircle
} from "lucide-react";
import type { AvatarProfile, CareContact, CareMembership, ConsentRecord, SpeechArtifact } from "@warm/contracts";
import { elderApi, outboxApi, type ElderIncident, type ElderProfile, type SpeechPreflight } from "../shared/api";

type CareView = "profile" | "contacts" | "incidents" | "speech";
const viewLabels: Record<CareView, string> = { profile: "档案与成员", contacts: "联系人授权", incidents: "Incident / Outbox", speech: "语音与 Avatar" };
const incidentStateText: Record<ElderIncident["state"], string> = {
  detected: "已收到候选", verifying: "正在核验", escalating: "正在升级", waiting_ack: "等待接手", acknowledged: "已接手", resolved: "已解决"
};
const speechStatusText: Record<SpeechArtifact["status"], string> = { queued: "排队中", processing: "处理中", succeeded: "已完成", failed: "失败", blocked: "blocked" };
const outboxStatusText: Record<ElderIncident["deliveries"][number]["status"], string> = {
  queued: "queued · 未发送", sending: "sending · 未确认", sent: "sent · 服务商已接受", retrying: "retrying · 未送达",
  dead: "dead · 投递失败", needs_reconciliation: "需要对账", cancelled: "已取消"
};
const roleText: Record<CareMembership["role"], string> = { family: "家人", caregiver: "照护者", operator: "操作员", admin: "管理员" };
const channelText: Record<CareContact["channel"], string> = { sms: "SMS", app_push: "App Push", qq: "QQ", wechat: "个人微信", email: "Email / SMTP" };
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : "操作失败，请重试";
const time = (value: string) => new Date(value).toLocaleString("zh-CN");
const cancellableStatuses: ElderIncident["deliveries"][number]["status"][] = ["queued", "retrying", "needs_reconciliation"];
const remainingCancelText = (until: string | null, status: ElderIncident["deliveries"][number]["status"], now: number): string | null => {
  if (!cancellableStatuses.includes(status)) return null;
  if (!until) return "可立即撤销（投递可能随时开始）";
  const ms = new Date(until).getTime() - now;
  if (ms <= 0) return "可立即撤销";
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `剩余可撤销约 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `剩余可撤销约 ${minutes} 分 ${seconds % 60} 秒`;
};

export function StudioCarePanel() {
  const [view, setView] = useState<CareView>("profile");
  const [profiles, setProfiles] = useState<ElderProfile[]>([]);
  const [profileId, setProfileId] = useState("");
  const [consents, setConsents] = useState<ConsentRecord[]>([]);
  const [incidents, setIncidents] = useState<ElderIncident[]>([]);
  const [incidentId, setIncidentId] = useState("");
  const [artifacts, setArtifacts] = useState<SpeechArtifact[]>([]);
  const [avatars, setAvatars] = useState<AvatarProfile[]>([]);
  const [preflight, setPreflight] = useState<SpeechPreflight | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [memberUserId, setMemberUserId] = useState("");
  const [memberRole, setMemberRole] = useState<CareMembership["role"]>("family");
  const [contactName, setContactName] = useState("");
  const [contactChannel, setContactChannel] = useState<CareContact["channel"]>("sms");
  const [contactDestination, setContactDestination] = useState("");
  const [contactPriority, setContactPriority] = useState(1);
  const [contactConfirmed, setContactConfirmed] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [timezone, setTimezone] = useState("Asia/Shanghai");
  const [verificationTimeoutMs, setVerificationTimeoutMs] = useState(30000);
  const [acknowledgementTimeoutMs, setAcknowledgementTimeoutMs] = useState(60000);
  const [maxVerificationAttempts, setMaxVerificationAttempts] = useState(2);
  const [audioRetentionHours, setAudioRetentionHours] = useState(24);
  const [now, setNow] = useState(() => Date.now());

  const profile = profiles.find((item) => item.id === profileId) ?? profiles[0];
  const incident = incidents.find((item) => item.id === incidentId) ?? incidents.find((item) => item.state !== "resolved") ?? incidents[0];

  const loadPreflight = useCallback(async () => {
    try { setPreflight(await elderApi.preflight()); }
    catch (reason) { setPreflight(null); setNotice({ kind: "error", text: `语音 preflight：${errorText(reason)}` }); }
  }, []);
  const loadCare = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [profileRow, consentRows, incidentRows, artifactRows, avatarRows] = await Promise.all([
        elderApi.profile(id), elderApi.consents(id), elderApi.incidents(id), elderApi.artifacts(id), elderApi.avatars(id)
      ]);
      setProfiles((rows) => rows.map((item) => item.id === id ? profileRow : item));
      setConsents(consentRows); setIncidents(incidentRows); setArtifacts(artifactRows); setAvatars(avatarRows);
      setIncidentId((current) => incidentRows.some((item) => item.id === current) ? current : incidentRows.find((item) => item.state !== "resolved")?.id ?? incidentRows[0]?.id ?? "");
      setNotice(null);
    } catch (reason) { if (!quiet) setNotice({ kind: "error", text: errorText(reason) }); }
    finally { if (!quiet) setLoading(false); }
  }, []);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await elderApi.profiles(); setProfiles(rows);
      const selected = rows.find((item) => item.id === profileId) ?? rows[0];
      setProfileId(selected?.id ?? "");
      if (selected) await loadCare(selected.id, true);
      setNotice(null);
    } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setLoading(false); }
  }, [loadCare, profileId]);

  useEffect(() => { void load(); void loadPreflight(); }, []);
  useEffect(() => {
    if (!profile) return;
    setDisplayName(profile.displayName); setTimezone(profile.timezone);
    setVerificationTimeoutMs(Number(profile.policy.verificationTimeoutMs ?? 30000));
    setAcknowledgementTimeoutMs(Number(profile.policy.acknowledgementTimeoutMs ?? 60000));
    setMaxVerificationAttempts(Number(profile.policy.maxVerificationAttempts ?? 2));
    setAudioRetentionHours(Number(profile.policy.audioRetentionHours ?? 24));
  }, [profile?.id, profile?.policyVersion]);
  useEffect(() => {
    if (!profileId || !incidents.some((item) => item.state !== "resolved") && !artifacts.some((item) => ["queued", "processing"].includes(item.status))) return;
    const timer = window.setInterval(() => { void loadCare(profileId, true); }, 2000);
    return () => window.clearInterval(timer);
  }, [profileId, incidents, artifacts, loadCare]);
  useEffect(() => {
    const deliveries = incident?.deliveries ?? [];
    const hasLive = deliveries.some((delivery) => delivery.cancellableUntil && cancellableStatuses.includes(delivery.status)
      && new Date(delivery.cancellableUntil).getTime() > Date.now());
    if (!hasLive) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [incident?.id, incident?.deliveries.length]);

  async function action(key: string, operation: () => Promise<unknown>, message: string) {
    if (!profile || busy) return;
    setBusy(key); setNotice(null);
    try { await operation(); await loadCare(profile.id, true); setNotice({ kind: "info", text: message }); }
    catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setBusy(""); }
  }

  const cancelDelivery = (id: string) => {
    if (!profile) return;
    void action(`cancel-delivery-${id}`, () => outboxApi.cancel(id), "已撤销该通知，不会投递");
  };

  const saveProfile = () => {
    if (!profile) return;
    void action("profile", () => elderApi.patchProfile(profile.id, {
      expectedPolicyVersion: profile.policyVersion, displayName: displayName.trim(), timezone,
      policy: { verificationTimeoutMs, acknowledgementTimeoutMs, maxVerificationAttempts, audioRetentionHours }
    }), "照护档案与新策略版本已保存；已有 Incident 保留其冻结策略");
  };
  const addMember = () => {
    void action("member", () => elderApi.addMembership(profile!.id, { userId: memberUserId.trim(), role: memberRole }), "照护成员已写入；权限以后端 RBAC 校验为准");
  };
  const addContact = () => {
    if (!profile || !contactConfirmed) return;
    void action("contact", async () => {
      const consent = await elderApi.grantConsent(profile.id, {
        subjectType: "contact", subjectId: contactDestination.trim(), purpose: "contact", mode: "elder",
        scope: { careProfileId: profile.id, channel: contactChannel },
        evidence: { statement: "已确认联系人同意接收暖伴 AI 安全核验通知", destination: contactDestination.trim() }
      });
      await elderApi.addContact(profile.id, {
        name: contactName.trim(), channel: contactChannel, destination: contactDestination.trim(),
        priority: contactPriority, consentRecordId: consent.id
      });
      setContactName(""); setContactDestination(""); setContactConfirmed(false);
    }, "联系人授权和档案已写入；这不代表通知渠道已验证或消息已发送");
  };

  return <section className="care-workspace">
    <header className="care-toolbar">
      <label><HeartHandshake size={18} /><span>照护档案</span><select value={profile?.id ?? ""} onChange={(event) => { setProfileId(event.target.value); void loadCare(event.target.value); }}>{profiles.map((item) => <option key={item.id} value={item.id}>{item.displayName} · {item.elderUserId}</option>)}</select></label>
      <button className="soft-button" disabled={loading} onClick={() => { void load(); void loadPreflight(); }}><RefreshCw size={14} />刷新真实数据</button>
    </header>
    <nav className="care-tabs" aria-label="照护 Studio 视图">{(Object.keys(viewLabels) as CareView[]).map((key) => <button key={key} className={view === key ? "active" : ""} onClick={() => setView(key)}>{viewLabels[key]}{key === "incidents" && incidents.some((item) => item.state !== "resolved") && <span>{incidents.filter((item) => item.state !== "resolved").length}</span>}</button>)}</nav>
    {notice && <div className={`care-notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.kind === "error" ? <XCircle size={16} /> : <CheckCircle2 size={16} />}{notice.text}</div>}
    {loading ? <div className="care-empty"><LoaderCircle size={27} /><h2>正在读取照护数据</h2></div> : !profile ? <div className="care-empty"><HeartHandshake size={30} /><h2>当前账号没有可访问的照护档案</h2><p>请在老人照护端创建档案，或由档案管理员添加成员。</p></div> : <>
      {view === "profile" && <div className="care-grid">
        <section className="care-card">
          <header><div><span className="eyebrow">CARE POLICY · v{profile.policyVersion}</span><h2>档案与冻结策略</h2></div><span className={`care-status status-${profile.status}`}>{profile.status}</span></header>
          <div className="care-facts"><span>老人账号<strong>{profile.elderUserId}</strong></span><span>模式<strong>{profile.mode}</strong></span><span>更新时间<strong>{time(profile.updatedAt)}</strong></span></div>
          <div className="care-form-grid"><label>显示名称<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label><label>时区<input value={timezone} onChange={(event) => setTimezone(event.target.value)} /></label><label>核验间隔（毫秒）<input type="number" min="1000" max="300000" value={verificationTimeoutMs} onChange={(event) => setVerificationTimeoutMs(Number(event.target.value))} /></label><label>接手超时（毫秒）<input type="number" min="5000" max="900000" value={acknowledgementTimeoutMs} onChange={(event) => setAcknowledgementTimeoutMs(Number(event.target.value))} /></label><label>最多核验次数<input type="number" min="1" max="3" value={maxVerificationAttempts} onChange={(event) => setMaxVerificationAttempts(Number(event.target.value))} /></label><label>音频保留小时数<input type="number" min="1" max="168" value={audioRetentionHours} onChange={(event) => setAudioRetentionHours(Number(event.target.value))} /></label></div>
          <button className="primary-button" disabled={!displayName.trim() || Boolean(busy)} onClick={saveProfile}>保存为新策略版本</button>
          <p className="care-note">策略更新使用 expectedPolicyVersion 乐观锁。已创建 Incident 的证据中保留当时策略，不被新配置 retroactively 改写。</p>
        </section>
        <section className="care-card">
          <header><div><span className="eyebrow">CARE MEMBERSHIP</span><h2>照护成员与对象权限</h2></div><Users size={20} /></header>
          <div className="care-member-list">{profile.memberships.length === 0 ? <p className="care-muted">除老人本人外，尚未添加照护成员。</p> : profile.memberships.map((member) => <article key={member.id}><span className="care-member-icon"><Users size={15} /></span><div><strong>{member.userId}</strong><small>{roleText[member.role]} · {member.revokedAt ? `已撤销 ${time(member.revokedAt)}` : `加入 ${time(member.createdAt)}`}</small></div>{!member.revokedAt && <button className="soft-button" disabled={Boolean(busy)} onClick={() => void action(`member-${member.id}`, () => elderApi.revokeMembership(profile.id, member.id), "成员权限已撤销")}>撤销</button>}</article>)}</div>
          <div className="care-inline-form"><label>Workspace 用户 ID<input value={memberUserId} onChange={(event) => setMemberUserId(event.target.value)} /></label><label>角色<select value={memberRole} onChange={(event) => setMemberRole(event.target.value as CareMembership["role"])}>{Object.entries(roleText).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><button className="primary-button" disabled={!memberUserId.trim() || Boolean(busy)} onClick={addMember}><UserPlus size={15} />添加或恢复成员</button></div>
        </section>
      </div>}

      {view === "contacts" && <div className="care-grid">
        <section className="care-card">
          <header><div><span className="eyebrow">EXPLICIT CONTACT CONSENT</span><h2>先取得授权，再添加联系人</h2></div><ShieldCheck size={20} /></header>
          <div className="care-form-grid"><label>联系人姓名<input value={contactName} onChange={(event) => setContactName(event.target.value)} /></label><label>通知渠道<select value={contactChannel} onChange={(event) => setContactChannel(event.target.value as CareContact["channel"])}>{Object.entries(channelText).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label><label>联系人地址<input value={contactDestination} onChange={(event) => setContactDestination(event.target.value)} placeholder="手机号、邮箱或官方通道标识" /></label><label>通知优先级<input type="number" min="1" max="100" value={contactPriority} onChange={(event) => setContactPriority(Number(event.target.value))} /></label></div>
          <label className="care-consent-check"><input type="checkbox" checked={contactConfirmed} onChange={(event) => setContactConfirmed(event.target.checked)} /><span>我确认已获得该联系人明确同意，授权绑定上述精确地址，仅用于安全核验通知。</span></label>
          <button className="primary-button" disabled={!contactName.trim() || !contactDestination.trim() || !contactConfirmed || Boolean(busy)} onClick={addContact}><ShieldCheck size={15} />写入授权并添加联系人</button>
          <div className="care-blocked"><AlertTriangle size={16} /><div><strong>老人官方通知通道：blocked</strong><p>本版本未提供 SMS、App Push、QQ、个人微信或 SMTP 的老人端官方连接器与凭据配置。联系人 authorized 只代表授权有效，不代表通道 ready 或消息 sent。</p></div></div>
        </section>
        <section className="care-card">
          <header><div><span className="eyebrow">AUTHORIZED DESTINATIONS</span><h2>联系人与授权状态</h2></div><span>{profile.contacts.length} 位</span></header>
          <div className="care-contact-list">{profile.contacts.length === 0 ? <p className="care-muted">尚无联系人。Incident 会保持未完成，不会伪造通知。</p> : profile.contacts.map((contact) => <article key={contact.id}><header><strong>{contact.name}</strong><span className={`care-status status-${contact.authorizationStatus}`}>{contact.authorizationStatus}</span></header><p>{channelText[contact.channel]} · {contact.destination}</p><small>优先级 {contact.priority} · 通道 {contact.channelStatus} · {contact.enabled ? "启用" : "停用"}</small><div><code>{contact.consentRecordId ?? "无授权记录"}</code>{contact.enabled && <button className="soft-button" disabled={Boolean(busy)} onClick={() => void action(`contact-${contact.id}`, () => elderApi.revokeContact(profile.id, contact.id), "联系人及授权已撤销；待投递消息已取消")}>撤销授权</button>}</div></article>)}</div>
          <details className="care-consent-log"><summary>查看全部授权证据（{consents.length}）</summary>{consents.map((consent) => <article key={consent.id}><header><strong>{consent.purpose} · {consent.subjectId}</strong><span>{consent.revokedAt ? "已撤销" : "有效"}</span></header><pre>{JSON.stringify({ scope: consent.scope, evidence: consent.evidence }, null, 2)}</pre></article>)}</details>
        </section>
      </div>}

      {view === "incidents" && <div className="care-incident-layout">
        <section className="care-card care-incident-list"><header><div><span className="eyebrow">INCIDENT REGISTRY</span><h2>确定性状态机</h2></div></header>{incidents.length === 0 ? <p className="care-muted">当前没有 Incident。</p> : incidents.map((item) => <button key={item.id} className={incident?.id === item.id ? "active" : ""} onClick={() => setIncidentId(item.id)}><span className={`care-status status-${item.state}`}>{incidentStateText[item.state]}</span><strong>{item.summary}</strong><small>v{item.stateVersion} · {time(item.detectedAt)}</small><ChevronRight size={13} /></button>)}</section>
        <section className="care-card care-incident-detail">{incident ? <>
          <header><div><span className="eyebrow">{incident.kind} · POLICY v{incident.policyVersion}</span><h2>{incident.summary}</h2></div><span className={`care-status status-${incident.state}`}>{incidentStateText[incident.state]}</span></header>
          <div className="care-facts"><span>Incident<strong>{incident.id}</strong></span><span>来源 Run<strong>{incident.sourceRunId ?? "明确按钮 / 无 Run"}</strong></span><span>下次动作<strong>{incident.nextActionAt ? time(incident.nextActionAt) : "无"}</strong></span></div>
          <h3>状态迁移证据</h3><div className="care-transition-list">{incident.transitions.map((transition) => <article key={transition.id}><span>v{transition.stateVersion}</span><div><strong>{transition.fromState ? `${incidentStateText[transition.fromState]} → ` : ""}{incidentStateText[transition.toState]}</strong><p>{transition.reason}</p><small>{transition.actor} · {time(transition.createdAt)}</small><details><summary>证据</summary><pre>{JSON.stringify(transition.evidence, null, 2)}</pre></details></div></article>)}</div>
          <h3>Outbox 与服务商 attempts</h3><div className="care-delivery-list">{incident.deliveries.length === 0 ? <p className="care-muted">尚无 Outbox。候选、核验或等待授权联系人均不是已通知。</p> : incident.deliveries.map((delivery) => { const remaining = remainingCancelText(delivery.cancellableUntil, delivery.status, now); const cancellable = cancellableStatuses.includes(delivery.status); return <article key={delivery.id}><header><span className={`care-status status-${delivery.status}`}>{outboxStatusText[delivery.status]}</span><strong>{delivery.recipient}</strong>{cancellable && <button className="soft-button" disabled={Boolean(busy)} onClick={() => cancelDelivery(delivery.id)}>撤销</button>}</header>{remaining && <p className="care-cancel-window">{remaining}</p>}<p>{delivery.content}</p><small>{delivery.lastError ?? "无最后错误"} · 重试 {delivery.retryCount} 次 · {delivery.sentAt ? `服务商接受 ${time(delivery.sentAt)}` : "无服务商接受时间"}</small><code>{delivery.idempotencyKey}</code>{delivery.attempts.length === 0 ? <p className="care-muted">尚无服务商 attempt；queued 不等于 sent。</p> : delivery.attempts.map((attempt) => <div className="care-attempt" key={attempt.id}><strong>Attempt #{attempt.attemptNo} · {attempt.status}</strong><span>{attempt.errorClass ?? "无错误类别"} · {attempt.providerMessageId ?? "无 providerMessageId"} · {attempt.latencyMs ?? "—"} ms</span><time>{time(attempt.requestedAt)}</time></div>)}</article>; })}</div>
        </> : <div className="care-empty"><ShieldCheck size={28} /><h2>选择一个 Incident</h2></div>}</section>
      </div>}

      {view === "speech" && <div className="care-speech-layout">
        <section className="care-card care-preflight-card"><header><div><span className="eyebrow">INDEPENDENT PYTHON WORKER</span><h2>真实资源 preflight</h2></div><button className="icon-button" aria-label="刷新语音 preflight" onClick={() => void loadPreflight()}><RefreshCw size={15} /></button></header>{preflight ? (["asr", "tts"] as const).map((kind) => <article className={`care-preflight state-${preflight[kind].status}`} key={kind}><span>{preflight[kind].status === "ready" ? <CheckCircle2 size={19} /> : <XCircle size={19} />}</span><div><strong>{kind === "asr" ? "FunASR" : "CosyVoice"} · {preflight[kind].status}</strong><p>{preflight[kind].errors?.join("；") || `worker 已就绪${preflight[kind].device ? ` · ${preflight[kind].device}` : ""}`}</p><details><summary>完整预检数据</summary><pre>{JSON.stringify(preflight[kind], null, 2)}</pre></details></div></article>) : <div className="care-empty"><LoaderCircle size={25} /><p>正在执行或等待 preflight；失败会显示 error，不会标记 ready。</p></div>}<p className="care-note">模型、Python 依赖、设备或凭据缺失时必须保持 blocked。受控 worker 测试不能作为真实 ASR/TTS 成功证据。</p></section>
        <section className="care-card"><header><div><span className="eyebrow">AVATAR CONSENT</span><h2>声音档案</h2></div><Volume2 size={20} /></header><div className="care-avatar-list">{avatars.length === 0 ? <p className="care-muted">尚无 Avatar。</p> : avatars.map((avatar) => <article key={avatar.id}><header><strong>{avatar.id}</strong><span className={`care-status status-${avatar.status}`}>{avatar.status}</span></header><p>{avatar.disclosureText}</p><small>本人 {avatar.ownerUserId} · 授权 {avatar.consentRecordId ?? "无"}</small><code>{avatar.voiceModel ?? "尚无真实合成模型结果"}</code>{avatar.status === "active" && <button className="soft-button" disabled={Boolean(busy)} onClick={() => void action(`avatar-${avatar.id}`, () => elderApi.revokeAvatar(avatar.id), "Avatar、授权和关联音频已撤销/删除")}>撤销档案与授权</button>}</article>)}</div></section>
        <section className="care-card care-artifacts"><header><div><span className="eyebrow">SPEECH ARTIFACTS</span><h2>语音产物与保留期</h2></div><FileAudio size={20} /></header>{artifacts.length === 0 ? <p className="care-muted">尚无语音产物。</p> : artifacts.map((artifact) => <article key={artifact.id}><header><span className={`care-status status-${artifact.status}`}>{artifact.kind.toUpperCase()} · {speechStatusText[artifact.status]}</span><code>{artifact.id}</code></header>{artifact.transcript && <p>{artifact.transcript}</p>}{artifact.error && <p className="care-error">{artifact.error}</p>}<div><span>模型：{artifact.model ?? "无真实结果"}</span><span>设备：{artifact.device ?? "—"}</span><span>耗时：{artifact.latencyMs ?? "—"} ms</span><span>音频：{artifact.sizeBytes ?? "—"} bytes</span><span>保留至：{artifact.retentionUntil ? time(artifact.retentionUntil) : "—"}</span>{artifact.deletedAt && <span>已删除：{time(artifact.deletedAt)}</span>}</div></article>)}</section>
      </div>}
    </>}
  </section>;
}
