import type { ModelTool } from "@warm/contracts";

export interface McpClientOptions {
  /** streamable-http 端点（/mcp 或 /sse 均可，本实现只走 POST JSON-RPC） */
  baseUrl: string;
  /** 可选 Authorization 头（如 Bearer token） */
  apiKey?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface JsonRpcResponse<T> {
  jsonrpc: "2.0";
  id: number | string;
  result?: T;
  error?: { code: number; message: string };
}

/**
 * 极简 MCP 客户端（JSON-RPC 2.0 over streamable-http）。
 * 不依赖官方 SDK：只实现 initialize / tools/list / tools/call，
 * 所有调用都走一次单次 POST，不做长会话，便于测试与诚实失败。
 */
export class McpClient {
  private nextId = 1;
  private initialized = false;

  constructor(private readonly options: McpClientOptions) {}

  private async rpc<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const timeoutMs = this.options.timeoutMs ?? 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream"
      };
      if (this.options.apiKey) headers.Authorization = `Bearer ${this.options.apiKey}`;
      const response = await fetch(this.options.baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`MCP HTTP ${response.status}`);
      }
      const text = await response.text();
      // streamable-http 可能返回 SSE（text/event-stream）或纯 JSON；都解析出 data: 行。
      const jsonLine = text.split("\n").map((line) => line.trim()).find((line) => line.startsWith("{"));
      if (!jsonLine) throw new Error("MCP 响应不是 JSON");
      const parsed = JSON.parse(jsonLine) as JsonRpcResponse<T>;
      if (parsed.error) throw new Error(`MCP 错误 ${parsed.error.code}：${parsed.error.message}`);
      if (parsed.result === undefined) throw new Error("MCP 响应缺少 result");
      return parsed.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "warm-companion", version: "0.1.0" }
    });
    this.initialized = true;
  }

  async listTools(): Promise<McpTool[]> {
    await this.initialize();
    const result = await this.rpc<{ tools: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> }>("tools/list", {});
    return result.tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema ?? { type: "object", properties: {} }
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }> {
    await this.initialize();
    return this.rpc("tools/call", { name, arguments: args });
  }
}

/** 把 MCP 工具名映射为 Agent 可注册的 ModelTool（加前缀避免与本地工具冲突） */
export function toModelTool(tool: McpTool, connectionName: string): ModelTool {
  return {
    name: `mcp:${connectionName}:${tool.name}`,
    description: tool.description || `外部 MCP 工具（${connectionName}）`,
    parameters: tool.inputSchema
  };
}
