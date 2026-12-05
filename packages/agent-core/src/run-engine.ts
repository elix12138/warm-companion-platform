import { AgentLoop, type AgentLoopLimits } from "./agent-loop.js";
import { CompanionGuardrail } from "./guardrail.js";
import type { ModelProvider, RunStore } from "./ports.js";
import type { ToolExecutor } from "./tool-executor.js";

/** 向后兼容的运行入口；实际执行由可持久化、有界的 AgentLoop 完成。 */
export class RunEngine extends AgentLoop {
  constructor(
    store: RunStore,
    provider: ModelProvider,
    executor?: ToolExecutor,
    guardrail = new CompanionGuardrail(),
    limits?: AgentLoopLimits
  ) {
    super(store, provider, executor, guardrail, limits);
  }
}
