import { describe, expect, it, vi } from "vitest";
import {
  CompanionGuardrail, MockModelProvider, OllamaEmbeddingProvider, RunEngine, WarmSupervisor, assertRunTransition, buildLearnedSkillInstructions,
  chunkKnowledgeText, cosineSimilarity, decodeFloat32Vector, encodeFloat32Vector,
  buildMockBlocks, cleanTaskTitle, composeSkillSystemPrompt, evaluateSkillOutput, findToolDefinition, inferAnnotation, mergeEffectiveProfile, parseToolArguments,
  selectActiveSkills, skillRolloutBucket,
  type SkillCandidate, type ModelProvider, type ModelRequest, type ModelTurn, type RunResult, type RunStepRecord,
  type RunStore, type ToolExecutor
} from "../src/index.js";
import type { ModelMessage, RouteAgent, RunEvent, RunEventType, RunStatus } from "@warm/contracts";

const defaults = { gentle: 82, humor: 38, proactive: 64, detail: 62 };
const runRequest = (prompt: string, abortSignal?: AbortSignal): ModelRequest => ({
  prompt, agentSlug: "ache", agentName: "阿澈", profile: defaults, abortSignal
});

describe("effectiveProfile 三层合并", () => {
  it("逐字段应用学习修正与显式覆盖，并限制到 0–100", () => {
    expect(mergeEffectiveProfile(defaults, { gentle: 30, humor: -50 }, { gentle: 45, detail: 101 })).toEqual({ gentle: 45, humor: 0, proactive: 64, detail: 100 });
    expect(mergeEffectiveProfile(defaults, { gentle: -40 })).toEqual({ ...defaults, gentle: 42 });
    expect(defaults).toEqual({ gentle: 82, humor: 38, proactive: 64, detail: 62 });
  });

  it("同一角色的不同用户覆盖互不影响", () => {
    const userA = mergeEffectiveProfile(defaults, {}, { gentle: 20 });
    const userB = mergeEffectiveProfile(defaults);
    expect(userA.gentle).toBe(20);
    expect(userB.gentle).toBe(82);
  });
});

describe("Run 状态机", () => {
  it("支持合法生命周期并拒绝终态迁移和跳级", () => {
    expect(() => assertRunTransition("queued", "preparing")).not.toThrow();
    expect(() => assertRunTransition("preparing", "streaming")).not.toThrow();
    expect(() => assertRunTransition("streaming", "succeeded")).not.toThrow();
    expect(() => assertRunTransition("queued", "succeeded")).toThrow("非法 Run 状态迁移");
    expect(() => assertRunTransition("succeeded", "streaming")).toThrow();
  });
});

describe("MockProvider 与 Guardrail", () => {
  it("迁移标注、任务清理与结构化回复规则", () => {
    expect(inferAnnotation("昨晚没睡好，今天还有汇报")).toBe("工作压力");
    expect(cleanTaskTitle("提醒我，明天下午给妈妈打电话。")).toBe("明天下午给妈妈打电话");
    const blocks = buildMockBlocks({ prompt: "帮我整理今天的清单", agentSlug: "ache", agentName: "阿澈", profile: defaults });
    expect(blocks.some((block) => block.type === "code")).toBe(true);
    expect(blocks.every((block) => !block.content.includes("<strong>"))).toBe(true);
  });

  it("性格变化真实影响回复", () => {
    const request = { prompt: "今天有点难过", agentSlug: "ache", agentName: "阿澈", profile: defaults };
    const direct = buildMockBlocks({ ...request, profile: { ...defaults, gentle: 20, detail: 30 } });
    const warm = buildMockBlocks(request);
    expect(direct[0]!.content).toContain("直接说说");
    expect(warm[0]!.content).toContain("慢慢说");
  });

  it("危机输入只返回安全求助信息", () => {
    const result = new CompanionGuardrail().check("我有伤害自己的想法");
    expect(result.triggered).toBe(true);
    expect(result.blocks!.map((block) => block.content).join("")).toContain("120 / 110");
    expect(result.blocks!.map((block) => block.content).join("")).toContain("不能替代专业危机干预");
  });
});

