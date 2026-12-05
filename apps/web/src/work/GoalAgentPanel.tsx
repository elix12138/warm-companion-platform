import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2, CircleAlert, ListChecks, LoaderCircle, Plus, RefreshCw, Send, ShieldCheck,
  Sparkles, Square, Wrench
} from "lucide-react";
import type { Agent, CompanionTask, MessageBlock, RunEvent, RunStatus, Session, ToolCall } from "@warm/contracts";
import { api, streamRun, type RunDetail } from "../shared/api";
import { MessageBlocks } from "../shared/MessageBlocks";

const activeStatuses: RunStatus[] = ["queued", "preparing", "streaming", "waiting_approval"];
const runStatusText: Record<RunStatus, string> = {
  queued: "等待执行", preparing: "正在准备", streaming: "正在执行", waiting_approval: "等待审批",
  succeeded: "已完成", cancelled: "已停止", failed: "执行失败"
};
const toolLabels: Record<string, string> = { "task.list": "核对现有任务", "task.create": "创建任务", "task.update": "更新任务" };
const workSessions = (rows: Session[]) => rows.filter((item) => item.mode === "work" && item.agent?.mode === "work");

function toolTask(tool: ToolCall): CompanionTask | null {
  if (tool.status !== "succeeded" || !["task.create", "task.update"].includes(tool.name)) return null;
  const task = tool.result as CompanionTask | undefined;
  return task && typeof task.id === "string" ? task : null;
}

function toolSummary(tool: ToolCall): string {
  if (tool.error) return tool.error;
  if (tool.status === "waiting_approval") return "等待你审批，尚未执行修改";
  if (tool.status === "approved") return "审批已通过，正在恢复执行";
  if (tool.status === "succeeded") {
    if (tool.name === "task.list" && Array.isArray(tool.result)) return `读取到 ${tool.result.length} 项当前公务任务`;
    const task = toolTask(tool);
    if (task) return `${task.title} · ${task.done ? "已完成" : task.timeLabel} · 已记录来源 Run`;
  }
  return ({ approved: "已批准", rejected: "已拒绝", cancelled: "已取消", failed: "执行失败" } as Record<string, string>)[tool.status] ?? tool.status;
}

