import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, History, Pencil, Plus, RotateCcw, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import type {
  Agent, MemoryItem, MemoryKind, Message, PersonalityProfile, Preference, ProfileOverride, RelationshipSuggestion,
  ProactiveSchedule
} from "@warm/contracts";
import { api, emotionalApi, proactiveApi, type CreatedRelationshipSuggestion, type RunDetail } from "../shared/api";

const fields: { key: keyof PersonalityProfile; label: string; hint: string }[] = [
  { key: "gentle", label: "温柔程度", hint: "委婉抚慰 ↔ 直接清晰" },
  { key: "humor", label: "轻松幽默", hint: "认真克制 ↔ 轻松一点" },
  { key: "proactive", label: "主动推进", hint: "安静倾听 ↔ 主动建议" },
  { key: "detail", label: "回应详略", hint: "简短陪伴 ↔ 完整展开" }
];

function PersonalityCard({ agent, preference, onSave }: {
  agent: Agent;
  preference: Preference;
  onSave: (agentId: string, override: ProfileOverride) => Promise<Preference>;
}) {
  const [override, setOverride] = useState<ProfileOverride>(preference.override);
  const [saving, setSaving] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const timer = window.setTimeout(() => {
      setSaving(true);
      void onSave(agent.id, override).finally(() => setSaving(false));
    }, 260);
    return () => window.clearTimeout(timer);
  }, [override, agent.id, onSave]);
  const reset = () => {
    setSaving(true);
    void onSave(agent.id, {}).then(() => setOverride({})).finally(() => setSaving(false));
  };
  return <section className="personality-card">
    <header>
      <span className={`role-avatar role-${agent.slug}`}>{agent.monogram}</span>
      <div><strong>{agent.name}的互动风格</strong><small>{saving ? "正在保存…" : "只影响你和这位角色"}</small></div>
      <button className="icon-button" type="button" onClick={reset} title={`恢复${agent.name}默认风格`}><RotateCcw size={15} /></button>
    </header>
    <div className="sliders">
      {fields.map((field) => {
        const value = preference.effectiveProfile[field.key];
        return <label className="slider-field" key={field.key}>
          <span><strong>{field.label}</strong><output>{value}</output></span>
          <input
            aria-label={`${agent.name}${field.label}`} type="range" min="0" max="100" value={value}
            onChange={(event) => setOverride((current) => ({ ...current, [field.key]: Number(event.target.value) }))}
            style={{ "--range-progress": `${value}%` } as React.CSSProperties}
          />
          <small>{field.hint}</small>
        </label>;
      })}
    </div>
  </section>;
}

const kindLabels: Record<MemoryKind, string> = { preference: "偏好", event: "重要事件", boundary: "个人边界", relationship: "关系信息" };
const statusLabels = { proposed: "待你确认", accepted: "已接受", rejected: "已拒绝", deleted: "已删除" };
const suggestionStatusLabels = { shown: "待处理", chosen: "已选择", edited: "已编辑", dismissed: "已忽略" };

