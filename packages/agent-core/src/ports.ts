import type {
  MessageBlock,
  ModelMessage,
  ModelTool,
  ModelToolCall,
  PersonalityProfile,
  RunEvent,
  RunEventType,
  RunStatus
} from "@warm/contracts";

export interface ModelRequest {
  prompt: string;
  systemPrompt?: string | undefined;
  messages?: ModelMessage[] | undefined;
  responseKey?: string | undefined;
  userId?: string | undefined;
  agentId?: string | undefined;
  inputMessageId?: string | undefined;
  agentSlug: string;
  agentName: string;
  profile: PersonalityProfile;
  tools?: ModelTool[] | undefined;
  responseSchema?: Record<string, unknown> | undefined;
  abortSignal?: AbortSignal | undefined;
}

export type ModelChunk =
  | { type: "message.delta"; blockIndex: number; block: MessageBlock; delta: string }
  | { type: "annotation.created"; label: string }
  | { type: "tool.call"; toolCall: ModelToolCall }
  | { type: "model.usage"; promptTokens: number | null; completionTokens: number | null };

export interface ModelProvider {
  stream(request: ModelRequest): AsyncIterable<ModelChunk>;
}

export interface RunResult {
  blocks: MessageBlock[];
  annotation: string | null;
  guardrail: { triggered: boolean; rule: string | null };
}

export interface ModelTurn {
  blocks: Array<{ index: number; block: MessageBlock }>;
  toolCalls: ModelToolCall[];
  annotation: string | null;
}

export interface RunStepRecord {
  id: string;
  runId: string;
  ordinal: number;
  status: "running" | "succeeded";
  output: { turn: ModelTurn; toolMessages: ModelMessage[] } | null;
}

export interface RunStore {
  getStatus(runId: string): Promise<RunStatus>;
  transition(runId: string, next: RunStatus): Promise<void>;
  appendEvent(runId: string, type: RunEventType, payload: Record<string, unknown>): Promise<RunEvent>;
  listSteps(runId: string): Promise<RunStepRecord[]>;
  beginStep(runId: string, ordinal: number, messages: ModelMessage[]): Promise<RunStepRecord>;
  saveModelTurn(stepId: string, turn: ModelTurn): Promise<RunStepRecord>;
  finishStep(stepId: string, turn: ModelTurn, toolMessages: ModelMessage[]): Promise<void>;
  complete(runId: string, result: RunResult): Promise<void>;
  cancel(runId: string, reason?: string): Promise<void>;
  fail(runId: string, error: string): Promise<void>;
}
