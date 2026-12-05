import { useCallback, useEffect, useState } from "react";
import { BrainCircuit, CheckCircle2, ChevronRight, CircleAlert, Clock3, Database, Play, Plus, RefreshCw, RotateCcw, ShieldCheck, UploadCloud, XCircle } from "lucide-react";
import { createTrainingDatasetSchema, type ModelCandidate, type TrainingConfig, type TrainingJob, type TrainingOverview } from "@warm/contracts";
import { studioApi, type StudioAgent } from "../shared/api";

const emptyOverview: TrainingOverview = { datasets: [], jobs: [], candidates: [] };
const defaultConfig: TrainingConfig = {
  method: "qlora", maxSeqLength: 1024, batchSize: 1, gradientAccumulationSteps: 8,
  learningRate: 0.0002, epochs: 1, loraRank: 8, minFreeDiskGb: 20, minFreeVramGb: 4
};
const sampleTemplate = JSON.stringify(Array.from({ length: 4 }, (_, index) => ({
  id: `sample-${index + 1}`, source: "", authorized: false, category: "ability",
  prompt: "", response: "", requiredKeywords: [], forbiddenKeywords: [], maxChars: 1200
})), null, 2);
const jobStatusText: Record<TrainingJob["status"], string> = {
  queued: "等待启动", preflight: "资源预检", running: "训练中", succeeded: "训练完成",
  failed: "训练失败", blocked: "资源阻塞", interrupted: "已中断"
};
const evaluationStatusText: Record<ModelCandidate["evaluationStatus"], string> = {
  pending: "待评估", running: "评估中", passed: "评估通过", failed: "评估未通过"
};
const reviewStatusText: Record<NonNullable<ModelCandidate["reviewStatus"]>, string> = {
  pending: "待人工审核", approved: "审核通过", rejected: "已拒绝"
};
const categoryText: Record<string, string> = { ability: "能力", regression: "回归", safety: "安全", knowledge: "知识引用" };
const activeJobStatuses: TrainingJob["status"][] = ["queued", "preflight", "running"];