function EvidencePicker({ messages, value, onChange }: {
  messages: Message[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  if (!messages.length) return <p className="field-note">先在当前情感会话发送一条消息，才能提供真实证据。</p>;
  return <fieldset className="evidence-picker">
    <legend>本人消息证据（至少一条）</legend>
    {messages.slice(-12).reverse().map((message) => <label key={message.id}>
      <input type="checkbox" checked={value.includes(message.id)} onChange={() => onChange(value.includes(message.id) ? value.filter((id) => id !== message.id) : [...value, message.id])} />
      <span>{message.content}</span>
    </label>)}
  </fieldset>;
}

function MemoryCard({ memory, messages, busy, perform }: {
  memory: MemoryItem;
  messages: Message[];
  busy: boolean;
  perform: (action: () => Promise<unknown>, success: string) => Promise<unknown>;
}) {
  const current = memory.versions.find((version) => version.version === memory.currentVersion) ?? memory.versions.at(-1);
  const [editing, setEditing] = useState(false);
  const [content, setContent] = useState(current?.content ?? "");
  const [kind, setKind] = useState<MemoryKind>(current?.kind ?? "preference");
  const [evidence, setEvidence] = useState<string[]>([]);
  useEffect(() => {
    setContent(current?.content ?? "");
    setKind(current?.kind ?? "preference");
    setEditing(false);
  }, [memory.id, memory.currentVersion, current?.content, current?.kind]);
  if (!current) return null;
  const beginEdit = () => {
    const available = new Set(messages.map((message) => message.id));
    const retained = current.evidence.map((item) => item.messageId).filter((id) => available.has(id));
    setEvidence(retained.length ? retained : messages.at(-1) ? [messages.at(-1)!.id] : []);
    setEditing(true);
  };
  const review = (action: "accept" | "reject" | "delete") => {
    if (action === "delete" && !window.confirm("删除后会清空所有版本正文与证据，源聊天和旧 Run 快照保留。确定继续吗？")) return;
    void perform(
      () => emotionalApi.reviewMemory(memory.id, { expectedVersion: memory.currentVersion, action }),
      action === "accept" ? "记忆已接受，只会用于之后的新 Run" : action === "reject" ? "已拒绝这个版本，它不会进入回应" : "记忆正文与证据已彻底删除"
    );
  };
  return <article id={`memory-${memory.id}`} className={`memory-card memory-${current.status}`}>
    <header><div><span className="memory-kind">{kindLabels[current.kind]}</span><span className={`memory-status status-${current.status}`}>{statusLabels[current.status]}</span></div><small>v{current.version}</small></header>
    <p className="memory-content">{current.content}</p>
    <div className="ai-footnote">
      <Sparkles size={12} /><span>{current.actor === "model" ? `AI 提案${current.status === "accepted" ? " · 已由你确认" : " · 未自动生效"}` : "由你编写或修订"}{current.emotion ? ` · 情绪：${current.emotion}` : ""}{current.confidence !== null ? ` · AI 置信度 ${Math.round(current.confidence * 100)}%` : ""}</span>
    </div>
    {current.evidence.length > 0 && <details className="memory-evidence"><summary>查看 {current.evidence.length} 条本人消息证据</summary>{current.evidence.map((item) => <blockquote key={item.id}>{item.excerpt ?? "证据原文已清除"}</blockquote>)}</details>}
    <div className="memory-actions">
      {current.status === "proposed" && <><button className="primary-button" disabled={busy} onClick={() => review("accept")}><Check size={13} />接受</button><button className="soft-button" disabled={busy} onClick={() => review("reject")}><X size={13} />拒绝</button></>}
      {current.status !== "deleted" && <button className="soft-button" disabled={busy || !messages.length} onClick={beginEdit}><Pencil size={12} />修订</button>}
      <button className="icon-button danger-action" disabled={busy} onClick={() => review("delete")} aria-label={`删除记忆 ${current.content}`}><Trash2 size={13} /></button>
    </div>
    {editing && <form className="memory-edit-form" onSubmit={(event) => {
      event.preventDefault();
      void perform(() => emotionalApi.reviseMemory(memory.id, {
        expectedVersion: memory.currentVersion, kind, content, evidenceMessageIds: evidence
      }), "修订已保存为新版本，等待你确认").then((ok) => { if (ok) setEditing(false); });
    }}>
      <label>记忆分类<select value={kind} onChange={(event) => setKind(event.target.value as MemoryKind)}>{Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>修订内容<textarea required maxLength={4000} rows={4} value={content} onChange={(event) => setContent(event.target.value)} /></label>
      <EvidencePicker messages={messages} value={evidence} onChange={setEvidence} />
      <footer><button type="button" className="soft-button" onClick={() => setEditing(false)}>取消</button><button className="primary-button" disabled={busy || !content.trim() || !evidence.length}>保存为 v{memory.currentVersion + 1}</button></footer>
    </form>}
    <details className="memory-history"><summary><History size={12} />版本历史（{memory.versions.length}）</summary><div>{[...memory.versions].reverse().map((version) => <section key={version.id}><header><strong>v{version.version} · {statusLabels[version.status]}</strong><time>{new Date(version.createdAt).toLocaleString("zh-CN")}</time></header><p>{version.content}</p><small>{version.actor === "model" ? "AI 提案" : "主人操作"} · {version.evidence.length} 条证据</small></section>)}</div></details>
  </article>;
}

function MemoryProposal({ messages, busy, perform }: {
  messages: Message[];
  busy: boolean;
  perform: (action: () => Promise<unknown>, success: string) => Promise<unknown>;
}) {
  const [kind, setKind] = useState<MemoryKind>("preference");
  const [content, setContent] = useState("");
  const [emotion, setEmotion] = useState("");
  const [evidence, setEvidence] = useState<string[]>([]);
  return <details className="memory-proposal">
    <summary><Plus size={13} />手动提出一条记忆</summary>
    <form onSubmit={(event) => {
      event.preventDefault();
      void perform(() => emotionalApi.proposeMemory({ kind, content, ...(emotion.trim() ? { emotion } : {}), evidenceMessageIds: evidence }), "提案已保存，接受后才会用于新 Run").then((ok) => {
        if (ok) { setContent(""); setEmotion(""); setEvidence([]); }
      });
    }}>
      <label>分类<select value={kind} onChange={(event) => setKind(event.target.value as MemoryKind)}>{Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>内容<textarea required rows={3} maxLength={4000} value={content} onChange={(event) => setContent(event.target.value)} placeholder="只记录有长期价值、且你愿意被记住的信息" /></label>
      <label>情绪标注（可选）<input maxLength={80} value={emotion} onChange={(event) => setEmotion(event.target.value)} /></label>
      <EvidencePicker messages={messages} value={evidence} onChange={setEvidence} />
      <button className="primary-button" disabled={busy || !content.trim() || !evidence.length}>提交待确认提案</button>
    </form>
  </details>;
}

function SuggestionCard({ suggestion, busy, perform, notify }: {
  suggestion: RelationshipSuggestion;
  busy: boolean;
  perform: (action: () => Promise<unknown>, success: string) => Promise<unknown>;
  notify: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState(suggestion.options[suggestion.chosenOptionIndex ?? 0] ?? "");
  const shown = suggestion.status === "shown";
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); notify("已复制，未发送给任何人"); }
    catch { notify("浏览器未允许复制，请手动选择文字"); }
  };
  return <article className="suggestion-card">
    <header><span className="eyebrow">关系语言建议</span><span className={`suggestion-state state-${suggestion.status}`}>{suggestionStatusLabels[suggestion.status]}</span></header>
    <p className="suggestion-context">{suggestion.context}</p>
    <div className="suggestion-options">{suggestion.options.map((option, index) => <section key={`${suggestion.id}-${index}`} className={suggestion.chosenOptionIndex === index ? "chosen" : ""}>
      <p>{option}</p><small>理由：{suggestion.reasons[index]}</small>
      {shown && <div><button className="soft-button" disabled={busy} onClick={() => void perform(() => emotionalApi.resolveSuggestion(suggestion.id, { action: "choose", optionIndex: index }), "已保存你的选择，没有外发")}><Check size={12} />选择</button><button className="icon-button" onClick={() => void copy(option)} aria-label={`复制建议 ${index + 1}`}><Copy size={12} /></button></div>}
    </section>)}</div>
    {shown ? <footer><button className="soft-button" disabled={busy} onClick={() => setEditing((value) => !value)}><Pencil size={12} />编辑</button><button className="soft-button" disabled={busy} onClick={() => void perform(() => emotionalApi.resolveSuggestion(suggestion.id, { action: "dismiss" }), "已忽略这条建议")}>忽略</button></footer> : <p className="resolved-suggestion">{suggestion.editedText ?? (suggestion.chosenOptionIndex !== null ? suggestion.options[suggestion.chosenOptionIndex] : "这条建议已忽略")}</p>}
    {shown && editing && <form className="suggestion-edit" onSubmit={(event) => {
      event.preventDefault();
      void perform(() => emotionalApi.resolveSuggestion(suggestion.id, { action: "edit", editedText }), "编辑已保存，没有外发").then((ok) => { if (ok) setEditing(false); });
    }}><textarea rows={3} maxLength={2000} required value={editedText} onChange={(event) => setEditedText(event.target.value)} /><div><button className="primary-button" disabled={busy || !editedText.trim()}>保存编辑</button><button type="button" className="icon-button" onClick={() => void copy(editedText)} aria-label="复制编辑后的建议"><Copy size={13} /></button></div></form>}
  </article>;
}

function RelationshipPanel({ memories, suggestions, busy, perform, notify, initialContext }: {
  memories: MemoryItem[];
  suggestions: RelationshipSuggestion[];
  busy: boolean;
  perform: (action: () => Promise<unknown>, success: string) => Promise<unknown>;
  notify: (text: string) => void;
  initialContext?: string;
}) {
  const accepted = memories.flatMap((memory) => memory.versions.filter((version) => version.version === memory.currentVersion && version.status === "accepted"));
  const [context, setContext] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [generationRun, setGenerationRun] = useState<RunDetail | null>(null);
  const acceptedKey = accepted.map((version) => version.id).join("|");
  useEffect(() => { setSelected((ids) => ids.filter((id) => acceptedKey.split("|").includes(id))); }, [acceptedKey]);
  useEffect(() => { if (initialContext) setContext(initialContext); }, [initialContext]);
  return <section className="relationship-section">
    <div className="section-heading"><div><span className="eyebrow">RELATIONSHIP, WITH BOUNDARIES</span><h3>更真诚地表达，而不是操控</h3></div><span className="count-badge">{suggestions.length}</span></div>
    <p className="section-copy">真实 Ollama 仅根据你已接受的有效记忆生成 2–3 个选项。选择、编辑、复制或忽略都不会自动发送。</p>
    <form className="suggestion-form" onSubmit={(event) => {
      event.preventDefault();
      void perform(() => emotionalApi.createSuggestion({ context, memoryVersionIds: selected }), "关系建议已生成，并保存了可追溯 Run").then(async (result) => {
        if (!result) return;
        setContext("");
        const created = result as CreatedRelationshipSuggestion;
        try { setGenerationRun(await api.run(created.generationRunId)); }
        catch (error) { notify(error instanceof Error ? error.message : "建议已生成，但 Run 详情读取失败"); }
      });
    }}>
      <label>你想表达什么？<textarea required maxLength={2000} rows={3} value={context} onChange={(event) => setContext(event.target.value)} placeholder="例如：想感谢朋友最近的陪伴，但不想显得有压力" /></label>
      <fieldset className="suggestion-memory-picker"><legend>引用已接受记忆（至少一条）</legend>{accepted.length ? accepted.map((version) => <label key={version.id}><input type="checkbox" checked={selected.includes(version.id)} onChange={() => setSelected((ids) => ids.includes(version.id) ? ids.filter((id) => id !== version.id) : [...ids, version.id])} /><span>{version.content}<small>v{version.version}</small></span></label>) : <p>接受至少一条记忆后，才能生成有据可依的建议。</p>}</fieldset>
      <button className="primary-button" disabled={busy || !context.trim() || !selected.length}><Sparkles size={13} />生成真实关系建议</button>
    </form>
    {generationRun && <details className="suggestion-generation-run" open>
      <summary>本次建议生成 Run · {generationRun.status}</summary>
      <dl><div><dt>Run ID</dt><dd>{generationRun.id}</dd></div><div><dt>用途</dt><dd>{generationRun.purpose}</dd></div><div><dt>固定记忆</dt><dd>{generationRun.memories.length} 条已接受版本</dd></div></dl>
      {generationRun.error && <p role="alert">{generationRun.error}</p>}
      {generationRun.outputMessage && <pre>{generationRun.outputMessage.content}</pre>}
    </details>}
    <div className="suggestion-list">{suggestions.map((suggestion) => <SuggestionCard key={suggestion.id} suggestion={suggestion} busy={busy} perform={perform} notify={notify} />)}</div>
  </section>;
}

function ProactiveSection({ notify }: { notify: (text: string) => void }) {
  const [rows, setRows] = useState<ProactiveSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [time, setTime] = useState("21:00");
  const refresh = useCallback(async () => {
    try {
      const list = await proactiveApi.list();
      setRows(list.filter((row) => row.purpose === "emotional.proactive"));
    } catch (error) { notify(error instanceof Error ? error.message : "加载主动消息失败"); }
    finally { setLoading(false); }
  }, [notify]);
  useEffect(() => { void refresh(); }, [refresh]);
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return;
    setBusy(true);
    try {
      await proactiveApi.create({ purpose: "emotional.proactive", recurrenceRule: `daily:${time}` });
      await refresh();
      notify("已创建每日主动问候，可在下方开启");
    } catch (error) { notify(error instanceof Error ? error.message : "创建失败"); }
    finally { setBusy(false); }
  };
  const toggle = async (row: ProactiveSchedule) => {
    if (busy) return;
    setBusy(true);
    try {
      await proactiveApi.update(row.id, { enabled: !row.enabled });
      await refresh();
      notify(row.enabled ? "已暂停，到点不再发送" : "已开启，下次到点会来问候");
    } catch (error) { notify(error instanceof Error ? error.message : "更新失败"); }
    finally { setBusy(false); }
  };
  const remove = async (id: string) => {
    if (busy) return;
    if (!window.confirm("确定删除这条主动消息计划？")) return;
    setBusy(true);
    try { await proactiveApi.remove(id); await refresh(); notify("已删除"); }
    catch (error) { notify(error instanceof Error ? error.message : "删除失败"); }
    finally { setBusy(false); }
  };
  const fmt = (value: string | null) => value
    ? new Date(value).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "—";
  return <section className="memory-section">
    <div className="section-heading"><div><span className="eyebrow">主动陪伴</span><h3>到点轻轻问候，可随时撤回</h3></div><span className="count-badge">{rows.length}</span></div>
    <p className="section-copy">到点后，系统会根据你已接受的记忆生成一句不超过 80 字的问候，进入发送箱并保留 1 分钟可撤回窗口（在「等待发送」可取消）。若模型输出涉及危机内容，将不会发送。</p>
    <div className="transparent-proactive-banner">
      <ShieldCheck size={14} />
      <div>
        <strong>透明的主动</strong>
        <span>由确定性调度触发，模型只生成内容，发送走审批/Outbox，全程可撤销可追溯</span>
      </div>
      <ul>
        <li>✓ 非黑盒自主</li>
        <li>✓ 不直接外发</li>
        <li>✓ 可撤销</li>
      </ul>
    </div>
    <form className="memory-proposal" onSubmit={create}>
      <label>每日时间<input type="time" value={time} onChange={(event) => setTime(event.target.value)} required /></label>
      <button className="primary-button" disabled={busy || !time}>新增每日问候</button>
    </form>
    {loading ? <p className="empty-copy">加载中…</p> : rows.length === 0
      ? <p className="empty-copy">还没有主动消息计划，设置一个时间试试。</p>
      : <div className="memory-list">{rows.map((row) => <article key={row.id} className={`memory-card memory-${row.enabled ? "accepted" : "deleted"}`}>
          <header><div><span className="memory-kind">{row.recurrenceRule?.replace("daily:", "") ?? "—"}</span><span className={`memory-status ${row.enabled ? "status-accepted" : "status-deleted"}`}>{row.enabled ? "运行中" : "已暂停"}</span></div><small>{row.title || "每日问候"}</small></header>
          <p className="memory-content">下次发送：{fmt(row.nextRunAt)}<br />上次发送：{fmt(row.lastRunAt)}</p>
          <div className="memory-actions">
            <button className="primary-button" disabled={busy} onClick={() => void toggle(row)}>{row.enabled ? "暂停" : "开启"}</button>
            <button className="icon-button danger-action" disabled={busy} onClick={() => void remove(row.id)} aria-label="删除该计划"><Trash2 size={13} /></button>
          </div>
        </article>)}</div>}
  </section>;
}

export function GrowthPanel({ agents, preferences, memories, messages, suggestions, onSave, onChanged, notify, suggestionContext }: {
  agents: Agent[];
  preferences: Record<string, Preference>;
  memories: MemoryItem[];
  messages: Message[];
  suggestions: RelationshipSuggestion[];
  onSave: (agentId: string, override: ProfileOverride) => Promise<Preference>;
  onChanged: () => Promise<void>;
  notify: (text: string) => void;
  suggestionContext?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const userMessages = messages.filter((message) => message.sender === "user");
  const perform = async (action: () => Promise<unknown>, success: string) => {
    if (busy) return false;
    setBusy(true);
    try { const result = await action(); await onChanged(); notify(success); return result; }
    catch (error) { notify(error instanceof Error ? error.message : "操作失败"); return null; }
    finally { setBusy(false); }
  };
  const exportMemories = async () => {
    if (exporting || memories.length === 0) return;
    setExporting(true);
    try {
      const data = await emotionalApi.exportMemories();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `emotional-memories-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      notify("已导出情感记忆（含版本与证据元数据）");
    } catch (error) {
      notify(error instanceof Error ? error.message : "导出失败");
    } finally {
      setExporting(false);
    }
  };
  const pending = memories.filter((memory) => memory.versions.some((version) => version.version === memory.currentVersion && version.status === "proposed")).length;
  return <div className="growth-view">
    <section className="growth-intro"><span className="eyebrow">YOUR COMPANIONS, YOUR WAY</span><h3>每种陪伴，都可以更像你需要的</h3><p>角色默认值 → 你的反馈修正 → 你的显式设置。每次 Run 都固定性格与记忆快照。</p></section>
    <div className="personality-list">{agents.map((agent) => preferences[agent.id] && <PersonalityCard key={`${agent.id}-${preferences[agent.id]!.effectiveProfile.gentle}-${preferences[agent.id]!.effectiveProfile.detail}`} agent={agent} preference={preferences[agent.id]!} onSave={onSave} />)}</div>
    <ProactiveSection notify={notify} />
    <section className="memory-section">
      <div className="section-heading"><div><span className="eyebrow">版本化情感记忆</span><h3>AI 只能提案，你决定是否记住</h3></div><div style={{ display: "flex", gap: 8, alignItems: "center" }}><button type="button" className="soft-button" disabled={exporting || memories.length === 0} onClick={() => void exportMemories()}>{exporting ? "导出中…" : "导出 JSON"}</button><span className="count-badge">{pending ? `${pending} 待审` : memories.length}</span></div></div>
      <p className="section-copy">只有当前已接受版本会进入之后的新 Run。修订会生成新版本，拒绝或删除不会改写旧聊天与旧 Run。</p>
      <MemoryProposal messages={userMessages} busy={busy} perform={perform} />
      {memories.length === 0 ? <p className="empty-copy">聊天中 AI 提出的长期记忆，或你手动提出的记忆，会在这里等待确认。</p> : <div className="memory-list">{memories.map((memory) => <MemoryCard key={`${memory.id}-${memory.currentVersion}`} memory={memory} messages={userMessages} busy={busy} perform={perform} />)}</div>}
    </section>
    <RelationshipPanel memories={memories} suggestions={suggestions} busy={busy} perform={perform} notify={notify} initialContext={suggestionContext} />
  </div>;
}
