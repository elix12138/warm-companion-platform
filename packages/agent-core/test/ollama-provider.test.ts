import { describe, expect, it, vi } from "vitest";
import type { ModelConnection } from "@warm/contracts";
import {
  MockModelProvider,
  ModelProviderRegistry,
  OllamaModelProvider,
  type ModelChunk,
  type ModelRequest
} from "../src/index.js";

const profile = { gentle: 82, humor: 38, proactive: 64, detail: 62 };
const options = {
  baseUrl: "http://localhost:11434/",
  model: "qwen2.5:7b",
  temperature: 0.7,
  topP: 0.9,
  numCtx: 4096,
  timeoutMs: 1000,
  keepAlive: "10m"
};
const request: ModelRequest = {
  prompt: "当前问题",
  systemPrompt: "保持温暖简洁",
  agentSlug: "ache",
  agentName: "阿澈",
  profile
};

function streamResponse(chunks: Array<string | Uint8Array>, init?: ResponseInit): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      controller.close();
    }
  }), init);
}

async function collect(provider: OllamaModelProvider, override: Partial<ModelRequest> = {}): Promise<ModelChunk[]> {
  const chunks: ModelChunk[] = [];
  for await (const chunk of provider.stream({ ...request, ...override })) chunks.push(chunk);
  return chunks;
}

describe("OllamaModelProvider", () => {
  it("发送 system、完整历史、生成参数、工具和 Schema，并解析跨 chunk NDJSON", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(streamResponse([
      "{\"message\":{\"content\":\"你\"},\"done\":false}\n{\"message\":{\"con",
      "tent\":\"好\"},\"done\":false}\n{\"message\":{\"content\":\"\"},\"done\":true,\"prompt_eval_count\":12,\"eval_count\":2}\n"
    ]));
    const provider = new OllamaModelProvider(options, fetchMock);
    const toolContent = JSON.stringify({ ok: true, result: { id: "task-1", title: "给妈妈打电话" } });
    const chunks = await collect(provider, {
      messages: [
        { role: "user", content: "之前的问题" },
        {
          role: "assistant", content: "之前的回答",
          toolCalls: [{ id: "call-1", name: "create_task", arguments: { title: "给妈妈打电话" } }]
        },
        { role: "tool", name: "create_task", toolCallId: "call-1", content: toolContent },
        { role: "user", content: "当前问题" }
      ],
      tools: [{ name: "create_task", description: "创建任务", parameters: { type: "object" } }],
      responseSchema: { type: "object", properties: { answer: { type: "string" } } }
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String(init?.body));
    expect(url).toBe("http://localhost:11434/api/chat");
    expect(body.model).toBe("qwen2.5:7b");
    expect(body.keep_alive).toBe("10m");
    expect(body.options).toEqual({ temperature: 0.7, top_p: 0.9, num_ctx: 4096 });
    expect(body.messages[0]).toMatchObject({ role: "system", content: expect.stringContaining("保持温暖简洁") });
    expect(body.messages[0].content).toContain("温柔 82");
    expect(body.messages[0].content).toContain("每次响应最多调用一个工具");
    expect(body.messages.slice(1)).toEqual([
      { role: "user", content: "之前的问题" },
      {
        role: "assistant", content: "之前的回答",
        tool_calls: [{
          id: "call-1", type: "function",
          function: { name: "create_task", arguments: { title: "给妈妈打电话" } }
        }]
      },
      { role: "tool", name: "create_task", tool_call_id: "call-1", content: toolContent },
      { role: "user", content: "当前问题" }
    ]);
    expect(body.tools[0].function.name).toBe("create_task");
    expect(body.format.type).toBe("object");
    expect(chunks.filter((chunk) => chunk.type === "message.delta").map((chunk) => chunk.type === "message.delta" ? chunk.delta : "")).toEqual(["你", "好"]);
    expect(chunks.at(-1)).toEqual({ type: "model.usage", promptTokens: 12, completionTokens: 2 });
  });

  it("messages 为空时使用 prompt，并处理 TextDecoder 尾行和跨字节中文", async () => {
    const bytes = new TextEncoder().encode("{\"message\":{\"content\":\"完成\"},\"done\":true,\"prompt_eval_count\":3,\"eval_count\":1}");
    const splitAt = bytes.length - 8;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(streamResponse([bytes.slice(0, splitAt), bytes.slice(splitAt)]));
    const chunks = await collect(new OllamaModelProvider(options, fetchMock), { messages: [] });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.messages).toHaveLength(2);
    expect(body.messages[1]).toEqual({ role: "user", content: "当前问题" });
    expect(chunks[0]).toMatchObject({ type: "message.delta", delta: "完成" });
    expect(chunks.at(-1)).toMatchObject({ type: "model.usage", promptTokens: 3, completionTokens: 1 });
  });

  it("产出真实工具调用，不将工具调用误判为空响应", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(streamResponse([
      "{\"message\":{\"content\":\"\",\"tool_calls\":[{\"function\":{\"name\":\"create_task\",\"arguments\":\"{\\\"title\\\":\\\"给妈妈打电话\\\"}\"}}]},\"done\":true}\n"
    ]));
    const chunks = await collect(new OllamaModelProvider(options, fetchMock));
    expect(chunks).toEqual([{
      type: "tool.call",
      toolCall: { id: "ollama-call-1", name: "create_task", arguments: { title: "给妈妈打电话" } }
    }]);
  });

  it("从 /api/tags 返回真实模型清单", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      models: [{ name: "qwen2.5:7b", size: 4683087332, modified_at: "2026-11-02T01:09:43+08:00" }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const models = await new OllamaModelProvider(options, fetchMock).listModels();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://localhost:11434/api/tags");
    expect(models).toEqual([{ name: "qwen2.5:7b", size: 4683087332, modifiedAt: "2026-11-02T01:09:43+08:00" }]);
  });

  it("模型缺失和 HTTP 错误明确失败，不回退 Mock", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ error: "model 'missing' not found" }), { status: 404 }));
    await expect(collect(new OllamaModelProvider(options, fetchMock))).rejects.toThrow("Ollama HTTP 404：model 'missing' not found");
  });

  it("拒绝坏 JSON、流内模型错误、断流和空响应", async () => {
    const cases = [
      ["{bad json}\n", "无效 NDJSON"],
      ["{\"error\":\"model crashed\"}\n", "model crashed"],
      ["{\"message\":{\"content\":\"未完\"},\"done\":false}\n", "完成标记前中断"],
      ["{\"message\":{\"content\":\"\"},\"done\":true}\n", "空响应"]
    ] as const;
    for (const [payload, message] of cases) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(streamResponse([payload]));
      await expect(collect(new OllamaModelProvider(options, fetchMock))).rejects.toThrow(message);
    }
  });

  it("支持外部取消和连接超时", async () => {
    const pendingFetch = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise<Response>((_resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    const controller = new AbortController();
    controller.abort();
    await expect(collect(new OllamaModelProvider(options, pendingFetch), { abortSignal: controller.signal })).rejects.toThrow("已取消");
    await expect(collect(new OllamaModelProvider({ ...options, timeoutMs: 5 }, pendingFetch))).rejects.toThrow("超时");
  });
});

