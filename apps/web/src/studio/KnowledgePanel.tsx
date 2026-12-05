import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Check, ChevronRight, FileText, Plus, RefreshCw, Search, ShieldCheck, Trash2, Upload, XCircle } from "lucide-react";
import type { KnowledgeBase, KnowledgeDocument, KnowledgeSearchResult } from "@warm/contracts";
import { studioApi, type CreateKnowledgeBaseInput, type StudioAgent } from "../shared/api";

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const emptyForm: CreateKnowledgeBaseInput = { name: "", description: "" };
const documentStatus: Record<KnowledgeDocument["status"], string> = {
  pending: "等待索引", parsing: "解析中", indexing: "索引中", ready: "已就绪", failed: "索引失败"
};

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") { reject(new Error("读取文件失败")); return; }
      const content = reader.result.split(",")[1];
      if (content) resolve(content);
      else reject(new Error("文件内容为空或格式无法读取"));
    };
    reader.onerror = () => reject(new Error("读取文件失败，请重试"));
    reader.readAsDataURL(file);
  });
}

export function KnowledgePanel({ agents }: { agents: StudioAgent[] }) {
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  const [baseId, setBaseId] = useState("");
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<CreateKnowledgeBaseInput>(emptyForm);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [searchResult, setSearchResult] = useState<KnowledgeSearchResult | null>(null);
  const searchVersion = useRef(0);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const rows = await studioApi.knowledge();
      setBases(rows);
      setBaseId((current) => rows.some((item) => item.id === current) ? current : rows[0]?.id ?? "");
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "读取知识库失败"); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { searchVersion.current += 1; setSearching(false); setSearchResult(null); setSearchError(""); }, [baseId]);
  useEffect(() => () => { searchVersion.current += 1; }, []);

  const hasActiveDocuments = bases.some((item) => item.documents.some((document) => ["pending", "parsing", "indexing"].includes(document.status)));
  useEffect(() => {
    if (!hasActiveDocuments) return;
    const timer = window.setInterval(() => { void load(true); }, 1600);
    return () => window.clearInterval(timer);
  }, [hasActiveDocuments, load]);

  const base = bases.find((item) => item.id === baseId);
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

  const create = () => void perform("create", async () => {
    const created = await studioApi.createKnowledgeBase({ name: form.name.trim(), description: form.description.trim() });
    setBaseId(created.id); setForm(emptyForm); setCreating(false);
    return "知识库已创建，可以开始导入文档";
  }, "创建知识库失败");

  const upload = async (file: File) => {
    if (!base || busy) return;
    if (!/\.(txt|md|markdown|pdf)$/i.test(file.name)) { setError("仅支持 TXT、MD、Markdown、PDF 文件"); return; }
    if (!file.size || file.size > MAX_FILE_BYTES) { setError("文档不能为空且不能超过 5 MiB"); return; }
    await perform(`upload-${base.id}`, async () => {
      const contentBase64 = await readFileBase64(file);
      const result = await studioApi.importKnowledgeDocument(base.id, { fileName: file.name, mimeType: file.type || undefined, contentBase64 });
      return result.duplicate ? "相同文档已存在，无需重复导入" : "文档已上传，正在建立索引";
    }, "文档上传失败");
  };

  const search = async () => {
    const prompt = query.trim();
    if (!base || !prompt || searching) return;
    const version = ++searchVersion.current;
    setSearching(true); setSearchError(""); setSearchResult(null);
    try {
      const result = await studioApi.searchKnowledge({ query: prompt, knowledgeBaseId: base.id, limit: 5 });
      if (version === searchVersion.current) setSearchResult(result);
    } catch (reason) { if (version === searchVersion.current) setSearchError(reason instanceof Error ? reason.message : "知识库检索失败"); }
    finally { if (version === searchVersion.current) setSearching(false); }
  };

  const chooseBase = (id: string) => {
    setBaseId(id); setCreating(false); setError(""); setNotice("");
  };

  return <div className="knowledge-workspace">
    <aside className="knowledge-list-panel">
      <header><div><span className="eyebrow">KNOWLEDGE BASES</span><strong>我的知识库</strong></div><div><button className="icon-button" title="刷新知识库" aria-label="刷新知识库" disabled={loading || Boolean(busy)} onClick={() => void load()}><RefreshCw size={15} /></button><button className="icon-button" title="新建知识库" aria-label="新建知识库" onClick={() => { setCreating(true); setError(""); setNotice(""); }}><Plus size={16} /></button></div></header>
      <div className="knowledge-list">
        {loading && bases.length === 0 ? <p className="empty-copy">正在读取知识库…</p> : bases.length === 0 ? <div className="empty-copy">还没有知识库。创建后可导入文档，并授权给不同 Agent。</div> : bases.map((item) => <button key={item.id} className={base?.id === item.id && !creating ? "active" : ""} onClick={() => chooseBase(item.id)}>
          <span className="knowledge-list-icon"><BookOpen size={15} /></span><span><strong>{item.name}</strong><small>{item.description || "暂无描述"}</small><em>{item.documents.length} 篇文档 · {item.grants.length} 个授权</em></span><ChevronRight size={13} />
        </button>)}
      </div>
      <footer><ShieldCheck size={14} /><span>仅当前用户可见 · 按 Agent 授权</span></footer>
    </aside>

    <section className="knowledge-detail-panel">
      {error && <div className="studio-error" role="alert">{error}</div>}
      {notice && <div className="inline-notice knowledge-notice" role="status">{notice}</div>}
      {creating ? <form className="knowledge-create-form" onSubmit={(event) => { event.preventDefault(); create(); }}>
        <header><div><span className="eyebrow">NEW KNOWLEDGE BASE</span><h2>创建知识库</h2><p>将稳定、可复用的资料整理在一起，再授权给需要它的 Agent。</p></div><button type="button" className="soft-button" onClick={() => setCreating(false)}>取消</button></header>
        <label><span>名称</span><input autoFocus required maxLength={80} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：产品帮助中心" /></label>
        <label><span>描述（可选）</span><textarea maxLength={300} rows={5} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="说明资料范围与适用场景" /></label>
        <footer><span>同一知识库使用一致的 Embedding 模型。</span><button className="primary-button" disabled={Boolean(busy) || !form.name.trim()}><Plus size={13} />{busy === "create" ? "创建中…" : "创建知识库"}</button></footer>
      </form> : !base ? <div className="empty-detail"><BookOpen size={35} /><h2>{loading ? "正在读取知识库" : "选择或创建一个知识库"}</h2><p>导入真实文档、查看索引进度，并通过检索测试验证引用。</p>{!loading && <button className="primary-button" onClick={() => setCreating(true)}><Plus size={13} />新建知识库</button>}</div> : <>
        <header className="knowledge-detail-header"><div><span className="eyebrow">KNOWLEDGE BASE</span><h2>{base.name}</h2><p>{base.description || "暂无描述"}</p><code>{base.embeddingModel}{base.embeddingDimensions ? ` · ${base.embeddingDimensions} 维` : " · 等待首次索引"}</code></div><button className="soft-button danger-action" disabled={Boolean(busy)} onClick={() => { if (window.confirm(`确定删除知识库“${base.name}”及其全部文档吗？此操作不可撤销。`)) void perform(`delete-base-${base.id}`, async () => { await studioApi.deleteKnowledgeBase(base.id); setBaseId(""); setSearchResult(null); return "知识库已删除"; }, "删除知识库失败"); }}><Trash2 size={13} />{busy === `delete-base-${base.id}` ? "删除中…" : "删除知识库"}</button></header>

        <div className="knowledge-access-grid">
          <section className="knowledge-upload-card"><div className="card-heading"><div><span className="eyebrow">DOCUMENT IMPORT</span><h3>导入文档</h3></div><Upload size={16} /></div>
            <p>支持 TXT、MD、Markdown、PDF，单个文件不能超过 5 MiB。</p>
            <label className={`knowledge-upload-zone ${busy ? "disabled" : ""}`}><input type="file" accept=".txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf" disabled={Boolean(busy)} onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void upload(file); }} /><Upload size={20} /><span><strong>{busy === `upload-${base.id}` ? "正在读取并上传…" : "选择文件开始导入"}</strong><small>上传后自动解析、分块并建立向量索引</small></span></label>
          </section>

          <section className="knowledge-grants-card"><div className="card-heading"><div><span className="eyebrow">AGENT ACCESS</span><h3>Agent 授权</h3></div><ShieldCheck size={16} /></div>
            <p>授权后，对应 Agent 可在回应时检索此知识库。</p>
            <div className="knowledge-grant-list">{agents.length === 0 ? <span className="empty-copy">暂无可用 Agent</span> : agents.map((agent) => {
              const enabled = base.grants.some((grant) => grant.agentId === agent.id);
              return <label className={`knowledge-grant-row ${enabled ? "enabled" : ""}`} key={agent.id}><span className={`role-avatar role-${agent.slug}`}>{agent.monogram}</span><span><strong>{agent.name}</strong><small>{enabled ? "已授权检索" : "未授权"}</small></span><input type="checkbox" aria-label={`${enabled ? "撤销" : "授权"}${agent.name}检索${base.name}`} checked={enabled} disabled={Boolean(busy)} onChange={(event) => { const enabled = event.target.checked; void perform(`grant-${agent.id}`, async () => { await studioApi.setKnowledgeGrant(base.id, { agentId: agent.id, enabled }); return enabled ? `已授权${agent.name}检索此知识库` : `已撤销${agent.name}的检索权限`; }, "更新授权失败"); }} /><i>{enabled && <Check size={12} />}</i></label>;
            })}</div>
          </section>
        </div>

        <section className="knowledge-documents-section"><div className="detail-section-title"><span><FileText size={13} /></span><div><h3>文档与索引</h3><p>索引中的文档会自动刷新；失败后可查看原因并重试</p></div><span className="count-badge">{base.documents.length}</span></div>
          <div className="knowledge-document-list">{base.documents.length === 0 ? <div className="knowledge-empty-documents"><FileText size={23} /><p>尚未导入文档</p><small>先上传一份资料，索引完成后即可检索。</small></div> : base.documents.map((document) => {
            const progress = document.chunkCount > 0 ? Math.min(100, Math.round(document.indexedChunks / document.chunkCount * 100)) : document.status === "ready" ? 100 : 0;
            return <article className={`knowledge-document-card knowledge-document-${document.status}`} key={document.id}>
              <header><div><FileText size={16} /><span><strong>{document.title}</strong><small>{document.mimeType} · {new Date(document.createdAt).toLocaleString("zh-CN")}</small></span></div><div><span className={`knowledge-document-status knowledge-status-${document.status}`}>{documentStatus[document.status]}</span>{document.status === "failed" && <button className="soft-button" disabled={Boolean(busy)} onClick={() => void perform(`retry-${document.id}`, async () => { await studioApi.retryKnowledgeDocument(document.id); return "已重新加入索引队列"; }, "重试索引失败")}><RefreshCw size={12} />{busy === `retry-${document.id}` ? "重试中…" : "重试"}</button>}<button className="icon-button danger-action" title={`删除 ${document.title}`} aria-label={`删除 ${document.title}`} disabled={Boolean(busy)} onClick={() => { if (window.confirm(`确定删除文档“${document.title}”及其索引吗？`)) void perform(`delete-document-${document.id}`, async () => { await studioApi.deleteKnowledgeDocument(document.id); return "文档已删除"; }, "删除文档失败"); }}><Trash2 size={13} /></button></div></header>
              <div className="knowledge-document-progress"><i><b style={{ width: `${progress}%` }} /></i><span>{document.status === "parsing" ? "正在解析文档" : document.status === "pending" ? "等待索引" : `${document.indexedChunks} / ${document.chunkCount} 个分块`}</span></div>
              {document.error && <p className="knowledge-document-error"><XCircle size={13} />{document.error}</p>}
            </article>;
          })}</div>
        </section>

        <section className="knowledge-search-section"><div className="detail-section-title"><span><Search size={13} /></span><div><h3>检索测试</h3><p>仅检索当前知识库中已就绪的文档，最多返回 5 条</p></div></div>
          <form className="knowledge-search-form" onSubmit={(event) => { event.preventDefault(); void search(); }}><input aria-label="知识库检索内容" maxLength={300} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="输入一个问题或关键词，验证真实检索结果" /><button className="primary-button" disabled={searching || !query.trim()}><Search size={13} />{searching ? "检索中…" : "开始检索"}</button></form>
          {searchError && <div className="studio-error" role="alert">{searchError}</div>}
          {searching ? <p className="empty-copy">正在生成查询向量并计算相似度…</p> : searchResult && (searchResult.hits.length === 0 ? <div className="knowledge-search-empty"><Search size={22} /><p>没有找到达到相似度阈值的引用</p><small>可以尝试更贴近原文的表述，或先确认文档已索引完成。</small></div> : <div className="knowledge-search-results">{searchResult.hits.map((hit) => <article className="citation-card knowledge-search-hit" key={hit.chunkId}><header><div><strong>{hit.title}</strong><span>{hit.knowledgeBaseName}</span>{hit.pageNumber !== null && <span>第 {hit.pageNumber} 页</span>}</div><small>相似度 {Math.round(hit.score * 100)}%</small></header><p>{hit.snippet}</p></article>)}</div>)}
        </section>
      </>}
    </section>
  </div>;
}
