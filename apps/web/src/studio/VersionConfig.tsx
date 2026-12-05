import { useEffect, useState } from "react";
import { Archive, Box, ChevronRight, Copy, GitBranch, Play, Rocket, RotateCcw, Save } from "lucide-react";
import type { AgentVersion, ModelConnection, PersonalityProfile, VersionTestResult } from "@warm/contracts";
import { studioApi, type StudioAgent } from "../shared/api";

const versionStatusText: Record<string, string> = { published: "已发布", draft: "草稿", archived: "已归档" };
const profileLabels: Record<keyof PersonalityProfile, string> = { gentle: "温柔程度", humor: "轻松幽默", proactive: "主动推进", detail: "回应详略" };

export function VersionConfig({ agent, connections, selectedVersionId, onSelectVersion, onChanged }: {
  agent: StudioAgent;
  connections: ModelConnection[];
  selectedVersionId: string;
  onSelectVersion: (id: string) => void;
  onChanged: (id: string) => Promise<void>;
}) {
  const version = agent.versions.find((item) => item.id === selectedVersionId) ?? agent.publishedVersion;
  const [prompt, setPrompt] = useState(version.systemPrompt);
  const [connectionId, setConnectionId] = useState(version.modelConnectionId ?? "");
  const [modelName, setModelName] = useState(version.modelName);
  const [profile, setProfile] = useState(version.defaultProfile);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [test, setTest] = useState<VersionTestResult | null>(null);

  useEffect(() => {
    setPrompt(version.systemPrompt); setConnectionId(version.modelConnectionId ?? "");
    setModelName(version.modelName); setProfile(version.defaultProfile);
    setTest(null); setError(""); setNotice("");
  }, [version.id, version.systemPrompt, version.modelConnectionId, version.modelName, version.defaultProfile]);

  const dirty = version.status === "draft" && (
    prompt !== version.systemPrompt || connectionId !== (version.modelConnectionId ?? "")
    || modelName !== version.modelName || JSON.stringify(profile) !== JSON.stringify(version.defaultProfile)
  );
  const connectionLabel = (id: string | null) => {
    const connection = connections.find((item) => item.id === id);
    return connection ? `${connection.name} · ${connection.baseUrl}` : id ?? "未配置";
  };
  const differences = [
    version.systemPrompt !== agent.publishedVersion.systemPrompt ? "系统提示词" : "",
    version.modelConnectionId !== agent.publishedVersion.modelConnectionId ? "模型连接" : "",
    version.modelName !== agent.publishedVersion.modelName ? "模型" : "",
    JSON.stringify(version.defaultProfile) !== JSON.stringify(agent.publishedVersion.defaultProfile) ? "默认人格" : ""
  ].filter(Boolean);

  const perform = async (kind: string, action: () => Promise<AgentVersion>, message: string) => {
    setBusy(kind); setError(""); setNotice("");
    try {
      const result = await action();
      await onChanged(result.id); setNotice(message); setTest(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "版本操作失败"); }
    finally { setBusy(""); }
  };
  const save = () => perform("save", () => studioApi.patchVersion(version.id, {
    systemPrompt: prompt, modelConnectionId: connectionId, modelName, defaultProfile: profile
  }), "草稿已保存");

  return <section className="version-panel" aria-label={`${agent.name}版本配置`}>
    <div className="version-panel-heading"><span><GitBranch size={15} />版本配置</span><small>{version.status === "draft" ? "草稿可编辑" : "不可变快照"}</small></div>
    <div className="version-selector" role="group" aria-label={`选择${agent.name}的版本`}>
      {agent.versions.map((item) => {
        const isSelected = version.id === item.id;
        const isPublished = agent.publishedVersion.id === item.id;
        return <button key={item.id} className={isSelected ? "active" : ""} aria-pressed={isSelected} onClick={() => onSelectVersion(item.id)}>
          <Box size={14} /><span><strong>v{item.version}</strong><small>{new Date(item.createdAt).toLocaleDateString("zh-CN")}</small></span>
          <em>{isPublished ? "当前发布" : versionStatusText[item.status] ?? item.status}</em>
        </button>;
      })}
    </div>
    <div className="version-detail-heading">
      <div><span className="eyebrow">{version.status === "draft" ? "正在编辑" : "正在预览"}</span><h3>{agent.name} · v{version.version}</h3></div>
      <span className={`status-pill version-status-${version.status}`}>{versionStatusText[version.status] ?? version.status}</span>
    </div>
    <p className="version-preview-note">旧 Session 始终固定原版本；发布会生成新的默认起点，不会迁移旧会话。</p>

    <div className="version-actions">
      {version.status !== "draft" && <button disabled={Boolean(busy)} onClick={() => void perform("draft", () => studioApi.createDraft(agent.id, version.id), "已复制为新草稿")}><Copy size={12} />{busy === "draft" ? "创建中…" : "复制为草稿"}</button>}
      {version.status === "archived" && <button disabled={Boolean(busy)} onClick={() => {
        if (window.confirm(`以 v${version.version} 为蓝本创建并发布一个新版本？旧版本本身保持不变。`)) {
          void perform("rollback", () => studioApi.rollbackVersion(agent.id, version.id), "已创建回滚版本并发布");
        }
      }}><RotateCcw size={12} />回滚到此版</button>}
      <button disabled={Boolean(busy) || dirty} title={dirty ? "请先保存草稿再试跑" : undefined} onClick={() => {
        setBusy("test"); setError(""); setNotice("");
        void studioApi.testVersion(version.id).then(setTest).catch((reason) => setError(reason instanceof Error ? reason.message : "版本测试失败")).finally(() => setBusy(""));
      }}><Play size={12} />{busy === "test" ? "试跑中…" : "真实试跑"}</button>
    </div>

    {version.status === "draft" ? <div className="version-edit-form">
      <label><span>模型连接</span><select value={connectionId} onChange={(event) => {
        const id = event.target.value; setConnectionId(id);
        const connection = connections.find((item) => item.id === id);
        if (connection) setModelName(connection.defaultModel);
      }}>{connections.map((connection) => <option key={connection.id} value={connection.id}>{connection.name} · {connection.baseUrl}</option>)}</select></label>
      <label><span>模型名称</span><input value={modelName} onChange={(event) => setModelName(event.target.value)} /></label>
      <label><span>系统提示词</span><textarea rows={6} value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label>
      <div className="version-profile-editor">{Object.entries(profile).map(([key, value]) => <label key={key}><span>{profileLabels[key as keyof PersonalityProfile]}</span><input type="number" min="0" max="100" value={value} onChange={(event) => setProfile((current) => ({ ...current, [key]: Math.max(0, Math.min(100, Number(event.target.value))) }))} /></label>)}</div>
      <div className="version-actions draft-actions">
        <button disabled={Boolean(busy) || !dirty || !connectionId} onClick={() => void save()}><Save size={12} />{busy === "save" ? "保存中…" : dirty ? "保存草稿" : "已保存"}</button>
        <button className="publish-action" disabled={Boolean(busy) || dirty} title={dirty ? "请先保存草稿" : undefined} onClick={() => void perform("publish", () => studioApi.publishVersion(version.id), "版本已发布，旧 Session 不受影响")}><Rocket size={12} />发布版本</button>
        <button disabled={Boolean(busy)} onClick={() => void perform("archive", () => studioApi.archiveVersion(version.id), "草稿已归档")}><Archive size={12} />归档</button>
      </div>
    </div> : <>
      <dl className="config-list"><div><dt>Provider</dt><dd>{version.modelProvider}</dd></div><div><dt>Model</dt><dd>{version.modelName}</dd></div></dl>
      <details className="prompt-details"><summary>系统提示词<ChevronRight size={14} /></summary><p>{version.systemPrompt}</p></details>
      <div className="default-profiles"><div className="profile-heading"><span className="eyebrow">默认人格</span><small>0—100</small></div>
        {Object.entries(version.defaultProfile).map(([key, value]) => <div className="profile-row" key={key}><span>{profileLabels[key as keyof PersonalityProfile]}</span><output>{value}</output><meter min={0} max={100} value={value} aria-label={`${profileLabels[key as keyof PersonalityProfile]} ${value}/100`} /></div>)}
      </div>
    </>}

    {version.id !== agent.publishedVersion.id && <details className="version-diff">
      <summary>相对当前发布版：{differences.length ? `变更 ${differences.join("、")}` : "配置一致"}</summary>
      <div className="version-diff-content">
        {version.modelConnectionId !== agent.publishedVersion.modelConnectionId && <div><span>模型连接</span><del>{connectionLabel(agent.publishedVersion.modelConnectionId)}</del><ins>{connectionLabel(version.modelConnectionId)}</ins></div>}
        {version.modelName !== agent.publishedVersion.modelName && <div><span>模型</span><del>{agent.publishedVersion.modelName}</del><ins>{version.modelName}</ins></div>}
        {version.systemPrompt !== agent.publishedVersion.systemPrompt && <div><span>系统提示词</span><del>{agent.publishedVersion.systemPrompt}</del><ins>{version.systemPrompt}</ins></div>}
        {Object.entries(version.defaultProfile).map(([key, value]) => {
          const before = agent.publishedVersion.defaultProfile[key as keyof PersonalityProfile];
          return before === value ? null : <div key={key}><span>{profileLabels[key as keyof PersonalityProfile]}</span><del>{before}</del><ins>{value}</ins></div>;
        })}
      </div>
    </details>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p className="inline-notice" role="status">{notice}</p>}
    {test && <div className="version-test-result" role="status"><span>试跑成功 · {test.latencyMs} ms · {test.modelName}</span><p>{test.content}</p></div>}
  </section>;
}
