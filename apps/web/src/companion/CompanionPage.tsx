import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookHeart, Check, ChevronRight, Crown, Heart, HeartHandshake, History, Leaf, Menu, MessageCirclePlus,
  PanelRightClose, PanelRightOpen, Plus, Search, Send, ShieldCheck, Sparkles, Square, ThumbsUp, Wrench, X
} from "lucide-react";
import type {
  Agent, CompanionTask, CompanionTopic, MemoryItem, MessageBlock, Preference, ProfileOverride, RelationshipSuggestion, RunEvent, RunStatus, Session, ToolCall
} from "@warm/contracts";
import { api, emotionalApi, streamRun, type RunDetail } from "../shared/api";
import { AccountControls, type AuthenticatedPageProps } from "../shared/AccountControls";
import { CitationCards, MessageBlocks } from "../shared/MessageBlocks";
import { GrowthPanel } from "./GrowthPanel";

const time = (value: string) => new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const toolLabels: Record<string, string> = {
  "task.list": "查看任务", "task.create": "创建任务", "task.update": "修改任务",
  "memory.search": "查找记忆", "memory.save": "保存记忆", "memory.propose": "提出待确认记忆", "schedule.list": "查看日程", "schedule.create": "创建日程"
};
const toolStatusText: Record<string, string> = {
  waiting_approval: "等待审批", approved: "已批准", succeeded: "已完成",
  failed: "执行失败", rejected: "已拒绝", cancelled: "已取消"
};
const activeRunStatuses: RunStatus[] = ["queued", "preparing", "streaming", "waiting_approval"];
const emotionalSessions = (rows: Session[]) => rows.filter((item) => item.mode === "emotional" && item.agent?.mode === "emotional");

function toolTarget(tool: ToolCall): { kind: "memory" | "task"; id: string } | null {
  if (tool.status !== "succeeded" || !tool.result || typeof tool.result !== "object") return null;
  if (tool.name === "memory.propose") {
    const memory = (tool.result as { memory?: MemoryItem }).memory;
    return memory ? { kind: "memory", id: memory.id } : null;
  }
  if (["task.create", "task.update"].includes(tool.name)) {
    const task = tool.result as CompanionTask;
    return task.id ? { kind: "task", id: task.id } : null;
  }
  return null;
}

function toolSummary(tool: ToolCall): string {
  if (tool.error) return tool.error;
  if (tool.status === "waiting_approval") return "等待你审批，尚未执行";
  if (tool.status === "approved") return "审批已通过，等待执行";
  if (tool.status === "succeeded" && tool.result) {
    if (tool.name === "memory.propose") {
      const memory = (tool.result as { memory?: MemoryItem }).memory;
      const current = memory?.versions.find((version) => version.version === memory.currentVersion);
      return `待确认、未生效：${current?.content ?? "记忆提案已保存"}`;
    }
    if (["task.create", "task.update"].includes(tool.name)) {
      const task = tool.result as CompanionTask;
      return `已${tool.name === "task.create" ? "创建" : "更新"}「${task.title}」· ${task.done ? "已完成" : task.timeLabel} · 来源 Run 已记录`;
    }
    if (tool.name === "task.list" && Array.isArray(tool.result)) return `读取到 ${tool.result.length} 项真实任务`;
  }
  return toolStatusText[tool.status] ?? tool.status;
}

