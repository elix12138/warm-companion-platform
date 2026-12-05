import { useCallback, useEffect, useState } from "react";
import { Activity, ArrowLeft, BookOpen, BrainCircuit, CheckCircle2, ChevronRight, Clock3, Cpu, Database, FileDown, GitBranch, GitPullRequestArrow, Heart, HeartHandshake, Layers3, Play, RefreshCw, ScrollText, ShieldCheck, Sparkles, Square, UserRound, Wrench, XCircle } from "lucide-react";
import type { Approval, ModelConnection } from "@warm/contracts";
import { api, studioApi, type StudioAgent, type StudioRun, type StudioRunDetail } from "../shared/api";
import { AccountControls, type AuthenticatedPageProps } from "../shared/AccountControls";
import { AuditLogPanel } from "./AuditLogPanel";
import { ConnectionPanel } from "./ConnectionPanel";
import { FlowCanvas } from "./FlowCanvas";
import { McpPanel } from "./McpPanel";
import { VersionConfig } from "./VersionConfig";
import { SkillsPanel } from "./SkillsPanel";
import { KnowledgePanel } from "./KnowledgePanel";
import { TrainingPanel } from "./TrainingPanel";
import { StudioCarePanel } from "./StudioCarePanel";
import { ImprovementsPanel } from "./ImprovementsPanel";
import { CitationCards } from "../shared/MessageBlocks";

const statusText: Record<string, string> = { queued: "排队中", preparing: "准备中", streaming: "生成中", waiting_approval: "等待审批", succeeded: "已完成", failed: "失败", cancelled: "已取消" };
const profileLabels: Record<string, string> = { gentle: "温柔程度", humor: "轻松幽默", proactive: "主动推进", detail: "回应详略" };
const eventTitle: Record<string, string> = {
  "run.status": "运行状态迁移", "message.delta": "消息语义块", "annotation.created": "生成陪伴标注",
  "task.created": "创建日常任务", "guardrail.triggered": "触发安全护栏", "model.usage": "模型 Token 用量",
  "model.failed": "模型调用失败", "model.started": "模型轮次开始", "model.completed": "模型轮次完成",
  "run.step": "持久化执行步骤", "tool.call": "发起工具调用", "tool.result": "工具执行结果",
  "approval.requested": "请求用户审批", "approval.resolved": "审批决策完成", "run.cancelled": "用户取消运行",
  "run.completed": "事务提交完成", "run.failed": "运行失败", "supervisor.route": "Supervisor 专家路由",
  "skill.activated": "冻结命中 Skill 快照"
};
const toolLabels: Record<string, string> = {
  "task.list": "查看任务", "task.create": "创建任务", "task.update": "修改任务",
  "memory.search": "查找记忆", "memory.save": "保存记忆", "schedule.list": "查看日程", "schedule.create": "创建日程",
  "knowledge.search": "知识库检索"
};
const approvalStatusText: Record<string, string> = { pending: "待审批", approved: "已批准", rejected: "已拒绝", cancelled: "已取消" };
const toolStatusText: Record<string, string> = { waiting_approval: "等待审批", approved: "已批准", succeeded: "成功", failed: "失败", rejected: "已拒绝", cancelled: "已取消" };

type StudioView = "runs" | "skills" | "improvements" | "knowledge" | "training" | "care" | "approvals" | "flow" | "audit" | "connections";

