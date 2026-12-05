import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { GitBranch, Layers3, ShieldCheck, Wrench, Zap, X, RotateCcw, Trash2, Package } from "lucide-react";
import { studioApi, type FlowCanvas as FlowCanvasData, type FlowCanvasNode } from "../shared/api";

const NODE_COLORS: Record<string, string> = {
  agent: "#4a6b52", skill: "#6b5a8a", mcp: "#8a6a4a", approval: "#8a4a4a", outbox: "#4a5a8a"
};
const NODE_ICONS: Record<string, typeof GitBranch> = {
  agent: GitBranch, skill: Layers3, mcp: Wrench, approval: ShieldCheck, outbox: Zap
};
const NODE_LABELS: Record<string, string> = {
  agent: "Agent", skill: "Skill", mcp: "MCP 工具", approval: "审批", outbox: "Outbox"
};

/** 左侧 Skill/MCP 库面板 — 可拖入画布的可添加节点模板 */
const LIBRARY_ITEMS: Array<{ type: "skill" | "mcp" | "approval" | "outbox"; label: string; detail: string }> = [
  { type: "skill", label: "问候开场白", detail: "Skill：首轮友好破冰" },
  { type: "skill", label: "情绪识别", detail: "Skill：ASR + 情感分类" },
  { type: "skill", label: "记忆抽取", detail: "Skill：写入用户画像" },
  { type: "mcp", label: "本地知识库", detail: "MCP：向量检索" },
  { type: "mcp", label: "日历服务", detail: "MCP：读取/创建日程" },
  { type: "approval", label: "外发审批", detail: "人工确认 Outbox" },
  { type: "outbox", label: "主动消息", detail: "定时触发的 Outbox" }
];

interface PositionedNode extends FlowCanvasNode {
  x: number; y: number; w: number; h: number;
  draft?: boolean;
}

const STORAGE_KEY = "flow-canvas-layout-v1";
const DRAFT_KEY = "flow-canvas-draft-v1";

interface DraftNode extends FlowCanvasNode {
  draft?: boolean;
}

function loadSavedLayout(): Record<string, { x: number; y: number }> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLayout(layout: Record<string, { x: number; y: number }>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch { /* 忽略存储失败 */ }
}

function loadDraftNodes(): DraftNode[] {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveDraftNodes(nodes: DraftNode[]) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(nodes));
  } catch { /* 忽略存储失败 */ }
}

