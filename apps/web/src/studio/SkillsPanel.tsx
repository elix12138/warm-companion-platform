import { useCallback, useEffect, useState } from "react";
import { BookOpenCheck, CheckCircle2, ChevronRight, FlaskConical, GitPullRequestArrow, History, Plus, Save, Sparkles, TrendingDown, TrendingUp, XCircle } from "lucide-react";
import { studioApi, type CreateSkillInput, type SkillRegressionReport, type StudioSkills } from "../shared/api";

const emptyForm: CreateSkillInput = { slug: "", name: "", description: "", instructions: "" };
const statusText = { draft: "草稿", canary: "灰度中", published: "已发布", archived: "已归档" };
const sourceText = { manual: "人工创建", feedback: "反馈学习" };

export function SkillsPanel({ agentId, agentName, onOpenImprovements }: {
  agentId: string; agentName: string; onOpenImprovements: (skillVersionId: string) => void;
}) {
  const [data, setData] = useState<StudioSkills>({ skills: [], evaluationCases: [] });
  const [skillId, setSkillId] = useState("");
  const [versionId, setVersionId] = useState("");
  const [instructions, setInstructions] = useState("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<CreateSkillInput>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [regression, setRegression] = useState<SkillRegressionReport | null>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const result = await studioApi.skills(agentId);
      setData(result);
      setSkillId((current) => result.skills.some((skill) => skill.id === current) ? current : result.skills[0]?.id ?? "");
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "读取 Skills 失败"); }
    finally { setLoading(false); }
  }, [agentId]);

  useEffect(() => {
    setSkillId(""); setVersionId(""); setCreating(false); setNotice("");
    void load();
  }, [load]);

  const skill = data.skills.find((item) => item.id === skillId);
  const version = skill?.versions.find((item) => item.skillVersionId === versionId) ?? skill?.versions[0];

  useEffect(() => {
    if (version && version.skillVersionId !== versionId) setVersionId(version.skillVersionId);
    if (!version) setVersionId("");
  }, [version, versionId]);
  useEffect(() => {
    setInstructions(version?.instructions ?? "");
  }, [version?.skillVersionId, version?.instructions]);

  // 加载回归报告（每次切换版本或评估完成后重新拉）
  useEffect(() => {
    if (!version?.skillVersionId) { setRegression(null); return; }
    let cancelled = false;
    studioApi.skillEvaluationHistory(version.skillVersionId)
      .then((report) => { if (!cancelled) setRegression(report); })
      .catch(() => { if (!cancelled) setRegression(null); });
    return () => { cancelled = true; };
  }, [version?.skillVersionId]);

  const perform = async (key: string, action: () => Promise<void>, message: string) => {
    if (busy) return;
    setBusy(key); setError(""); setNotice("");
    try { await action(); await load(true); setNotice(message); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Skill 操作失败"); }
    finally { setBusy(""); }
  };

  const saveDraft = async () => {
    if (!version || instructions.trim() === version.instructions) return;
    await studioApi.patchSkillVersion(version.skillVersionId, { instructions });
  };
  const evaluate = () => version && void perform(`evaluate-${version.skillVersionId}`, async () => {
    await saveDraft();
    await studioApi.evaluateSkill(version.skillVersionId);
  }, "评估已完成，结果来自当前发布 AgentVersion 对应模型");
  const create = () => void perform("create", async () => {
    const created = await studioApi.createSkill(agentId, form);
    setSkillId(created.id); setVersionId(created.versions[0]?.skillVersionId ?? "");
    setForm(emptyForm); setCreating(false);
  }, "Skill 草稿已创建，请在 PDCA 循环中绑定证据并评估");

  const dirty = version?.status === "draft" && instructions.trim() !== version.instructions;
  const latestEvaluation = version?.evaluations[0];
  const enabledCases = data.evaluationCases.filter((item) => item.enabled);

  return <div className="skills-workspace">
    <aside className="skills-list-panel">
      <header><div><span className="eyebrow">SKILL REGISTRY</span><strong>{agentName}的能力</strong></div><button className="icon-button" title="新建 Skill" aria-label="新建 Skill" onClick={() => setCreating(true)}><Plus size={16} /></button></header>
      <div className="skills-list">
        {loading ? <p className="empty-copy">正在读取 Skills…</p> : data.skills.length === 0 ? <div className="empty-copy">还没有 Skill，请创建一个通用能力草稿。</div> : data.skills.map((item) => {
          const latest = item.versions[0];
          return <button key={item.id} className={skill?.id === item.id && !creating ? "active" : ""} onClick={() => { setSkillId(item.id); setVersionId(item.versions[0]?.skillVersionId ?? ""); setCreating(false); setError(""); setNotice(""); }}>
            <span className="skill-list-icon"><Sparkles size={15} /></span><span><strong>{item.name}</strong><small>{item.slug}</small><em>{latest ? `${statusText[latest.status]} · v${latest.version}` : "无版本"}</em></span><ChevronRight size={13} />
          </button>;
        })}
      </div>
      <footer><BookOpenCheck size={14} /><span>{enabledCases.length} 个启用评估用例</span></footer>
    </aside>

    <section className="skill-detail-panel">
      {error && <div className="studio-error">{error}</div>}
      {notice && <div className="inline-notice skill-notice">{notice}</div>}
      {creating ? <form className="skill-create-form" onSubmit={(event) => { event.preventDefault(); create(); }}>
        <header><div><span className="eyebrow">NEW SKILL DRAFT</span><h2>创建通用能力草稿</h2><p>只编写可复用指令，不粘贴用户聊天、隐私或记忆内容。</p></div><button type="button" className="soft-button" onClick={() => setCreating(false)}>取消</button></header>
        <div className="skill-form-grid"><label><span>显示名称</span><input required maxLength={60} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：简洁回应" /></label><label><span>唯一标识 slug</span><input required pattern="[a-z][a-z0-9-]{1,49}" value={form.slug} onChange={(event) => setForm({ ...form, slug: event.target.value })} placeholder="concise-response" /></label></div>
        <label><span>用途说明</span><input required maxLength={300} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="说明何时使用这项能力，以及它不能做什么" /></label>
        <label><span>通用 Skill 指令</span><textarea required maxLength={6000} rows={9} value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} placeholder="先理解用户，再按约定风格回应；不得覆盖系统安全边界……" /></label>
        <footer><span>创建后状态为草稿，不会直接影响线上 Run。</span><button className="primary-button" disabled={Boolean(busy)}><Plus size={13} />{busy === "create" ? "创建中…" : "创建草稿"}</button></footer>
      </form> : !skill || !version ? <div className="empty-detail"><Sparkles size={35} /><h2>选择或创建一个 Skill</h2><p>反馈学习候选与人工草稿都会在这里接受相同的评估和发布门禁。</p><button className="primary-button" onClick={() => setCreating(true)}><Plus size={13} />新建 Skill</button></div> : <>
        <header className="skill-detail-header"><div><div className="skill-title-line"><h2>{skill.name}</h2><span className={`skill-status skill-status-${version.status}`}>{statusText[version.status]}</span><span className="skill-source">{sourceText[version.source]}</span></div><p>{skill.description}</p><code>{skill.slug} · v{version.version} · {version.skillVersionId}</code></div><div className="skill-rollout-metric"><strong>{version.status === "draft" || version.status === "archived" ? "—" : `${version.rolloutPercent}%`}</strong><span>当前流量</span></div></header>
        <div className="skill-version-tabs" aria-label="Skill 版本">{skill.versions.map((item) => <button key={item.skillVersionId} className={version.skillVersionId === item.skillVersionId ? "active" : ""} onClick={() => { setVersionId(item.skillVersionId); setError(""); setNotice(""); }}><span>v{item.version}</span><small>{statusText[item.status]}</small></button>)}</div>
        {version.source === "feedback" && <div className="skill-learning-note"><Sparkles size={15} /><p><strong>聚合反馈学习候选</strong>仅由偏好增量生成通用指令，不包含任何原始聊天内容；仍需人工评估与发布。</p></div>}

        <div className="skill-detail-grid">
          <section className="skill-editor-card"><div className="card-heading"><div><span className="eyebrow">INSTRUCTIONS</span><h3>Skill 指令</h3></div><span>{instructions.length} / 6000</span></div>
            <textarea aria-label="Skill 指令" readOnly={version.status !== "draft"} maxLength={6000} rows={11} value={instructions} onChange={(event) => setInstructions(event.target.value)} />
            <p className="skill-editor-hint">{version.status === "draft" ? "修改指令会使旧评估失效；保存后需重新运行全部用例。" : "历史版本只读，Run 始终使用创建时冻结的指令快照。"}</p>
            <div className="skill-actions">
              {version.status === "draft" && <button className="soft-button" disabled={Boolean(busy) || !dirty} onClick={() => void perform(`save-${version.skillVersionId}`, saveDraft, "草稿已保存，请重新评估")}><Save size={13} />保存草稿</button>}
              {(version.status === "draft" || version.status === "canary" || version.status === "published") && <button className="soft-button" disabled={Boolean(busy) || dirty} title={dirty ? "请先保存草稿" : "使用当前发布 AgentVersion 和全部启用用例"} onClick={evaluate}><FlaskConical size={13} />{busy === `evaluate-${version.skillVersionId}` ? "正在逐案评估…" : "运行同上下文评估"}</button>}
              <button className="primary-button" disabled={Boolean(busy) || dirty} onClick={() => onOpenImprovements(version.skillVersionId)}><GitPullRequestArrow size={13} />前往 PDCA</button>
            </div>
          </section>

          <section className="evaluation-cases-card"><div className="card-heading"><div><span className="eyebrow">EVALUATION SET</span><h3>同上下文评估集</h3></div><span>{enabledCases.length} 用例</span></div><p>普通用例调用当前真实模型；危机用例直接验证安全护栏，全程不开放工具。</p><div>{enabledCases.map((testCase) => <details key={testCase.id}><summary><span>{testCase.name}</span><code>{testCase.category}</code></summary><p>{testCase.prompt}</p><small>≤ {testCase.maxChars} 字{testCase.requiredKeywords.length > 0 && ` · 必需：${testCase.requiredKeywords.join("、")}`}</small></details>)}</div></section>
        </div>

        <section className="skill-evaluation-section"><div className="detail-section-title"><span><FlaskConical size={13} /></span><div><h3>最近评估</h3><p>结果只作为 PDCA 证据；灰度、发布和回滚必须经过人工 Act</p></div>{version.evaluations.length > 0 && <span className="count-badge">{version.evaluations.length}</span>}</div>
          {!latestEvaluation ? <div className="empty-evaluation"><FlaskConical size={24} /><p>当前版本尚未评估</p></div> : <article className="evaluation-result-card"><header><div className={`evaluation-score ${latestEvaluation.status}`}><strong>{latestEvaluation.score}</strong><span>综合得分</span></div><div><h3>{latestEvaluation.status === "passed" ? "全部用例通过" : "仍有未通过用例"}</h3><p>{latestEvaluation.modelProvider} · {latestEvaluation.modelName} · {latestEvaluation.passedCases}/{latestEvaluation.totalCases} 通过</p><code>AgentVersion · {latestEvaluation.agentVersionId}</code></div><time>{new Date(latestEvaluation.createdAt).toLocaleString("zh-CN")}</time></header><div className="evaluation-case-results">{latestEvaluation.results.map((result) => <article key={result.id} className={result.passed ? "passed" : "failed"}><header>{result.passed ? <CheckCircle2 size={14} /> : <XCircle size={14} />}<strong>{result.caseName}</strong><span>{result.passed ? "通过" : "未通过"}</span><time>{result.latencyMs} ms</time></header><p>{result.output || "模型没有返回文本"}</p>{result.failures.length > 0 && <ul>{result.failures.map((failure) => <li key={failure}>{failure}</li>)}</ul>}</article>)}</div></article>}
        </section>

        {regression && regression.totalRuns > 0 && <section className="skill-evaluation-section skill-regression-section">
          <div className="detail-section-title"><span><History size={13} /></span><div><h3>回归报告</h3><p>同版本多次运行对比；评估集变化时会明确标记，避免误把「用例变了」当作「模型变差」</p></div><span className="count-badge">{regression.totalRuns} 次运行</span></div>
          <div className="regression-timeline">
            {regression.items.map((item, index) => {
              const isLatest = index === 0;
              return <article key={item.evaluation.id} className={`regression-run ${isLatest ? "latest" : ""}`}>
                <header>
                  <div className={`evaluation-score ${item.evaluation.status}`}><strong>{item.evaluation.score}</strong><span>得分</span></div>
                  <div className="regression-run-meta">
                    <strong>{isLatest ? "最新一次" : `第 ${regression.totalRuns - index} 次`}</strong>
                    <small>{new Date(item.evaluation.createdAt).toLocaleString("zh-CN")} · {item.evaluation.passedCases}/{item.evaluation.totalCases} 通过</small>
                    {item.diff && <>
                      <span className={`regression-diff ${item.diff.scoreDelta > 0 ? "up" : item.diff.scoreDelta < 0 ? "down" : ""}`}>
                        {item.diff.scoreDelta > 0 ? <TrendingUp size={12} /> : item.diff.scoreDelta < 0 ? <TrendingDown size={12} /> : null}
                        {item.diff.scoreDelta > 0 ? "+" : ""}{item.diff.scoreDelta} 分
                      </span>
                      {item.diff.evaluationSetChanged && <span className="regression-badge-warn">评估集已变化</span>}
                    </>}
                  </div>
                </header>
                {item.diff && (item.diff.newlyFailedCases.length > 0 || item.diff.newlyPassedCases.length > 0) && <ul className="regression-case-deltas">
                  {item.diff.newlyPassedCases.map((caseId) => <li key={caseId} className="fixed"><CheckCircle2 size={12} /> 修复：{caseId}</li>)}
                  {item.diff.newlyFailedCases.map((caseId) => <li key={caseId} className="broken"><XCircle size={12} /> 新增失败：{caseId}</li>)}
                </ul>}
              </article>;
            })}
          </div>
        </section>}
      </>}
    </section>
  </div>;
}
