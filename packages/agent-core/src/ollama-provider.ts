import type { ModelMessage, OllamaModel } from "@warm/contracts";
import type { ModelChunk, ModelProvider, ModelRequest } from "./ports.js";

export interface OllamaConnectionOptions {
  baseUrl: string;
  model: string;
  temperature?: number;
  topP?: number;
  numCtx?: number;
  timeoutMs?: number;
  keepAlive?: string;
}

interface OllamaToolCall {
  function?: {
    name?: string;
    arguments?: unknown;
  };
}

interface OllamaStreamEvent {
  message?: {
    content?: string;
    tool_calls?: OllamaToolCall[];
  };
  done?: boolean;
  error?: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

function requestSignal(timeoutMs: number, external?: AbortSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return {
    timeout,
    signal: external ? AbortSignal.any([external, timeout]) : timeout
  };
}

function normalizeError(error: unknown, timeout: AbortSignal, external?: AbortSignal): Error {
  if (external?.aborted) return new Error("Ollama 请求已取消");
  if (timeout.aborted) return new Error("Ollama 请求超时");
  return error instanceof Error ? error : new Error("Ollama 请求失败");
}

async function httpError(response: Response): Promise<Error> {
  const text = await response.text();
  let detail = text;
  try {
    const body = JSON.parse(text) as { error?: unknown };
    if (typeof body.error === "string") detail = body.error;
  } catch {
    // 非 JSON 错误页直接保留原文。
  }
  return new Error(`Ollama HTTP ${response.status}${detail ? `：${detail.slice(0, 500)}` : ""}`);
}

function toolArguments(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Ollama 工具参数必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

function toOllamaMessage(message: ModelMessage) {
  return {
    role: message.role,
    content: message.content,
    ...(message.name ? { name: message.name } : {}),
    ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
    ...(message.toolCalls?.length ? {
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments }
      }))
    } : {})
  };
}

export class OllamaModelProvider implements ModelProvider {
  private readonly options: OllamaConnectionOptions;

  constructor(options: OllamaConnectionOptions, private readonly fetchImpl: typeof fetch = globalThis.fetch) {
    this.options = { ...options, baseUrl: options.baseUrl.replace(/\/+$/, "") };
  }

  async listModels(): Promise<OllamaModel[]> {
    const { signal, timeout } = requestSignal(this.options.timeoutMs ?? 120000);
    try {
      const response = await this.fetchImpl(`${this.options.baseUrl}/api/tags`, { signal });
      if (!response.ok) throw await httpError(response);
      const body = await response.json() as {
        models?: Array<{ name?: unknown; size?: unknown; modified_at?: unknown }>;
      };
      if (!Array.isArray(body.models)) throw new Error("Ollama 模型列表响应格式无效");
      return body.models.map((model) => {
        if (typeof model.name !== "string" || !model.name) throw new Error("Ollama 模型列表包含无效模型名称");
        return {
          name: model.name,
          ...(typeof model.size === "number" ? { size: model.size } : {}),
          ...(typeof model.modified_at === "string" ? { modifiedAt: model.modified_at } : {})
        };
      });
    } catch (error) {
      throw normalizeError(error, timeout);
    }
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelChunk> {
    const { signal, timeout } = requestSignal(this.options.timeoutMs ?? 120000, request.abortSignal);
    try {
      const toolInstructions = request.tools?.length
        ? "当用户明确要求查询、记录、提醒、修改或完成真实事务时，必须调用提供的工具，不得凭空声称已经执行。读取工具可直接使用；写入工具会按策略自动执行或请求审批。每次响应最多调用一个工具；如需连续操作，必须等待上一个工具返回后再发起下一个，禁止提前填写未知 ID。工具返回后，根据真实结果给出简洁中文答复，不要重复已经成功的调用。参数非法时修正后再试；用户拒绝后不要再次发起同一操作。没有事务意图时不要调用工具。"
        : undefined;
      const systemPrompt = [
        request.systemPrompt?.trim(),
        `当前角色：${request.agentName}（${request.agentSlug}）。人格参数范围为 0—100：温柔 ${request.profile.gentle}，幽默 ${request.profile.humor}，主动 ${request.profile.proactive}，详细 ${request.profile.detail}。请在回答中自然体现这些参数。`,
        toolInstructions
      ].filter(Boolean).join("\n\n");
      const history = request.messages?.length
        ? request.messages
        : [{ role: "user" as const, content: request.prompt }];
      const response = await this.fetchImpl(`${this.options.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.options.model,
          stream: true,
          messages: [
            { role: "system", content: systemPrompt },
            ...history.map(toOllamaMessage)
          ],
          ...(this.options.keepAlive ? { keep_alive: this.options.keepAlive } : {}),
          options: {
            ...(this.options.temperature !== undefined ? { temperature: this.options.temperature } : {}),
            ...(this.options.topP !== undefined ? { top_p: this.options.topP } : {}),
            ...(this.options.numCtx !== undefined ? { num_ctx: this.options.numCtx } : {})
          },
          ...(request.tools?.length ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              function: { name: tool.name, description: tool.description, parameters: tool.parameters }
            }))
          } : {}),
          ...(request.responseSchema ? { format: request.responseSchema } : {})
        }),
        signal
      });
      if (!response.ok) throw await httpError(response);
      if (!response.body) throw new Error("Ollama 响应缺少数据流");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let lineNumber = 0;
      let toolCallCount = 0;
      let sawDone = false;
      let sawOutput = false;
      let usageEmitted = false;

      const parseLine = (rawLine: string): OllamaStreamEvent | null => {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (!line.trim()) return null;
        lineNumber += 1;
        try {
          return JSON.parse(line) as OllamaStreamEvent;
        } catch {
          throw new Error(`Ollama 返回了无效 NDJSON（第 ${lineNumber} 行）`);
        }
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          if (done) buffer = "";
          else buffer = lines.pop() ?? "";

          for (const rawLine of lines) {
            const event = parseLine(rawLine);
            if (!event) continue;
            if (event.error) throw new Error(`Ollama 模型错误：${event.error}`);
            const content = event.message?.content;
            if (content) {
              sawOutput = true;
              yield { type: "message.delta", blockIndex: 0, block: { type: "text", content: "" }, delta: content };
            }
            for (const call of event.message?.tool_calls ?? []) {
              const name = call.function?.name;
              if (!name) throw new Error("Ollama 工具调用缺少函数名称");
              sawOutput = true;
              toolCallCount += 1;
              yield {
                type: "tool.call",
                toolCall: { id: `ollama-call-${toolCallCount}`, name, arguments: toolArguments(call.function?.arguments) }
              };
            }
            if (!usageEmitted && (typeof event.prompt_eval_count === "number" || typeof event.eval_count === "number")) {
              usageEmitted = true;
              yield {
                type: "model.usage",
                promptTokens: typeof event.prompt_eval_count === "number" ? event.prompt_eval_count : null,
                completionTokens: typeof event.eval_count === "number" ? event.eval_count : null
              };
            }
            if (event.done) sawDone = true;
          }
          if (done) break;
        }
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
      } finally {
        reader.releaseLock();
      }

      if (!sawDone) throw new Error("Ollama 响应在完成标记前中断");
      if (!sawOutput) throw new Error("Ollama 返回了空响应");
    } catch (error) {
      throw normalizeError(error, timeout, request.abortSignal);
    }
  }
}
