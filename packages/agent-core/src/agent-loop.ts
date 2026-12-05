import type { MessageBlock, ModelMessage, ModelToolCall } from "@warm/contracts";
import { CompanionGuardrail } from "./guardrail.js";
import type { ModelProvider, ModelRequest, ModelTurn, RunStepRecord, RunStore } from "./ports.js";
import { RunCancelledError, throwIfRunCancelled, type ToolExecutor } from "./tool-executor.js";

export interface AgentLoopLimits {
  maxModelTurns: number;
  maxToolCalls: number;
  executionTimeoutMs: number;
}

const turnContent = (turn: ModelTurn) => turn.blocks.map(({ block }) => block.content).join("\n\n");
const assistantMessage = (turn: ModelTurn): ModelMessage => ({
  role: "assistant",
  content: turnContent(turn),
  ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {})
});
const toolMessage = (call: ModelToolCall, result: unknown, error?: string): ModelMessage => ({
  role: "tool",
  name: call.name,
  toolCallId: call.id,
  content: JSON.stringify(error ? { ok: false, error } : { ok: true, result })
});

export class AgentLoop {
  constructor(
    private readonly store: RunStore,
    private readonly provider: ModelProvider,
    private readonly executor?: ToolExecutor,
    private readonly guardrail = new CompanionGuardrail(),
    private readonly limits: AgentLoopLimits = { maxModelTurns: 5, maxToolCalls: 8, executionTimeoutMs: 300000 }
  ) {}

  async execute(runId: string, request: ModelRequest): Promise<void> {
    const timeoutController = new AbortController();
    const timeout = setTimeout(() => timeoutController.abort(), this.limits.executionTimeoutMs);
    const signal = request.abortSignal
      ? AbortSignal.any([request.abortSignal, timeoutController.signal])
      : timeoutController.signal;
    try {
      const initialStatus = await this.store.getStatus(runId);
      if (["succeeded", "failed", "cancelled"].includes(initialStatus)) return;
      const steps = await this.store.listSteps(runId);
      const safety = this.guardrail.check(request.prompt);
      if (initialStatus === "queued") {
        await this.store.transition(runId, "preparing");
        await this.store.appendEvent(runId, "run.status", { status: "preparing" });
      }
      if (safety.triggered && steps.length === 0) {
        await this.store.appendEvent(runId, "guardrail.triggered", { rule: safety.rule });
        await this.store.transition(runId, "streaming");
        await this.store.appendEvent(runId, "run.status", { status: "streaming" });
        const blocks: MessageBlock[] = [];
        const safeBlocks = safety.blocks ?? [];
        for (let blockIndex = 0; blockIndex < safeBlocks.length; blockIndex += 1) {
          const block = safeBlocks[blockIndex]!;
          blocks.push(block);
          await this.store.appendEvent(runId, "message.delta", {
            blockIndex, block: { ...block, content: "" }, delta: block.content
          });
        }
        await this.store.appendEvent(runId, "annotation.created", { label: "安全支持" });
        await this.store.complete(runId, {
          blocks, annotation: "安全支持", guardrail: { triggered: true, rule: safety.rule ?? null }
        });
        return;
      }

      const currentStatus = await this.store.getStatus(runId);
      if (currentStatus !== "streaming") {
        await this.store.transition(runId, "streaming");
        await this.store.appendEvent(runId, "run.status", { status: "streaming" });
      }

      const messages: ModelMessage[] = request.messages?.length
        ? [...request.messages]
        : [{ role: "user", content: request.prompt }];
      const blocks: MessageBlock[] = [];
      let annotation: string | null = null;
      let nextBlockIndex = 0;
      let toolCallCount = 0;
      let current: RunStepRecord | undefined;
      let nextOrdinal = 1;

      for (const step of steps) {
        nextOrdinal = Math.max(nextOrdinal, step.ordinal + 1);
        if (!step.output) { current = step; break; }
        const { turn, toolMessages } = step.output;
        for (const entry of turn.blocks) {
          blocks[entry.index] = entry.block;
          nextBlockIndex = Math.max(nextBlockIndex, entry.index + 1);
        }
        if (turn.annotation) annotation = turn.annotation;
        messages.push(assistantMessage(turn));
        if (step.status === "succeeded") {
          messages.push(...toolMessages);
          toolCallCount += turn.toolCalls.length;
        } else {
          current = step;
          break;
        }
      }

      while (true) {
        throwIfRunCancelled(signal);
        if (!current) {
          if (steps.length >= this.limits.maxModelTurns) throw new Error(`已达到最大模型轮次（${this.limits.maxModelTurns}）`);
          current = await this.store.beginStep(runId, nextOrdinal, messages);
          steps.push(current);
          nextOrdinal += 1;
        }

        let turn = current.output?.turn;
        if (!turn) {
          turn = await this.streamTurn(runId, current.ordinal, request, messages, signal, nextBlockIndex);
          nextBlockIndex += turn.blocks.length;
          for (const entry of turn.blocks) blocks[entry.index] = entry.block;
          if (turn.annotation) annotation = turn.annotation;
          current = await this.store.saveModelTurn(current.id, turn);
          messages.push(assistantMessage(turn));
        }

        if (turn.toolCalls.length === 0) {
          await this.store.finishStep(current.id, turn, []);
          await this.store.complete(runId, {
            blocks: blocks.filter(Boolean), annotation,
            guardrail: { triggered: safety.triggered, rule: safety.rule ?? null }
          });
          return;
        }
        if (!this.executor) throw new Error("模型请求了工具调用，但当前运行尚未启用工具执行");

        const results: ModelMessage[] = [];
        for (const call of turn.toolCalls) {
          throwIfRunCancelled(signal);
          toolCallCount += 1;
          if (toolCallCount > this.limits.maxToolCalls) throw new Error(`已达到最大工具调用次数（${this.limits.maxToolCalls}）`);
          const result = await this.executor.execute({
            runId,
            stepId: current.id,
            toolCallId: call.id,
            idempotencyKey: `${runId}:${current.ordinal}:${call.id}`,
            name: call.name,
            arguments: call.arguments,
            prompt: request.prompt,
            userId: request.userId ?? "",
            agentId: request.agentId ?? "",
            inputMessageId: request.inputMessageId ?? "",
            abortSignal: signal
          });
          if (result.status === "waiting_approval") {
            await this.store.transition(runId, "waiting_approval");
            await this.store.appendEvent(runId, "run.status", {
              status: "waiting_approval", approvalId: result.approval?.id, toolCallId: call.id
            });
            return;
          }
          if (result.status === "cancelled") throw new RunCancelledError();
          results.push(toolMessage(call, result.result, result.error));
        }
        await this.store.finishStep(current.id, turn, results);
        messages.push(...results);
        current = undefined;
      }
    } catch (error) {
      const message = timeoutController.signal.aborted
        ? `Run 执行超时（${this.limits.executionTimeoutMs}ms）`
        : error instanceof Error ? error.message : "未知运行错误";
      if (!timeoutController.signal.aborted && (error instanceof RunCancelledError || request.abortSignal?.aborted)) {
        await this.store.cancel(runId, message);
        return;
      }
      await this.store.appendEvent(runId, "model.failed", { error: message }).catch(() => undefined);
      await this.store.fail(runId, message);
    } finally {
      clearTimeout(timeout);
    }
  }