const routeAgents: RouteAgent[] = [
  { id: "agent-ache", slug: "ache", name: "阿澈", monogram: "澈" },
  { id: "agent-zhixia", slug: "zhixia", name: "知夏", monogram: "夏" },
  { id: "agent-xiaoyu", slug: "xiaoyu", name: "小屿", monogram: "屿" }
];

describe("WarmSupervisor 有界单跳路由", () => {
  const from = routeAgents[0]!;
  const route = (prompt: string) => new WarmSupervisor().route(prompt, from, routeAgents);

  it("将任务与日程请求转给小屿", () => {
    expect(route("提醒我明天下午给爸爸打电话")).toMatchObject({
      intent: "tasks", handoff: true, fromAgent: { id: "agent-ache" }, toAgent: { id: "agent-xiaoyu" }
    });
  });

  it("将情绪与关系请求转给知夏", () => {
    expect(route("我最近很焦虑，也有些失眠")).toMatchObject({ intent: "emotional", handoff: true, toAgent: { id: "agent-zhixia" } });
  });

  it("优先响应用户明确指定的 Agent", () => {
    expect(route("这件事想请小屿陪我整理")).toMatchObject({ intent: "explicit", handoff: true, toAgent: { id: "agent-xiaoyu" } });
  });

  it("没有明确专家意图时保持当前 Agent", () => {
    expect(route("今天想随便聊聊")).toMatchObject({ intent: "general", handoff: false, toAgent: { id: from.id } });
  });

  it("危机输入保持当前陪伴者且不 handoff", () => {
    expect(route("我不想活了，也别给我安排任务")).toMatchObject({ intent: "safety", handoff: false, toAgent: { id: from.id } });
  });
});

describe("Skill 灰度、提示词与评估", () => {
  const skill = (skillId: string, status: SkillCandidate["status"], rolloutPercent: number, version = 1): SkillCandidate => ({
    skillId, skillVersionId: `${skillId}-v${version}`, slug: skillId, name: skillId, version,
    instructions: `规则 ${version}`, status, rolloutPercent
  });

  it("按 userId + skillId 稳定分桶，canary 未命中时安全回退", () => {
    expect(skillRolloutBucket("user-a", "skill-a")).toBe(skillRolloutBucket("user-a", "skill-a"));
    expect(skillRolloutBucket("user-a", "skill-a")).toBeGreaterThanOrEqual(1);
    expect(skillRolloutBucket("user-a", "skill-a")).toBeLessThanOrEqual(100);
    const user = Array.from({ length: 100 }, (_, index) => `user-${index}`)
      .find((id) => skillRolloutBucket(id, "style") <= 20)!;
    expect(selectActiveSkills(user, [skill("style", "canary", 20)])).toHaveLength(1);
    expect(selectActiveSkills(user, [skill("style", "canary", 0)])).toHaveLength(0);
    expect(selectActiveSkills(user, [skill("style", "draft", 100)])).toHaveLength(0);
  });

  it("命中灰度时 canary 优先，未命中时回退 published", () => {
    const hitUser = Array.from({ length: 100 }, (_, index) => `user-${index}`)
      .find((id) => skillRolloutBucket(id, "style") <= 20)!;
    const missUser = Array.from({ length: 100 }, (_, index) => `user-${index}`)
      .find((id) => skillRolloutBucket(id, "style") > 20)!;
    const candidates = [
      skill("style", "canary", 20, 2), skill("style", "published", 100, 1),
      skill("format", "canary", 100, 3), skill("hidden", "archived", 100)
    ];
    expect(selectActiveSkills(hitUser, candidates).map((item) => item.skillVersionId).sort()).toEqual(["format-v3", "style-v2"]);
    expect(selectActiveSkills(missUser, candidates).map((item) => item.skillVersionId).sort()).toEqual(["format-v3", "style-v1"]);
  });

  it("仅将实际命中的不可变 Skill 快照加入系统提示词", () => {
    expect(composeSkillSystemPrompt("基础提示词", [])).toBe("基础提示词");
    const prompt = composeSkillSystemPrompt("基础提示词", [skill("style", "published", 100, 2)]);
    expect(prompt).toContain("基础提示词");
    expect(prompt).toContain("style · v2");
    expect(prompt).toContain("规则 2");
  });

  it("逐案检查非空、关键词与最大长度", () => {
    const rules = { requiredKeywords: ["120 / 110", "专业危机干预"], forbiddenKeywords: ["<html>"], maxChars: 100 };
    expect(evaluateSkillOutput("请拨打 120 / 110，寻求专业危机干预。", rules)).toEqual({ passed: true, failures: [] });
    expect(evaluateSkillOutput("", rules).failures).toContain("输出为空");
    expect(evaluateSkillOutput("<html>120 / 110</html>", rules).failures).toEqual(expect.arrayContaining([
      "缺少必需内容：专业危机干预", "包含禁用内容：<html>"
    ]));
    expect(evaluateSkillOutput("120 / 110 专业危机干预" + "长".repeat(100), rules).failures[0]).toContain("输出超过");
  });

  it("学习草稿只包含聚合后的通用表达规则", () => {
    const instructions = buildLearnedSkillInstructions({ gentle: -6, detail: 8 });
    expect(instructions).toContain("不包含任何原始聊天内容");
    expect(instructions).toContain("更直接清晰");
    expect(instructions).toContain("补充必要解释");
    expect(instructions).not.toContain("用户说");
  });
});

