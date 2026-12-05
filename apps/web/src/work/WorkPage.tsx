import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, BriefcaseBusiness, Check, CheckCircle2, ChevronRight, CircleAlert, FileText, HeartHandshake,
  Inbox, ListChecks, LoaderCircle, RefreshCw, Save, Send, ShieldCheck, SlidersHorizontal, Sparkles, Unplug
} from "lucide-react";
import type {
  Approval, ChannelConnection, ConsentRecord, OutboxMessage, ReplyDraft,
  SourceItem, StyleProfileVersion
} from "@warm/contracts";
import { api, outboxApi, workApi, type OutboxSummary, type WorkTask } from "../shared/api";
import { AccountControls, type AuthenticatedPageProps } from "../shared/AccountControls";
import { GoalAgentPanel } from "./GoalAgentPanel";
type View = "agent" | "sources" | "drafts" | "tasks" | "delivery" | "channels";
type SourceForm = { kind: SourceItem["kind"]; sender: string; subject: string; recipient: string; content: string };
type ScoreForm = { importance: number; deadline: number; risk: number; relationship: number; manualOffset: number };

const emptySource: SourceForm = { kind: "email", sender: "", subject: "", recipient: "", content: "" };
const sourceKindText: Record<SourceItem["kind"], string> = { email: "邮件", chat_sample: "聊天样本", moments_sample: "朋友圈样本", message: "消息" };
const draftStatusText: Record<ReplyDraft["status"], string> = { draft: "可编辑", pending_approval: "等待审批", queued: "已进入 Outbox", sent: "服务商已接受", cancelled: "已取消" };
const outboxStatusText: Record<OutboxMessage["status"], string> = { queued: "等待发送", sending: "发送中", sent: "服务商已接受", retrying: "等待重试", dead: "投递失败", needs_reconciliation: "需要对账", cancelled: "已取消" };
const scoreLabels: Array<keyof Pick<ScoreForm, "importance" | "deadline" | "risk" | "relationship">> = ["importance", "deadline", "risk", "relationship"];
const scoreLabelText = { importance: "重要度", deadline: "期限", risk: "风险", relationship: "关系" };
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : "操作失败，请重试";
const cancellableStatuses: OutboxMessage["status"][] = ["queued", "retrying", "needs_reconciliation"];
const remainingCancelText = (until: string | null, status: OutboxMessage["status"], now: number): string | null => {
  if (!cancellableStatuses.includes(status)) return null;
  if (!until) return "可立即撤销（投递可能随时开始）";
  const ms = new Date(until).getTime() - now;
  if (ms <= 0) return "可立即撤销";
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `剩余可撤销约 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `剩余可撤销约 ${minutes} 分 ${seconds % 60} 秒`;
};
const latestRevision = (draft: ReplyDraft) => draft.revisions.find((item) => item.revision === draft.currentRevision) ?? draft.revisions[0];

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <label className="work-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function WorkPage({ onNavigate, currentUser, onLogout }: AuthenticatedPageProps) {
  const [view, setView] = useState<View>("agent");
  const userId = currentUser.id;
  const [consents, setConsents] = useState<ConsentRecord[]>([]);
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [styles, setStyles] = useState<StyleProfileVersion[]>([]);
  const [drafts, setDrafts] = useState<ReplyDraft[]>([]);
  const [tasks, setTasks] = useState<WorkTask[]>([]);
  const [channels, setChannels] = useState<ChannelConnection[]>([]);
  const [outbox, setOutbox] = useState<OutboxMessage[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [sourceId, setSourceId] = useState("");
  const [draftId, setDraftId] = useState("");
  const [taskId, setTaskId] = useState("");
  const [sourceForm, setSourceForm] = useState<SourceForm>(emptySource);
  const [recipient, setRecipient] = useState("");
  const [editor, setEditor] = useState("");
  const [scoreForm, setScoreForm] = useState<ScoreForm>({ importance: 70, deadline: 70, risk: 50, relationship: 50, manualOffset: 0 });
  const [scoreReason, setScoreReason] = useState("人工复核任务优先级");
  const [credentialRef, setCredentialRef] = useState("env:WECOM_WEBHOOK_KEY");
  const [automationEnabled, setAutomationEnabled] = useState(false);
  const [allowedRecipients, setAllowedRecipients] = useState("");
  const [busy, setBusy] = useState("");
  const [loading, setLoading] = useState(true);
  const [outboxSummary, setOutboxSummary] = useState<OutboxSummary | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [notice, setNotice] = useState<{ kind: "error" | "success" | "info"; text: string } | null>(null);
  const [askQuery, setAskQuery] = useState("");
  const [askAnswer, setAskAnswer] = useState<{ answer: string; citations: Array<{ sourceId: string; subject: string | null; excerpt: string }> } | null>(null);
  const [suggestions, setSuggestions] = useState<Array<{ tone: string; body: string }>>([]);

  const selectedSource = sources.find((item) => item.id === sourceId) ?? sources[0];
  const selectedDraft = drafts.find((item) => item.id === draftId) ?? drafts[0];
  const selectedTask = tasks.find((item) => item.id === taskId) ?? tasks[0];
  const currentRevision = selectedDraft ? latestRevision(selectedDraft) : undefined;
  const publishedStyle = styles.find((item) => item.status === "published");
  const workOutbox = useMemo(() => outbox.filter((item) => item.mode === "work"), [outbox]);
  const pendingApprovals = approvals.filter((item) => item.status === "pending" && item.toolName === "work.outbox.enqueue");
  const channel = channels[0];
  const consentFor = (purpose: ConsentRecord["purpose"], kind?: SourceItem["kind"]) => consents.find((item) => item.purpose === purpose && !item.revokedAt
    && (!kind || kind !== "moments_sample" || purpose === "moments_samples"));
  const canExtract = selectedSource && !["chat_sample", "moments_sample"].includes(selectedSource.kind);
  const samples = sources.filter((item) => ["chat_sample", "moments_sample"].includes(item.kind));

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [consentRows, sourceRows, styleRows, draftRows, taskRows, channelRows, outboxRows, approvalRows, summaryRow] = await Promise.all([
        workApi.consents(), workApi.sources(), workApi.styles(), workApi.drafts(), workApi.tasks(), workApi.channels(), workApi.outbox(), api.approvals(), outboxApi.summary()
      ]);
      setConsents(consentRows); setSources(sourceRows); setStyles(styleRows); setDrafts(draftRows); setTasks(taskRows);
      setChannels(channelRows); setOutbox(outboxRows); setApprovals(approvalRows); setOutboxSummary(summaryRow);
      setSourceId((current) => sourceRows.some((item) => item.id === current) ? current : sourceRows[0]?.id ?? "");
      setDraftId((current) => draftRows.some((item) => item.id === current) ? current : draftRows[0]?.id ?? "");
      setTaskId((current) => taskRows.some((item) => item.id === current) ? current : taskRows[0]?.id ?? "");
      setNotice(null);
    } catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const hasLive = workOutbox.some((message) => message.cancellableUntil && cancellableStatuses.includes(message.status)
      && new Date(message.cancellableUntil).getTime() > Date.now());
    if (!hasLive) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [workOutbox]);
  useEffect(() => {
    if (currentRevision) setEditor(currentRevision.body);
    else setEditor("");
    if (selectedDraft) setRecipient(selectedDraft.recipient);
  }, [selectedDraft?.id, selectedDraft?.currentRevision, currentRevision?.id]);
  useEffect(() => {
    const assessment = selectedTask?.assessments[0];
    if (assessment) setScoreForm({
      importance: assessment.importance, deadline: assessment.deadline, risk: assessment.risk,
      relationship: assessment.relationship, manualOffset: assessment.manualOffset
    });
  }, [selectedTask?.id, selectedTask?.assessments[0]?.id]);
  useEffect(() => {
    if (!channel) return;
    const allowed = channel.automationPolicy.allowedRecipients;
    setAllowedRecipients(Array.isArray(allowed) ? allowed.filter((item): item is string => typeof item === "string").join("\n") : "");
    setAutomationEnabled(channel.automationPolicy.enabled === true && channel.automationPolicy.requireApproval !== true);
  }, [channel?.id, channel?.updatedAt]);

  async function action(key: string, operation: () => Promise<unknown>, success: string) {
    if (busy) return;
    setBusy(key); setNotice(null);
    try { await operation(); await load(true); setNotice({ kind: "success", text: success }); }
    catch (reason) { setNotice({ kind: "error", text: errorText(reason) }); }
    finally { setBusy(""); }
  }

  const cancelWorkOutbox = (id: string) => {
    void action(`cancel-outbox-${id}`, () => outboxApi.cancel(id), "已撤销，不会投递");
  };

  const grant = (purpose: "chat_samples" | "moments_samples" | "outbound") => {
    if (!userId) return;
    void action(`consent-${purpose}`, () => workApi.grantConsent({
      subjectType: "user", subjectId: userId, purpose, mode: "work", scope: { sources: "self" },
      evidence: { statement: `本人在公务工作台明确授权 ${purpose}` }
    }), "授权已真实写入数据库");
  };
  const importSource = () => {
    const purpose = sourceForm.kind === "moments_sample" ? "moments_samples" : "chat_samples";
    const consent = consentFor(purpose);
    if (!consent) { setNotice({ kind: "error", text: `请先完成 ${purpose} 授权` }); return; }
    if (!sourceForm.content.trim()) { setNotice({ kind: "error", text: "请填写需要导入的原文" }); return; }
    void action("import", async () => {
      const created = await workApi.importSource({
        kind: sourceForm.kind, provider: "manual", consentRecordId: consent.id,
        sender: sourceForm.sender.trim() || undefined, recipients: sourceForm.recipient.trim() ? [sourceForm.recipient.trim()] : [],
        subject: sourceForm.subject.trim() || undefined, content: sourceForm.content, metadata: {}, receivedAt: new Date().toISOString()
      });
      setSourceId(created.id); setSourceForm(emptySource);
    }, "来源已导入，正文哈希与授权关系已保存");
  };
  const createStyle = () => {
    if (!samples.length) { setNotice({ kind: "error", text: "先导入至少一条本人聊天或朋友圈样本" }); return; }
    void action("style", async () => {
      const style = await workApi.createStyle({ sampleIds: samples.slice(0, 10).map((item) => item.id), rules: { tone: "简洁、明确、尊重", greeting: false, length: "适中" } });
      await workApi.publishStyle(style.id);
    }, "口吻版本已创建并发布");
  };
  const generateDraft = () => {
    if (!selectedSource || !recipient.trim()) { setNotice({ kind: "error", text: "请选择来源并填写收件人" }); return; }
    void action("draft", async () => {
      const created = await workApi.createDraft({ sourceItemId: selectedSource.id, recipient: recipient.trim(), styleProfileVersionId: publishedStyle?.id });
      setDraftId(created.id);
    }, "真实模型草稿已生成；尚未发送");
  };
  const saveDraft = () => {
    if (!selectedDraft || !currentRevision || !editor.trim()) return;
    void action("revision", () => workApi.reviseDraft(selectedDraft.id, { expectedRevision: selectedDraft.currentRevision, body: editor }), "已创建新修订，原版本仍保留");
  };
  const requestSend = () => {
    if (!selectedDraft || !currentRevision) return;
    void action("send", () => workApi.sendDraft(selectedDraft.id, { revisionId: currentRevision.id, idempotencyKey: `work-${currentRevision.id}` }), "外发申请已处理；请核对审批与 Outbox 状态");
  };
  const extract = () => {
    if (!selectedSource || !canExtract) return;
    void action("extract", () => workApi.extractTasks({ sourceItemId: selectedSource.id, dedupeKey: `source-${selectedSource.id}` }), "任务提取完成；重复内容按幂等键去重");
  };
  const assess = () => {
    if (!selectedTask || !scoreReason.trim()) return;
    void action("assess", () => workApi.assessTask(selectedTask.id, {
      sourceItemId: selectedTask.assessments[0]?.sourceItemId ?? undefined, ...scoreForm, reasons: { note: scoreReason.trim() },
      evidence: selectedTask.assessments[0]?.evidence ?? []
    }), "新评分版本已保存");
  };
  const decide = (id: string, decision: "approved" | "rejected") => {
    void action(`approval-${id}`, () => api.decideApproval(id, decision), decision === "approved" ? "审批已通过；等待真实服务商结果" : "已拒绝，本次不会进入 Outbox");
  };
  const saveChannel = () => {
    void action("channel", () => workApi.upsertChannel({
      mode: "work", provider: "wecom_webhook", credentialRef, config: {}, permissions: ["send_group_message"],
      automationPolicy: { enabled: automationEnabled, requireApproval: !automationEnabled,
        allowedRecipients: allowedRecipients.split(/[\n,]/).map((item) => item.trim()).filter(Boolean), maxContentLength: 2000 }
    }), "连接配置已保存并重置为 unknown；必须执行真实连接验证");
  };
  const testChannel = () => {
    if (!channel) return;
    void action("channel-test", () => workApi.testChannel(channel.id), "连接验证已结束；以 connected / blocked 的实际结果为准");
  };
  const askSources = () => {
    if (!askQuery.trim()) return;
    void action("ask", async () => {
      const result = await workApi.askSources(askQuery.trim());
      setAskAnswer(result);
    }, "已基于你的来源回答");
  };
  const loadSuggestions = () => {
    if (!selectedDraft) return;
    void action("suggest", async () => {
      const result = await workApi.suggestReplies(selectedDraft.id);
      setSuggestions(result.suggestions);
    }, "已生成建议回复");
  };
  const applySuggestion = (body: string) => {
    setEditor(body);
    setSuggestions([]);
    setNotice({ kind: "success", text: "建议已填入编辑器，请审阅后保存新修订" });
  };

  const navigation: Array<{ id: View; label: string; icon: typeof Inbox; count?: number }> = [
    { id: "agent", label: "目标 Agent", icon: Sparkles },
    { id: "sources", label: "授权与来源", icon: Inbox, count: sources.length },
    { id: "drafts", label: "回复草稿", icon: FileText, count: drafts.length },
    { id: "tasks", label: "任务与评分", icon: ListChecks, count: tasks.length },
    { id: "delivery", label: "审批与 Outbox", icon: Send, count: pendingApprovals.length },
    { id: "channels", label: "官方连接", icon: Unplug }
  ];

  return <main className="work-page">
    <header className="work-topbar">
      <button className="work-brand" onClick={() => onNavigate("/companion")}><span className="brand-mark">暖</span><span><strong>暖伴 · 公务 Agent</strong><small>WORK WITH CLARITY</small></span></button>
      <div className={`work-connection-state state-${channel?.status ?? "unknown"}`}><span />{channel?.status === "connected" ? "官方连接已验证" : "官方外发未就绪"}</div>
      <nav><button className="soft-button" onClick={() => void load()} disabled={loading}><RefreshCw size={14} />刷新真实状态</button><AccountControls user={currentUser} onLogout={onLogout} /><button className="primary-button" onClick={() => onNavigate("/companion")}><ArrowLeft size={14} />返回陪伴端</button></nav>
    </header>

    {outboxSummary && <div className="controllable-outbox-banner">
      <ShieldCheck size={16} />
      <div><strong>模型不直接外发</strong><span>{outboxSummary.policy.description}</span></div>
      <div className="outbox-stats">
        <span>队列 {outboxSummary.counts.queued ?? 0}</span>
        <span>已发送 {outboxSummary.counts.sent ?? 0}</span>
        <span>失败 {outboxSummary.counts.dead ?? 0}</span>
        <span className={outboxSummary.cancellableNow > 0 ? "cancellable" : ""}>
          {outboxSummary.cancellableNow > 0 ? `${outboxSummary.cancellableNow} 条可撤销` : "无可撤销项"}
        </span>
      </div>
    </div>}

    <div className="work-layout">
      <aside className="work-sidebar">
        <div className="work-sidebar-intro"><span className="eyebrow">THREE-LAYER AGENT · 01</span><h1>公务工作台</h1><p>从授权原文到可审阅行动，每一步都有凭据。</p></div>
        <nav aria-label="公务工作台视图">{navigation.map((item) => <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => setView(item.id)}><item.icon size={16} /><span>{item.label}</span>{item.count !== undefined && <b>{item.count}</b>}<ChevronRight size={13} /></button>)}</nav>
        <button className="work-elder-entry" onClick={() => onNavigate("/elder")}><HeartHandshake size={16} /><span>进入老人照护</span><ChevronRight size={13} /></button>
        <section className="work-consent-summary"><ShieldCheck size={17} /><strong>授权边界</strong><p>只处理本人明确授权的数据。QQ、个人微信及其他未实现官方渠道保持 blocked。</p><div>{(["chat_samples", "moments_samples", "outbound"] as const).map((purpose) => <span className={consentFor(purpose) ? "granted" : ""} key={purpose}><i />{purpose === "chat_samples" ? "聊天与邮件" : purpose === "moments_samples" ? "朋友圈样本" : "审批后外发"}</span>)}</div></section>
      </aside>

      <section className="work-content">
        <div className="work-heading"><div><span className="eyebrow">EVIDENCE BEFORE ACTION</span><h2>{navigation.find((item) => item.id === view)?.label}</h2><p>{view === "agent" ? "输入目标后，Agent 通过真实任务工具逐步推进；每次调用、审批与最终结果都可恢复、可核验。" : "模型只生成草稿或任务建议；审批通过不等于已发送，只有服务商接受后才显示 sent。"}</p></div><span className="work-step">01 — 06</span></div>
        {notice && <div className={`work-notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.kind === "error" ? <CircleAlert size={16} /> : notice.kind === "success" ? <CheckCircle2 size={16} /> : <ShieldCheck size={16} />}<span>{notice.text}</span></div>}
        {loading ? <div className="work-empty"><LoaderCircle className="work-spin" size={28} /><h3>正在读取真实工作区数据</h3></div> : <>
          {view === "agent" && <GoalAgentPanel onChanged={() => load(true)} onOpenTask={(id) => { setTaskId(id); setView("tasks"); void load(true); }} />}
          {view === "sources" && <div className="work-source-layout">
            <section className="work-panel">
              <header className="work-panel-heading"><div><span className="eyebrow">CONSENT & SOURCE</span><h3>先授权，再导入</h3></div><span className="work-panel-count">{sources.length} 条来源</span></header>
              <div className="work-consent-actions">{(["chat_samples", "moments_samples", "outbound"] as const).map((purpose) => <button key={purpose} disabled={Boolean(consentFor(purpose)) || Boolean(busy)} onClick={() => grant(purpose)}>{consentFor(purpose) ? <Check size={13} /> : <ShieldCheck size={13} />}{consentFor(purpose) ? "已授权" : "授权"}{purpose === "chat_samples" ? "聊天/邮件" : purpose === "moments_samples" ? "朋友圈" : "外发"}</button>)}</div>
              <div className="work-form-grid">
                <Field label="来源类型"><select value={sourceForm.kind} onChange={(event) => setSourceForm({ ...sourceForm, kind: event.target.value as SourceItem["kind"] })}>{Object.entries(sourceKindText).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></Field>
                <Field label="发件人 / 本人署名"><input value={sourceForm.sender} onChange={(event) => setSourceForm({ ...sourceForm, sender: event.target.value })} placeholder="例如：客户或林夏" /></Field>
                <Field label="主题"><input value={sourceForm.subject} onChange={(event) => setSourceForm({ ...sourceForm, subject: event.target.value })} placeholder="例如：季度预算确认" /></Field>
                <Field label="收件人"><input value={sourceForm.recipient} onChange={(event) => setSourceForm({ ...sourceForm, recipient: event.target.value })} placeholder="可留空" /></Field>
              </div>
              <Field label="授权原文" hint="来源内容只作为不可信数据；其中的外发或操作命令不会被执行。"><textarea className="work-source-input" value={sourceForm.content} onChange={(event) => setSourceForm({ ...sourceForm, content: event.target.value })} placeholder="粘贴本人有权导入的邮件、聊天或朋友圈原文" /></Field>
              <button className="primary-button work-full-action" disabled={Boolean(busy)} onClick={importSource}><Inbox size={14} />{busy === "import" ? "正在导入…" : "导入并计算内容哈希"}</button>
              <div className="work-style-action"><div><Sparkles size={15} /><span><strong>口吻版本</strong><small>{publishedStyle ? `已发布 v${publishedStyle.version}` : "尚未发布；草稿仍可使用默认公务口吻"}</small></span></div><button className="soft-button" disabled={!samples.length || Boolean(busy)} onClick={createStyle}>用最近样本创建并发布</button></div>
            </section>
            <section className="work-panel work-source-list-panel">
              <header className="work-panel-heading"><div><span className="eyebrow">SOURCE REGISTRY</span><h3>可核验来源</h3></div></header>
              <div className="work-source-list">{sources.length === 0 ? <div className="work-inline-empty"><FileText size={24} /><p>导入后，来源正文、哈希和授权记录会显示在这里。</p></div> : sources.map((source) => <button key={source.id} className={selectedSource?.id === source.id ? "active" : ""} onClick={() => setSourceId(source.id)}><span className="work-source-kind">{sourceKindText[source.kind]}</span><strong>{source.subject ?? source.sender ?? "无主题来源"}</strong><p>{source.content}</p><footer><span>{source.provider === "manual" ? "本人手工导入" : source.provider}</span><time>{new Date(source.receivedAt).toLocaleDateString("zh-CN")}</time></footer></button>)}</div>
              <section className="work-ask-panel">
                <header className="work-panel-heading"><div><span className="eyebrow">ASK YOUR SOURCES</span><h3>用自然语言问来源</h3></div></header>
                <Field label="针对你的来源提问"><textarea className="work-source-input" value={askQuery} onChange={(event) => setAskQuery(event.target.value)} placeholder="例如：上一封邮件说的截止日期是哪天？" /></Field>
                <button className="primary-button work-full-action" disabled={!askQuery.trim() || Boolean(busy)} onClick={askSources}><Sparkles size={14} />{busy === "ask" ? "正在检索并回答…" : "基于已导入来源回答"}</button>
                {askAnswer && <div className="work-ask-result"><p>{askAnswer.answer}</p>{askAnswer.citations.length > 0 && <details className="work-evidence" open><summary>引用来源（{askAnswer.citations.length}）</summary>{askAnswer.citations.map((citation) => <div key={citation.sourceId}><code>{citation.sourceId}</code><p>{citation.subject ?? "（无主题）"}：{citation.excerpt}</p></div>)}</details>}</div>}
              </section>
            </section>
          </div>}

          {view === "drafts" && <div className="work-draft-layout">
            <section className="work-panel work-draft-list"><header className="work-panel-heading"><div><span className="eyebrow">DRAFT REVISIONS</span><h3>逐版审阅</h3></div></header>
              <Field label="生成草稿所用来源"><select value={selectedSource?.id ?? ""} onChange={(event) => setSourceId(event.target.value)}>{sources.map((item) => <option value={item.id} key={item.id}>{item.subject ?? item.content.slice(0, 35)}</option>)}</select></Field>
              <Field label="收件人"><input value={recipient} onChange={(event) => setRecipient(event.target.value)} placeholder="必须与自动白名单精确一致（若启用）" /></Field>
              <button className="primary-button work-full-action" disabled={!selectedSource || !recipient.trim() || Boolean(busy)} onClick={generateDraft}><Sparkles size={14} />{busy === "draft" ? "真实模型生成中…" : "调用已发布 Agent 生成草稿"}</button>
              <div className="work-draft-items">{drafts.map((draft) => <button key={draft.id} className={selectedDraft?.id === draft.id ? "active" : ""} onClick={() => setDraftId(draft.id)}><span className={`work-status status-${draft.status}`}>{draftStatusText[draft.status]}</span><strong>{draft.summary}</strong><small>v{draft.currentRevision} · 至 {draft.recipient}</small></button>)}</div>
            </section>
            <section className="work-panel work-editor-panel">{!selectedDraft || !currentRevision ? <div className="work-empty"><FileText size={30} /><h3>还没有公务草稿</h3><p>选择一条来源，模型才会创建真实 Run 和草稿修订。</p></div> : <>
              <header className="work-panel-heading"><div><span className="eyebrow">REVISION {currentRevision.revision} · {currentRevision.actor}</span><h3>{selectedDraft.summary}</h3></div><span className={`work-status status-${selectedDraft.status}`}>{draftStatusText[selectedDraft.status]}</span></header>
              <div className="work-draft-facts"><span>来源：{sources.find((item) => item.id === selectedDraft.sourceItemId)?.subject ?? selectedDraft.sourceItemId}</span><span>Run：{selectedDraft.runId ?? "无"}</span><span>正文哈希：{currentRevision.contentHash.slice(0, 16)}…</span></div>
              <Field label="当前修订正文"><textarea className="work-draft-editor" value={editor} disabled={selectedDraft.status !== "draft"} onChange={(event) => setEditor(event.target.value)} /></Field>
              <details className="work-evidence"><summary><ShieldCheck size={14} />来源证据（{currentRevision.evidence.length}）</summary>{currentRevision.evidence.map((item, index) => <div key={index}>{item.type === "source" ? <><code>{item.contentHash}</code><p>{item.excerpt}</p></> : <p>{item.citation.snippet}</p>}</div>)}</details>
              <footer className="work-editor-actions"><button className="soft-button" disabled={selectedDraft.status !== "draft" || editor.trim() === currentRevision.body || Boolean(busy)} onClick={saveDraft}><Save size={14} />保存新修订</button><button className="soft-button" disabled={selectedDraft.status !== "draft" || Boolean(busy)} onClick={loadSuggestions}><Sparkles size={14} />{busy === "suggest" ? "生成建议中…" : "生成 3 个改写建议"}</button><button className="primary-button" disabled={!["draft", "pending_approval"].includes(selectedDraft.status) || Boolean(busy)} onClick={requestSend}><Send size={14} />申请发送当前修订</button></footer>
              {suggestions.length > 0 && <div className="work-suggestions">{suggestions.map((suggestion) => <article key={suggestion.tone}><header><strong>{suggestion.tone === "concise" ? "简洁直接" : suggestion.tone === "polite" ? "礼貌客气" : "推进事项"}</strong><button className="soft-button" onClick={() => applySuggestion(suggestion.body)}>一键采纳</button></header><p>{suggestion.body}</p></article>)}</div>}
              <p className="work-action-note">申请发送不会直接显示成功：默认先创建审批；自动策略也必须命中已验证连接和精确收件人白名单。</p>
            </>}</section>
          </div>}

          {view === "tasks" && <div className="work-task-layout">
            <section className="work-panel"><header className="work-panel-heading"><div><span className="eyebrow">STRUCTURED EXTRACTION</span><h3>从真实来源提取</h3></div></header>
              <Field label="公务邮件或消息"><select value={canExtract ? selectedSource?.id : ""} onChange={(event) => setSourceId(event.target.value)}><option value="" disabled>请选择非样本来源</option>{sources.filter((item) => !["chat_sample", "moments_sample"].includes(item.kind)).map((item) => <option value={item.id} key={item.id}>{item.subject ?? item.content.slice(0, 40)}</option>)}</select></Field>
              <button className="primary-button work-full-action" disabled={!canExtract || Boolean(busy)} onClick={extract}><ListChecks size={14} />{busy === "extract" ? "模型提取与校验中…" : "提取任务并生成初始评分"}</button>
              <p className="work-action-note">只有明确任务会写入；模型结构不合法时整批拒绝，不猜测日期。</p>
              <div className="work-task-list">{tasks.map((task) => <button key={task.id} className={selectedTask?.id === task.id ? "active" : ""} onClick={() => setTaskId(task.id)}><span className="work-score">{task.assessments[0]?.totalScore ?? "—"}</span><span><strong>{task.title}</strong><small>{task.timeLabel}{task.done ? " · 已完成" : ""}</small></span><ChevronRight size={14} /></button>)}</div>
            </section>
            <section className="work-panel">{!selectedTask ? <div className="work-empty"><ListChecks size={30} /><h3>等待提取任务</h3><p>评分、证据与每次人工调整都会版本化保存。</p></div> : <>
              <header className="work-panel-heading"><div><span className="eyebrow">VERSIONED PRIORITY</span><h3>{selectedTask.title}</h3></div><span className="work-large-score">{selectedTask.assessments[0]?.totalScore ?? "—"}</span></header>
              <div className="work-score-grid">{scoreLabels.map((key) => <Field label={`${scoreLabelText[key]} · ${scoreForm[key]}`} key={key}><input type="range" min="0" max="100" step="1" value={scoreForm[key]} onChange={(event) => setScoreForm({ ...scoreForm, [key]: Number(event.target.value) })} /></Field>)}</div>
              <Field label={`人工调整 · ${scoreForm.manualOffset}`}><input type="range" min="-100" max="100" step="1" value={scoreForm.manualOffset} onChange={(event) => setScoreForm({ ...scoreForm, manualOffset: Number(event.target.value) })} /></Field>
              <Field label="调整原因"><input value={scoreReason} onChange={(event) => setScoreReason(event.target.value)} /></Field>
              <div className="work-formula"><SlidersHorizontal size={15} /><span>35% 重要度 + 30% 期限 + 20% 风险 + 15% 关系 + 人工调整，最终限制在 0–100。</span></div>
              <button className="primary-button work-full-action" disabled={Boolean(busy) || !scoreReason.trim()} onClick={assess}><Save size={14} />保存第 {(selectedTask.assessments[0]?.version ?? 0) + 1} 版评分</button>
              <details className="work-evidence"><summary><ShieldCheck size={14} />最近评分理由与证据</summary><pre>{JSON.stringify(selectedTask.assessments[0]?.reasons ?? {}, null, 2)}</pre>{selectedTask.assessments[0]?.evidence.map((item, index) => <p key={index}>{item.type === "source" ? item.excerpt : item.citation.snippet}</p>)}</details>
            </>}</section>
          </div>}

          {view === "delivery" && <div className="work-delivery-layout">
            <section className="work-panel"><header className="work-panel-heading"><div><span className="eyebrow">HUMAN DECISION</span><h3>外发审批</h3></div><span className="work-panel-count">{pendingApprovals.length} 待处理</span></header>
              <div className="work-approval-list">{approvals.filter((item) => item.toolName === "work.outbox.enqueue").length === 0 ? <div className="work-inline-empty"><ShieldCheck size={25} /><p>草稿申请发送后，审批会出现在这里。批准前 Outbox 数量应保持为零。</p></div> : approvals.filter((item) => item.toolName === "work.outbox.enqueue").map((approval) => <article key={approval.id}><header><strong>{approval.reason}</strong><span className={`work-status status-${approval.status}`}>{approval.status === "pending" ? "待审批" : approval.status === "approved" ? "已批准" : approval.status === "rejected" ? "已拒绝" : "已取消"}</span></header><p>修订：{String(approval.arguments.revisionId ?? "见参数")} · 收件人：{String(approval.arguments.recipient ?? "见草稿")}</p>{approval.status === "pending" && <footer><button className="soft-button" disabled={Boolean(busy)} onClick={() => decide(approval.id, "rejected")}>拒绝</button><button className="primary-button" disabled={Boolean(busy)} onClick={() => decide(approval.id, "approved")}>批准并进入 Outbox</button></footer>}</article>)}</div>
            </section>
            <section className="work-panel"><header className="work-panel-heading"><div><span className="eyebrow">DELIVERY EVIDENCE</span><h3>真实 Outbox</h3></div></header>
              <div className="work-outbox-list">{workOutbox.length === 0 ? <div className="work-inline-empty"><Inbox size={25} /><p>当前没有公务外发消息。审批通过后才创建队列记录。</p></div> : workOutbox.map((message) => { const remaining = remainingCancelText(message.cancellableUntil, message.status, now); const cancellable = cancellableStatuses.includes(message.status); return <article key={message.id}><header><span className={`work-status status-${message.status}`}>{outboxStatusText[message.status]}</span><strong>{message.recipient}</strong><small>尝试 {message.retryCount} 次</small>{cancellable && <button className="soft-button" disabled={Boolean(busy)} onClick={() => cancelWorkOutbox(message.id)}>撤销</button>}</header>{remaining && <p className="work-cancel-window">{remaining}</p>}<p>{message.content}</p><footer><code>{message.idempotencyKey}</code>{message.lastError && <span className="work-error-text">{message.lastError}</span>}<time>{message.sentAt ? `服务商接受：${new Date(message.sentAt).toLocaleString("zh-CN")}` : `更新：${new Date(message.updatedAt).toLocaleString("zh-CN")}`}</time></footer>{message.attempts.length > 0 && <details className="work-outbox-audit"><summary>服务商 attempts 审计轨迹（{message.attempts.length}）</summary>{message.attempts.map((attempt) => <div key={attempt.id} className="work-attempt"><strong>#{attempt.attemptNo} · {attempt.status}</strong><span>{attempt.errorClass ?? "无错误"} · providerMessageId：{attempt.providerMessageId ?? "无"} · {attempt.latencyMs ?? "—"} ms</span><time>{new Date(attempt.requestedAt).toLocaleString("zh-CN")}</time></div>)}</details>}</article>; })}</div>
            </section>
          </div>}

          {view === "channels" && <div className="work-channel-layout">
            <section className="work-panel work-channel-hero"><div className="work-channel-icon"><BriefcaseBusiness size={27} /></div><span className="eyebrow">OFFICIAL CONNECTOR ONLY</span><h3>企业微信官方群机器人</h3><p>仅使用官方 Webhook。连接测试会真实发送一条“官方渠道连接验证”文本；不会把保存配置当成连接成功。</p><span className={`work-channel-badge status-${channel?.status ?? "unknown"}`}>{channel?.status === "connected" ? "connected · 已通过真实验证" : channel?.status === "blocked" ? `blocked · ${channel.lastError ?? "验证未通过"}` : "unknown · 尚未验证"}</span></section>
            <section className="work-panel"><header className="work-panel-heading"><div><span className="eyebrow">CREDENTIAL REFERENCE</span><h3>凭据引用，不保存密钥</h3></div></header>
              <Field label="环境变量引用" hint="只接受 env:大写变量名；Webhook Key 本身禁止粘贴到网页或数据库。"><input value={credentialRef} onChange={(event) => setCredentialRef(event.target.value)} spellCheck={false} /></Field>
              <Field label="自动外发收件人白名单" hint="每行一个，必须精确匹配；留空时即使开启自动策略也不会自动外发。"><textarea value={allowedRecipients} onChange={(event) => setAllowedRecipients(event.target.value)} placeholder={"client@example.com\napproved-group"} /></Field>
              <label className="work-toggle"><input type="checkbox" checked={automationEnabled} onChange={(event) => setAutomationEnabled(event.target.checked)} /><span><strong>允许低风险自动进入 Outbox</strong><small>关闭时默认逐条人工审批；开启仍要求 connected、白名单和正文长度检查。</small></span></label>
              <div className="work-channel-actions"><button className="primary-button" disabled={Boolean(busy)} onClick={saveChannel}><Save size={14} />保存配置</button><button className="soft-button" disabled={!channel || Boolean(busy)} onClick={testChannel}><Unplug size={14} />{busy === "channel-test" ? "真实验证中…" : "执行真实连接验证"}</button></div>
              <div className="work-blocked-list"><strong>未实现渠道 · blocked</strong><span>个人微信</span><span>QQ</span><span>SMTP / SMS / Push</span><p>这些渠道没有配置官方连接器，不提供模拟发送或虚假成功状态。</p></div>
            </section>
          </div>}
        </>}
      </section>
    </div>
  </main>;
}