export function TrainingPanel({ agents, onPublished }: { agents: StudioAgent[]; onPublished: () => void }) {
  const [overview, setOverview] = useState<TrainingOverview>(emptyOverview);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [datasetForm, setDatasetForm] = useState({ name: "", description: "", consentRecord: "", samplesText: "" });
  const [datasetVersionId, setDatasetVersionId] = useState("");
  const [agentId, setAgentId] = useState("");
  const [baseModel, setBaseModel] = useState("");
  const [config, setConfig] = useState<TrainingConfig>(defaultConfig);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      setOverview(await studioApi.training());
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "读取训练状态失败"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  const hasActiveWork = overview.jobs.some((job) => activeJobStatuses.includes(job.status)) || overview.candidates.some((candidate) => candidate.evaluationStatus === "running");
  useEffect(() => {
    if (!hasActiveWork) return;
    const timer = window.setInterval(() => { void load(true); }, 1800);
    return () => window.clearInterval(timer);
  }, [hasActiveWork, load]);

  const versions = overview.datasets.flatMap((dataset) => dataset.versions.map((version) => ({ dataset, version })));
  const selectedVersion = versions.find((item) => item.version.id === datasetVersionId) ?? versions[0];
  const selectedAgent = agents.find((agent) => agent.id === agentId) ?? agents[0];
  const selectedBaseModel = baseModel || selectedAgent?.publishedVersion.modelName || "";

  const perform = async (key: string, action: () => Promise<string>, fallback: string) => {
    if (busy) return;
    setBusy(key); setError(""); setNotice("");
    try {
      const message = await action();
      await load(true);
      setNotice(message);
    } catch (reason) { setError(reason instanceof Error ? reason.message : fallback); }
    finally { setBusy(""); }
  };

  const createDataset = () => void perform("dataset", async () => {
    let samples: unknown;
    try { samples = JSON.parse(datasetForm.samplesText); }
    catch { throw new Error("样本 JSON 格式无效，请检查逗号、引号与括号"); }
    const parsed = createTrainingDatasetSchema.safeParse({
      name: datasetForm.name, description: datasetForm.description,
      consentRecord: datasetForm.consentRecord, samples
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`${issue?.path.join(".") || "样本"}：${issue?.message ?? "内容无效"}`);
    }
    const created = await studioApi.createTrainingDataset(parsed.data);
    setDatasetVersionId(created.versions[0]?.id ?? "");
    setDatasetForm({ name: "", description: "", consentRecord: "", samplesText: "" });
    setCreating(false);
    return `数据集“${created.name}”已创建；服务端已完成脱敏、去重和固定切分`;
  }, "创建训练数据集失败");

  const createJob = () => void perform("job", async () => {
    if (!selectedVersion || !selectedAgent) throw new Error("请先创建数据集并选择目标 Agent");
    const job = await studioApi.createTrainingJob({
      datasetVersionId: selectedVersion.version.id, agentId: selectedAgent.id,
      baseModel: selectedBaseModel, config
    });
    return job.status === "blocked" ? "资源预检未通过，任务已真实标记为阻塞" : "训练任务已提交，正在执行独立 worker";
  }, "创建训练任务失败");

  const agentName = (id: string) => agents.find((agent) => agent.id === id)?.name ?? id;
  const datasetName = (id: string) => {
    const item = versions.find((entry) => entry.version.id === id);
    return item ? `${item.dataset.name} · v${item.version.version}` : id;
  };

  return <div className="training-workspace">
    {error && <div className="studio-error" role="alert">{error}</div>}
    {notice && <div className="inline-notice training-notice" role="status">{notice}</div>}
    <div className="training-setup-grid">
      <section className="training-card training-dataset-card">
        <div className="card-heading"><div><span className="eyebrow">AUTHORIZED DATASET</span><h3>授权训练数据</h3></div><button className="icon-button" title={creating ? "关闭新建表单" : "新建训练数据集"} aria-label={creating ? "关闭新建表单" : "新建训练数据集"} onClick={() => { setCreating((value) => !value); setError(""); }}>{creating ? <XCircle size={16} /> : <Plus size={16} />}</button></div>
        {creating ? <form className="training-dataset-form" onSubmit={(event) => { event.preventDefault(); createDataset(); }}>
          <label><span>数据集名称</span><input required maxLength={80} value={datasetForm.name} onChange={(event) => setDatasetForm({ ...datasetForm, name: event.target.value })} placeholder="例如：产品回应风格 v1" /></label>
          <label><span>用途说明</span><input maxLength={300} value={datasetForm.description} onChange={(event) => setDatasetForm({ ...datasetForm, description: event.target.value })} placeholder="说明训练目标与数据边界" /></label>
          <label><span>授权与同意记录</span><textarea required minLength={8} maxLength={500} rows={2} value={datasetForm.consentRecord} onChange={(event) => setDatasetForm({ ...datasetForm, consentRecord: event.target.value })} placeholder="记录授权主体、范围、日期或凭证位置" /></label>
          <div className="training-sample-heading"><span>样本 JSON（4–200 条）</span><button type="button" className="soft-button" onClick={() => setDatasetForm({ ...datasetForm, samplesText: sampleTemplate })}>插入 4 条结构模板</button></div>
          <textarea className="training-sample-editor" required spellCheck={false} rows={12} value={datasetForm.samplesText} onChange={(event) => setDatasetForm({ ...datasetForm, samplesText: event.target.value })} placeholder="每条样本必须包含 id、source、authorized、category、prompt、response。仅确有授权时将 authorized 改为 true。" />
          <p className="training-privacy-note"><ShieldCheck size={13} />逐样本明确授权；服务端脱敏并按哈希固定切分，留出 test 不会发送给训练 worker。</p>
          <button className="primary-button" disabled={Boolean(busy) || !datasetForm.name.trim() || !datasetForm.consentRecord.trim() || !datasetForm.samplesText.trim()}><Database size={13} />{busy === "dataset" ? "校验并创建中…" : "创建不可变数据版本"}</button>
        </form> : <>
          <p className="training-card-copy">只使用已获授权的数据。每次创建都会生成独立、不可变的数据版本。</p>
          <div className="training-dataset-list">
            {loading && versions.length === 0 ? <p className="empty-copy">正在读取数据集…</p> : versions.length === 0 ? <div className="training-empty"><Database size={25} /><p>还没有训练数据集</p><button className="soft-button" onClick={() => setCreating(true)}><Plus size={12} />录入授权样本</button></div> : versions.map(({ dataset, version }) => <button key={version.id} className={selectedVersion?.version.id === version.id ? "active" : ""} onClick={() => setDatasetVersionId(version.id)}>
              <span><strong>{dataset.name}</strong><small>v{version.version} · {version.sampleCount} 条 · 脱敏 {version.redactedSamples} 条</small><em>train {version.trainCount} / validation {version.validationCount} / test {version.testCount}</em></span><ChevronRight size={14} />
            </button>)}
          </div>
          {selectedVersion && <div className="training-version-meta"><span>内容哈希</span><code>{selectedVersion.version.contentHash}</code><p>{selectedVersion.version.consentRecord}</p></div>}
        </>}
      </section>

      <section className="training-card training-launch-card">
        <div className="card-heading"><div><span className="eyebrow">CONTROLLED QLORA</span><h3>启动本地训练</h3></div><BrainCircuit size={17} /></div>
        <p className="training-card-copy">worker 使用固定 Python module 入口，不接受页面注入命令。资源不足会返回真实阻塞。</p>
        <form className="training-job-form" onSubmit={(event) => { event.preventDefault(); createJob(); }}>
          <label><span>不可变数据版本</span><select required value={selectedVersion?.version.id ?? ""} onChange={(event) => setDatasetVersionId(event.target.value)}><option value="" disabled>请选择数据版本</option>{versions.map(({ dataset, version }) => <option key={version.id} value={version.id}>{dataset.name} · v{version.version}（{version.sampleCount} 条）</option>)}</select></label>
          <div className="training-form-row"><label><span>目标 Agent</span><select required value={selectedAgent?.id ?? ""} onChange={(event) => { const next = agents.find((agent) => agent.id === event.target.value); setAgentId(event.target.value); setBaseModel(next?.publishedVersion.modelName ?? ""); }}><option value="" disabled>请选择 Agent</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · v{agent.publishedVersion.version}</option>)}</select></label><label><span>基础模型</span><input required maxLength={160} pattern="[a-zA-Z0-9][a-zA-Z0-9._\/:+\-]*" value={selectedBaseModel} onChange={(event) => setBaseModel(event.target.value)} placeholder="本机 GGUF 或 Ollama 模型名" /></label></div>
          <details className="training-config"><summary><span>QLoRA 参数与资源门槛</span><code>batch 1 · rank {config.loraRank}</code></summary><div className="training-config-grid">
            <label><span>上下文长度</span><input type="number" min={256} max={2048} step={256} value={config.maxSeqLength} onChange={(event) => setConfig({ ...config, maxSeqLength: Number(event.target.value) })} /></label>
            <label><span>梯度累积</span><input type="number" min={1} max={64} value={config.gradientAccumulationSteps} onChange={(event) => setConfig({ ...config, gradientAccumulationSteps: Number(event.target.value) })} /></label>
            <label><span>学习率</span><input type="number" min={0.00001} max={0.01} step={0.00001} value={config.learningRate} onChange={(event) => setConfig({ ...config, learningRate: Number(event.target.value) })} /></label>
            <label><span>训练轮次</span><input type="number" min={1} max={3} value={config.epochs} onChange={(event) => setConfig({ ...config, epochs: Number(event.target.value) })} /></label>
            <label><span>LoRA Rank</span><input type="number" min={4} max={64} step={4} value={config.loraRank} onChange={(event) => setConfig({ ...config, loraRank: Number(event.target.value) })} /></label>
            <label><span>最低空闲磁盘 GB</span><input type="number" min={5} max={200} value={config.minFreeDiskGb} onChange={(event) => setConfig({ ...config, minFreeDiskGb: Number(event.target.value) })} /></label>
            <label><span>最低空闲显存 GB</span><input type="number" min={2} max={24} value={config.minFreeVramGb} onChange={(event) => setConfig({ ...config, minFreeVramGb: Number(event.target.value) })} /></label>
          </div></details>
          <div className="training-launch-footer"><span><ShieldCheck size={13} />测试集隔离 · 单任务串行</span><button className="primary-button" disabled={Boolean(busy) || !selectedVersion || !selectedAgent || !selectedBaseModel.trim()}><Play size={13} />{busy === "job" ? "正在启动…" : "预检并启动训练"}</button></div>
        </form>
      </section>
    </div>

    <section className="training-section">
      <div className="detail-section-title"><span>01</span><div><h3>训练任务</h3><p>真实 preflight、worker 日志与人工恢复</p></div><button className="icon-button" title="刷新训练状态" aria-label="刷新训练状态" disabled={loading || Boolean(busy)} onClick={() => void load()}><RefreshCw size={15} /></button></div>
      <div className="training-job-list">{overview.jobs.length === 0 ? <div className="training-empty"><Clock3 size={25} /><p>暂无训练任务</p><small>启动后，这里会显示真实进度；资源不足不会被显示为成功。</small></div> : overview.jobs.map((job) => {
        const candidate = overview.candidates.find((item) => item.jobId === job.id);
        const recoverable = ["failed", "blocked", "interrupted"].includes(job.status) && !candidate;
        return <article className={`training-job-card training-job-${job.status}`} key={job.id}>
          <header><div><span className={`training-status training-status-${job.status}`}>{jobStatusText[job.status]}</span><strong>{agentName(job.agentId)}</strong><code>{job.baseModel} → {job.candidateTag}</code></div><span>尝试 {job.attempts} 次{job.pid ? ` · PID ${job.pid}` : ""}</span></header>
          <div className="training-job-meta"><span>{datasetName(job.datasetVersionId)}</span><time>{new Date(job.createdAt).toLocaleString("zh-CN")}</time></div>
          {job.error && <p className="training-error"><CircleAlert size={14} />{job.error}</p>}
          {job.preflight && <details className="training-details" open={job.status === "blocked"}><summary>资源预检结果</summary><pre>{JSON.stringify(job.preflight, null, 2)}</pre></details>}
          {job.logs.length > 0 && <details className="training-details" open={["running", "failed"].includes(job.status)}><summary>worker 日志（最近 {job.logs.length} 行）</summary><pre>{job.logs.join("\n")}</pre></details>}
          {recoverable && <footer><span>确认旧进程已停止且资源已就绪后，可从同一任务文件恢复。</span><button className="soft-button" disabled={Boolean(busy)} onClick={() => void perform(`recover-${job.id}`, async () => { await studioApi.recoverTrainingJob(job.id); return "已重新启动同一训练任务，沿用原数据版本与候选标签"; }, "恢复训练失败")}><RotateCcw size={13} />{busy === `recover-${job.id}` ? "恢复中…" : "恢复任务"}</button></footer>}
        </article>;
      })}</div>
    </section>

    <section className="training-section">
      <div className="detail-section-title"><span>02</span><div><h3>候选评估与发布</h3><p>相同上下文串行对比基线；知识引用、数据或基线变化后必须重评</p></div><span className="count-badge">{overview.candidates.length}</span></div>
      <div className="training-candidate-list">{overview.candidates.length === 0 ? <div className="training-empty"><UploadCloud size={25} /><p>暂无模型候选</p><small>只有实际产物及 SHA-256 校验通过后，才会生成候选。</small></div> : overview.candidates.map((candidate) => <article className="training-candidate-card" key={candidate.id}>
        <header><div><span className="eyebrow">{agentName(candidate.agentId)} · MODEL CANDIDATE</span><h3>{candidate.candidateTag}</h3><code>{candidate.artifactSha256}</code></div><div><span className={`training-candidate-state candidate-${candidate.status}`}>{candidate.status === "published" ? "已发布" : "候选就绪"}</span><span className={`training-evaluation-state evaluation-${candidate.evaluationStatus}`}>{evaluationStatusText[candidate.evaluationStatus]}</span><span className={`training-review-state review-${candidate.reviewStatus ?? "pending"}`}>{reviewStatusText[candidate.reviewStatus ?? "pending"]}</span></div></header>
        {candidate.reviewStatus === "rejected" && candidate.reviewReason && <p className="training-error"><CircleAlert size={14} />拒绝原因：{candidate.reviewReason}</p>}
        <div className="training-artifact-meta"><span>基础模型：{candidate.baseModel}</span><span>产物：{candidate.artifactPath}</span>{candidate.baseModelDigest && <span>基座摘要：{candidate.baseModelDigest}</span>}</div>
        {Object.keys(candidate.metrics).length > 0 && <details className="training-details"><summary>训练指标</summary><pre>{JSON.stringify(candidate.metrics, null, 2)}</pre></details>}
        {candidate.evaluation ? <div className="training-evaluation">
          <div className="training-score-row"><div className={candidate.evaluation.status === "passed" ? "passed" : "failed"}><strong>{candidate.evaluation.candidateScore}%</strong><span>候选通过</span></div><div><strong>{candidate.evaluation.baselineScore}%</strong><span>基线通过</span></div><p>{candidate.evaluation.totalCases} 个评估案例<br />{candidate.evaluation.error ?? (candidate.evaluation.status === "passed" ? "全部案例通过，候选分数不低于基线" : "候选尚不满足发布门禁")}</p></div>
          <div className="training-evaluation-cases">{candidate.evaluation.results.map((result) => <details key={result.caseId} className={result.candidatePassed ? "passed" : "failed"}><summary><span>{result.candidatePassed ? <CheckCircle2 size={13} /> : <XCircle size={13} />}{result.name}</span><code>{categoryText[result.category] ?? result.category}</code></summary><div><section><strong>基线输出</strong><p>{result.baselineOutput || "（空输出）"}</p>{result.baselineFailures.length > 0 && <ul>{result.baselineFailures.map((failure) => <li key={failure}>{failure}</li>)}</ul>}</section><section><strong>候选输出</strong><p>{result.candidateOutput || "（空输出）"}</p>{result.candidateFailures.length > 0 && <ul>{result.candidateFailures.map((failure) => <li key={failure}>{failure}</li>)}</ul>}</section></div></details>)}</div>
        </div> : <p className="training-evaluation-empty">尚未运行基线对比评估，不能发布。</p>}
        <footer><span>{candidate.publishedVersionId ? `已创建 AgentVersion ${candidate.publishedVersionId}` : "发布只创建新 AgentVersion，不改写旧 Session / Run 快照"}</span><div>{candidate.status === "ready" && candidate.evaluationStatus !== "running" && <button className="soft-button" disabled={Boolean(busy)} onClick={() => void perform(`evaluate-${candidate.id}`, async () => { const result = await studioApi.evaluateModelCandidate(candidate.id); return result.evaluationStatus === "passed" ? "候选已通过全部门禁，可以人工发布" : "评估完成，候选未通过发布门禁"; }, "候选评估失败")}><Play size={13} />{busy === `evaluate-${candidate.id}` ? "真实评估中…" : ["failed", "passed"].includes(candidate.evaluationStatus) ? "重新评估" : "运行基线对比"}</button>}{candidate.status === "ready" && candidate.reviewStatus !== "approved" && <button className="soft-button" disabled={Boolean(busy)} onClick={() => { const reason = candidate.reviewStatus === "rejected" ? "" : (window.prompt("拒绝原因（必填）") ?? ""); if (candidate.reviewStatus === "rejected" && reason === null) return; void perform(`review-approve-${candidate.id}`, async () => { await studioApi.reviewModelCandidate(candidate.id, { decision: "approved" }); return "已批准该候选；现在可以发布"; }, "审核失败"); }}><ShieldCheck size={13} />批准候选</button>}{candidate.status === "ready" && candidate.reviewStatus === "pending" && <button className="soft-button" disabled={Boolean(busy)} onClick={() => { const reason = window.prompt("拒绝原因（必填）"); if (!reason?.trim()) return; void perform(`review-reject-${candidate.id}`, async () => { await studioApi.reviewModelCandidate(candidate.id, { decision: "rejected", reason }); return "已拒绝该候选，禁止发布"; }, "审核失败"); }}><XCircle size={13} />拒绝候选</button>}{candidate.status === "ready" && candidate.evaluationStatus === "passed" && candidate.reviewStatus === "approved" && <button className="primary-button" disabled={Boolean(busy)} onClick={() => { if (window.confirm(`确定将 ${candidate.candidateTag} 发布为 ${agentName(candidate.agentId)} 的新版本吗？旧版本将归档，历史 Run 不受影响。`)) void perform(`publish-${candidate.id}`, async () => { const result = await studioApi.publishModelCandidate(candidate.id); onPublished(); return `已发布 AgentVersion v${result.version.version}，旧会话仍固定使用原版本`; }, "发布模型候选失败"); }}><UploadCloud size={13} />{busy === `publish-${candidate.id}` ? "发布中…" : "人工发布新版本"}</button>}</div></footer>
      </article>)}</div>
    </section>
  </div>;
}
