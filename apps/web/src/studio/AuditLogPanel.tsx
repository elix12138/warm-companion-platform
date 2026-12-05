import { useEffect, useState } from "react";
import { FileDown, ShieldCheck } from "lucide-react";
import { api, type AuditLogEntry } from "../shared/api";

export function AuditLogPanel() {
  const [logs, setLogs] = useState<AuditLogEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    api.exportAudit()
      .then(setLogs)
      .catch((e) => setError(e.message ?? "加载失败"))
      .finally(() => setLoading(false));
  }, []);

  const download = () => {
    if (!logs) return;
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <div className="audit-log-loading">加载审计日志…</div>;
  if (error) return <div className="audit-log-error">加载失败：{error}</div>;

  return (
    <div className="audit-log-panel">
      <header className="audit-log-header">
        <div>
          <h2><ShieldCheck size={16} /> 审计日志导出</h2>
          <p>企业合规审计 · 当前工作区最近 {logs?.length ?? 0} 条记录</p>
        </div>
        {logs && logs.length > 0 && (
          <button className="audit-download-btn" onClick={download}>
            <FileDown size={14} /> 下载 JSON
          </button>
        )}
      </header>

      {!logs || logs.length === 0 ? (
        <div className="audit-log-empty">暂无审计记录</div>
      ) : (
        <table className="audit-log-table">
          <thead>
            <tr><th>时间</th><th>动作</th><th>操作者</th><th>目标</th><th>详情</th></tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id}>
                <td>{new Date(log.createdAt).toLocaleString("zh-CN")}</td>
                <td><code>{log.action}</code></td>
                <td>{log.actorUserId ?? "system"}</td>
                <td>{log.targetType ?? "-"} / {log.targetId ?? "-"}</td>
                <td>{Object.keys(log.details).length > 0 ? <code>{JSON.stringify(log.details).slice(0, 80)}</code> : "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