export function CompanionPage({ onNavigate, currentUser, onLogout }: AuthenticatedPageProps) {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [topics, setTopics] = useState<CompanionTopic[]>([]);
  const [tasks, setTasks] = useState<CompanionTask[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [suggestions, setSuggestions] = useState<RelationshipSuggestion[]>([]);
  const [suggestionContext, setSuggestionContext] = useState("");
  const [preferences, setPreferences] = useState<Record<string, Preference>>({});
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"topics" | "growth">("topics");
  const [streaming, setStreaming] = useState<MessageBlock[]>([]);
  const [activeRun, setActiveRun] = useState<RunDetail | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [mobilePanel, setMobilePanel] = useState<"history" | "tools" | null>(null);
  const cancelStream = useRef<(() => void) | null>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);

  const notify = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(""), 2600);
  }, []);

  const refreshSession = useCallback(async (id: string) => {
    const next = await api.session(id);
    setSession(next);
    return next;
  }, []);
  const refreshEmotional = useCallback(async () => {
    const [memoryRows, suggestionRows] = await Promise.all([emotionalApi.memories(), emotionalApi.suggestions()]);
    setMemories(memoryRows); setSuggestions(suggestionRows);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    cancelStream.current?.();
    try {
      const [agentRows, sessionRows, topicRows, taskRows, memoryRows, suggestionRows] = await Promise.all([
        api.agents(), api.sessions(), api.topics(), api.tasks(), emotionalApi.memories(), emotionalApi.suggestions()
      ]);
      const emotionalAgents = agentRows.filter((agent) => agent.mode === "emotional");
      const emotionalRows = emotionalSessions(sessionRows);
      setAgents(emotionalAgents); setSessions(emotionalRows); setTopics(topicRows);
      setTasks(taskRows.filter((task) => task.mode === "emotional")); setMemories(memoryRows); setSuggestions(suggestionRows);
      const preferenceRows = await Promise.all(emotionalAgents.map((agent) => api.preference(agent.id)));
      setPreferences(Object.fromEntries(preferenceRows.map((item) => [item.agentId, item])));
      const nextSession = emotionalRows[0] ? await api.session(emotionalRows[0].id) : null;
      setSession(nextSession);
      setStreaming([]); setBusy(false); setActiveRun(null);
      if (nextSession) await restoreSessionRun(nextSession);
    } catch (error) { notify(error instanceof Error ? error.message : "加载失败"); }
    finally { setLoading(false); }
  }, [notify]);

  useEffect(() => { void loadAll(); return () => cancelStream.current?.(); }, [loadAll]);
  useEffect(() => { messagesEnd.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [session?.messages, streaming, busy, activeRun]);

  const selectSession = async (id: string) => {
    cancelStream.current?.(); setBusy(false); setStreaming([]); setActiveRun(null); setMobilePanel(null);
    const selected = await refreshSession(id);
    try { await restoreSessionRun(selected); }
    catch (error) { notify(error instanceof Error ? error.message : "恢复运行失败"); }
  };

  const createSession = async (agentId: string) => {
    try {
      const created = await api.createSession(agentId);
      setSessions((rows) => [created, ...rows]);
      setSession(await api.session(created.id));
      setActiveRun(null); setStreaming([]); setBusy(false); setMobilePanel(null);
    } catch (error) { notify(error instanceof Error ? error.message : "创建会话失败"); }
  };

  const finishRun = useCallback(async (sessionId: string, runId: string, status: RunStatus) => {
    const [detail, nextSession, taskRows] = await Promise.all([
      api.run(runId), api.session(sessionId), api.tasks(), refreshEmotional()
    ]);
    setSession(nextSession); setTasks(taskRows.filter((task) => task.mode === "emotional"));
    setStreaming([]); setBusy(false); setActionBusy(false);
    if (status === "succeeded") setActiveRun(null);
    else {
      setActiveRun(detail);
      const original = nextSession.messages?.find((message) => message.id === detail.inputMessageId)?.content;
      if (status === "failed" && original) setInput((current) => current || original);
      notify(status === "failed" ? `本次运行失败：${detail.error ?? "请重试"}` : "本次运行已停止，可重新发送");
    }
    const sessionRows = await api.sessions(); setSessions(emotionalSessions(sessionRows));
  }, [refreshEmotional, notify]);

  function watchRun(sessionId: string, runId: string) {
    cancelStream.current?.();
    cancelStream.current = streamRun(runId, {
      onEvent: (event: RunEvent) => {
        if (event.type === "message.delta") {
          const payload = event.payload as unknown as { blockIndex: number; block: MessageBlock; delta: string };
          setStreaming((blocks) => {
            const next = [...blocks];
            const existing = next[payload.blockIndex];
            next[payload.blockIndex] = existing
              ? { ...existing, content: existing.content + payload.delta }
              : { ...payload.block, content: payload.delta };
            return next;
          });
        }
        if (["run.status", "tool.call", "tool.result", "approval.requested", "approval.resolved"].includes(event.type)) {
          void api.run(runId).then((detail) => {
            if (!["succeeded", "failed", "cancelled"].includes(detail.status)) setActiveRun(detail);
          }).catch(() => undefined);
        }
        if (event.type === "tool.result") {
          void api.tasks().then((rows) => setTasks(rows.filter((task) => task.mode === "emotional"))).catch(() => undefined);
          void refreshEmotional().catch(() => undefined);
        }
        if (event.type === "approval.requested") notify("有一项操作需要你的确认");
        if (event.type === "guardrail.triggered") notify("已启用陪伴安全边界");
      },
      onError: (error) => {
        notify(`${error.message}；运行状态仍保留，可重新连接`); setBusy(false); void refreshSession(sessionId);
      },
      onComplete: (status) => {
        void finishRun(sessionId, runId, status).catch((error) => {
          notify(error instanceof Error ? error.message : "刷新运行结果失败"); setBusy(false);
        });
      }
    });
  }

  async function restoreSessionRun(selected: Session) {
    if (!selected.latestRun || !activeRunStatuses.includes(selected.latestRun.status)) return;
    const run = await api.run(selected.latestRun.id);
    setActiveRun(run); setBusy(true);
    watchRun(selected.id, run.id);
  }

  const send = async (content: string, responseKey?: string) => {
    const prompt = content.trim();
    if (!session || busy || !prompt) return;
    setBusy(true); setStreaming([]); setActiveRun(null);
    try {
      const result = await api.sendMessage(session.id, prompt, crypto.randomUUID(), responseKey);
      setInput("");
      const [run] = await Promise.all([api.run(result.runId), refreshSession(session.id)]);
      setActiveRun(run);
      watchRun(session.id, result.runId);
    } catch (error) {
      setInput((current) => current || prompt);
      notify(error instanceof Error ? error.message : "发送失败"); setBusy(false);
    }
  };

  const decide = async (approvalId: string, decision: "approved" | "rejected") => {
    if (!activeRun || actionBusy) return;
    setActionBusy(true);
    try {
      await api.decideApproval(approvalId, decision);
      setActiveRun(await api.run(activeRun.id));
      notify(decision === "approved" ? "已允许，继续执行这次操作" : "已拒绝，这次操作不会执行");
    } catch (error) { notify(error instanceof Error ? error.message : "审批操作失败"); }
    finally { setActionBusy(false); }
  };

  const cancelActiveRun = async () => {
    if (!activeRun || actionBusy) return;
    setActionBusy(true);
    try {
      await api.cancelRun(activeRun.id);
      notify("已停止本次运行");
    } catch (error) { notify(error instanceof Error ? error.message : "取消失败"); setActionBusy(false); }
  };

  const reconnectActiveRun = async () => {
    if (!session || !activeRun || actionBusy) return;
    setActionBusy(true);
    try {
      const detail = await api.run(activeRun.id);
      if (["succeeded", "failed", "cancelled"].includes(detail.status)) {
        await finishRun(session.id, detail.id, detail.status);
      } else {
        setActiveRun(detail); setBusy(true); watchRun(session.id, detail.id);
      }
    } catch (error) { notify(error instanceof Error ? error.message : "重新连接失败"); }
    finally { setActionBusy(false); }
  };

  const retryActiveRun = async () => {
    if (!session || !activeRun) return;
    const original = session.messages?.find((message) => message.id === activeRun.inputMessageId)?.content;
    if (!original) { notify("找不到原始消息，请手动重新输入"); return; }
    await send(original);
  };

  const locateToolResult = (tool: ToolCall) => {
    const target = toolTarget(tool);
    if (!target) return;
    setTab(target.kind === "memory" ? "growth" : "topics");
    setMobilePanel("tools");
    window.setTimeout(() => document.getElementById(`${target.kind}-${target.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 80);
  };

  const openRelationshipPanel = () => {
    if (!session) return;
    const latestUser = [...(session.messages ?? [])].reverse().find((message) => message.sender === "user");
    const runId = activeRun?.id ?? session.latestRun?.id;
    setSuggestionContext([
      `当前 Session：${session.id}${runId ? `；当前 Run：${runId}` : ""}`,
      latestUser ? `最近的本人表达：${latestUser.content}` : "请根据已接受记忆，帮我整理一段真诚且有边界的关系表达。"
    ].join("\n"));
    setTab("growth"); setMobilePanel("tools");
  };

  const savePreference = useCallback(async (agentId: string, override: ProfileOverride) => {
    const updated = await api.patchPreference(agentId, override);
    setPreferences((current) => ({ ...current, [agentId]: updated }));
    return updated;
  }, []);

  const feedback = async (messageId: string, kind: "like" | "less_detail") => {
    if (!session) return;
    try {
      const updated = await api.feedback(messageId, kind);
      setPreferences((current) => ({ ...current, [updated.agentId]: updated }));
      await refreshEmotional();
      notify(kind === "like" ? "谢谢你的肯定，这次回应已记录" : "已学习：之后尽量更简短");
    } catch (error) { notify(error instanceof Error ? error.message : "反馈失败"); }
  };

  const agent = session?.agent;
  const activeAgent = activeRun?.route?.toAgent ?? agent;
  const pendingApprovals = activeRun?.approvals.filter((item) => item.status === "pending") ?? [];
  const visibleSessions = sessions.filter((item) => item.title.toLowerCase().includes(search.toLowerCase()) || item.agent?.name.includes(search));
  const groups = [...new Set(topics.map((topic) => topic.category))];
  const doneCount = tasks.filter((task) => task.done).length;

  return <main className="companion-stage">
    <div className="stage-caption"><span>WARMLY, EVERY DAY</span><span>一份刚刚好的陪伴</span></div>
    <section className="companion-shell">
      <aside className={`history-panel ${mobilePanel === "history" ? "is-open" : ""}`}>
        <div className="brand-block"><span className="brand-mark">暖</span><div><h1>暖伴</h1><p>WARMLY</p></div><button className="icon-button mobile-close" onClick={() => setMobilePanel(null)}><X size={18} /></button></div>
        <div className="history-heading"><div><span className="eyebrow">你的小天地</span><h2>最近聊聊</h2></div><button className="new-chat-button" onClick={() => agent && createSession(agent.id)} aria-label="为当前角色新建对话"><Plus size={18} /></button></div>
        <label className="search-box"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="找一段对话" /></label>
        <nav className="session-list" aria-label="陪伴会话">
          {visibleSessions.map((item) => <button key={item.id} className={`session-item ${session?.id === item.id ? "active" : ""}`} onClick={() => selectSession(item.id)}>
            <span className={`role-avatar role-${item.agent?.slug}`}>{item.agent?.monogram}</span>
            <span><strong>{item.title}</strong><small>{item.agent?.role}</small></span><ChevronRight size={14} />
          </button>)}
          {!loading && visibleSessions.length === 0 && <p className="empty-copy">还没有会话，从下方选一位伙伴开始吧。</p>}
        </nav>
        <div className="role-shortcuts">
          <span className="eyebrow">开始新的陪伴</span>
          <div>{agents.map((item) => <button key={item.id} title={`和${item.name}聊聊`} onClick={() => createSession(item.id)}><span className={`role-avatar role-${item.slug}`}>{item.monogram}</span><small>{item.name}</small></button>)}</div>
        </div>
        <div className="sidebar-bottom">
          <button className="sidebar-vip-link" onClick={() => onNavigate("/vip")}><Crown size={14} /><span>会员与模式中心</span><ChevronRight size={13} /></button>
          <div className="local-note"><span className="local-dot" />本地 Ollama · 数据保存在 SQLite</div>
          <AccountControls user={currentUser} onLogout={onLogout} className="profile-card" />
        </div>
      </aside>

      <section className="chat-panel">
        <header className="chat-header">
          <button className="icon-button mobile-trigger" onClick={() => setMobilePanel("history")} aria-label="打开会话列表"><Menu size={19} /></button>
          {agent ? <div className="chat-person"><span className={`role-avatar role-${agent.slug}`}>{agent.monogram}</span><div><strong>{agent.name}<i /></strong><small>{agent.role} · {agent.status}</small></div></div> : <div className="chat-person"><div><strong>选择一位陪伴伙伴</strong><small>每一段对话都可以慢慢开始</small></div></div>}
          <div className="chat-actions"><button className="soft-button" disabled={!session} onClick={openRelationshipPanel}><Heart size={15} /><span>关系建议</span></button><button className="soft-button" onClick={() => setTab("growth")}><BookHeart size={15} /><span>记忆与性格</span></button><button className="soft-button mobile-tools" onClick={() => setMobilePanel("tools")}><PanelRightOpen size={16} /><span>工具</span></button><button className="soft-button elder-link" onClick={() => onNavigate("/elder")}><HeartHandshake size={15} /><span>老人照护</span></button><button className="soft-button studio-link" onClick={() => onNavigate("/studio")}><Sparkles size={15} /><span>Studio</span></button></div>
        </header>

        <div className="messages" aria-live="polite" aria-busy={busy}>
          <div className="day-divider"><span>今天，也有人在认真听你说</span></div>
          {loading ? <div className="loading-state"><Leaf className="spin-soft" /><span>正在打开你的小天地…</span></div> : <>
            {session?.messages?.map((message) => <article className={`message-row ${message.sender}`} key={message.id}>
              {message.sender === "assistant" && <span className={`role-avatar role-${(message.agent ?? agent)?.slug}`}>{(message.agent ?? agent)?.monogram}</span>}
              <div className={`message-content ${message.sender === "assistant" && message.citations.length > 0 ? "has-citations" : ""}`}><div className="message-bubble"><MessageBlocks blocks={message.blocks} />{message.annotation && <span className="annotation">#{message.annotation}</span>}</div>{message.sender === "assistant" && <CitationCards citations={message.citations} />}{message.sender === "assistant" && message.memories.length > 0 && <details className="run-memory-snapshot"><summary>本次回应固定使用 {message.memories.length} 条已接受记忆</summary><div>{message.memories.map((memory) => <section key={memory.id}><p>{memory.content}</p><small>v{memory.version} · SHA-256 {memory.contentHash.slice(0, 12)}…</small></section>)}</div></details>}<div className="message-meta"><time>{time(message.createdAt)}</time>{message.sender === "assistant" && message.agent && message.agent.id !== agent?.id && <span className="handoff-label">由{message.agent.name}协作回应</span>}{message.sender === "assistant" && session.messages!.indexOf(message) > 0 && <div className="feedback-actions"><button onClick={() => feedback(message.id, "like")} title="有帮助"><ThumbsUp size={12} />有帮助</button><button onClick={() => feedback(message.id, "less_detail")}>更简短</button></div>}</div></div>
            </article>)}
            {activeRun && activeRun.toolCalls.length > 0 && <section className="agent-activity" aria-label="工具执行状态">
              <header><Wrench size={14} /><strong>事务处理进度</strong><span>{activeRun.toolCalls.length} 项</span></header>
              {activeRun.toolCalls.map((tool) => <div className={`agent-tool-row tool-${tool.status}`} key={tool.id}>
                <span>{toolLabels[tool.name] ?? tool.name}</span><small>{toolSummary(tool)}</small>
                {toolTarget(tool) && <button className="tool-result-action" onClick={() => locateToolResult(tool)}>{toolTarget(tool)?.kind === "memory" ? "查看并确认" : "查看任务"}</button>}
              </div>)}
            </section>}
            {activeRun && ["failed", "cancelled"].includes(activeRun.status) && <section className="approval-card run-terminal-card" role="alert">
              <header><ShieldCheck size={17} /><div><strong>{activeRun.status === "failed" ? "这次运行没有完成" : "这次运行已停止"}</strong><p>{activeRun.error ?? "你可以重新发送原始消息，系统会创建新的运行记录。"}</p></div></header>
              <footer><button className="primary-button" disabled={busy} onClick={() => void retryActiveRun()}>重新发送</button></footer>
            </section>}
            {pendingApprovals.map((approval) => <section className="approval-card" key={approval.id}>
              <header><ShieldCheck size={17} /><div><strong>这项操作需要你确认</strong><p>{approval.reason}</p></div></header>
              <dl><div><dt>操作</dt><dd>{toolLabels[approval.toolName] ?? approval.toolName}</dd></div><div><dt>参数</dt><dd>{JSON.stringify(approval.arguments)}</dd></div></dl>
              <footer><button className="soft-button" disabled={actionBusy} onClick={() => void decide(approval.id, "rejected")}>拒绝</button><button className="primary-button" disabled={actionBusy} onClick={() => void decide(approval.id, "approved")}>允许执行</button></footer>
            </section>)}
            {streaming.length > 0 && <article className="message-row assistant"><span className={`role-avatar role-${activeAgent?.slug}`}>{activeAgent?.monogram}</span><div className="message-content"><div className="message-bubble streaming"><MessageBlocks blocks={streaming} /><span className="typing-caret" /></div></div></article>}
            {busy && streaming.length === 0 && pendingApprovals.length === 0 && <article className="message-row assistant"><span className={`role-avatar role-${activeAgent?.slug}`}>{activeAgent?.monogram}</span><div className="message-bubble thinking"><i /><i /><i /><span>{activeRun?.route?.handoff ? `${activeRun.route.toAgent.name}正在协作处理` : "正在认真听"}</span></div></article>}
            {!session && <div className="empty-chat"><MessageCirclePlus size={34} /><h2>从一位伙伴开始</h2><p>{agents.length ? "选择一位情感陪伴伙伴，开始一段新的对话。" : "当前没有可用的情感陪伴 Agent，请先在 Studio 检查发布版本和模式授权。"}</p><div>{agents.map((item) => <button className="primary-button" key={item.id} onClick={() => createSession(item.id)}>和{item.name}聊聊</button>)}</div></div>}
          </>}
          <div ref={messagesEnd} />
        </div>

        <footer className="composer-area">
          {busy && activeRun && <div className="active-run-controls"><span>{pendingApprovals.length ? "等待你确认后继续" : activeRun.route?.handoff ? `${activeRun.route.toAgent.name}正在协作处理` : "本地 Agent 正在处理"}</span><button disabled={actionBusy} onClick={() => void cancelActiveRun()}><Square size={11} />停止本次运行</button></div>}
          {!busy && activeRun && activeRunStatuses.includes(activeRun.status) && <div className="active-run-controls"><span>事件流已断开，但运行记录仍在保留</span><button disabled={actionBusy} onClick={() => void reconnectActiveRun()}>重新连接</button></div>}
          <div className="quick-prompts">{["我现在有点累", "给我一点鼓励", "陪我整理思绪"].map((label) => <button key={label} disabled={!session || busy} onClick={() => send(label === "给我一点鼓励" ? "可以给我一点鼓励吗？" : label === "陪我整理思绪" ? "陪我整理一下今天的思绪吧。" : `${label}，能陪我聊聊吗？`)}>{label}</button>)}</div>
          <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(input); }}>
            <textarea rows={1} maxLength={2000} value={input} disabled={!session || busy} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(input); } }} placeholder={session ? "说说此刻的心情，或交给我一件小事…" : "先选择一位陪伴伙伴"} />
            <span className="input-hint">Enter 发送</span><button className="send-button" type="submit" disabled={!session || busy || !input.trim()} aria-label="发送消息"><Send size={17} /></button>
          </form>
          <p className="companion-note">AI 虚拟陪伴 · 真诚倾听 · 不替代专业心理或医疗服务</p>
        </footer>
      </section>

      <aside className={`tools-panel ${mobilePanel === "tools" ? "is-open" : ""}`}>
        <div className="panel-heading"><div><span className="eyebrow">陪伴工具箱</span><h2>{tab === "topics" ? "有话慢慢说" : "记忆与性格"}</h2></div><button className="icon-button" onClick={() => setMobilePanel(null)}><PanelRightClose size={18} /></button></div>
        <div className="panel-tabs"><button className={tab === "topics" ? "active" : ""} onClick={() => setTab("topics")}><History size={14} />话题模板</button><button className={tab === "growth" ? "active" : ""} onClick={() => setTab("growth")}><Heart size={14} />陪伴成长<span>{memories.length}</span></button></div>
        <div className="panel-scroll">
          {tab === "topics" ? <>
            <div className="topic-groups">{groups.map((group) => <section key={group}><h3>{group}</h3>{topics.filter((topic) => topic.category === group).map((topic) => <button className="topic-card" key={topic.id} disabled={!session || busy} onClick={() => send(topic.prompt, topic.responseKey)}><span><strong>{topic.title}</strong><small>{topic.description}</small></span><ChevronRight size={15} /></button>)}</section>)}</div>
            <section className="task-section"><div className="section-heading"><div><span className="eyebrow">日常小事</span><h3>今天，慢慢来</h3></div><span className="task-progress">{doneCount}/{tasks.length}</span></div><div className="task-progress-track"><i style={{ width: `${tasks.length ? doneCount / tasks.length * 100 : 0}%` }} /></div><div className="task-list">{tasks.map((task) => <label id={`task-${task.id}`} className={`task-item ${task.done ? "done" : ""}`} key={task.id}><input type="checkbox" checked={task.done} onChange={async () => { const updated = await api.patchTask(task.id, !task.done); setTasks((rows) => rows.map((row) => row.id === task.id ? updated : row)); }} /><span className="task-check"><Check size={12} /></span><span><strong>{task.title}</strong><small>{task.timeLabel}</small></span></label>)}</div></section>
          </> : <GrowthPanel agents={agents} preferences={preferences} memories={memories} messages={session?.messages ?? []} suggestions={suggestions} onSave={savePreference} onChanged={refreshEmotional} notify={notify} suggestionContext={suggestionContext} />}
        </div>
      </aside>
      {mobilePanel && <button className="panel-scrim" aria-label="关闭侧边面板" onClick={() => setMobilePanel(null)} />}
    </section>
    <div className="stage-footnote"><button onClick={() => onNavigate("/vip")}>会员与模式中心 <ChevronRight size={12} /></button><button onClick={() => onNavigate("/work")}>进入公务工作台 <ChevronRight size={12} /></button><button onClick={() => onNavigate("/elder")}>进入老人照护 <ChevronRight size={12} /></button><button onClick={() => onNavigate("/studio")}>进入 Agent Studio <ChevronRight size={12} /></button></div>
    {toast && <div className="toast" role="status">{toast}</div>}
  </main>;
}
