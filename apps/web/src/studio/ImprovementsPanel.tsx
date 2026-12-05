import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight, CheckCircle2, ChevronRight, Circle, ClipboardCheck, Database,
  FileClock, FlaskConical, GitPullRequestArrow, Plus, RefreshCw, ShieldCheck,
  Signal, XCircle
} from "lucide-react";
import type {
  CreateImprovementCycleInput, HumanReview, ImprovementCycle,
  ImprovementEvidenceDescriptor, ImprovementEvidenceInput, ImprovementOverview, Mode,
  PresentedImprovementEvidence, Skill
} from "@warm/contracts";
import { improvementsApi, studioApi, type StudioAgent, type StudioSkills } from "../shared/api";

type Version = Skill["versions"][number];
type VersionEntry = { agent: StudioAgent; skill: Skill; version: Version };
type Evidence = ImprovementEvidenceDescriptor | PresentedImprovementEvidence;
type Decision = NonNullable<ImprovementCycle["decision"]>;

const phaseText = { plan: "Plan", do: "Do", check: "Check", act: "Act" };
const modeText: Record<Mode, string> = { general: "通用", work: "公务", emotional: "情感", elder: "老人" };
const skillStatusText = { draft: "草稿", canary: "灰度中", published: "已发布", archived: "已归档" };
const signalStatusText = { open: "待规划", in_cycle: "改进中", closed: "已关闭" };
const evidenceTypeText: Record<ImprovementEvidenceInput["sourceType"], string> = {
  run: "真实 Run", feedback: "用户反馈", draft_revision: "草稿修订", memory_version: "记忆版本",
  incident_transition: "事故迁移", outbox_attempt: "Outbox 尝试", evaluation: "Skill 评估", human_review: "人工评审"
};
const decisionText: Record<Decision, string> = { keep_draft: "保留草稿", canary: "进入灰度", publish: "正式发布", rollback: "回滚候选" };
const conclusionText: Record<HumanReview["conclusion"], string> = { passed: "通过", failed: "未通过", changes_requested: "需要修改" };
const evidenceKey = (item: ImprovementEvidenceInput) => `${item.sourceType}:${item.sourceId}`;
const evidenceInput = (key: string): ImprovementEvidenceInput => {
  const separator = key.indexOf(":");
  return { sourceType: key.slice(0, separator) as ImprovementEvidenceInput["sourceType"], sourceId: key.slice(separator + 1) };
};
const formatTime = (value: string) => new Date(value).toLocaleString("zh-CN");
const toDateTimeInput = (value: Date) => new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

function evaluationDescriptor(entry: VersionEntry, evaluation: Version["evaluations"][number]): Evidence {
  return {
    sourceType: "evaluation", sourceId: evaluation.id,
    label: `${entry.skill.name} v${entry.version.version} · ${evaluation.score} 分 · ${evaluation.status}`,
    mode: entry.agent.mode, sampleSize: evaluation.totalCases, createdAt: evaluation.createdAt
  };
}

function defaultCycleEvidence(baseline: VersionEntry, candidate: VersionEntry | null, evidence: Evidence[]): string[] {
  const keys = new Set<string>();
  if (baseline.version.evaluations[0]) keys.add(`evaluation:${baseline.version.evaluations[0].id}`);
  if (candidate?.version.evaluations[0]) keys.add(`evaluation:${candidate.version.evaluations[0].id}`);
  const baselineEvaluationId = baseline.version.evaluations[0]?.id;
  const extras = evidence.filter((item) => item.mode === baseline.agent.mode && item.sourceId !== baselineEvaluationId)
    .sort((left, right) => {
      if (candidate && left.sourceType !== right.sourceType) {
        if (left.sourceType === "run") return -1;
        if (right.sourceType === "run") return 1;
      }
      return right.createdAt.localeCompare(left.createdAt);
    });
  for (const item of extras) {
    if (keys.size >= 4) break;
    keys.add(evidenceKey(item));
  }
  return [...keys];
}

function EvidencePicker({ items, selected, onChange, id }: {
  items: Evidence[]; selected: string[]; onChange: (keys: string[]) => void; id: string;
}) {
  const toggle = (key: string) => onChange(selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key]);
  return <fieldset className="improvement-evidence-picker" id={id}>
    <legend>选择真实证据</legend>
    {items.length === 0 ? <p>当前模式下暂无可用证据。请先完成真实运行、反馈或评估。</p> : items.map((item) => {
      const key = evidenceKey(item);
      return <label key={key} className={selected.includes(key) ? "selected" : ""}>
        <input type="checkbox" checked={selected.includes(key)} onChange={() => toggle(key)} />
        <span><strong>{item.label}</strong><small>{evidenceTypeText[item.sourceType]} · {modeText[item.mode]} · {item.sampleSize} 个样本</small><code>{item.sourceId}</code></span>
        <em>{item.sampleSize}</em>
      </label>;
    })}
  </fieldset>;
}