describe("ModelProviderRegistry", () => {
  const connection: ModelConnection = {
    id: "connection-local",
    name: "本机 Ollama",
    provider: "ollama",
    baseUrl: "http://localhost:11434",
    defaultModel: "qwen2.5:7b",
    temperature: 0.7,
    topP: 0.9,
    numCtx: 4096,
    timeoutMs: 120000,
    keepAlive: "10m",
    status: "unknown",
    latencyMs: null,
    lastError: null,
    lastCheckedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  it("仅显式 Mock 或测试强制模式使用 Mock", () => {
    const registry = new ModelProviderRegistry(false);
    expect(registry.resolve({ provider: "mock", modelName: "mock" })).toBeInstanceOf(MockModelProvider);
    expect(registry.resolve({ provider: "ollama", modelName: "qwen2.5:7b", connection })).toBeInstanceOf(OllamaModelProvider);
    expect(new ModelProviderRegistry(true).resolve({ provider: "ollama", modelName: "qwen2.5:7b" })).toBeInstanceOf(MockModelProvider);
  });

  it("Ollama 缺连接和未知 Provider 必须抛错", () => {
    const registry = new ModelProviderRegistry(false);
    expect(() => registry.resolve({ provider: "ollama", modelName: "qwen2.5:7b" })).toThrow("未配置模型连接");
    expect(() => registry.resolve({ provider: "unknown", modelName: "unknown" })).toThrow("未知模型 Provider");
  });
});
