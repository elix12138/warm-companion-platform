import { useEffect, useState } from "react";
import { CheckCircle2, PlugZap, Trash2 } from "lucide-react";
import { studioApi, type McpConnectionView } from "../shared/api";

export function McpPanel({ agentId }: { agentId: string }) {
  const [connections, setConnections] = useState<McpConnectionView[]>([]);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [tools, setTools] = useState<Record<string, Array<{ name: string; description: string }>>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const reload = async () => {
    setConnections(await studioApi.mcpConnections());
  };

  useEffect(() => { void reload(); }, []);

  const run = async (kind: string, action: () => Promise<void>) => {
    setBusy(kind); setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "MCP 操作失败"); }
    finally { setBusy(""); }
  };

  const loadTools = async (connectionId: string) => {
    const remote = await studioApi.mcpRemoteTools(connectionId);
    setTools((current) => ({ ...current, [connectionId]: remote }));
  };

  return <section className="connection-panel" aria-label="外部 MCP 连接">
    <div className="connection-hero">
      <div className="connection-icon"><PlugZap size={24} /></div>
      <div><span className="eyebrow">EXTERNAL TOOLS</span><h2>MCP 外部工具</h2><p>接入远程 MCP server。每个外部工具调用前都需要用户审批，失败不会重跑。</p></div>
    </div>

    <div className="connection-grid">
      <div className="connection-form-card">
        <div className="card-heading"><div><span className="eyebrow">ADD</span><h3>新增连接</h3></div><PlugZap size={18} /></div>
        <label className="field-wide"><span>连接名称（用于工具名前缀）</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="weather" /></label>
        <label className="field-wide"><span>Streamable HTTP 端点</span><input type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://example.com/mcp" /></label>
        <div className="connection-actions">
          <button className="primary-button" disabled={Boolean(busy) || !name || !baseUrl} onClick={() => void run("create", async () => {
            await studioApi.createMcpConnection({ name, baseUrl });
            setName(""); setBaseUrl(""); await reload();
          })}>添加连接</button>
        </div>
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>

      <div className="connection-form-card">
        <div className="card-heading"><div><span className="eyebrow">CONNECTIONS</span><h3>已配置连接</h3></div><span className="count-badge">{connections.length}</span></div>
        {connections.length === 0 ? <p className="empty-copy">还没有外部 MCP 连接。</p> : <div className="model-list">
          {connections.map((conn) => <article key={conn.id}>
            <div><strong>{conn.name}</strong><small>{conn.baseUrl}</small><small>{conn.status === "connected" ? "已连接" : conn.status === "error" ? `失败：${conn.lastError ?? ""}` : "未检测"}</small></div>
            <div className="connection-actions">
              <button className="soft-button" disabled={Boolean(busy)} onClick={() => void run(`test-${conn.id}`, async () => {
                await studioApi.mcpTest(conn.id); await reload();
              })}><CheckCircle2 size={13} />测试</button>
              <button className="soft-button" disabled={Boolean(busy)} onClick={() => void run(`tools-${conn.id}`, async () => {
                await loadTools(conn.id);
              })}>列出工具</button>
              <button className="soft-button" disabled={Boolean(busy)} onClick={() => void run(`del-${conn.id}`, async () => {
                if (window.confirm(`删除连接 ${conn.name}？`)) { await studioApi.deleteMcpConnection(conn.id); await reload(); }
              })}><Trash2 size={13} />删除</button>
            </div>
            {tools[conn.id] && <div className="model-list" style={{ marginTop: 8 }}>
              {(tools[conn.id] ?? []).map((tool) => <article key={tool.name}>
                <div><strong>{tool.name}</strong><small>{tool.description || "无描述"}</small></div>
                <button className="soft-button" disabled={Boolean(busy)} onClick={() => void run(`enable-${conn.id}-${tool.name}`, async () => {
                  await studioApi.mcpEnableTool(conn.id, { toolName: tool.name, agentId });
                })}>授权给当前 Agent</button>
              </article>)}
            </div>}
          </article>)}
        </div>}
      </div>
    </div>
  </section>;
}