export function FlowCanvas() {
  const [data, setData] = useState<FlowCanvasData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [userPositions, setUserPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [draftNodes, setDraftNodes] = useState<DraftNode[]>([]);
  const [dragOverStage, setDragOverStage] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const libraryDragRef = useRef<typeof LIBRARY_ITEMS[number] | null>(null);

  useEffect(() => {
    studioApi.flowCanvas()
      .then(setData)
      .catch((e) => setError(e.message ?? "加载失败"))
      .finally(() => setLoading(false));
  }, []);

  // 加载保存的布局 + 草稿
  useEffect(() => {
    setUserPositions(loadSavedLayout());
    setDraftNodes(loadDraftNodes());
  }, []);

  const positioned = useMemo(() => {
    if (!data) return null;
    const allNodes: FlowCanvasNode[] = [...data.nodes, ...draftNodes];
    const layers: Record<string, FlowCanvasNode[]> = {
      agent: [], skill: [], mcp: [], approval: [], outbox: []
    };
    for (const n of allNodes) layers[n.type]?.push(n);
    const W = 900, H = 460;
    const positions: PositionedNode[] = [];
    const layerDefs: Array<{ key: string; y: number }> = [
      { key: "agent", y: 40 },
      { key: "skill", y: 170 },
      { key: "mcp", y: 170 },
      { key: "approval", y: 300 },
      { key: "outbox", y: 300 }
    ];
    for (const layer of layerDefs) {
      const nodes = layers[layer.key] ?? [];
      const count = nodes.length;
      const totalWidth = count * 200;
      const startX = Math.max(20, (W - totalWidth) / 2);
      nodes.forEach((n, i) => {
        // 用户手动拖拽的位置优先
        const saved = userPositions[n.id];
        const draftNode = draftNodes.find((d) => d.id === n.id);
        positions.push({
          ...n,
          x: saved?.x ?? startX + i * 200,
          y: saved?.y ?? layer.y,
          w: 170, h: 60,
          draft: Boolean(draftNode)
        });
      });
    }
    return { positions, W, H };
  }, [data, userPositions, draftNodes]);

  // 鼠标拖拽（画布内已有节点）
  const handleMouseDown = useCallback((nodeId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const node = positioned?.positions.find((p) => p.id === nodeId);
    if (!node) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    setDragging(nodeId);
    setDragOffset({
      x: e.clientX - rect.left - node.x,
      y: e.clientY - rect.top - node.y
    });
  }, [positioned]);

  useEffect(() => {
    if (!dragging) return;
    const handleMouseMove = (e: MouseEvent) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      const x = Math.max(0, Math.min(rect.width - 170, e.clientX - rect.left - dragOffset.x));
      const y = Math.max(0, Math.min(rect.height - 60, e.clientY - rect.top - dragOffset.y));
      setUserPositions((prev) => ({ ...prev, [dragging]: { x, y } }));
    };
    const handleMouseUp = () => {
      setDragging(null);
      saveLayout(userPositions);
    };
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [dragging, dragOffset, userPositions]);

  // 左侧库节点 → HTML5 drag 起点
  const handleLibraryDragStart = useCallback((item: typeof LIBRARY_ITEMS[number], e: React.DragEvent) => {
    libraryDragRef.current = item;
    e.dataTransfer.effectAllowed = "copy";
    try { e.dataTransfer.setData("text/flow-canvas-library", JSON.stringify(item)); } catch { /* 某些浏览器不支持自定义 MIME */ }
  }, []);

  // 画布作为 drop 目标
  const handleStageDragOver = useCallback((e: React.DragEvent) => {
    if (!libraryDragRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDragOverStage(true);
  }, []);

  const handleStageDragLeave = useCallback(() => {
    setDragOverStage(false);
  }, []);

  const handleStageDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOverStage(false);
    const item = libraryDragRef.current;
    libraryDragRef.current = null;
    if (!item) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const id = `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const x = Math.max(0, Math.min(rect.width - 170, e.clientX - rect.left - 85));
    const y = Math.max(0, Math.min(rect.height - 60, e.clientY - rect.top - 30));
    const newNode: DraftNode = {
      id,
      label: item.label,
      type: item.type,
      status: "草稿",
      detail: item.detail,
      draft: true
    };
    setDraftNodes((prev) => {
      const next = [...prev, newNode];
      saveDraftNodes(next);
      return next;
    });
    setUserPositions((prev) => {
      const next = { ...prev, [id]: { x, y } };
      saveLayout(next);
      return next;
    });
    setSelectedNode(id);
  }, []);

  const removeDraftNode = useCallback((id: string) => {
    setDraftNodes((prev) => {
      const next = prev.filter((n) => n.id !== id);
      saveDraftNodes(next);
      return next;
    });
    setUserPositions((prev) => {
      const next = { ...prev };
      delete next[id];
      saveLayout(next);
      return next;
    });
    setSelectedNode((cur) => (cur === id ? null : cur));
  }, []);

  const resetLayout = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(DRAFT_KEY);
    setUserPositions({});
    setDraftNodes([]);
    setSelectedNode(null);
  }, []);

  if (loading) return <div className="flow-canvas-loading">加载编排视图…</div>;
  if (error) return <div className="flow-canvas-error">加载失败：{error}</div>;
  if (!data || !positioned) return <div className="flow-canvas-empty">暂无编排数据</div>;

  const posById = new Map(positioned.positions.map((p) => [p.id, p]));
  const selected = selectedNode ? posById.get(selectedNode) ?? null : null;

  return (
    <div className="flow-canvas flow-canvas-with-library">
      <aside className="flow-library-panel">
        <header>
          <Package size={14} />
          <strong>节点库</strong>
        </header>
        <p className="flow-library-hint">拖到画布即可创建草稿节点</p>
        <ul>
          {LIBRARY_ITEMS.map((item) => (
            <li
              key={item.label}
              draggable
              onDragStart={(e) => handleLibraryDragStart(item, e)}
            >
              {(() => { const Icon = NODE_ICONS[item.type] ?? Package; return <Icon size={12} style={{ color: NODE_COLORS[item.type] }} />; })()}
              <div>
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
              </div>
            </li>
          ))}
        </ul>
      </aside>

      <div className="flow-canvas-main">
        <header className="flow-canvas-header">
          <div><h2>可视化编排画布</h2><p>可拖拽布局 · 抢占 Flowise 退场心智 · 带版本化 + PDCA + 审批幂等的画布</p></div>
          <div className="flow-canvas-header-actions">
            <button className="flow-reset-btn" onClick={resetLayout} title="重置为自动分层布局">
              <RotateCcw size={12} /> 重置布局
            </button>
            <div className="trust-markers">
              {data.trustMarkers.versionedAgents && <span title="所有 Agent/Skill 都有版本号"><GitBranch size={12} /> 版本化</span>}
              {data.trustMarkers.canaryRollout && <span title="灰度发布可回滚"><Layers3 size={12} /> 灰度</span>}
              {data.trustMarkers.humanApproval && <span title="外发/发布前必须人工确认"><ShieldCheck size={12} /> 审批</span>}
              {data.trustMarkers.outboxCancellable && <span title="Outbox 7 态 + 撤销窗口"><Zap size={12} /> 可撤销</span>}
            </div>
          </div>
        </header>

        <div
          className={`flow-canvas-stage ${dragOverStage ? "drag-over" : ""}`}
          ref={stageRef}
          style={{ width: positioned.W, height: positioned.H }}
          onDragOver={handleStageDragOver}
          onDragLeave={handleStageDragLeave}
          onDrop={handleStageDrop}
        >
          <svg className="flow-edges" width={positioned.W} height={positioned.H}>
            {data.edges.map((edge, i) => {
              const from = posById.get(edge.from);
              const to = posById.get(edge.to);
              if (!from || !to) return null;
              const x1 = from.x + from.w / 2, y1 = from.y + from.h;
              const x2 = to.x + to.w / 2, y2 = to.y;
              const midY = (y1 + y2) / 2;
              return (
                <path key={i} d={`M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`}
                  fill="none" stroke="#c0c0c0" strokeWidth="1.5" strokeDasharray="4 3" />
              );
            })}
          </svg>

          {positioned.positions.map((node) => {
            const Icon = NODE_ICONS[node.type] ?? GitBranch;
            const color = NODE_COLORS[node.type] ?? "#666";
            const isSelected = selectedNode === node.id;
            const isDragging = dragging === node.id;
            return (
              <div key={node.id}
                className={`flow-node flow-node-${node.type} ${node.draft ? "flow-node-draft" : ""} ${isSelected ? "selected" : ""} ${isDragging ? "dragging" : ""}`}
                style={{ left: node.x, top: node.y, width: node.w, borderColor: color, cursor: isDragging ? "grabbing" : "grab" }}
                onMouseDown={(e) => handleMouseDown(node.id, e)}
                onClick={() => setSelectedNode(isSelected ? null : node.id)}
              >
                <header style={{ color }}>
                  <Icon size={14} />
                  <strong>{node.label}</strong>
                  {node.version !== undefined && <span className="flow-node-version">v{node.version}</span>}
                  {node.draft && <span className="flow-node-draft-badge">草稿</span>}
                </header>
                <p>{node.detail ?? node.status}</p>
                <div className="flow-node-type">{NODE_LABELS[node.type]}</div>
              </div>
            );
          })}
        </div>

        {selected && (
          <div className="flow-node-detail">
            <header>
              <strong>{selected.label}</strong>
              <div style={{ display: "flex", gap: 6 }}>
                {selected.draft && (
                  <button
                    onClick={() => removeDraftNode(selected.id)}
                    title="删除草稿节点"
                    style={{ color: "#8a4a4a", background: "none", border: "none", cursor: "pointer", padding: 2 }}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
                <button onClick={() => setSelectedNode(null)}><X size={14} /></button>
              </div>
            </header>
            <dl>
              <dt>类型</dt><dd>{NODE_LABELS[selected.type]}</dd>
              <dt>状态</dt><dd>{selected.status}</dd>
              {selected.draft && <><dt>草稿</dt><dd>已保存到本地浏览器，未发布到后端</dd></>}
              {selected.version !== undefined && <><dt>版本</dt><dd>v{selected.version}</dd></>}
              {selected.detail && <><dt>详情</dt><dd>{selected.detail}</dd></>}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