export function GoalAgentPanel({ onChanged, onOpenTask }: {
  onChanged: () => Promise<void>;
  onOpenTask: (taskId: string) => void;
}) {
  const [agent, setAgent] = useState<Agent | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  const [activeRun, setActiveRun] = useState<RunDetail | null>(null);
  const [streaming, setStreaming] = useState<MessageBlock[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "error" | "success" | "info"; text: string } | null>(null);
  const cancelStream = useRef<(() => void) | null>(null);
  const currentRunId = useRef("");
  const messagesEnd = useRef<HTMLDivElement>(null);

  const notify = useCallback((kind: "error" | "success" | "info", text: string) => setNotice({ kind, text }), []);

  const finishRun = useCallback(async (sessionId: string, runId: string, status: RunStatus) => {
    const [detail, nextSession, sessionRows] = await Promise.all([api.run(runId), api.session(sessionId), api.sessions()]);
    if (currentRunId.current !== runId) return;
    setActiveRun(detail); setSession(nextSession); setSessions(workSessions(sessionRows));
    setStreaming([]); setBusy(false); setActionBusy(false);
    if (status === "failed") {
      const original = nextSession.messages?.find((message) => message.id === detail.inputMessageId)?.content;
      if (original) setInput((current) => current || original);
      notify("error", `本次目标执行失败：${detail.error ?? "请重试"}`);
    } else if (status === "cancelled") notify("info", "本次目标执行已停止，原始目标可重新发送");
    else notify("success", "目标 Run 已完成，最终消息与工具结果已保存");
    await onChanged();
  }, [notify, onChanged]);

  function watchRun(sessionId: string, runId: string) {
    cancelStream.current?.();
    setStreaming([]);
    currentRunId.current = runId;
    cancelStream.current = streamRun(runId, {
      onEvent: (event: RunEvent) => {
        if (currentRunId.current !== runId) return;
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
            if (currentRunId.current === runId) setActiveRun(detail);
          }).catch(() => undefined);
        }
        if (event.type === "tool.result") void onChanged().catch(() => undefined);
        if (event.type === "approval.requested") notify("info", "更新既有任务前需要你的确认");
      },
      onError: (error) => {
        if (currentRunId.current !== runId) return;
        setBusy(false);
        notify("error", `${error.message}；运行记录仍保留，可重新连接`);
      },
      onComplete: (status) => {
        void finishRun(sessionId, runId, status).catch((error) => {
          if (currentRunId.current !== runId) return;
          setBusy(false);
          notify("error", error instanceof Error ? error.message : "刷新运行结果失败");
        });
      }
    });
  }

  async function restoreSessionRun(selected: Session) {
    if (!selected.latestRun) { setActiveRun(null); setBusy(false); return; }
    const run = await api.run(selected.latestRun.id);
    currentRunId.current = run.id;
    setActiveRun(run);
    if (activeStatuses.includes(run.status)) {
      setBusy(true);
      watchRun(selected.id, run.id);
    } else setBusy(false);
  }

  const loadAll = useCallback(async () => {
    setLoading(true);
    cancelStream.current?.();
    currentRunId.current = "";
    try {
      const [agentRows, sessionRows] = await Promise.all([api.agents(), api.sessions()]);
      const workAgent = agentRows.find((item) => item.mode === "work") ?? null;
      const rows = workSessions(sessionRows);
      setAgent(workAgent); setSessions(rows);
      const selected = rows[0] ? await api.session(rows[0].id) : null;
      setSession(selected); setActiveRun(null); setStreaming([]); setBusy(false);
      if (selected) await restoreSessionRun(selected);
      setNotice(null);
    } catch (error) { notify("error", error instanceof Error ? error.message : "加载目标 Agent 失败"); }
    finally { setLoading(false); }
  }, [notify]);

  useEffect(() => { void loadAll(); return () => cancelStream.current?.(); }, [loadAll]);
  useEffect(() => { messagesEnd.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [session?.messages, streaming, activeRun, busy]);

  const selectSession = async (id: string) => {
    if (actionBusy) return;
    cancelStream.current?.();
    currentRunId.current = "";
    setBusy(false); setStreaming([]); setActiveRun(null); setNotice(null);
    try {
      const selected = await api.session(id);
      setSession(selected);
      await restoreSessionRun(selected);
    } catch (error) { notify("error", error instanceof Error ? error.message : "打开目标会话失败"); }
  };

  const createSession = async () => {
    if (!agent || actionBusy) return;
    setActionBusy(true); setNotice(null);
    try {
      cancelStream.current?.();
      currentRunId.current = "";
      const created = await api.createSession(agent.id, `目标会话 · ${new Date().toLocaleDateString("zh-CN")}`);
      const selected = await api.session(created.id);
      setSessions((rows) => [selected, ...rows.filter((item) => item.id !== selected.id)]);
      setSession(selected); setActiveRun(null); setStreaming([]); setBusy(false);
      notify("info", "新的公务目标会话已创建");
    } catch (error) { notify("error", error instanceof Error ? error.message : "创建目标会话失败"); }
    finally { setActionBusy(false); }
  };

  const send = async (content = input) => {
    const prompt = content.trim();
    if (!session || busy || actionBusy || !prompt) return;
    setBusy(true); setStreaming([]); setActiveRun(null); setNotice(null);
    try {
      const result = await api.sendMessage(session.id, prompt, crypto.randomUUID());
      setInput("");
      const [run, nextSession] = await Promise.all([api.run(result.runId), api.session(session.id)]);
      setSession(nextSession); setActiveRun(run);
      watchRun(session.id, result.runId);
    } catch (error) {
      setInput((current) => current || prompt);
      setBusy(false);
      notify("error", error instanceof Error ? error.message : "目标发送失败");
    }
  };

  const decide = async (approvalId: string, decision: "approved" | "rejected") => {
    if (!session || !activeRun || actionBusy) return;
    setActionBusy(true); setNotice(null);
    try {
      await api.decideApproval(approvalId, decision);
      const detail = await api.run(activeRun.id);
      setActiveRun(detail); setBusy(true);
      watchRun(session.id, detail.id);
      notify("info", decision === "approved" ? "已批准，正在恢复目标执行" : "已拒绝，模型会收到未执行结果");
    } catch (error) { notify("error", error instanceof Error ? error.message : "审批操作失败"); }
    finally { setActionBusy(false); }
  };

  const cancelActiveRun = async () => {
    if (!session || !activeRun || actionBusy) return;
    setActionBusy(true);
    try {
      await api.cancelRun(activeRun.id);
      cancelStream.current?.();
      await finishRun(session.id, activeRun.id, "cancelled");
    } catch (error) {
      setActionBusy(false);
      notify("error", error instanceof Error ? error.message : "取消失败");
    }
  };

  const reconnect = async () => {
    if (!session || !activeRun || actionBusy) return;
    setActionBusy(true);
    try {
      const detail = await api.run(activeRun.id);
      if (activeStatuses.includes(detail.status)) {
        setActiveRun(detail); setBusy(true); watchRun(session.id, detail.id);
      } else await finishRun(session.id, detail.id, detail.status);
    } catch (error) { notify("error", error instanceof Error ? error.message : "重新连接失败"); }
    finally { setActionBusy(false); }
  };

  const retry = async () => {
    if (!session || !activeRun) return;
    const original = session.messages?.find((message) => message.id === activeRun.inputMessageId)?.content;
    if (!original) { notify("error", "找不到原始目标，请手动重新输入"); return; }
    await send(original);
  };

  const pendingApprovals = activeRun?.approvals.filter((item) => item.status === "pending") ?? [];
  const taskLinks = Array.from(new Map(
    (activeRun?.toolCalls ?? []).map(toolTask).filter((task): task is CompanionTask => Boolean(task)).map((task) => [task.id, task])
  ).values());

  return <div className="goal-agent-layout">
    <aside className="work-panel goal-session-panel">
      <header className="work-panel-heading"><div><span className="eyebrow">WORK-ONLY SESSIONS</span><h3>目标会话</h3></div><button className="goal-icon-action" disabled={!agent || actionBusy} onClick={() => void createSession()} aria-label="新建目标会话"><Plus size={16} /></button></header>
      <div className="goal-session-list">{sessions.map((item) => <button key={item.id} className={session?.id === item.id ? "active" : ""} onClick={() => void selectSession(item.id)}>
        <span><strong>{item.title}</strong><small>{item.latestRun ? runStatusText[item.latestRun.status] : "等待输入目标"}</small></span>{item.latestRun && <i className={`goal-run-dot state-${item.latestRun.status}`} />}
      </button>)}</div>
      {!loading && sessions.length === 0 && <div className="work-inline-empty"><Sparkles size={23} /><p>新建一个独立公务会话，目标和工具记录只进入 work 模式。</p></div>}
      <section className="goal-capabilities"><strong>当前 Agent 工具边界</strong><span><ListChecks size={13} />task.list · 只读核对</span><span><Plus size={13} />task.create · 明确指令写入</span><span><ShieldCheck size={13} />task.update · 必须审批</span><p>不开放外部消息发送工具，不会把目标聊天变成已发送声明。</p></section>
    </aside>

    <section className="work-panel goal-agent-main">
      <header className="goal-agent-header"><div><span className="eyebrow">GOAL → TOOLS → EVIDENCE</span><h3>{agent?.name ?? "公务目标 Agent"}</h3><p>{agent?.bio ?? "当前套餐没有可用的公务 Agent"}</p></div>{activeRun && <span className={`work-status status-${activeRun.status}`}>{runStatusText[activeRun.status]}</span>}</header>
      {notice && <div className={`work-notice notice-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.kind === "error" ? <CircleAlert size={15} /> : <CheckCircle2 size={15} />}<span>{notice.text}</span></div>}
      {loading ? <div className="work-empty"><LoaderCircle className="work-spin" size={27} /><h3>正在恢复目标会话与 Run</h3></div> : !session ? <div className="work-empty"><Sparkles size={30} /><h3>从一个明确目标开始</h3><p>例如：“请创建明天 15:00 前核对预算口径的任务。”系统会展示真实工具调用，不会虚构完成状态。</p><button className="primary-button" disabled={!agent || actionBusy} onClick={() => void createSession()}><Plus size={14} />新建目标会话</button></div> : <>
        <div className="goal-message-list" aria-live="polite" aria-busy={busy}>
          {session.messages?.filter((message) => message.id !== activeRun?.outputMessageId).map((message) => <article className={`goal-message ${message.sender}`} key={message.id}>
            <span>{message.sender === "user" ? "你" : agent?.monogram ?? "务"}</span><div><MessageBlocks blocks={message.blocks} /><time>{new Date(message.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</time></div>
          </article>)}
          {streaming.length > 0 && <article className="goal-message assistant"><span>{agent?.monogram ?? "务"}</span><div><MessageBlocks blocks={streaming} /><i className="goal-streaming-caret" /></div></article>}
          {busy && streaming.length === 0 && <div className="goal-working"><LoaderCircle className="work-spin" size={15} /><span>{pendingApprovals.length ? "等待审批后继续执行" : "模型正在根据目标选择并执行工具"}</span></div>}
          <div ref={messagesEnd} />
        </div>

        {activeRun && activeRun.toolCalls.length > 0 && <section className="goal-tool-timeline" aria-label="目标工具执行时间线">
          <header><Wrench size={14} /><strong>工具执行时间线</strong><span>Run {activeRun.id.slice(0, 12)}…</span></header>
          {activeRun.toolCalls.map((tool, index) => { const task = toolTask(tool); return <article className={`goal-tool-step tool-${tool.status}`} key={tool.id}>
            <span className="goal-step-index">{index + 1}</span><div><header><strong>{toolLabels[tool.name] ?? tool.name}</strong><span>{tool.status === "waiting_approval" ? "等待审批" : tool.status === "succeeded" ? "已完成" : tool.status === "rejected" ? "已拒绝" : tool.status === "failed" ? "失败" : tool.status === "cancelled" ? "已取消" : "已批准"}</span></header><p>{toolSummary(tool)}</p><details><summary>查看参数与真实结果</summary><pre>{JSON.stringify({ arguments: tool.arguments, result: tool.result ?? null, error: tool.error }, null, 2)}</pre></details>{task && <button className="goal-task-link" onClick={() => onOpenTask(task.id)}>打开任务：{task.title}</button>}</div>
          </article>; })}
        </section>}

        {pendingApprovals.map((approval) => <section className="goal-approval" key={approval.id}>
          <header><ShieldCheck size={17} /><div><strong>这项任务修改需要你确认</strong><p>{approval.reason}。批准前不会修改既有任务。</p></div></header><pre>{JSON.stringify(approval.arguments, null, 2)}</pre><footer><button className="soft-button" disabled={actionBusy} onClick={() => void decide(approval.id, "rejected")}>拒绝修改</button><button className="primary-button" disabled={actionBusy} onClick={() => void decide(approval.id, "approved")}>批准并继续</button></footer>
        </section>)}

        {activeRun && ["failed", "cancelled"].includes(activeRun.status) && <section className="goal-terminal" role="alert"><CircleAlert size={18} /><div><strong>{activeRun.status === "failed" ? "目标执行未完成" : "目标执行已停止"}</strong><p>{activeRun.error ?? "原始目标仍保留，可创建新的 Run 重试。"}</p></div><button className="soft-button" disabled={busy || actionBusy} onClick={retry}><RefreshCw size={13} />重新发送</button></section>}
        {activeRun?.status === "succeeded" && activeRun.outputMessage && <section className="goal-final-result">
          <header><CheckCircle2 size={17} /><strong>最终结果</strong><code>{activeRun.id}</code></header><MessageBlocks blocks={activeRun.outputMessage.blocks} />
          {taskLinks.length > 0 && <footer><span>本次真实写入</span>{taskLinks.map((task) => <button key={task.id} onClick={() => onOpenTask(task.id)}>{task.title} · {task.done ? "已完成" : task.timeLabel}</button>)}</footer>}
        </section>}

        <footer className="goal-composer-area">
          {activeRun && activeStatuses.includes(activeRun.status) && <div className="goal-run-controls"><span>{busy ? `${runStatusText[activeRun.status]} · 状态持续写入数据库` : "事件流已断开，Run 仍保留"}</span>{busy ? <button disabled={actionBusy} onClick={() => void cancelActiveRun()}><Square size={11} />停止本次 Run</button> : <button disabled={actionBusy} onClick={() => void reconnect()}><RefreshCw size={11} />重新连接</button>}</div>}
          <form className="goal-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}><textarea maxLength={2000} rows={3} value={input} disabled={busy || actionBusy} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} placeholder="输入一个明确公务目标；Enter 发送，Shift + Enter 换行" /><button className="primary-button" type="submit" disabled={busy || actionBusy || !input.trim()}><Send size={14} />{busy ? "执行中" : "启动目标 Run"}</button></form>
          <p>所有目标都通过通用 Session / Message / Run API 执行；刷新页面后可恢复最新 Run。</p>
        </footer>
      </>}
    </section>
  </div>;
}