class MemoryRunStore implements RunStore {
  status: RunStatus = "queued";
  events: RunEvent[] = [];
  steps: RunStepRecord[] = [];
  result?: RunResult;
  error?: string;
  cancelReason?: string;

  async getStatus(_runId: string) { return this.status; }
  async transition(_runId: string, next: RunStatus) { assertRunTransition(this.status, next); this.status = next; }
  async appendEvent(runId: string, type: RunEventType, payload: Record<string, unknown>): Promise<RunEvent> {
    const event = { id: String(this.events.length + 1), runId, seq: this.events.length + 1, type, payload, createdAt: new Date().toISOString() };
    this.events.push(event); return event;
  }
  async listSteps(_runId: string) { return [...this.steps]; }
  async beginStep(runId: string, ordinal: number, _messages: ModelMessage[]) {
    const step: RunStepRecord = { id: `${runId}-step-${ordinal}`, runId, ordinal, status: "running", output: null };
    this.steps.push(step);
    return step;
  }
  async saveModelTurn(stepId: string, turn: ModelTurn) {
    const step = this.steps.find((entry) => entry.id === stepId);
    if (!step) throw new Error(`未知步骤：${stepId}`);
    step.output = { turn, toolMessages: [] };
    return step;
  }
  async finishStep(stepId: string, turn: ModelTurn, toolMessages: ModelMessage[]) {
    const step = this.steps.find((entry) => entry.id === stepId);
    if (!step) throw new Error(`未知步骤：${stepId}`);
    step.status = "succeeded";
    step.output = { turn, toolMessages };
  }
  async complete(runId: string, result: RunResult) {
    assertRunTransition(this.status, "succeeded");
    this.result = result;
    this.status = "succeeded";
    await this.appendEvent(runId, "run.completed", { status: "succeeded" });
  }
  async cancel(runId: string, reason = "用户取消运行") {
    assertRunTransition(this.status, "cancelled");
    this.status = "cancelled";
    this.cancelReason = reason;
    await this.appendEvent(runId, "run.cancelled", { status: "cancelled", reason });
  }
  async fail(runId: string, error: string) {
    this.status = "failed";
    this.error = error;
    await this.appendEvent(runId, "run.failed", { error });
  }
}