  private async streamTurn(
    runId: string,
    ordinal: number,
    request: ModelRequest,
    messages: ModelMessage[],
    signal: AbortSignal,
    blockOffset: number
  ): Promise<ModelTurn> {
    const startedAt = Date.now();
    const localBlocks: MessageBlock[] = [];
    const toolCalls: ModelToolCall[] = [];
    let annotation: string | null = null;
    let usagePromptTokens: number | null = null;
    let usageCompletionTokens: number | null = null;
    for await (const chunk of this.provider.stream({
      ...request, messages, tools: this.executor?.definitions, abortSignal: signal
    })) {
      throwIfRunCancelled(signal);
      if (chunk.type === "message.delta") {
        const current = localBlocks[chunk.blockIndex];
        if (current) current.content += chunk.delta;
        else localBlocks[chunk.blockIndex] = { ...chunk.block, content: chunk.delta };
        await this.store.appendEvent(runId, "message.delta", {
          blockIndex: blockOffset + chunk.blockIndex,
          block: chunk.block,
          delta: chunk.delta
        });
      } else if (chunk.type === "annotation.created") {
        annotation = chunk.label;
        await this.store.appendEvent(runId, "annotation.created", { label: chunk.label });
      } else if (chunk.type === "tool.call") {
        if (toolCalls.length === 0) {
          toolCalls.push({
            id: `${runId}-s${ordinal}-c1`,
            name: chunk.toolCall.name,
            arguments: chunk.toolCall.arguments
          });
        }
      } else {
        // 同一轮次可能出现多条 usage chunk（如部分流式实现），逐轮收敛为一条指标事件。
        if (chunk.promptTokens !== null) usagePromptTokens = chunk.promptTokens;
        if (chunk.completionTokens !== null) usageCompletionTokens = chunk.completionTokens;
      }
    }
    await this.store.appendEvent(runId, "model.usage", {
      stepId: null, ordinal,
      promptTokens: usagePromptTokens, completionTokens: usageCompletionTokens,
      latencyMs: Date.now() - startedAt
    });
    return {
      blocks: localBlocks.map((block, index) => ({ index: blockOffset + index, block })),
      toolCalls,
      annotation
    };
  }
}