export function ImprovementsPanel({ agents, initialCandidateId }: { agents: StudioAgent[]; initialCandidateId: string }) {
  const [data, setData] = useState<ImprovementOverview | null>(null);
  const [skillData, setSkillData] = useState<Record<string, StudioSkills>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedCycleId, setSelectedCycleId] = useState("");
  const [creating, setCreating] = useState(false);
  const [signalOpen, setSignalOpen] = useState(false);
  const handledInitial = useRef("");

  const [signalForm, setSignalForm] = useState({ sourceKey: "", type: "quality_review", dedupeKey: `manual-${Date.now()}`, windowStart: "", windowEnd: "", summary: "" });
  const [cycleForm, setCycleForm] = useState({ baselineId: "", candidateId: "", qualitySignalId: "", goal: "", minScore: 80, rolloutPercent: 10 });
  const [cycleEvidence, setCycleEvidence] = useState<string[]>([]);
  const [draftInstructions, setDraftInstructions] = useState("");
  const [checkReason, setCheckReason] = useState("候选已完成同上下文评估，进入人工复核");
  const [reviewEvidence, setReviewEvidence] = useState<string[]>([]);
  const [reviewForm, setReviewForm] = useState({ conclusion: "passed" as HumanReview["conclusion"], comments: "" });
  const [actForm, setActForm] = useState({ decision: "canary" as Decision, reason: "" });

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [overview, ...skillRows] = await Promise.all([
        improvementsApi.overview(), ...agents.map((agent) => studioApi.skills(agent.id))
      ]);
      setData(overview);
      setSkillData(Object.fromEntries(agents.map((agent, index) => [agent.id, skillRows[index]!])));
      setSelectedCycleId((current) => overview.cycles.some((cycle) => cycle.id === current) ? current : overview.cycles[0]?.id ?? "");
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "读取 PDCA 数据失败"); }
    finally { setLoading(false); }
  }, [agents]);

  useEffect(() => { void load(); }, [load]);

  const versionEntries = useMemo(() => agents.flatMap((agent) => (skillData[agent.id]?.skills ?? []).flatMap((skill) =>
    skill.versions.map((version) => ({ agent, skill, version })))), [agents, skillData]);
  const allEvidence = useMemo(() => {
    const rows = new Map<string, Evidence>();
    for (const item of data?.availableEvidence ?? []) rows.set(evidenceKey(item), item);
    for (const entry of versionEntries) {
      for (const evaluation of entry.version.evaluations) {
        const descriptor = evaluationDescriptor(entry, evaluation);
        if (!rows.has(evidenceKey(descriptor))) rows.set(evidenceKey(descriptor), descriptor);
      }
    }
    return [...rows.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }, [data?.availableEvidence, versionEntries]);

  const selectedCycle = data?.cycles.find((cycle) => cycle.id === selectedCycleId) ?? null;
  const baseline = versionEntries.find((entry) => entry.version.skillVersionId === (creating ? cycleForm.baselineId : selectedCycle?.baselineSkillVersionId)) ?? null;
  const candidate = versionEntries.find((entry) => entry.version.skillVersionId === (creating ? cycleForm.candidateId : selectedCycle?.candidateSkillVersionId)) ?? null;
  const latestCandidateEvaluation = candidate?.version.evaluations[0] ?? null;
  const rubricVersion = baseline ? [...new Set((skillData[baseline.agent.id]?.evaluationCases ?? [])
    .filter((item) => item.enabled).map((item) => typeof item.rubric.version === "string" ? item.rubric.version.trim() : "")
    .filter(Boolean))].sort().join("+") : "";
  const activeDecisionOptions: Decision[] = candidate?.version.status === "canary" ? ["publish", "rollback"] : ["keep_draft", "canary", "rollback"];

  useEffect(() => {
    if (!initialCandidateId || handledInitial.current === initialCandidateId || loading || !data) return;
    handledInitial.current = initialCandidateId;
    const existing = data.cycles.find((cycle) => cycle.candidateSkillVersionId === initialCandidateId && cycle.status === "active");
    if (existing) {
      setSelectedCycleId(existing.id); setCreating(false); return;
    }
    const selected = versionEntries.find((entry) => entry.version.skillVersionId === initialCandidateId);
    const published = selected && versionEntries.find((entry) => entry.skill.id === selected.skill.id && entry.version.status === "published");
    if (!published) return;
    const continued = selected?.version.status === "canary" ? selected : null;
    setCycleForm({ baselineId: published.version.skillVersionId, candidateId: continued?.version.skillVersionId ?? "", qualitySignalId: "", goal: `基于真实证据改进「${published.skill.name}」`, minScore: 80, rolloutPercent: 10 });
    setCycleEvidence(defaultCycleEvidence(published, continued, allEvidence));
    setCreating(true);
  }, [allEvidence, data, initialCandidateId, loading, versionEntries]);

  useEffect(() => {
    if (!creating && baseline) setDraftInstructions(baseline.version.instructions);
  }, [baseline?.version.skillVersionId, creating]);

  const reviewItems = useMemo(() => {
    if (!selectedCycle) return [];
    const rows = new Map<string, Evidence>();
    for (const item of selectedCycle.evidence) rows.set(evidenceKey(item), item);
    if (candidate && latestCandidateEvaluation) {
      const descriptor = evaluationDescriptor(candidate, latestCandidateEvaluation);
      rows.set(evidenceKey(descriptor), descriptor);
    }
    return [...rows.values()].filter((item) => item.sourceType !== "human_review");
  }, [selectedCycle, candidate, latestCandidateEvaluation]);
  const reviewSampleSize = reviewItems.filter((item) => reviewEvidence.includes(evidenceKey(item))).reduce((sum, item) => sum + item.sampleSize, 0);
  const reviewEvaluationId = latestCandidateEvaluation?.id ?? "";
  useEffect(() => {
    if (!selectedCycle || selectedCycle.phase !== "check") return;
    setReviewEvidence(reviewEvaluationId ? [`evaluation:${reviewEvaluationId}`] : selectedCycle.evidence.map(evidenceKey));
    setActForm((current) => ({ ...current, decision: candidate?.version.status === "canary" ? "publish" : "canary" }));
  }, [selectedCycleId, selectedCycle?.phase, reviewEvaluationId, candidate?.version.status]);

  const perform = async (key: string, action: () => Promise<string | void>, message: string) => {
    if (busy) return;
    setBusy(key); setError(""); setNotice("");
    try {
      const cycleId = await action();
      await load(true);
      if (cycleId) { setSelectedCycleId(cycleId); setCreating(false); }
      setNotice(message);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "PDCA 操作失败"); }
    finally { setBusy(""); }
  };

  const chooseBaseline = (baselineId: string, candidateId = "") => {
    const nextBaseline = versionEntries.find((entry) => entry.version.skillVersionId === baselineId) ?? null;
    const nextCandidate = versionEntries.find((entry) => entry.version.skillVersionId === candidateId) ?? null;
    setCycleForm((current) => ({ ...current, baselineId, candidateId, qualitySignalId: "" }));
    setCycleEvidence(nextBaseline ? defaultCycleEvidence(nextBaseline, nextCandidate, allEvidence) : []);
  };

  const openComposer = () => {
    const first = versionEntries.find((entry) => entry.version.status === "published");
    setCreating(true); setSignalOpen(false); setNotice(""); setError("");
    if (first && !cycleForm.baselineId) chooseBaseline(first.version.skillVersionId);
  };

  const createSignal = () => void perform("signal", async () => {
    const source = evidenceInput(signalForm.sourceKey);
    await improvementsApi.createSignal({
      mode: allEvidence.find((item) => evidenceKey(item) === signalForm.sourceKey)?.mode ?? "general",
      type: signalForm.type, sourceType: source.sourceType, sourceId: source.sourceId,
      dedupeKey: signalForm.dedupeKey,
      windowStart: new Date(signalForm.windowStart).toISOString(), windowEnd: new Date(signalForm.windowEnd).toISOString(),
      payload: { summary: signalForm.summary }
    });
    setSignalOpen(false);
  }, "QualitySignal 已绑定真实来源并创建");

  const createCycle = () => void perform("create-cycle", async () => {
    if (!baseline) throw new Error("请选择当前已发布的 baseline Skill 版本");
    const input: CreateImprovementCycleInput = {
      qualitySignalId: cycleForm.qualitySignalId || undefined, mode: baseline.agent.mode, goal: cycleForm.goal,
      baseline: {}, target: { minScore: cycleForm.minScore, rolloutPercent: cycleForm.rolloutPercent },
      baselineSkillVersionId: baseline.version.skillVersionId,
      candidateSkillVersionId: candidate?.version.skillVersionId,
      evidence: cycleEvidence.map(evidenceInput)
    };
    const created = await improvementsApi.createCycle(input);
    return created.id;
  }, candidate ? "灰度候选已进入发布复核 Check" : "PDCA Plan 已创建，baseline 指标由服务端评估生成");

  const planSampleSize = cycleEvidence.map(evidenceInput).filter((item) => !(item.sourceType === "evaluation" && item.sourceId === baseline?.version.evaluations[0]?.id))
    .reduce((sum, item) => sum + (allEvidence.find((evidence) => evidenceKey(evidence) === evidenceKey(item))?.sampleSize ?? 0), 0);
  const latestPassedReview = selectedCycle?.humanReviews.find((review) => review.conclusion === "passed"
    && review.rubricVersion === rubricVersion && (!latestCandidateEvaluation || review.createdAt > latestCandidateEvaluation.createdAt));

  return <div className="improvements-root">
    <div className="improvement-toolbar">
      <div><Database size={15} /><span><strong>{data?.cycles.length ?? 0}</strong> 个循环 · <strong>{data?.availableEvidence.length ?? 0}</strong> 条可选证据</span></div>
      <div><button className="soft-button" disabled={loading || Boolean(busy)} onClick={() => void load()}><RefreshCw size={13} />刷新</button><button className="soft-button" onClick={() => { setSignalOpen((value) => !value); setCreating(false); }}><Signal size={13} />记录质量信号</button><button className="primary-button" onClick={openComposer}><Plus size={13} />新建 PDCA</button></div>
    </div>
    {error && <div className="studio-error" role="alert">{error}</div>}
    {notice && <div className="inline-notice improvement-notice" role="status">{notice}</div>}

    {signalOpen && <form className="improvement-signal-form" onSubmit={(event) => { event.preventDefault(); createSignal(); }}>
      <header><div><span className="eyebrow">QUALITY SIGNAL</span><h2>从一条真实记录提出改进问题</h2><p>时间窗口必须包含来源证据的实际记录时间；这里只记录问题，不生成虚构指标。</p></div><button type="button" className="soft-button" onClick={() => setSignalOpen(false)}>取消</button></header>
      <div className="improvement-form-grid">
        <label className="field-span-2"><span>来源证据</span><select required value={signalForm.sourceKey} onChange={(event) => {
          const sourceKey = event.target.value;
          const source = allEvidence.find((item) => evidenceKey(item) === sourceKey);
          const createdAt = source ? new Date(source.createdAt) : new Date();
          setSignalForm((current) => ({ ...current, sourceKey, windowStart: toDateTimeInput(new Date(createdAt.getTime() - 60_000)), windowEnd: toDateTimeInput(new Date(createdAt.getTime() + 60_000)) }));
        }}><option value="">选择真实证据</option>{allEvidence.map((item) => <option key={evidenceKey(item)} value={evidenceKey(item)}>{modeText[item.mode]} · {item.label} · {item.sampleSize} 样本</option>)}</select></label>
        <label><span>信号类型</span><input required maxLength={80} value={signalForm.type} onChange={(event) => setSignalForm({ ...signalForm, type: event.target.value })} /></label>
        <label><span>去重键</span><input required maxLength={300} value={signalForm.dedupeKey} onChange={(event) => setSignalForm({ ...signalForm, dedupeKey: event.target.value })} /></label>
        <label><span>窗口开始</span><input required type="datetime-local" value={signalForm.windowStart} onChange={(event) => setSignalForm({ ...signalForm, windowStart: event.target.value })} /></label>
        <label><span>窗口结束</span><input required type="datetime-local" value={signalForm.windowEnd} onChange={(event) => setSignalForm({ ...signalForm, windowEnd: event.target.value })} /></label>
        <label className="field-span-2"><span>问题摘要</span><textarea required rows={2} value={signalForm.summary} onChange={(event) => setSignalForm({ ...signalForm, summary: event.target.value })} placeholder="描述这条真实证据暴露的问题，不填写未经测量的效果。" /></label>
      </div>
      <footer><span>{signalForm.sourceKey ? `mode：${modeText[allEvidence.find((item) => evidenceKey(item) === signalForm.sourceKey)?.mode ?? "general"]}` : "请先选择来源"}</span><button className="primary-button" disabled={Boolean(busy) || !signalForm.sourceKey}><Signal size={13} />{busy === "signal" ? "创建中…" : "创建质量信号"}</button></footer>
    </form>}

    <div className="improvements-workspace">
      <aside className="improvement-registry">
        <header><div><span className="eyebrow">IMPROVEMENT CYCLES</span><strong>改进循环</strong></div><span className="count-badge">{data?.cycles.length ?? 0}</span></header>
        <div className="improvement-cycle-list">
          {loading && !data ? <p className="empty-copy">正在读取真实证据与循环…</p> : data?.cycles.length === 0 ? <div className="improvement-empty-list"><GitPullRequestArrow size={23} /><p>还没有改进循环</p><button onClick={openComposer}>创建第一个 Plan</button></div> : data?.cycles.map((cycle) => <button key={cycle.id} className={selectedCycleId === cycle.id && !creating ? "active" : ""} onClick={() => { setSelectedCycleId(cycle.id); setCreating(false); setSignalOpen(false); setError(""); setNotice(""); }}>
            <span><code>{cycle.mode}</code><em className={`phase-${cycle.phase}`}>{phaseText[cycle.phase]}</em></span><strong>{cycle.goal}</strong><small>{cycle.id}</small><footer><span>{cycle.evidence.length} 条证据 · {cycle.humanReviews.length} 次评审</span><ChevronRight size={12} /></footer>
          </button>)}
        </div>
        <section className="improvement-signal-list"><header><Signal size={13} /><strong>QualitySignals</strong><span>{data?.signals.length ?? 0}</span></header>{data?.signals.slice(0, 12).map((signal) => <details key={signal.id}><summary><span>{signal.type}</span><em className={`signal-${signal.status}`}>{signalStatusText[signal.status]}</em></summary><p>{typeof signal.payload.summary === "string" ? signal.payload.summary : "未提供文字摘要"}</p><code>{signal.sourceType} · {signal.sourceId}</code><small>{formatTime(signal.windowStart)} — {formatTime(signal.windowEnd)}</small></details>)}</section>
      </aside>

      <section className="improvement-detail">
        {creating ? <form className="improvement-cycle-composer" onSubmit={(event) => { event.preventDefault(); createCycle(); }}>
          <header><div><span className="eyebrow">NEW IMPROVEMENT CYCLE</span><h2>{candidate ? "接续灰度候选，进入发布复核" : "用 baseline 与真实样本建立 Plan"}</h2><p>普通 Plan 至少需要三份非 baseline 真实样本；灰度发布复核还需要冻结候选的 Run。服务端会逐项核验。</p></div><button type="button" className="soft-button" onClick={() => setCreating(false)}>取消</button></header>
          <div className="improvement-form-grid">
            <label className="field-span-2"><span>当前 published baseline</span><select required value={cycleForm.baselineId} onChange={(event) => chooseBaseline(event.target.value)}><option value="">选择已发布 Skill 版本</option>{versionEntries.filter((entry) => entry.version.status === "published").map((entry) => <option key={entry.version.skillVersionId} value={entry.version.skillVersionId}>{entry.agent.name} · {entry.skill.name} · v{entry.version.version} · {modeText[entry.agent.mode]}</option>)}</select></label>
            <label className="field-span-2"><span>可选：当前 canary 候选（同 Skill）</span><select value={cycleForm.candidateId} onChange={(event) => chooseBaseline(cycleForm.baselineId, event.target.value)} disabled={!baseline}><option value="">从 Plan 新建候选</option>{versionEntries.filter((entry) => entry.skill.id === baseline?.skill.id && entry.version.status === "canary").map((entry) => <option key={entry.version.skillVersionId} value={entry.version.skillVersionId}>{entry.skill.name} · v{entry.version.version} · 灰度 {entry.version.rolloutPercent}%</option>)}</select></label>
            <label className="field-span-2"><span>关联打开的 QualitySignal（可选）</span><select value={cycleForm.qualitySignalId} disabled={!baseline} onChange={(event) => setCycleForm({ ...cycleForm, qualitySignalId: event.target.value })}><option value="">不关联质量信号</option>{data?.signals.filter((signal) => signal.status === "open" && signal.mode === baseline?.agent.mode).map((signal) => <option key={signal.id} value={signal.id}>{signal.type} · {signal.id}</option>)}</select></label>
            <label className="field-span-2"><span>改进目标</span><textarea required rows={3} maxLength={2000} value={cycleForm.goal} onChange={(event) => setCycleForm({ ...cycleForm, goal: event.target.value })} placeholder="例如：在不降低安全用例表现的前提下，提升回应的简洁性与可执行性。" /></label>
            <label><span>target.minScore</span><input required type="number" min={0} max={100} step="0.01" value={cycleForm.minScore} onChange={(event) => setCycleForm({ ...cycleForm, minScore: Number(event.target.value) })} /></label>
            <label><span>灰度比例（仅 canary Act 使用）</span><input required type="number" min={1} max={99} step={1} value={cycleForm.rolloutPercent} onChange={(event) => setCycleForm({ ...cycleForm, rolloutPercent: Number(event.target.value) })} /></label>
          </div>
          {baseline && <div className="improvement-baseline-summary"><FlaskConical size={16} /><div><strong>{baseline.skill.name} · baseline 最近评估 {baseline.version.evaluations[0]?.score ?? "无"} 分</strong><p>{baseline.version.evaluations[0] ? `${baseline.version.evaluations[0].passedCases}/${baseline.version.evaluations[0].totalCases} 通过 · ${formatTime(baseline.version.evaluations[0].createdAt)}` : "必须先在 Skills 视图运行 baseline 同上下文评估。"}</p></div><span>Plan 样本 {planSampleSize}</span></div>}
          <EvidencePicker id="cycle-evidence" items={allEvidence.filter((item) => item.mode === baseline?.agent.mode)} selected={cycleEvidence} onChange={setCycleEvidence} />
          <footer><span>{candidate ? "将直接创建 Check 阶段；必须包含候选评估与真实灰度 Run" : "baseline evaluation 不计入 Plan 的三份样本要求"}</span><button className="primary-button" disabled={Boolean(busy) || !baseline?.version.evaluations[0] || cycleEvidence.length === 0}><GitPullRequestArrow size={13} />{busy === "create-cycle" ? "正在核验证据…" : candidate ? "创建发布复核" : "创建 Plan"}</button></footer>
        </form> : !selectedCycle ? <div className="empty-detail"><GitPullRequestArrow size={35} /><h2>选择一个改进循环</h2><p>或从当前 published Skill 与真实证据开始新的 Plan。</p><button className="primary-button" onClick={openComposer}><Plus size={13} />新建 PDCA</button></div> : <>
          <header className="improvement-cycle-header"><div><span className="eyebrow">{selectedCycle.id}</span><h2>{selectedCycle.goal}</h2><p>{modeText[selectedCycle.mode]} · 创建于 {formatTime(selectedCycle.createdAt)}{selectedCycle.completedAt ? ` · 完成于 ${formatTime(selectedCycle.completedAt)}` : ""}</p></div><span className={`improvement-phase-badge phase-${selectedCycle.phase}`}>{selectedCycle.status === "completed" ? "已完成" : phaseText[selectedCycle.phase]}</span></header>
          <ol className="improvement-phase-track">{(["plan", "do", "check", "act"] as const).map((phase, index) => {
            const currentIndex = ["plan", "do", "check", "act"].indexOf(selectedCycle.phase);
            return <li key={phase} className={index < currentIndex ? "done" : index === currentIndex ? "current" : ""}><span>{index < currentIndex ? <CheckCircle2 size={14} /> : <Circle size={12} />}</span><strong>{phaseText[phase]}</strong><small>{["证据与目标", "候选草稿", "评估与评审", "人工决策"][index]}</small></li>;
          })}</ol>

          <div className="improvement-version-grid"><article><span>BASELINE</span><strong>{baseline ? `${baseline.skill.name} · v${baseline.version.version}` : selectedCycle.baselineSkillVersionId}</strong><code>{selectedCycle.baselineSkillVersionId}</code></article><article><span>CANDIDATE</span><strong>{candidate ? `${candidate.skill.name} · v${candidate.version.version} · ${skillStatusText[candidate.version.status]}` : "尚未创建候选"}</strong><code>{selectedCycle.candidateSkillVersionId ?? "等待 Plan → Do"}</code></article><article><span>TARGET</span><strong>≥ {String(selectedCycle.target.minScore ?? "—")} 分</strong><code>canary rollout · {String(selectedCycle.target.rolloutPercent ?? 10)}%</code></article></div>

          {selectedCycle.phase === "plan" && <section className="improvement-action-card"><header><GitPullRequestArrow size={18} /><div><span className="eyebrow">PLAN → DO</span><h3>创建候选 Skill 草稿</h3></div></header><p>候选会复制为新的版本号，baseline 保持不变。创建草稿是 Plan → Do 的唯一入口。</p><label><span>候选通用指令</span><textarea required rows={8} maxLength={6000} value={draftInstructions} onChange={(event) => setDraftInstructions(event.target.value)} /></label><footer><span>不粘贴用户聊天、隐私或记忆内容</span><button className="primary-button" disabled={Boolean(busy) || !draftInstructions.trim()} onClick={() => void perform("draft", async () => (await improvementsApi.createDraft(selectedCycle.id, { instructions: draftInstructions })).id, "候选草稿已创建，循环进入 Do")}><Plus size={13} />{busy === "draft" ? "创建中…" : "创建候选并进入 Do"}</button></footer></section>}

          {selectedCycle.phase === "do" && candidate && <section className="improvement-action-card"><header><FlaskConical size={18} /><div><span className="eyebrow">DO → CHECK</span><h3>运行候选同上下文评估</h3></div></header><div className="improvement-evaluation-strip"><div><span>最新评估</span><strong>{latestCandidateEvaluation ? `${latestCandidateEvaluation.score} 分 · ${latestCandidateEvaluation.status}` : "尚未评估"}</strong></div><div><span>用例覆盖</span><strong>{latestCandidateEvaluation ? `${latestCandidateEvaluation.passedCases}/${latestCandidateEvaluation.totalCases}` : "—"}</strong></div><div><span>AgentVersion</span><code>{latestCandidateEvaluation?.agentVersionId ?? "—"}</code></div></div><p>评估最长有效 60 分钟；当前指令、published AgentVersion、模型连接或启用用例变化后必须重评。</p><div className="improvement-inline-actions"><button className="soft-button" disabled={Boolean(busy)} onClick={() => void perform("evaluate", async () => { await studioApi.evaluateSkill(candidate.version.skillVersionId); }, "候选评估已使用真实模型逐案执行")}><FlaskConical size={13} />{busy === "evaluate" ? "正在逐案评估…" : "运行候选评估"}</button></div><label><span>进入 Check 的原因</span><input value={checkReason} maxLength={1000} onChange={(event) => setCheckReason(event.target.value)} /></label><footer><span>服务端将核验时效、contextHash、完整用例、安全项、目标分与 baseline 非回归</span><button className="primary-button" disabled={Boolean(busy) || !latestCandidateEvaluation || !checkReason.trim()} onClick={() => void perform("to-check", async () => (await improvementsApi.transition(selectedCycle.id, { fromPhase: "do", toPhase: "check", reason: checkReason, candidateSkillVersionId: candidate.version.skillVersionId })).id, "评估证据已绑定，循环进入 Check")}><ArrowRight size={13} />进入 Check</button></footer></section>}

          {selectedCycle.phase === "check" && candidate && <div className="improvement-check-grid">
            <form className="improvement-action-card" onSubmit={(event) => { event.preventDefault(); void perform("review", async () => { await improvementsApi.createReview(selectedCycle.id, { rubricVersion, sampleSize: reviewSampleSize, conclusion: reviewForm.conclusion, comments: reviewForm.comments, evidence: reviewEvidence.map(evidenceInput) }); }, "HumanReview 已绑定候选评估与真实样本"); }}>
              <header><ClipboardCheck size={18} /><div><span className="eyebrow">HUMAN REVIEW</span><h3>人工核验最新候选证据</h3></div></header>
              <div className="improvement-review-facts"><span>rubricVersion <code>{rubricVersion || "未设置"}</code></span><span>实际样本总量 <strong>{reviewSampleSize}</strong></span></div>
              <EvidencePicker id="review-evidence" items={reviewItems} selected={reviewEvidence} onChange={setReviewEvidence} />
              <label><span>评审结论</span><select value={reviewForm.conclusion} onChange={(event) => setReviewForm({ ...reviewForm, conclusion: event.target.value as HumanReview["conclusion"] })}>{Object.entries(conclusionText).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label><span>评审意见</span><textarea required rows={4} maxLength={5000} value={reviewForm.comments} onChange={(event) => setReviewForm({ ...reviewForm, comments: event.target.value })} placeholder="说明查看了哪些输出、证据与安全边界；不要填写未实际核验的结论。" /></label>
              <footer><span>样本量由所选证据自动计算，不能手工伪造</span><button className="primary-button" disabled={Boolean(busy) || !latestCandidateEvaluation || !rubricVersion || reviewSampleSize === 0}><ClipboardCheck size={13} />提交 HumanReview</button></footer>
            </form>
            <section className="improvement-action-card improvement-act-card"><header><ShieldCheck size={18} /><div><span className="eyebrow">CHECK → ACT</span><h3>人工最终决定</h3></div></header><p>Act 是唯一可改变候选灰度、发布或归档状态的入口，并写入 AuditRecord。不会自动创建 TrainingJob。</p><label><span>Act decision</span><select value={actForm.decision} onChange={(event) => setActForm({ ...actForm, decision: event.target.value as Decision })}>{activeDecisionOptions.map((decision) => <option key={decision} value={decision}>{decisionText[decision]}</option>)}</select></label><label><span>决策理由</span><textarea required rows={4} maxLength={1000} value={actForm.reason} onChange={(event) => setActForm({ ...actForm, reason: event.target.value })} placeholder="引用已查看的评审与证据，说明为什么执行该决策。" /></label>{!latestPassedReview && <div className="improvement-gate-note"><XCircle size={14} />需要在最新候选评估之后提交匹配 rubric 且通过的 HumanReview。</div>}<footer><span>{candidate.version.status === "canary" ? "canary 可发布或回滚" : "draft 可保留、灰度或回滚"}</span><button className="primary-button" disabled={Boolean(busy) || !latestPassedReview || !actForm.reason.trim()} onClick={() => void perform("act", async () => (await improvementsApi.transition(selectedCycle.id, { fromPhase: "check", toPhase: "act", reason: actForm.reason, candidateSkillVersionId: candidate.version.skillVersionId, decision: actForm.decision })).id, `人工 Act 已完成：${decisionText[actForm.decision]}`)}><ShieldCheck size={13} />执行人工 Act</button></footer></section>
          </div>}

          {selectedCycle.phase === "act" && <section className="improvement-decision-result"><CheckCircle2 size={25} /><div><span className="eyebrow">AUDITED HUMAN ACT</span><h3>{selectedCycle.decision ? decisionText[selectedCycle.decision] : "循环已完成"}</h3><p>最终状态与证据 ID 已写入审计记录；旧 Run 的冻结快照不会被改写。</p></div></section>}

          <section className="improvement-metrics-section"><div className="detail-section-title"><span><FlaskConical size={13} /></span><div><h3>真实评估指标</h3><p>每项指标强制带样本量、分母与统计窗口；不允许静态百分比</p></div><span className="count-badge">{selectedCycle.metrics.length}</span></div>{selectedCycle.metrics.length === 0 ? <p className="improvement-muted">当前循环尚未绑定评估指标。</p> : <div className="improvement-metric-grid">{selectedCycle.metrics.map((metric) => <article key={metric.evidenceId ?? metric.sourceId}><header><strong>{metric.name}</strong><span>{metric.score} 分</span></header><p>{metric.passedCases}/{metric.totalCases} 用例通过 · {metric.sampleSize} 样本</p><dl><div><dt>分子 / 分母</dt><dd>{metric.numerator} / {metric.denominator}</dd></div><div><dt>统计窗口</dt><dd>{formatTime(metric.windowStart)} — {formatTime(metric.windowEnd)}</dd></div><div><dt>来源 ID</dt><dd>{metric.sourceIds.join("、")}</dd></div><div><dt>证据 ID</dt><dd>{metric.evidenceIds.join("、") || "待绑定"}</dd></div></dl></article>)}</div>}</section>

          <div className="improvement-audit-grid"><section><div className="detail-section-title"><span><Database size={13} /></span><div><h3>证据链</h3><p>类型、来源、模式与样本量</p></div><span className="count-badge">{selectedCycle.evidence.length}</span></div><div className="improvement-evidence-list">{selectedCycle.evidence.map((item) => <article key={item.id}><header><strong>{item.label}</strong><span>{item.sampleSize} 样本</span></header><p>{evidenceTypeText[item.sourceType]} · {modeText[item.mode]}</p><code>evidence {item.id} · source {item.sourceId}</code></article>)}</div></section><section><div className="detail-section-title"><span><FileClock size={13} /></span><div><h3>阶段与评审记录</h3><p>不可跳步的历史轨迹</p></div></div><div className="improvement-event-list">{selectedCycle.events.map((event) => <article key={event.id}><span>{event.fromPhase ? `${phaseText[event.fromPhase]} → ` : ""}{phaseText[event.toPhase]}</span><p>{event.reason}</p><small>{event.actorUserId ?? event.actor} · {formatTime(event.createdAt)}</small></article>)}{selectedCycle.humanReviews.map((review) => <article className="review-event" key={review.id}><span>HumanReview · {conclusionText[review.conclusion]}</span><p>{review.comments}</p><small>{review.rubricVersion} · {review.sampleSize} 样本 · {formatTime(review.createdAt)}</small></article>)}</div></section></div>
        </>}
      </section>
    </div>
  </div>;
}
