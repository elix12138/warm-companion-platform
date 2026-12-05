import { useEffect, useState } from "react";
import { CheckCircle2, PlugZap, RefreshCw, Save, Server, XCircle } from "lucide-react";
import type { ConnectionTestResult, ModelConnection, OllamaModel } from "@warm/contracts";
import { studioApi, type ModelConnectionPatch } from "../shared/api";

export function ConnectionPanel({ connection, onChanged }: {
  connection: ModelConnection;
  onChanged: () => Promise<void>;
}) {
  const [form, setForm] = useState<ModelConnectionPatch>({});
  const [models, setModels] = useState<OllamaModel[]>([]);
  const [test, setTest] = useState<ConnectionTestResult | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    setForm({
      name: connection.name, baseUrl: connection.baseUrl, defaultModel: connection.defaultModel,
      temperature: connection.temperature, topP: connection.topP, numCtx: connection.numCtx,
      timeoutMs: connection.timeoutMs, keepAlive: connection.keepAlive
    });
  }, [connection]);

  const update = <K extends keyof ModelConnectionPatch>(key: K, value: ModelConnectionPatch[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };
  const persist = async () => {
    const saved = await studioApi.patchConnection(connection.id, form);
    await onChanged();
    return saved;
  };
  const run = async (kind: string, action: () => Promise<void>) => {
    setBusy(kind); setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "连接操作失败"); }
    finally { setBusy(""); }
  };

  const status = test?.status ?? connection.status;
  const checkedAt = test?.checkedAt ?? connection.lastCheckedAt;
  return <section className="connection-panel" aria-label="Ollama 系统连接">
    <div className="connection-hero">
      <div className="connection-icon"><Server size={24} /></div>
      <div><span className="eyebrow">LOCAL MODEL RUNTIME</span><h2>{connection.name}</h2><p>Ollama 仅在本机推理。连接失败会明确显示，不会回退到 Mock 文案。</p></div>
      <span className={`connection-status connection-${status}`}><i />{status === "connected" ? "已连接" : status === "error" ? "连接异常" : "尚未检测"}</span>
    </div>

    <div className="connection-grid">
      <div className="connection-form-card">
        <div className="card-heading"><div><span className="eyebrow">ENDPOINT</span><h3>服务与模型</h3></div><PlugZap size={18} /></div>
        <label className="field-wide"><span>连接名称</span><input value={form.name ?? ""} onChange={(event) => update("name", event.target.value)} /></label>
        <label className="field-wide"><span>Ollama Base URL</span><input type="url" value={form.baseUrl ?? ""} onChange={(event) => update("baseUrl", event.target.value)} placeholder="http://localhost:11434" /></label>
        <label className="field-wide"><span>默认模型</span><input list="ollama-model-options" value={form.defaultModel ?? ""} onChange={(event) => update("defaultModel", event.target.value)} placeholder="qwen2.5:7b" /></label>
        <datalist id="ollama-model-options">{models.map((model) => <option key={model.name} value={model.name} />)}</datalist>
        <div className="connection-actions">
          <button className="soft-button" disabled={Boolean(busy)} onClick={() => void run("save", async () => { await persist(); })}><Save size={14} />{busy === "save" ? "保存中…" : "保存配置"}</button>
          <button className="primary-button" disabled={Boolean(busy)} onClick={() => void run("test", async () => {
            const saved = await persist();
            const result = await studioApi.testConnection(saved.id);
            setModels(result.models); setTest(result); await onChanged();
          })}><PlugZap size={14} />{busy === "test" ? "正在检测…" : "保存并测试"}</button>
          <button className="soft-button" disabled={Boolean(busy)} onClick={() => void run("models", async () => {
            const saved = await persist(); setModels(await studioApi.models(saved.id));
          })}><RefreshCw size={14} />读取模型</button>
        </div>
        {error && <p className="inline-error" role="alert">{error}</p>}
        {test && <div className={`connection-test-result ${test.ok ? "ok" : "error"}`} role="status">
          {test.ok ? <CheckCircle2 size={17} /> : <XCircle size={17} />}
          <div><strong>{test.ok ? `连接成功 · ${test.latencyMs ?? 0} ms` : "连接失败"}</strong><p>{test.ok ? `发现 ${test.models.length} 个本机模型，可用于 AgentVersion。` : test.error}</p></div>
        </div>}
      </div>

      <div className="connection-form-card">
        <div className="card-heading"><div><span className="eyebrow">GENERATION</span><h3>默认生成参数</h3></div><span className="count-badge">LOCAL</span></div>
        <div className="parameter-grid">
          <label><span>Temperature</span><input type="number" min="0" max="2" step="0.1" value={form.temperature ?? 0.7} onChange={(event) => update("temperature", Number(event.target.value))} /></label>
          <label><span>Top P</span><input type="number" min="0" max="1" step="0.05" value={form.topP ?? 0.9} onChange={(event) => update("topP", Number(event.target.value))} /></label>
          <label><span>上下文 Tokens</span><input type="number" min="512" max="131072" step="512" value={form.numCtx ?? 4096} onChange={(event) => update("numCtx", Number(event.target.value))} /></label>
          <label><span>超时（毫秒）</span><input type="number" min="1000" max="300000" step="1000" value={form.timeoutMs ?? 120000} onChange={(event) => update("timeoutMs", Number(event.target.value))} /></label>
          <label><span>Keep Alive</span><input value={form.keepAlive ?? "10m"} onChange={(event) => update("keepAlive", event.target.value)} /></label>
        </div>
        <dl className="connection-meta">
          <div><dt>Chat API</dt><dd>POST /api/chat · NDJSON</dd></div>
          <div><dt>模型目录</dt><dd>GET /api/tags</dd></div>
          <div><dt>最近检测</dt><dd>{checkedAt ? new Date(checkedAt).toLocaleString("zh-CN") : "尚未检测"}</dd></div>
          <div><dt>历史延迟</dt><dd>{test?.latencyMs ?? connection.latencyMs ?? "—"}{(test?.latencyMs ?? connection.latencyMs) !== null ? " ms" : ""}</dd></div>
        </dl>
      </div>
    </div>

    <div className="model-inventory">
      <div className="card-heading"><div><span className="eyebrow">MODEL INVENTORY</span><h3>本机模型</h3></div><span>{models.length} 个</span></div>
      {models.length ? <div className="model-list">{models.map((model) => <article key={model.name}><Server size={15} /><div><strong>{model.name}</strong><small>{model.modifiedAt ? new Date(model.modifiedAt).toLocaleDateString("zh-CN") : "本地 Ollama 模型"}</small></div><span>{model.size ? `${(model.size / 1024 ** 3).toFixed(1)} GB` : "已注册"}</span></article>)}</div> : <p className="empty-copy">点击“保存并测试”或“读取模型”，从本机 /api/tags 获取真实模型列表。</p>}
    </div>
    <p className="connection-footnote">默认模型只影响新选择的连接配置；每个 AgentVersion 仍固定自己的模型。修改连接不会改写旧 Session 的版本。</p>
  </section>;
}
