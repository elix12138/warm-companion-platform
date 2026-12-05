import { Injectable } from "@nestjs/common";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { RunEvent } from "@warm/contracts";

export interface RunUsageSummary {
  promptTokens: number | null;
  completionTokens: number | null;
  /** 所有模型轮次延迟之和；真实 Run 未返回 usage 时为 null（不编造）。 */
  latencyMs: number | null;
  turnCount: number;
}

/**
 * 每千 token 成本（USD）。按常见 7B 级开源模型本地运行的参考价保守估计，
 * 仅用于展示量级；本地 Ollama 无真实账单，不把它当作计费依据。
 */
const REFERENCE_PRICE_PER_1K_TOKENS = {
  promptTokens: 0.0003,
  completionTokens: 0.0006
} as const;

/**
 * 轻量 OTLP（trace/metrics）文件导出器：不强制外部 collector，
 * 只把 span 与指标按 NDJSON 追加到本地文件，便于离线查看或导入任何 OTLP 兼容工具。
 */
@Injectable()
export class TelemetryService {
  /** 由环境变量 TELEMETRY_OTLP_FILE 决定是否启用；未设置时导出为 blocked（诚实不写文件）。 */
  get exportPath(): string | null {
    const configured = process.env.TELEMETRY_OTLP_FILE;
    if (!configured || !configured.trim()) return null;
    return resolve(configured.trim());
  }

  summarizeUsage(events: Array<Pick<RunEvent, "type" | "payload">>): RunUsageSummary {
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    let latencyMs: number | null = null;
    let turnCount = 0;
    for (const event of events) {
      if (event.type !== "model.usage") continue;
      const payload = event.payload as {
        promptTokens?: number | null; completionTokens?: number | null; latencyMs?: number
      };
      turnCount += 1;
      if (typeof payload.promptTokens === "number") {
        promptTokens = (promptTokens ?? 0) + payload.promptTokens;
      }
      if (typeof payload.completionTokens === "number") {
        completionTokens = (completionTokens ?? 0) + payload.completionTokens;
      }
      if (typeof payload.latencyMs === "number") {
        latencyMs = (latencyMs ?? 0) + payload.latencyMs;
      }
    }
    return {
      promptTokens, completionTokens, latencyMs, turnCount
    };
  }

  estimateCostUsd(summary: RunUsageSummary): number | null {
    if (summary.promptTokens === null && summary.completionTokens === null) return null;
    const promptCost = (summary.promptTokens ?? 0) / 1000 * REFERENCE_PRICE_PER_1K_TOKENS.promptTokens;
    const completionCost = (summary.completionTokens ?? 0) / 1000 * REFERENCE_PRICE_PER_1K_TOKENS.completionTokens;
    return Math.round((promptCost + completionCost) * 1_000_000) / 1_000_000;
  }

  /**
   * 导出一次 Run 为一条 OTLP 兼容 NDJSON 记录：trace span + metrics。
   * 未配置文件路径时返回 blocked 状态而不是伪造导出结果。
   */
  async exportRun(input: {
    runId: string; agentName: string; mode: string; createdAt: string; completedAt: string | null;
    status: string; usage: RunUsageSummary
  }): Promise<{ exported: boolean; path: string | null; reason: string }> {
    const path = this.exportPath;
    if (!path) {
      return { exported: false, path: null, reason: "blocked：未配置 TELEMETRY_OTLP_FILE，未写入导出文件" };
    }
    const start = Date.parse(input.createdAt);
    const end = input.completedAt ? Date.parse(input.completedAt) : start;
    const record = {
      resourceSpans: [{
        resource: { attributes: [{ key: "service.name", value: { stringValue: "warm-companion-api" } }] },
        scopeSpans: [{ spans: [{
          traceId: input.runId.padEnd(32, "0").slice(0, 32),
          spanId: input.runId.slice(0, 16).padEnd(16, "0"),
          name: `run/${input.agentName}`,
          kind: 1,
          startTimeUnixNano: String(start * 1_000_000),
          endTimeUnixNano: String(Math.max(end, start) * 1_000_000),
          attributes: [
            { key: "run.id", value: { stringValue: input.runId } },
            { key: "run.mode", value: { stringValue: input.mode } },
            { key: "run.status", value: { stringValue: input.status } },
            { key: "model.turn.count", value: { intValue: String(input.usage.turnCount) } }
          ]
        }] }]
      }],
      resourceMetrics: [{
        scopeMetrics: [{ metrics: [
          ...(input.usage.promptTokens === null ? [] : [{
            name: "warm.run.prompt_tokens", unit: "tokens",
            sum: { dataPoints: [{ asInt: String(input.usage.promptTokens), timeUnixNano: String(end * 1_000_000) }] }
          }]),
          ...(input.usage.completionTokens === null ? [] : [{
            name: "warm.run.completion_tokens", unit: "tokens",
            sum: { dataPoints: [{ asInt: String(input.usage.completionTokens), timeUnixNano: String(end * 1_000_000) }] }
          }]),
          ...(input.usage.latencyMs === null ? [] : [{
            name: "warm.run.model_latency_ms", unit: "ms",
            gauge: { dataPoints: [{ asInt: String(input.usage.latencyMs), timeUnixNano: String(end * 1_000_000) }] }
          }])
        ] }]
      }],
      exportedAt: new Date().toISOString()
    };
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
    return { exported: true, path, reason: "ok" };
  }
}