export function StudioPage({ onNavigate, currentUser, onLogout }: AuthenticatedPageProps) {
  const [view, setView] = useState<StudioView>(window.location.pathname.includes("improvements") ? "improvements" : "runs");
  const [improvementCandidateId, setImprovementCandidateId] = useState("");
  const [agents, setAgents] = useState<StudioAgent[]>([]);
  const [agentId, setAgentId] = useState("");
  const [selectedVersionId, setSelectedVersionId] = useState("");
  const [connections, setConnections] = useState<ModelConnection[]>([]);
  const [runs, setRuns] = useState<StudioRun[]>([]);
  const [selected, setSelected] = useState<StudioRunDetail | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [actionBusy, setActionBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [agentRows, runRows, connectionRows, approvalRows] = await Promise.all([studioApi.agents(), studioApi.runs(), studioApi.connections(), api.approvals()]);
      setAgents(agentRows); setRuns(runRows); setConnections(connectionRows); setApprovals(approvalRows);
      setAgentId((current) => current || agentRows[0]?.id || "");
      if (!runRows.length) setSelected(null);
      else {
        const targetId = selected && runRows.some((run) => run.id === selected.id) ? selected.id : runRows[0]!.id;
        if (!selected || selected.id !== targetId || !["succeeded", "failed", "cancelled"].includes(selected.status)) {
          setSelected(await studioApi.run(targetId));
        }
      }
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "加载失败"); }
    finally { setLoading(false); }
  }, [selected]);

  const reloadAgents = async (versionId: string) => {
    const rows = await studioApi.agents();
    setAgents(rows); setSelectedVersionId(versionId);
  };
  const reloadConnections = async () => setConnections(await studioApi.connections());

  useEffect(() => { void load(); }, []);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (selected && !["succeeded", "failed", "cancelled"].includes(selected.status)) void load(true);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [load, selected]);

  const chooseRun = async (id: string) => {
    try { setSelected(await studioApi.run(id)); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "读取 Run 失败"); }
  };
  const decide = async (id: string, decision: "approved" | "rejected") => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await api.decideApproval(id, decision);
      if (selected) setSelected(await studioApi.run(selected.id));
      await load(true); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "审批操作失败"); }
    finally { setActionBusy(false); }
  };
  const cancelSelected = async () => {
    if (!selected || actionBusy) return;
    setActionBusy(true);
    try {
      await api.cancelRun(selected.id);
      setSelected(await studioApi.run(selected.id));
      await load(true); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "取消失败"); }
    finally { setActionBusy(false); }
  };
  const resumeSelected = async () => {
    if (!selected || actionBusy) return;
    setActionBusy(true);
    try {
      await api.resumeRun(selected.id);
      setSelected(await studioApi.run(selected.id));
      await load(true); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "恢复失败"); }
    finally { setActionBusy(false); }
  };
  const agent = agents.find((item) => item.id === agentId);
  const pendingCount = approvals.filter((item) => item.status === "pending").length;
  const canCancel = selected && !["succeeded", "failed", "cancelled"].includes(selected.status);
  const canResume = selected?.status === "waiting_approval" && !selected.approvals.some((item) => item.status === "pending");
  const [traceNotice, setTraceNotice] = useState("");
  const exportTrace = async () => {
    if (!selected || actionBusy) return;
    setActionBusy(true);
    try {
      const result = await studioApi.exportRunTrace(selected.id);
      setTraceNotice(result.exported ? `已导出 OTLP 文件：${result.path}` : result.reason);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "导出追踪失败"); }
    finally { setActionBusy(false); }
  };
  const usageText = (value: number | null) => value === null ? "N/A（模型未返回）" : String(value);
  const costText = selected?.usage.costUsdEstimate == null
    ? "N/A" : `≈ $${selected.usage.costUsdEstimate.toFixed(4)}（本地运行参考价，非真实账单）`;

  return <main className="studio-page">
    <header className="studio-topbar">
      <button className="studio-brand" onClick={() => onNavigate("/companion")}><span className="brand-mark">暖</span><span><strong>暖伴 Studio</strong><small>AGENT OPERATIONS</small></span></button>
      <div className="environment-badge"><span />LOCAL · OLLAMA RUNTIME</div>
      <nav><span><Database size={14} />SQLite</span><button className="soft-button" onClick={() => void load()}><RefreshCw size={14} />刷新</button><AccountControls user={currentUser} onLogout={onLogout} /><button className="primary-button" onClick={() => onNavigate("/companion")}><ArrowLeft size={15} />返回陪伴端</button></nav>
    </header>
    <div className="studio-layout">
      <aside className="studio-sidebar">
        <div className="studio-section-title"><span>AGENT REGISTRY</span><h2>角色与版本</h2></div>
        <div className="studio-agent-list">{agents.map((item) => <button className={agentId === item.id ? "active" : ""} key={item.id} aria-pressed={agentId === item.id} onClick={() => { setAgentId(item.id); setSelectedVersionId(item.publishedVersion.id); }}><span className={`role-avatar role-${item.slug}`}>{item.monogram}</span><span><strong>{item.name}</strong><small>{item.role}</small></span><ChevronRight size={14} /></button>)}</div>
        {agent && <VersionConfig agent={agent} connections={connections} selectedVersionId={selectedVersionId || agent.publishedVersion.id} onSelectVersion={setSelectedVersionId} onChanged={reloadAgents} />}
        <div className="studio-boundary"><ShieldCheck size={17} /><p><strong>当前边界</strong>真实 Ollama、白名单工具、风险审批、知识库授权与 Skill 分级发布已启用。</p></div>
      </aside>

      <section className="studio-content">
        <div className="studio-view-tabs" role="tablist" aria-label="Studio 视图">
          <button role="tab" aria-selected={view === "runs"} className={view === "runs" ? "active" : ""} onClick={() => setView("runs")}><ScrollText size={14} />运行观测</button>
          <button role="tab" aria-selected={view === "skills"} className={view === "skills" ? "active" : ""} onClick={() => setView("skills")}><Sparkles size={14} />Skills</button>
          <button role="tab" aria-selected={view === "improvements"} className={view === "improvements" ? "active" : ""} onClick={() => setView("improvements")}><GitPullRequestArrow size={14} />PDCA 改进</button>
          <button role="tab" aria-selected={view === "knowledge"} className={view === "knowledge" ? "active" : ""} onClick={() => setView("knowledge")}><BookOpen size={14} />知识库</button>
          <button role="tab" aria-selected={view === "training"} className={view === "training" ? "active" : ""} onClick={() => setView("training")}><BrainCircuit size={14} />模型训练</button>
          <button role="tab" aria-selected={view === "care"} className={view === "care" ? "active" : ""} onClick={() => setView("care")}><HeartHandshake size={14} />老人照护</button>
          <button role="tab" aria-selected={view === "approvals"} className={view === "approvals" ? "active" : ""} onClick={() => setView("approvals")}><ShieldCheck size={14} />工具审批{pendingCount > 0 && <span className="count-badge">{pendingCount}</span>}</button>
          <button role="tab" aria-selected={view === "flow"} className={view === "flow" ? "active" : ""} onClick={() => setView("flow")}><GitBranch size={14} />编排画布</button>
          <button role="tab" aria-selected={view === "audit"} className={view === "audit" ? "active" : ""} onClick={() => setView("audit")}><FileDown size={14} />审计日志</button>
          <button role="tab" aria-selected={view === "connections"} className={view === "connections" ? "active" : ""} onClick={() => setView("connections")}><Cpu size={14} />系统连接</button>
        </div>
        {error && <div className="studio-error">{error}</div>}

        {view === "flow" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">VISUAL ORCHESTRATION</span><h1>可视化编排画布</h1><p>带版本化 + PDCA + 审批幂等的画布 —— 抢占 Flowise 退场心智</p></div></div>
          <FlowCanvas />
        </> : view === "audit" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">AUDIT EXPORT</span><h1>审计日志导出</h1><p>企业合规审计：所有用户操作、目标、详情可下载 JSON 留档。</p></div></div>
          <AuditLogPanel />
        </> : view === "connections" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">SYSTEM CONNECTIONS</span><h1>本地智能，从真实连接开始</h1><p>配置 Ollama 端点、模型和生成参数，检测结果直接来自本机服务。</p></div></div>
          {connections[0] ? <ConnectionPanel connection={connections[0]} onChanged={reloadConnections} /> : <div className="empty-detail"><Cpu size={34} /><h2>尚未配置模型连接</h2><p>请执行数据库迁移和种子脚本，创建本机 Ollama 默认连接。</p></div>}
          {agent ? <McpPanel agentId={agent.id} /> : null}
        </> : view === "skills" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">SKILL EVALUATION</span><h1>先评估，再进入证据驱动的 PDCA</h1><p>这里只编辑草稿和运行同上下文评估；灰度、发布与回滚必须在改进循环中由人工 Act。</p></div><div className="run-metric"><Sparkles size={18} /><span><strong>PDCA</strong>无直接发布入口</span></div></div>
          {agent ? <SkillsPanel agentId={agent.id} agentName={agent.name} onOpenImprovements={(skillVersionId) => { setImprovementCandidateId(skillVersionId); setView("improvements"); }} /> : <div className="empty-detail"><Sparkles size={34} /><h2>请先选择 Agent</h2></div>}
        </> : view === "improvements" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">EVIDENCE-DRIVEN PDCA</span><h1>每一次改进，都能回到真实证据</h1><p>QualitySignal → Plan → Do → 同上下文 Check → HumanReview → 人工 Act；不自动创建训练任务或修改事故状态。</p></div><div className="run-metric"><GitPullRequestArrow size={18} /><span><strong>Act</strong>人工最终决策</span></div></div>
          <ImprovementsPanel agents={agents} initialCandidateId={improvementCandidateId} />
        </> : view === "knowledge" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">KNOWLEDGE & CITATIONS</span><h1>让每一次引用，都有真实出处</h1><p>导入资料、跟踪向量索引，按 Agent 授权，并直接验证检索命中内容。</p></div><div className="run-metric"><BookOpen size={18} /><span><strong>RAG</strong>真实向量引用</span></div></div>
          <KnowledgePanel agents={agents} />
        </> : view === "training" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">LOCAL MODEL TRAINING</span><h1>从授权数据，到可验证的新模型</h1><p>独立 QLoRA worker、真实资源预检、留出集对比评估；只有人工确认后才发布新版本。</p></div><div className="run-metric"><BrainCircuit size={18} /><span><strong>QLoRA</strong>本地受控训练</span></div></div>
          <TrainingPanel agents={agents} onPublished={() => { void reloadAgents(selectedVersionId || agent?.publishedVersion.id || ""); }} />
        </> : view === "care" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">ELDER CARE OPERATIONS</span><h1>照护流程，只呈现真实证据</h1><p>档案授权、确定性 Incident、Outbox attempts 与独立语音 worker 状态统一核验。</p></div><div className="run-metric"><HeartHandshake size={18} /><span><strong>CARE</strong>无模拟通知或语音</span></div></div>
          <StudioCarePanel />
        </> : view === "approvals" ? <>
          <div className="studio-content-heading"><div><span className="eyebrow">TOOL APPROVALS</span><h1>关键操作，由你最终决定</h1><p>修改任务和敏感记忆只有在明确批准后才执行；拒绝不会重试同一操作。</p></div><div className="run-metric"><ShieldCheck size={18} /><span><strong>{pendingCount}</strong>待处理</span></div></div>
          <div className="studio-approval-list">{approvals.length === 0 ? <div className="empty-detail"><ShieldCheck size={34} /><h2>暂无工具审批</h2><p>需要确认的操作会出现在这里。</p></div> : approvals.map((approval) => <article className="studio-approval-card" key={approval.id}>
            <header><div><span className="eyebrow">{approval.toolName}</span><h2>{toolLabels[approval.toolName] ?? approval.toolName}</h2></div><span className={`approval-state approval-${approval.status}`}>{approvalStatusText[approval.status]}</span></header>
            <p>{approval.reason}</p><pre>{JSON.stringify(approval.arguments, null, 2)}</pre>
            <footer><button className="soft-button" onClick={() => { setView("runs"); void chooseRun(approval.runId); }}>查看 Run<ChevronRight size={12} /></button>{approval.status === "pending" && <div><button className="soft-button" disabled={actionBusy} onClick={() => void decide(approval.id, "rejected")}>拒绝</button><button className="primary-button" disabled={actionBusy} onClick={() => void decide(approval.id, "approved")}>允许执行</button></div>}</footer>
          </article>)}</div>
        </> : <>
          <div className="studio-content-heading"><div><span className="eyebrow">RUN OBSERVABILITY</span><h1>每一次回应，都有迹可循</h1><p>从固定版本、性格快照到真实模型流式输出，按序还原一次完整运行。</p></div><div className="run-metric"><Activity size={18} /><span><strong>{runs.length}</strong>最近运行</span></div></div>
          <div className="run-workspace">
            <div className="run-list-panel">
              <div className="run-list-heading"><strong>运行记录</strong><span>{runs.filter((run) => run.status === "succeeded").length} 已完成</span></div>
              <div className="run-list">{loading ? <p className="empty-copy">正在读取运行记录…</p> : runs.length === 0 ? <div className="empty-runs"><Activity size={28} /><strong>还没有 Run</strong><p>回到陪伴端发送一条消息，就能在这里看到完整事件链。</p><button onClick={() => onNavigate("/companion")}>发起第一次对话</button></div> : runs.map((run) => <button className={`run-list-item ${selected?.id === run.id ? "active" : ""}`} key={run.id} onClick={() => void chooseRun(run.id)}><div><span className={`run-status status-${run.status}`} /> <strong>{run.route?.handoff ? `${run.sessionAgentName} → ${run.agentName}` : run.agentName}</strong><span className={`run-state state-${run.status}`}>{statusText[run.status]}</span></div><p>{run.sessionTitle}</p><footer><span><UserRound size={11} />{run.userName}</span><time>{new Date(run.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</time></footer></button>)}</div>
            </div>

            <div className="run-detail-panel">
              {!selected ? <div className="empty-detail"><Layers3 size={36} /><h2>选择一次运行</h2><p>查看版本、输入输出与有序 RunEvent。</p></div> : <>
                <header className="run-detail-header"><div><span className="run-id">RUN · {selected.id}</span><h2>{selected.agentName}的一次陪伴</h2><p>{selected.userName} · {selected.sessionTitle}{selected.route?.handoff ? ` · 由${selected.sessionAgentName}会话发起` : ""} · {new Date(selected.createdAt).toLocaleString("zh-CN")}</p></div><div className="run-header-actions"><span className={`large-run-state state-${selected.status}`}>{selected.status === "succeeded" ? <CheckCircle2 size={16} /> : selected.status === "failed" ? <XCircle size={16} /> : <Clock3 size={16} />}{statusText[selected.status]}</span>{canResume && <button className="soft-button" disabled={actionBusy} onClick={() => void resumeSelected()}><Play size={12} />恢复执行</button>}{canCancel && <button className="soft-button danger-action" disabled={actionBusy} onClick={() => void cancelSelected()}><Square size={11} />停止运行</button>}</div></header>
                <div className="run-detail-scroll">
                  <section className="snapshot-section"><div className="detail-section-title"><span>01</span><div><h3>运行快照</h3><p>Run 创建时冻结，不随后续偏好修改变化</p></div></div><div className="snapshot-grid"><div><span>模型提供方</span><strong>{selected.modelProvider}</strong></div><div><span>模型</span><strong>{selected.modelName}</strong></div><div><span>AgentVersion</span><strong>{selected.agentVersionId}</strong></div><div><span>输入消息</span><strong>{selected.inputMessageId}</strong></div></div><div className="snapshot-profiles">{Object.entries(selected.effectiveProfile).map(([key, value]) => <div key={key}><span>{profileLabels[key]}</span><strong>{value}</strong><i><b style={{ width: `${value}%` }} /></i></div>)}</div>{selected.route && <article className="supervisor-route-card"><header><strong>Supervisor 专家路由</strong><span>{selected.route.handoff ? "已转接" : "保持当前"}</span></header><div className="route-agents"><span>{selected.route.fromAgent.name}</span><ChevronRight size={14} /><span>{selected.route.toAgent.name}</span><code>{selected.route.intent}</code></div><p>{selected.route.reason}</p><footer><span>{selected.route.supervisorId}</span><span>{selected.route.handoff ? "有界单跳 handoff" : "无 handoff"}</span></footer></article>}<div className="run-skill-snapshot"><div><Sparkles size={13} /><strong>本次命中 Skills</strong><span>{selected.skills.length}</span></div>{selected.skills.length === 0 ? <p>本次运行未命中灰度或已发布 Skill</p> : selected.skills.map((skill) => <details key={skill.skillVersionId}><summary><span>{skill.name} · v{skill.version}</span><code>{skill.status === "canary" ? `灰度 ${skill.rolloutPercent}%` : "已发布"}</code></summary><p>{skill.instructions}</p><small>{skill.slug} · {skill.skillVersionId}</small></details>)}</div>
                  <div className="run-memory-snapshot"><div><Heart size={13} /><strong>本次冻结记忆版本</strong><span>{selected.memories.length}</span></div>{selected.memories.length === 0 ? <p>本次运行未引用长期记忆</p> : selected.memories.map((memory) => <details key={`${memory.id}-${memory.version}`}><summary><span>v{memory.version} · {memory.content.slice(0, 40)}</span><code>{memory.id.slice(0, 8)}</code></summary><p>{memory.content}</p><small>内容哈希 {memory.contentHash.slice(0, 12)}… · 此快照不随后续修订变化</small></details>)}</div></section>
                  <section className="io-section"><div className="io-card user-input"><span>用户输入</span><p>{selected.input.content}</p></div><div className="io-card assistant-output"><span>结构化助手输出 {selected.output?.annotation && <em>#{selected.output.annotation}</em>}</span><p>{selected.output?.content ?? selected.error ?? "正在等待运行完成…"}</p><CitationCards citations={selected.output?.citations ?? []} /></div></section>
                  <section className="run-metrics-section"><div className="detail-section-title"><span>02</span><div><h3>模型指标归因</h3><p>来自每轮 model.usage 事件；模型未返回时显式标 N/A，不编造</p></div><button className="soft-button" disabled={actionBusy} onClick={() => void exportTrace()}><Activity size={13} />导出 OTLP 追踪文件</button></div>{traceNotice && <p className="inline-notice" role="status">{traceNotice}</p>}<div className="run-metric-grid"><div><span>输入 token</span><strong>{usageText(selected.usage.promptTokens)}</strong></div><div><span>输出 token</span><strong>{usageText(selected.usage.completionTokens)}</strong></div><div><span>模型延迟</span><strong>{selected.usage.latencyMs === null ? "N/A" : `${selected.usage.latencyMs} ms`}</strong></div><div><span>模型轮次</span><strong>{selected.usage.turnCount}</strong></div><div><span>参考成本</span><strong>{costText}</strong></div></div></section>
                  <section className="tool-trace-section"><div className="detail-section-title"><span>03</span><div><h3>工具调用与审批</h3><p>参数经 Zod 校验 · 成功结果按幂等键复用</p></div><span className="count-badge">{selected.toolCalls.length}</span></div><div className="tool-trace-list">{selected.toolCalls.length === 0 ? <p className="empty-copy">本次运行未调用工具</p> : selected.toolCalls.map((tool) => {
                    const approval = selected.approvals.find((item) => item.toolCallId === tool.id && item.status === "pending");
                    return <article className={`tool-trace-card tool-${tool.status}`} key={tool.id}><header><Wrench size={13} /><strong>{toolLabels[tool.name] ?? tool.name}</strong><code>{tool.name}</code><span>{toolStatusText[tool.status]}</span></header><pre>{JSON.stringify(tool.arguments, null, 2)}</pre>{tool.error && <p className="tool-error">{tool.error}</p>}{tool.result !== undefined && <details><summary>查看执行结果</summary><pre>{JSON.stringify(tool.result, null, 2)}</pre></details>}{approval && <footer><span>{approval.reason}</span><div><button className="soft-button" disabled={actionBusy} onClick={() => void decide(approval.id, "rejected")}>拒绝</button><button className="primary-button" disabled={actionBusy} onClick={() => void decide(approval.id, "approved")}>允许执行</button></div></footer>}</article>;
                  })}</div></section>
                  <section className="timeline-section"><div className="detail-section-title"><span>04</span><div><h3>事件时间线</h3><p>(runId, seq) 唯一排序 · 支持 SSE 重放</p></div><span className="count-badge">{selected.events.length}</span></div><div className="event-timeline">{selected.events.map((event) => <article className={`event-item event-${event.type.replace(".", "-")}`} key={event.id}><div className="event-rail"><span>{event.seq}</span><i /></div><div className="event-card"><header><strong>{eventTitle[event.type] ?? event.type}</strong><code>{event.type}</code><time>{new Date(event.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time></header><pre>{JSON.stringify(event.payload, null, 2)}</pre></div></article>)}</div></section>
                </div>
              </>}
            </div>
          </div>
        </>}
      </section>
    </div>
  </main>;
}