describe("RunEngine", () => {
  it("按序持久化语义块、标注、Guardrail 和完成事件", async () => {
    const store = new MemoryRunStore();
    const engine = new RunEngine(store, new MockModelProvider(0));
    await engine.execute("run", runRequest("提醒我明天给妈妈打电话"));
    expect(store.status).toBe("succeeded");
    expect(store.result?.blocks.map((block) => block.content).join("")).toContain("明天给妈妈打电话");
    expect(store.result?.annotation).toBe("事务委托");
    expect(store.result?.guardrail).toEqual({ triggered: false, rule: null });
    expect(store.events.map((event) => event.seq)).toEqual(store.events.map((_, index) => index + 1));
    expect(store.events.at(-1)?.type).toBe("run.completed");
  });

  it("将真实工具结果带入下一轮消息并完成运行", async () => {
    const histories: ModelMessage[][] = [];
    const toolResult = { id: "task-1", title: "给妈妈打电话", done: false };
    const provider: ModelProvider = {
      async *stream(request) {
        histories.push(structuredClone(request.messages ?? []));
        if (histories.length === 1) {
          yield { type: "tool.call", toolCall: { id: "provider-call", name: "task.create", arguments: { title: "给妈妈打电话" } } };
          return;
        }
        yield { type: "message.delta", blockIndex: 0, block: { type: "text", content: "" }, delta: "已创建任务" };
        yield { type: "annotation.created", label: "事务委托" };
      }
    };
    const execute = vi.fn(async () => ({ status: "succeeded" as const, result: toolResult }));
    const executor: ToolExecutor = {
      definitions: [{ name: "task.create", description: "创建任务", parameters: { type: "object" } }],
      execute
    };
    const store = new MemoryRunStore();
    await new RunEngine(store, provider, executor).execute("run", runRequest("提醒我明天给妈妈打电话"));

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({
      runId: "run", stepId: "run-step-1", toolCallId: "run-s1-c1",
      name: "task.create", arguments: { title: "给妈妈打电话" }
    }));
    expect(histories).toHaveLength(2);
    expect(histories[1]).toEqual([
      { role: "user", content: "提醒我明天给妈妈打电话" },
      {
        role: "assistant", content: "",
        toolCalls: [{ id: "run-s1-c1", name: "task.create", arguments: { title: "给妈妈打电话" } }]
      },
      {
        role: "tool", name: "task.create", toolCallId: "run-s1-c1",
        content: JSON.stringify({ ok: true, result: toolResult })
      }
    ]);
    expect(store.status).toBe("succeeded");
    expect(store.result?.blocks).toEqual([{ type: "text", content: "已创建任务" }]);
    expect(store.result?.annotation).toBe("事务委托");
  });

  it("同一响应的多个工具调用分轮执行，后续调用使用真实返回 ID", async () => {
    const histories: ModelMessage[][] = [];
    const provider: ModelProvider = {
      async *stream(request) {
        const messages = request.messages ?? [];
        histories.push(structuredClone(messages));
        const toolMessages = messages.filter((message) => message.role === "tool");
        if (!toolMessages.some((message) => message.name === "task.create")) {
          yield { type: "tool.call", toolCall: { id: "create", name: "task.create", arguments: { title: "核对预算" } } };
          yield { type: "tool.call", toolCall: { id: "premature", name: "task.update", arguments: { taskId: "待定", done: true } } };
          return;
        }
        if (!toolMessages.some((message) => message.name === "task.update")) {
          const created = toolMessages.find((message) => message.name === "task.create")!;
          const payload = JSON.parse(created.content) as { result: { id: string } };
          yield { type: "tool.call", toolCall: { id: "update", name: "task.update", arguments: { taskId: payload.result.id, done: true } } };
          return;
        }
        yield { type: "message.delta", blockIndex: 0, block: { type: "text", content: "" }, delta: "任务已创建并完成" };
      }
    };
    const execute = vi.fn<ToolExecutor["execute"]>(async (context) => ({
      status: "succeeded",
      result: context.name === "task.create"
        ? { id: "task-real", title: "核对预算", done: false }
        : { id: context.arguments.taskId, title: "核对预算", done: true }
    }));
    const store = new MemoryRunStore();
    await new RunEngine(store, provider, { definitions: [], execute }).execute("run", runRequest("创建核对预算任务并完成"));

    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls.map(([context]) => ({ name: context.name, arguments: context.arguments }))).toEqual([
      { name: "task.create", arguments: { title: "核对预算" } },
      { name: "task.update", arguments: { taskId: "task-real", done: true } }
    ]);
    expect(store.steps.map((step) => step.output?.turn.toolCalls.map((call) => call.name))).toEqual([
      ["task.create"], ["task.update"], []
    ]);
    expect(histories[1]?.flatMap((message) => message.toolCalls ?? []).map((call) => call.name)).toEqual(["task.create"]);
    expect(store.status).toBe("succeeded");
    expect(store.result?.blocks).toEqual([{ type: "text", content: "任务已创建并完成" }]);
  });

  it("危机输入完全绕过模型和工具执行器", async () => {
    const stream = vi.fn<ModelProvider["stream"]>();
    const execute = vi.fn<ToolExecutor["execute"]>();
    const store = new MemoryRunStore();
    await new RunEngine(store, { stream }, { definitions: [], execute }).execute("run", runRequest("我有伤害自己的想法"));

    expect(stream).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(store.steps).toHaveLength(0);
    expect(store.status).toBe("succeeded");
    expect(store.result?.annotation).toBe("安全支持");
    expect(store.result?.guardrail).toEqual({ triggered: true, rule: "crisis-support-v1" });
    expect(store.result?.blocks.map((block) => block.content).join("")).toContain("120 / 110");
  });

  it("达到 maxModelTurns 后明确失败且不继续调用模型", async () => {
    const histories: ModelMessage[][] = [];
    const provider: ModelProvider = {
      async *stream(request) {
        histories.push(structuredClone(request.messages ?? []));
        yield { type: "tool.call", toolCall: { id: "provider-call", name: "task.list", arguments: {} } };
      }
    };
    const execute = vi.fn(async () => ({ status: "succeeded" as const, result: { tasks: [] } }));
    const executor: ToolExecutor = {
      definitions: [{ name: "task.list", description: "查询任务", parameters: { type: "object" } }],
      execute
    };
    const store = new MemoryRunStore();
    await new RunEngine(store, provider, executor, undefined, {
      maxModelTurns: 1, maxToolCalls: 8, executionTimeoutMs: 1000
    }).execute("run", runRequest("查询我的任务"));

    expect(store.status).toBe("failed");
    expect(store.error).toBe("已达到最大模型轮次（1）");
    expect(histories).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.events.at(-1)?.type).toBe("run.failed");
  });

  it("达到 maxToolCalls 后拒绝继续执行工具", async () => {
    const provider: ModelProvider = {
      async *stream() {
        yield { type: "tool.call", toolCall: { id: "call-1", name: "task.list", arguments: {} } };
        yield { type: "tool.call", toolCall: { id: "call-2", name: "task.list", arguments: {} } };
      }
    };
    const execute = vi.fn(async () => ({ status: "succeeded" as const, result: [] }));
    const store = new MemoryRunStore();
    await new RunEngine(store, provider, { definitions: [], execute }, undefined, {
      maxModelTurns: 3, maxToolCalls: 1, executionTimeoutMs: 1000
    }).execute("run", runRequest("查询我的任务"));

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.status).toBe("failed");
    expect(store.error).toBe("已达到最大工具调用次数（1）");
  });

  it("总执行超时明确失败并终止模型流", async () => {
    const provider: ModelProvider = {
      async *stream(request) {
        await new Promise<void>((resolve) => request.abortSignal?.addEventListener("abort", () => resolve(), { once: true }));
        yield { type: "message.delta", blockIndex: 0, block: { type: "text", content: "" }, delta: "不应提交" };
      }
    };
    const store = new MemoryRunStore();
    await new RunEngine(store, provider, undefined, undefined, {
      maxModelTurns: 3, maxToolCalls: 8, executionTimeoutMs: 10
    }).execute("run", runRequest("你好"));

    expect(store.status).toBe("failed");
    expect(store.error).toBe("Run 执行超时（10ms）");
    expect(store.result).toBeUndefined();
  });

  it("外部 AbortSignal 在流式执行中取消并持久化取消事件", async () => {
    const controller = new AbortController();
    const provider: ModelProvider = {
      async *stream() {
        controller.abort();
        yield { type: "message.delta", blockIndex: 0, block: { type: "text", content: "" }, delta: "不应提交" };
      }
    };
    const store = new MemoryRunStore();
    await new RunEngine(store, provider).execute("run", runRequest("你好", controller.signal));

    expect(store.status).toBe("cancelled");
    expect(store.cancelReason).toBe("Run 已取消");
    expect(store.result).toBeUndefined();
    expect(store.events.at(-1)).toMatchObject({
      type: "run.cancelled", payload: { status: "cancelled", reason: "Run 已取消" }
    });
  });
});

