import { createHash } from "node:crypto";

export interface EvaluationContextVersion {
  id: string;
  systemPrompt: string;
  modelProvider: string;
  modelName: string;
  modelConnectionId: string | null;
  modelConnection?: {
    baseUrl: string;
    defaultModel: string;
    temperature: number;
    topP: number;
    numCtx: number;
    timeoutMs: number;
    keepAlive: string;
  } | null;
}

export interface EvaluationContextCase {
  id: string;
  name: string;
  category: string;
  mode: string;
  prompt: string;
  fixtureJson: string;
  expectedJson: string;
  contextHash: string;
  rubricJson: string;
  requiredKeywordsJson: string;
  forbiddenKeywordsJson: string;
  maxChars: number;
}

function parsed(value: string): unknown {
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function computeSkillEvaluationContextHash(
  baseVersion: EvaluationContextVersion,
  enabledCases: EvaluationContextCase[]
): string {
  const context = {
    schemaVersion: 1,
    agentVersion: {
      id: baseVersion.id,
      systemPrompt: baseVersion.systemPrompt,
      modelProvider: baseVersion.modelProvider,
      modelName: baseVersion.modelName,
      modelConnectionId: baseVersion.modelConnectionId,
      modelConnection: baseVersion.modelConnection ? {
        baseUrl: baseVersion.modelConnection.baseUrl,
        defaultModel: baseVersion.modelConnection.defaultModel,
        temperature: baseVersion.modelConnection.temperature,
        topP: baseVersion.modelConnection.topP,
        numCtx: baseVersion.modelConnection.numCtx,
        timeoutMs: baseVersion.modelConnection.timeoutMs,
        keepAlive: baseVersion.modelConnection.keepAlive
      } : null
    },
    enabledCases: enabledCases.map((item) => ({
      id: item.id,
      name: item.name,
      category: item.category,
      mode: item.mode,
      prompt: item.prompt,
      fixture: parsed(item.fixtureJson),
      expected: parsed(item.expectedJson),
      contextHash: item.contextHash,
      rubric: parsed(item.rubricJson),
      requiredKeywords: parsed(item.requiredKeywordsJson),
      forbiddenKeywords: parsed(item.forbiddenKeywordsJson),
      maxChars: item.maxChars
    })).sort((left, right) => left.id.localeCompare(right.id))
  };
  return createHash("sha256").update(JSON.stringify(canonical(context))).digest("hex");
}