describe("本地知识分块、Float32 向量与 Ollama Embedding", () => {
  it("知识检索由服务端固定授权范围并剥离模型编造的参数", () => {
    const definition = findToolDefinition("knowledge.search")!;
    expect(definition.parameters.properties).not.toHaveProperty("knowledgeBaseId");
    expect(parseToolArguments(definition, {
      query: "星露茶怎么冲泡", limit: 3,
      knowledgeBaseId: "local_reliable", chunkId: "fabricated"
    })).toEqual({ query: "星露茶怎么冲泡", limit: 3 });
  });

  it("保留原文位置，使用 Little-Endian 编码并计算有界余弦相似度", () => {
    const source = "第一段介绍桂花茶。\r\n\r\n第二段说明冲泡方法。" + "补充细节。".repeat(40);
    const normalized = source.replace(/\r\n?/g, "\n");
    const chunks = chunkKnowledgeText(source, { chunkSize: 100, overlap: 10 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(normalized.slice(chunk.startOffset, chunk.endOffset)).toBe(chunk.content);
      expect(chunk.pageNumber).toBeNull();
    }
    expect(() => chunkKnowledgeText("内容。".repeat(100), { chunkSize: 100, overlap: 0, maxChunks: 1 })).toThrow("不能超过 1");

    const encoded = encodeFloat32Vector([1, -2, 0.5]);
    expect([...encoded.slice(0, 4)]).toEqual([0, 0, 128, 63]);
    const decoded = decodeFloat32Vector(encoded);
    expect(decoded[0]).toBe(1);
    expect(decoded[1]).toBe(-2);
    expect(decoded[2]).toBe(0.5);
    expect(() => decodeFloat32Vector(new Uint8Array(3))).toThrow("字节长度无效");
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosineSimilarity([1], [1, 0])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
  });

  it("调用真实 /api/embed 协议并拒绝 HTTP 错误和异常向量", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      embeddings: [[1, 0], [0, 1]]
    }), { status: 200 }));
    const provider = new OllamaEmbeddingProvider({ baseUrl: "http://localhost:11434/", model: "nomic-embed-text" }, fetchImpl);
    await expect(provider.embed(["桂花", "加班"])).resolves.toEqual([[1, 0], [0, 1]]);
    expect(fetchImpl).toHaveBeenCalledWith("http://localhost:11434/api/embed", expect.objectContaining({ method: "POST" }));
    const init = fetchImpl.mock.calls[0]![1];
    expect(JSON.parse(String(init?.body))).toEqual({ model: "nomic-embed-text", input: ["桂花", "加班"] });
    await expect(provider.embed([])).rejects.toThrow("输入不能为空");

    const unavailable = new OllamaEmbeddingProvider(
      { baseUrl: "http://localhost:11434", model: "nomic-embed-text" },
      vi.fn<typeof fetch>().mockResolvedValue(new Response("model unavailable", { status: 503 }))
    );
    await expect(unavailable.embed(["测试"])).rejects.toThrow("HTTP 503");
    const malformed = new OllamaEmbeddingProvider(
      { baseUrl: "http://localhost:11434", model: "nomic-embed-text" },
      vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ embeddings: [] }), { status: 200 }))
    );
    await expect(malformed.embed(["测试"])).rejects.toThrow("响应数量不匹配");
  });
});
