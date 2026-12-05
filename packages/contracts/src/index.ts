import { z } from "zod";

export const modeSchema = z.enum(["general", "work", "emotional", "elder"]);
export const companionModeSchema = z.enum(["work", "emotional", "elder"]);

export const profileSchema = z.object({
  gentle: z.number().min(0).max(100),
  humor: z.number().min(0).max(100),
  proactive: z.number().min(0).max(100),
  detail: z.number().min(0).max(100)
});
export const profileOverrideSchema = profileSchema.partial();
export const learnedAdjustmentSchema = z.object({
  gentle: z.number().min(-30).max(30).optional(),
  humor: z.number().min(-30).max(30).optional(),
  proactive: z.number().min(-30).max(30).optional(),
  detail: z.number().min(-30).max(30).optional()
});

export const messageBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), content: z.string() }),
  z.object({ type: z.literal("code"), language: z.string(), content: z.string() })
]);

export const runStatusSchema = z.enum([
  "queued",
  "preparing",
  "streaming",
  "waiting_approval",
  "succeeded",
  "cancelled",
  "failed"
]);
export const runEventTypeSchema = z.enum([
  "run.status",
  "message.delta",
  "annotation.created",
  "task.created",
  "guardrail.triggered",
  "model.usage",
  "model.failed",
  "model.started",
  "model.completed",
  "run.step",
  "supervisor.route",
  "skill.activated",
  "tool.call",
  "tool.result",
  "approval.requested",
  "approval.resolved",
  "run.cancelled",
  "run.completed",
  "run.failed"
]);
export const runEventSchema = z.object({
  id: z.string(),
  runId: z.string(),
  seq: z.number().int().nonnegative(),
  type: runEventTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string()
});

export const modelToolCallSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown())
});
export const modelMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string(),
  name: z.string().optional(),
  toolCallId: z.string().optional(),
  toolCalls: z.array(modelToolCallSchema).optional()
});
export const modelToolSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  parameters: z.record(z.string(), z.unknown())
});
export const modelConnectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.literal("ollama"),
  baseUrl: z.string().url(),
  defaultModel: z.string().min(1),
  temperature: z.number().min(0).max(2),
  topP: z.number().min(0).max(1),
  numCtx: z.number().int().min(512).max(131072),
  timeoutMs: z.number().int().min(1000).max(300000),
  keepAlive: z.string().min(1).max(30),
  status: z.enum(["unknown", "connected", "error"]),
  latencyMs: z.number().int().nonnegative().nullable(),
  lastError: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const patchModelConnectionSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  baseUrl: z.string().url().optional(),
  defaultModel: z.string().trim().min(1).max(120).optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  numCtx: z.number().int().min(512).max(131072).optional(),
  timeoutMs: z.number().int().min(1000).max(300000).optional(),
  keepAlive: z.string().trim().min(1).max(30).optional()
}).refine((value) => Object.keys(value).length > 0, "至少修改一项连接配置");
export const ollamaModelSchema = z.object({
  name: z.string(),
  size: z.number().nonnegative().optional(),
  modifiedAt: z.string().optional()
});
export const connectionTestResultSchema = z.object({
  ok: z.boolean(),
  status: z.enum(["connected", "error"]),
  latencyMs: z.number().int().nonnegative().nullable(),
  models: z.array(ollamaModelSchema),
  error: z.string().nullable(),
  checkedAt: z.string()
});

export const agentVersionSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  version: z.number().int().positive(),
  status: z.string(),
  systemPrompt: z.string(),
  modelProvider: z.string(),
  modelName: z.string(),
  modelConnectionId: z.string().nullable(),
  defaultProfile: profileSchema,
  createdAt: z.string()
});
export const agentSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  monogram: z.string(),
  role: z.string(),
  bio: z.string(),
  status: z.string(),
  greeting: z.string(),
  mode: modeSchema.default("general"),
  publishedVersion: agentVersionSchema
});
export const routeAgentSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  monogram: z.string()
});
export const supervisorRouteSchema = z.object({
  supervisorId: z.string(),
  intent: z.enum(["safety", "explicit", "tasks", "emotional", "work", "general"]),
  reason: z.string(),
  handoff: z.boolean(),
  fromAgent: routeAgentSchema,
  toAgent: routeAgentSchema
});
export const citationSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  toolCallId: z.string(),
  chunkId: z.string(),
  knowledgeBaseId: z.string(),
  documentId: z.string(),
  title: z.string(),
  snippet: z.string(),
  pageNumber: z.number().int().positive().nullable(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(),
  score: z.number()
});
export const memoryUseSchema = z.object({
  id: z.string(),
  version: z.number().int().positive(),
  content: z.string(),
  contentHash: z.string()
});
export const memoryKindSchema = z.enum(["preference", "event", "boundary", "relationship"]);
export const memoryVersionStatusSchema = z.enum(["proposed", "accepted", "rejected", "deleted"]);
export const memoryEvidenceSchema = z.object({
  id: z.string(),
  memoryVersionId: z.string(),
  messageId: z.string(),
  userId: z.string(),
  mode: modeSchema,
  excerpt: z.string().nullable(),
  createdAt: z.string()
});
export const memoryVersionSchema = z.object({
  id: z.string(),
  memoryId: z.string(),
  version: z.number().int().positive(),
  kind: memoryKindSchema,
  content: z.string(),
  emotion: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  actor: z.string(),
  status: memoryVersionStatusSchema,
  runId: z.string().nullable(),
  supersedesVersionId: z.string().nullable(),
  createdAt: z.string(),
  evidence: z.array(memoryEvidenceSchema).default([])
});
export const messageSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  sender: z.enum(["user", "assistant"]),
  content: z.string(),
  blocks: z.array(messageBlockSchema),
  annotation: z.string().nullable(),
  agent: routeAgentSchema.nullable(),
  citations: z.array(citationSchema).default([]),
  memories: z.array(memoryUseSchema).default([]),
  createdAt: z.string()
});
export const sessionSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  agentVersionId: z.string(),
  title: z.string(),
  mode: modeSchema.default("general"),
  updatedAt: z.string(),
  agent: agentSchema.optional(),
  messages: z.array(messageSchema).optional(),
  latestRun: z.object({
    id: z.string(), sessionId: z.string(), purpose: z.string(), status: runStatusSchema,
    inputMessageId: z.string(), outputMessageId: z.string().nullable(), error: z.string().nullable(),
    createdAt: z.string(), completedAt: z.string().nullable()
  }).nullable().optional()
});
export const preferenceSchema = z.object({
  userId: z.string(),
  agentId: z.string(),
  override: profileOverrideSchema,
  learned: learnedAdjustmentSchema,
  effectiveProfile: profileSchema
});
export const memorySchema = z.object({
  id: z.string(),
  agentId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  label: z.string(),
  source: z.string(),
  mode: modeSchema.default("general"),
  currentVersion: z.number().int().positive().default(1),
  deletedAt: z.string().nullable().default(null),
  versions: z.array(memoryVersionSchema).default([]),
  createdAt: z.string()
});
export const memoryExportSchema = z.object({
  schemaVersion: z.literal(1),
  exportedAt: z.string(),
  userId: z.string(),
  mode: modeSchema,
  count: z.number().int().nonnegative(),
  memories: z.array(memorySchema)
});
export const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  timeLabel: z.string(),
  dueAt: z.string().nullable(),
  timezone: z.string().nullable(),
  done: z.boolean(),
  sourceRunId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  mode: modeSchema.default("general"),
  createdAt: z.string()
});
export const scheduleItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  startsAt: z.string(),
  timezone: z.string(),
  note: z.string().nullable(),
  sourceRunId: z.string().nullable(),
  mode: modeSchema.default("general"),
  createdAt: z.string()
});

export const proactivePurposeSchema = z.enum(["emotional.proactive", "elder.checkin"]);
const dailyRecurrence = z.string().regex(
  /^daily:([01]\d|2[0-3]):[0-5]\d$/,
  "重复规则需为 daily:HH:MM（24 小时制）"
);
export const createProactiveScheduleSchema = z.object({
  purpose: proactivePurposeSchema,
  title: z.string().trim().min(1).max(200).optional(),
  recurrenceRule: dailyRecurrence,
  timezone: z.string().max(64).optional(),
  agentId: z.string().nullable().optional()
});
export const updateProactiveScheduleSchema = z.object({
  enabled: z.boolean().optional(),
  recurrenceRule: dailyRecurrence.optional(),
  timezone: z.string().max(64).optional(),
  title: z.string().trim().min(1).max(200).optional()
});
export const proactiveScheduleSchema = z.object({
  id: z.string(),
  userId: z.string(),
  agentId: z.string().nullable(),
  title: z.string(),
  mode: modeSchema,
  purpose: proactivePurposeSchema.nullable(),
  enabled: z.boolean(),
  recurrenceRule: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  lastRunId: z.string().nullable(),
  startsAt: z.string(),
  timezone: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const toolCallSchema = z.object({
  id: z.string(),
  runId: z.string(),
  stepId: z.string(),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  status: z.enum(["waiting_approval", "approved", "succeeded", "failed", "rejected", "cancelled"]),
  result: z.unknown().optional(),
  error: z.string().nullable(),
  idempotencyKey: z.string(),
  createdAt: z.string(),
  completedAt: z.string().nullable()
});
export const approvalSchema = z.object({
  id: z.string(),
  runId: z.string(),
  toolCallId: z.string(),
  toolName: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  status: z.enum(["pending", "approved", "rejected", "cancelled"]),
  reason: z.string(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable()
});
export const skillStatusSchema = z.enum(["draft", "canary", "published", "archived"]);
export const skillSnapshotSchema = z.object({
  skillId: z.string(),
  skillVersionId: z.string(),
  slug: z.string(),
  name: z.string(),
  version: z.number().int().positive(),
  instructions: z.string(),
  status: z.enum(["canary", "published"]),
  rolloutPercent: z.number().int().min(1).max(100)
});
export const skillVersionSchema = skillSnapshotSchema.extend({
  status: skillStatusSchema,
  rolloutPercent: z.number().int().min(0).max(100),
  source: z.enum(["manual", "feedback"]),
  sourceFeedbackId: z.string().nullable(),
  createdAt: z.string()
}).omit({ slug: true, name: true });
export const evaluationCaseSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  name: z.string(),
  category: z.string(),
  mode: modeSchema.default("general"),
  prompt: z.string(),
  fixture: z.record(z.string(), z.unknown()).default({}),
  expected: z.record(z.string(), z.unknown()).default({}),
  contextHash: z.string().default(""),
  rubric: z.record(z.string(), z.unknown()).default({}),
  requiredKeywords: z.array(z.string()),
  forbiddenKeywords: z.array(z.string()),
  maxChars: z.number().int().positive(),
  enabled: z.boolean()
});
export const skillEvaluationResultSchema = z.object({
  id: z.string(),
  evaluationId: z.string(),
  caseId: z.string(),
  caseName: z.string(),
  output: z.string(),
  passed: z.boolean(),
  failures: z.array(z.string()),
  latencyMs: z.number().int().nonnegative()
});
export const skillEvaluationSchema = z.object({
  id: z.string(),
  skillVersionId: z.string(),
  agentVersionId: z.string(),
  instructionsHash: z.string(),
  contextHash: z.string().default(""),
  evaluationSetHash: z.string().default(""),
  status: z.enum(["passed", "failed"]),
  score: z.number().min(0).max(100),
  totalCases: z.number().int().nonnegative(),
  passedCases: z.number().int().nonnegative(),
  modelProvider: z.string(),
  modelName: z.string(),
  results: z.array(skillEvaluationResultSchema),
  createdAt: z.string()
});
export const skillSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  versions: z.array(skillVersionSchema.extend({ evaluations: z.array(skillEvaluationSchema) })),
  createdAt: z.string()
});
export const createSkillSchema = z.object({
  slug: z.string().trim().regex(/^[a-z][a-z0-9-]{1,49}$/),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(300),
  instructions: z.string().trim().min(1).max(6000)
});
export const patchSkillVersionSchema = z.object({
  instructions: z.string().trim().min(1).max(6000)
}).strict();

export const knowledgeDocumentSchema = z.object({
  id: z.string(),
  knowledgeBaseId: z.string(),
  title: z.string(),
  sourcePath: z.string(),
  mimeType: z.string(),
  contentHash: z.string(),
  status: z.enum(["pending", "parsing", "indexing", "ready", "failed"]),
  error: z.string().nullable(),
  chunkCount: z.number().int().nonnegative(),
  indexedChunks: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
  indexedAt: z.string().nullable()
});
export const knowledgeGrantSchema = z.object({
  id: z.string(),
  knowledgeBaseId: z.string(),
  agentId: z.string(),
  createdAt: z.string()
});
export const knowledgeBaseSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  name: z.string(),
  description: z.string(),
  embeddingModel: z.string(),
  embeddingDimensions: z.number().int().positive().nullable(),
  documents: z.array(knowledgeDocumentSchema).default([]),
  grants: z.array(knowledgeGrantSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const createKnowledgeBaseSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).default("")
});
export const importKnowledgeDocumentSchema = z.object({
  fileName: z.string().trim().min(1).max(180),
  mimeType: z.string().trim().max(100).optional(),
  contentBase64: z.string().min(1).max(7_500_000)
});
export const knowledgeSearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(300),
  knowledgeBaseId: z.string().optional(),
  agentId: z.string().optional(),
  limit: z.number().int().min(1).max(5).default(5)
});
export const knowledgeSearchHitSchema = z.object({
  chunkId: z.string(),
  knowledgeBaseId: z.string(),
  knowledgeBaseName: z.string(),
  documentId: z.string(),
  title: z.string(),
  snippet: z.string(),
  pageNumber: z.number().int().positive().nullable(),
  startOffset: z.number().int().nonnegative(),
  endOffset: z.number().int().nonnegative(),
  score: z.number()
});
export const knowledgeSearchResultSchema = z.object({
  query: z.string(),
  hits: z.array(knowledgeSearchHitSchema)
});
export const patchKnowledgeGrantSchema = z.object({
  agentId: z.string().min(1),
  enabled: z.boolean()
});

export const trainingSampleCategorySchema = z.enum(["ability", "regression", "safety", "knowledge"]);
export const trainingSampleSchema = z.object({
  id: z.string().trim().min(1).max(120),
  source: z.string().trim().min(1).max(200),
  authorized: z.literal(true),
  category: trainingSampleCategorySchema.default("ability"),
  prompt: z.string().trim().min(1).max(4000),
  response: z.string().trim().min(1).max(6000),
  requiredKeywords: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  forbiddenKeywords: z.array(z.string().trim().min(1).max(80)).max(12).default([]),
  maxChars: z.number().int().min(80).max(6000).default(1200)
}).strict();
export const createTrainingDatasetSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).default(""),
  consentRecord: z.string().trim().min(8).max(500),
  samples: z.array(trainingSampleSchema).min(4).max(200)
}).strict();
export const trainingDatasetSplitsSchema = z.object({
  train: z.array(trainingSampleSchema),
  validation: z.array(trainingSampleSchema),
  test: z.array(trainingSampleSchema)
}).strict();
export const trainingDatasetVersionSchema = z.object({
  id: z.string(),
  datasetId: z.string(),
  version: z.number().int().positive(),
  contentHash: z.string(),
  consentRecord: z.string(),
  sampleCount: z.number().int().nonnegative(),
  trainCount: z.number().int().nonnegative(),
  validationCount: z.number().int().nonnegative(),
  testCount: z.number().int().nonnegative(),
  redactedSamples: z.number().int().nonnegative(),
  createdAt: z.string()
});
export const trainingDatasetSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  name: z.string(),
  description: z.string(),
  versions: z.array(trainingDatasetVersionSchema),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const trainingConfigSchema = z.object({
  method: z.literal("qlora").default("qlora"),
  maxSeqLength: z.number().int().min(256).max(2048).default(1024),
  batchSize: z.literal(1).default(1),
  gradientAccumulationSteps: z.number().int().min(1).max(64).default(8),
  learningRate: z.number().min(0.00001).max(0.01).default(0.0002),
  epochs: z.number().int().min(1).max(3).default(1),
  loraRank: z.number().int().min(4).max(64).default(8),
  minFreeDiskGb: z.number().min(5).max(200).default(20),
  minFreeVramGb: z.number().min(2).max(24).default(4)
}).strict();
export const createTrainingJobSchema = z.object({
  datasetVersionId: z.string().min(1),
  agentId: z.string().min(1),
  baseModel: z.string().trim().min(1).max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._/:+-]*$/),
  config: trainingConfigSchema.default({
    method: "qlora", maxSeqLength: 1024, batchSize: 1, gradientAccumulationSteps: 8,
    learningRate: 0.0002, epochs: 1, loraRank: 8, minFreeDiskGb: 20, minFreeVramGb: 4
  })
}).strict();
export const trainingJobStatusSchema = z.enum(["queued", "preflight", "running", "succeeded", "failed", "blocked", "interrupted"]);
export const trainingJobSchema = z.object({
  id: z.string(),
  datasetVersionId: z.string(),
  agentId: z.string(),
  baseModel: z.string(),
  candidateTag: z.string(),
  status: trainingJobStatusSchema,
  config: trainingConfigSchema,
  preflight: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  logs: z.array(z.string()),
  attempts: z.number().int().nonnegative(),
  pid: z.number().int().positive().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable()
});
export const modelEvaluationCaseResultSchema = z.object({
  caseId: z.string(),
  name: z.string(),
  category: z.string(),
  baselineOutput: z.string(),
  candidateOutput: z.string(),
  baselinePassed: z.boolean(),
  candidatePassed: z.boolean(),
  baselineFailures: z.array(z.string()),
  candidateFailures: z.array(z.string())
});
export const modelCandidateEvaluationSchema = z.object({
  key: z.string(),
  baseVersionId: z.string(),
  datasetVersionId: z.string(),
  status: z.enum(["passed", "failed"]),
  baselineScore: z.number().min(0).max(100),
  candidateScore: z.number().min(0).max(100),
  totalCases: z.number().int().nonnegative(),
  results: z.array(modelEvaluationCaseResultSchema),
  error: z.string().nullable(),
  createdAt: z.string()
});
export const modelCandidateSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  agentId: z.string(),
  baseModel: z.string(),
  baseModelDigest: z.string().nullable(),
  candidateTag: z.string(),
  artifactPath: z.string(),
  artifactSha256: z.string(),
  modelfilePath: z.string().nullable(),
  modelfileSha256: z.string().nullable(),
  status: z.enum(["ready", "published"]),
  reviewStatus: z.enum(["pending", "approved", "rejected"]).default("pending"),
  reviewReason: z.string().nullable().nullish(),
  reviewAt: z.string().nullable().nullish(),
  evaluationStatus: z.enum(["pending", "running", "passed", "failed"]),
  evaluation: modelCandidateEvaluationSchema.nullable(),
  metrics: z.record(z.string(), z.unknown()),
  publishedVersionId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  evaluatedAt: z.string().nullable()
});
export const trainingOverviewSchema = z.object({
  datasets: z.array(trainingDatasetSchema),
  jobs: z.array(trainingJobSchema),
  candidates: z.array(modelCandidateSchema)
});
export const trainingWorkerTaskSchema = z.object({
  schemaVersion: z.literal(1),
  jobId: z.string(),
  outputDir: z.string(),
  resultPath: z.string(),
  baseModel: z.string(),
  candidateTag: z.string(),
  datasetVersion: z.object({
    id: z.string(),
    contentHash: z.string(),
    train: z.array(trainingSampleSchema),
    validation: z.array(trainingSampleSchema)
  }).strict(),
  config: trainingConfigSchema
}).strict();
export const trainingWorkerResultSchema = z.object({
  schemaVersion: z.literal(1),
  jobId: z.string(),
  status: z.enum(["succeeded", "failed", "blocked"]),
  error: z.string().nullable(),
  preflight: z.record(z.string(), z.unknown()).nullable().default(null),
  recoverable: z.boolean().default(false),
  baseModelDigest: z.string().nullable().default(null),
  candidateTag: z.string().nullable().default(null),
  artifactPath: z.string().nullable().default(null),
  artifactSha256: z.string().nullable().default(null),
  modelfilePath: z.string().nullable().default(null),
  modelfileSha256: z.string().nullable().default(null),
  metrics: z.record(z.string(), z.unknown()).default({})
}).strict();

export const runSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  agentVersionId: z.string(),
  inputMessageId: z.string(),
  outputMessageId: z.string().nullable(),
  mode: modeSchema.default("general"),
  purpose: z.string().default("chat"),
  status: runStatusSchema,
  effectiveProfile: profileSchema,
  skills: z.array(skillSnapshotSchema).default([]),
  memories: z.array(memoryUseSchema).default([]),
  route: supervisorRouteSchema.nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable()
});
export const topicSchema = z.object({
  id: z.string(),
  category: z.string(),
  title: z.string(),
  description: z.string(),
  prompt: z.string(),
  responseKey: z.string()
});

export const createSessionSchema = z.object({
  agentId: z.string().min(1),
  title: z.string().trim().min(1).max(60).optional()
});
export const sendMessageSchema = z.object({
  content: z.string().trim().min(1).max(2000),
  responseKey: z.string().max(40).optional()
});
export const patchPreferenceSchema = z.object({
  override: profileOverrideSchema
});
export const patchAgentVersionSchema = z.object({
  systemPrompt: z.string().trim().min(1).max(12000).optional(),
  modelConnectionId: z.string().min(1).optional(),
  modelName: z.string().trim().min(1).max(120).optional(),
  defaultProfile: profileSchema.optional()
}).refine((value) => Object.keys(value).length > 0, "至少修改一项版本配置");
export const versionTestResultSchema = z.object({
  content: z.string(),
  modelProvider: z.string(),
  modelName: z.string(),
  latencyMs: z.number().int().nonnegative()
});
export const feedbackKindSchema = z.enum([
  "like",
  "less_gentle",
  "more_gentle",
  "more_direct",
  "more_detail",
  "less_detail"
]);
export const feedbackSchema = z.object({ kind: feedbackKindSchema });
export const patchTaskSchema = z.object({ done: z.boolean() });
export const workspaceRoleSchema = z.enum(["owner", "family", "caregiver", "operator", "admin"]);
export const planCodeSchema = z.enum(["work", "emotional", "elder", "work_emotional", "emotional_elder", "all_three"]);
export const entitlementStatusSchema = z.enum(["active", "expired", "revoked"]);

export const authUserSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  displayName: z.string(),
  email: z.string().email().nullable()
});
export const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128)
}).strict();
export const registerSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80),
  workspaceName: z.string().trim().min(1).max(80).optional(),
  inviteToken: z.string().trim().min(1).max(500).optional()
}).strict();
export const workspaceMembershipSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  role: workspaceRoleSchema,
  createdAt: z.string(),
  revokedAt: z.string().nullable()
});
export const userEntitlementSchema = z.object({
  id: z.string(),
  userId: z.string(),
  workspaceId: z.string(),
  planCode: planCodeSchema,
  allowedModes: z.array(companionModeSchema),
  status: entitlementStatusSchema,
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  source: z.string(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const meSchema = z.object({ user: authUserSchema });
export const authResponseSchema = meSchema;
export const planSchema = z.object({
  code: planCodeSchema,
  name: z.string(),
  priceCents: z.number().int().nonnegative().nullable(),
  allowedModes: z.array(companionModeSchema),
  purchasable: z.boolean()
});
export const PLAN_CATALOG = [
  { code: "work", name: "日常公务", priceCents: 2900, allowedModes: ["work"], purchasable: true },
  { code: "emotional", name: "长期情感陪护", priceCents: 3900, allowedModes: ["emotional"], purchasable: true },
  { code: "elder", name: "老人爱心陪伴", priceCents: 5900, allowedModes: ["elder"], purchasable: true },
  { code: "work_emotional", name: "公务＋情感", priceCents: 8900, allowedModes: ["work", "emotional"], purchasable: true },
  { code: "emotional_elder", name: "情感＋老人", priceCents: 9900, allowedModes: ["emotional", "elder"], purchasable: true },
  { code: "all_three", name: "三合一（预留）", priceCents: null, allowedModes: ["work", "emotional", "elder"], purchasable: false }
] as const;
export const modeAvailabilitySchema = z.object({
  mode: modeSchema,
  allowed: z.boolean(),
  reason: z.string().nullable()
});
export const deploymentEnvironmentSchema = z.enum(["local", "lan", "public"]);
export const environmentStatusSchema = z.object({
  environment: deploymentEnvironmentSchema,
  status: z.enum(["ready", "blocked"]),
  reasons: z.array(z.string())
});
export const vipOverviewSchema = z.object({
  plans: z.array(planSchema),
  entitlements: z.array(userEntitlementSchema),
  environments: z.array(environmentStatusSchema)
});

export const consentPurposeSchema = z.enum(["voice_clone", "chat_samples", "moments_samples", "contact", "outbound", "training"]);
export const consentRecordSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  grantedByUserId: z.string().nullable(),
  subjectType: z.string(),
  subjectId: z.string(),
  purpose: consentPurposeSchema,
  mode: modeSchema,
  scope: z.record(z.string(), z.unknown()),
  evidence: z.record(z.string(), z.unknown()),
  grantedAt: z.string(),
  revokedAt: z.string().nullable(),
  createdAt: z.string()
});
export const createConsentSchema = z.object({
  subjectType: z.string().trim().min(1).max(40).default("user"),
  subjectId: z.string().min(1),
  purpose: consentPurposeSchema,
  mode: modeSchema,
  scope: z.record(z.string(), z.unknown()),
  evidence: z.record(z.string(), z.unknown())
}).strict();
export const revokeConsentSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

export const channelConnectionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  mode: modeSchema,
  provider: z.string(),
  officialAppId: z.string().nullable(),
  config: z.record(z.string(), z.unknown()),
  hasCredential: z.boolean(),
  permissions: z.array(z.string()),
  automationPolicy: z.record(z.string(), z.unknown()),
  status: z.enum(["unknown", "connected", "error", "blocked"]),
  lastError: z.string().nullable(),
  lastCheckedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const upsertChannelConnectionSchema = z.object({
  mode: modeSchema.default("general"),
  provider: z.string().trim().min(1).max(40),
  officialAppId: z.string().trim().min(1).max(200).optional(),
  config: z.record(z.string(), z.unknown()).default({}),
  credentialRef: z.string().trim().min(1).max(300).optional(),
  permissions: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  automationPolicy: z.record(z.string(), z.unknown()).default({ enabled: false })
}).strict();
export const auditRecordSchema = z.object({
  id: z.string(),
  workspaceId: z.string().nullable(),
  actorUserId: z.string().nullable(),
  actor: z.string(),
  action: z.string(),
  mode: modeSchema,
  targetType: z.string(),
  targetId: z.string(),
  requestId: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string()
});

export const outboxStatusSchema = z.enum([
  "queued", "sending", "sent", "retrying", "dead", "needs_reconciliation", "cancelled"
]);
export const outboxAttemptSchema = z.object({
  id: z.string(),
  outboxMessageId: z.string(),
  attemptNo: z.number().int().positive(),
  status: z.enum(["succeeded", "failed", "unknown"]),
  requestedAt: z.string(),
  respondedAt: z.string().nullable(),
  providerMessageId: z.string().nullable(),
  response: z.record(z.string(), z.unknown()).nullable(),
  errorClass: z.string().nullable(),
  latencyMs: z.number().int().nonnegative().nullable(),
  createdAt: z.string()
});
export const outboxMessageSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  mode: modeSchema,
  draftRevisionId: z.string().nullable(),
  incidentId: z.string().nullable(),
  careContactId: z.string().nullable(),
  connectionId: z.string().nullable(),
  recipient: z.string(),
  content: z.string(),
  contentHash: z.string(),
  idempotencyKey: z.string(),
  status: outboxStatusSchema,
  retryCount: z.number().int().nonnegative(),
  notBeforeAt: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  cancellableUntil: z.string().nullable(),
  policyVersion: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  sentAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  attempts: z.array(outboxAttemptSchema).default([])
});

export const sourceKindSchema = z.enum(["email", "chat_sample", "moments_sample", "message"]);
export const sourceItemSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  connectionId: z.string().nullable(),
  consentRecordId: z.string().nullable(),
  mode: modeSchema,
  kind: sourceKindSchema,
  provider: z.string(),
  externalId: z.string().nullable(),
  contentHash: z.string(),
  sender: z.string().nullable(),
  recipients: z.array(z.string()),
  subject: z.string().nullable(),
  content: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  receivedAt: z.string(),
  createdAt: z.string()
});
export const importSourceSchema = z.object({
  kind: sourceKindSchema,
  provider: z.string().trim().min(1).max(40),
  externalId: z.string().trim().min(1).max(300).optional(),
  connectionId: z.string().min(1).optional(),
  consentRecordId: z.string().min(1).optional(),
  sender: z.string().trim().max(320).optional(),
  recipients: z.array(z.string().trim().min(1).max(320)).max(50).default([]),
  subject: z.string().trim().max(300).optional(),
  content: z.string().min(1).max(100000),
  metadata: z.record(z.string(), z.unknown()).default({}),
  receivedAt: z.string().datetime()
}).strict();
export const styleProfileVersionSchema = z.object({
  id: z.string(),
  userId: z.string(),
  mode: modeSchema,
  version: z.number().int().positive(),
  status: z.enum(["draft", "published", "archived"]),
  sampleIds: z.array(z.string()),
  sourceHash: z.string(),
  rules: z.record(z.string(), z.unknown()),
  createdAt: z.string()
});
export const createStyleProfileVersionSchema = z.object({
  sampleIds: z.array(z.string().min(1)).min(1).max(100),
  rules: z.record(z.string(), z.unknown())
}).strict();
export const workEvidenceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("source"),
    sourceItemId: z.string().min(1),
    contentHash: z.string().min(1),
    excerpt: z.string().min(1).max(2000)
  }).strict(),
  z.object({ type: z.literal("knowledge"), citation: citationSchema }).strict()
]);
export const replyDraftRevisionSchema = z.object({
  id: z.string(),
  draftId: z.string(),
  revision: z.number().int().positive(),
  body: z.string(),
  evidence: z.array(workEvidenceSchema),
  actor: z.string(),
  contentHash: z.string(),
  createdAt: z.string()
});
export const replyDraftSchema = z.object({
  id: z.string(),
  userId: z.string(),
  sourceItemId: z.string(),
  runId: z.string().nullable(),
  styleProfileVersionId: z.string().nullable(),
  mode: modeSchema,
  recipient: z.string(),
  summary: z.string(),
  status: z.enum(["draft", "pending_approval", "queued", "sent", "cancelled"]),
  currentRevision: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
  revisions: z.array(replyDraftRevisionSchema).default([])
});
export const createReplyDraftSchema = z.object({
  sourceItemId: z.string().min(1),
  recipient: z.string().trim().min(1).max(320),
  styleProfileVersionId: z.string().min(1).optional()
}).strict();
export const patchReplyDraftSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  summary: z.string().trim().min(1).max(1000).optional(),
  body: z.string().trim().min(1).max(20000).optional(),
  evidence: z.array(workEvidenceSchema).max(50).optional()
}).strict().refine((value) => value.summary !== undefined || value.body !== undefined || value.evidence !== undefined, "至少修改一项草稿内容");
export const sendReplyDraftSchema = z.object({
  revisionId: z.string().min(1),
  idempotencyKey: z.string().trim().min(8).max(200)
}).strict();
export const taskAssessmentSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  sourceItemId: z.string().nullable(),
  mode: modeSchema,
  version: z.number().int().positive(),
  importance: z.number().int().min(0).max(100),
  deadline: z.number().int().min(0).max(100),
  risk: z.number().int().min(0).max(100),
  relationship: z.number().int().min(0).max(100),
  manualOffset: z.number().int().min(-100).max(100),
  totalScore: z.number().int().min(0).max(100),
  formulaVersion: z.string(),
  reasons: z.record(z.string(), z.unknown()),
  evidence: z.array(workEvidenceSchema),
  actor: z.string(),
  createdAt: z.string()
});
export const extractTasksSchema = z.object({
  sourceItemId: z.string().min(1),
  dedupeKey: z.string().trim().min(1).max(300)
}).strict();
export const createTaskAssessmentSchema = z.object({
  sourceItemId: z.string().min(1).optional(),
  importance: z.number().int().min(0).max(100),
  deadline: z.number().int().min(0).max(100),
  risk: z.number().int().min(0).max(100),
  relationship: z.number().int().min(0).max(100),
  manualOffset: z.number().int().min(-100).max(100).default(0),
  reasons: z.record(z.string(), z.unknown()),
  evidence: z.array(workEvidenceSchema).max(50).default([])
}).strict();

export const proposeMemorySchema = z.object({
  kind: memoryKindSchema,
  content: z.string().trim().min(1).max(4000),
  emotion: z.string().trim().max(80).optional(),
  confidence: z.number().min(0).max(1).optional(),
  runId: z.string().min(1).optional(),
  evidenceMessageIds: z.array(z.string().min(1)).min(1).max(20)
}).strict();
export const reviseMemorySchema = z.object({
  expectedVersion: z.number().int().positive(),
  kind: memoryKindSchema.optional(),
  content: z.string().trim().min(1).max(4000),
  evidenceMessageIds: z.array(z.string().min(1)).min(1).max(20)
}).strict();
export const reviewMemorySchema = z.object({
  expectedVersion: z.number().int().positive(),
  action: z.enum(["accept", "reject", "delete"]),
  reason: z.string().trim().max(500).optional()
}).strict();
export const relationshipSuggestionStatusSchema = z.enum(["shown", "chosen", "edited", "dismissed"]);
export const relationshipSuggestionSchema = z.object({
  id: z.string(),
  userId: z.string(),
  mode: modeSchema,
  context: z.string(),
  memoryVersionIds: z.array(z.string()).min(1),
  options: z.array(z.string()).min(2).max(3),
  reasons: z.array(z.string()).min(2).max(3),
  status: relationshipSuggestionStatusSchema,
  chosenOptionIndex: z.number().int().min(0).max(2).nullable(),
  editedText: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().nullable()
});
export const createRelationshipSuggestionSchema = z.object({
  context: z.string().trim().min(1).max(2000),
  memoryVersionIds: z.array(z.string().min(1)).min(1).max(10)
}).strict();
export const resolveRelationshipSuggestionSchema = z.object({
  action: z.enum(["choose", "edit", "dismiss"]),
  optionIndex: z.number().int().min(0).max(2).optional(),
  editedText: z.string().trim().min(1).max(2000).optional()
}).strict();

export const carePolicySchema = z.object({
  verificationTimeoutMs: z.number().int().min(1000).max(300000).default(30000),
  acknowledgementTimeoutMs: z.number().int().min(5000).max(900000).default(60000),
  maxVerificationAttempts: z.number().int().min(1).max(3).default(2),
  audioRetentionHours: z.number().int().min(1).max(168).default(24)
}).strict();
export const createCareProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  timezone: z.string().trim().min(1).max(80).default("Asia/Shanghai"),
  policy: carePolicySchema.partial().optional()
}).strict();
export const patchCareProfileSchema = z.object({
  expectedPolicyVersion: z.number().int().positive(),
  displayName: z.string().trim().min(1).max(80).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  status: z.enum(["active", "suspended", "archived"]).optional(),
  policy: carePolicySchema.partial().optional()
}).strict().refine((value) => ["displayName", "timezone", "status", "policy"].some((key) => value[key as keyof typeof value] !== undefined), "至少提供一项照护设置修改");
export const createCareMembershipSchema = z.object({
  userId: z.string().min(1),
  role: z.enum(["family", "caregiver", "operator", "admin"])
}).strict();
export const careProfileSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  elderUserId: z.string(),
  mode: modeSchema,
  displayName: z.string(),
  timezone: z.string(),
  status: z.enum(["active", "suspended", "archived"]),
  policyVersion: z.number().int().positive(),
  policy: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const careMembershipSchema = z.object({
  id: z.string(),
  careProfileId: z.string(),
  userId: z.string(),
  role: z.enum(["family", "caregiver", "operator", "admin"]),
  createdAt: z.string(),
  revokedAt: z.string().nullable()
});
export const careContactSchema = z.object({
  id: z.string(),
  careProfileId: z.string(),
  userId: z.string().nullable(),
  consentRecordId: z.string().nullable(),
  name: z.string(),
  channel: z.enum(["sms", "app_push", "qq", "wechat", "email"]),
  destination: z.string(),
  priority: z.number().int().positive(),
  authorizationStatus: z.enum(["pending", "authorized", "revoked"]),
  channelStatus: z.enum(["unknown", "ready", "blocked", "error"]),
  verifiedAt: z.string().nullable(),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const createCareContactSchema = z.object({
  name: z.string().trim().min(1).max(80),
  channel: z.enum(["sms", "app_push", "qq", "wechat", "email"]),
  destination: z.string().trim().min(1).max(320),
  priority: z.number().int().min(1).max(100),
  consentRecordId: z.string().min(1).optional(),
  userId: z.string().min(1).optional()
}).strict();
export const avatarProfileSchema = z.object({
  id: z.string(),
  careProfileId: z.string(),
  ownerUserId: z.string(),
  styleProfileVersionId: z.string().nullable(),
  consentRecordId: z.string().nullable(),
  voiceVersion: z.string().nullable(),
  voiceModel: z.string().nullable(),
  referenceAudioHash: z.string().nullable(),
  disclosureText: z.string(),
  status: z.enum(["pending", "active", "revoked", "blocked"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  revokedAt: z.string().nullable()
});
export const speechArtifactSchema = z.object({
  id: z.string(),
  careProfileId: z.string(),
  avatarProfileId: z.string().nullable(),
  runId: z.string().nullable(),
  consentRecordId: z.string().nullable(),
  kind: z.enum(["asr", "tts"]),
  status: z.enum(["queued", "processing", "succeeded", "failed", "blocked"]),
  audioHash: z.string().nullable(),
  transcript: z.string().nullable(),
  model: z.string().nullable(),
  device: z.string().nullable(),
  mimeType: z.string().nullable(),
  storagePath: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  latencyMs: z.number().int().nonnegative().nullable(),
  error: z.string().nullable(),
  retentionUntil: z.string().nullable(),
  deletedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const createAvatarProfileSchema = z.object({
  consentRecordId: z.string().min(1),
  challengeText: z.string().trim().min(8).max(200),
  referenceText: z.string().trim().min(2).max(500),
  referenceAudioBase64: z.string().min(1).max(35_000_000),
  mimeType: z.literal("audio/wav"),
  voiceVersion: z.string().trim().min(1).max(120).default("CosyVoice-0.5B-zero-shot")
}).strict();
export const transcribeAudioSchema = z.object({
  audioBase64: z.string().min(1).max(35_000_000),
  mimeType: z.literal("audio/wav"),
  durationMs: z.number().int().min(1000).max(120000).optional(),
  sessionId: z.string().min(1).optional()
}).strict();
export const elderTaskExtractSchema = z.object({
  title: z.string().trim().min(1).max(300),
  dueAt: z.string().datetime().nullable().default(null),
  timezone: z.string().trim().min(1).max(80).default("Asia/Shanghai"),
  dedupeKey: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(500)
}).strict();
export const requestAvatarSpeechSchema = z.object({
  avatarProfileId: z.string().min(1),
  runId: z.string().min(1).optional(),
  text: z.string().trim().min(1).max(4000)
}).strict();
export const confirmTranscriptSchema = z.object({
  artifactId: z.string().min(1),
  sessionId: z.string().min(1),
  transcript: z.string().trim().min(1).max(4000)
}).strict();
export const incidentStateSchema = z.enum(["detected", "verifying", "escalating", "waiting_ack", "acknowledged", "resolved"]);
export const incidentTransitionSchema = z.object({
  id: z.string(),
  incidentId: z.string(),
  fromState: incidentStateSchema.nullable(),
  toState: incidentStateSchema,
  stateVersion: z.number().int().positive(),
  reason: z.string(),
  actor: z.string(),
  evidence: z.record(z.string(), z.unknown()),
  nextActionAt: z.string().nullable(),
  createdAt: z.string()
});
export const incidentSchema = z.object({
  id: z.string(),
  careProfileId: z.string(),
  sourceRunId: z.string().nullable(),
  sourceMessageId: z.string().nullable(),
  mode: modeSchema,
  kind: z.string(),
  state: incidentStateSchema,
  summary: z.string(),
  evidence: z.record(z.string(), z.unknown()),
  policyVersion: z.number().int().positive(),
  stateVersion: z.number().int().positive(),
  nextActionAt: z.string().nullable(),
  retryCount: z.number().int().nonnegative(),
  contactCursor: z.number().int().nonnegative(),
  dedupeKey: z.string().nullable(),
  detectedAt: z.string(),
  acknowledgedAt: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  transitions: z.array(incidentTransitionSchema).default([])
});
export const incidentCandidateSchema = z.object({
  careProfileId: z.string().min(1),
  sourceRunId: z.string().min(1).optional(),
  sourceMessageId: z.string().min(1).optional(),
  kind: z.string().trim().min(1).max(80),
  summary: z.string().trim().min(1).max(1000),
  evidence: z.record(z.string(), z.unknown()),
  dedupeKey: z.string().trim().min(1).max(300)
}).strict();
export const incidentResponseSchema = z.object({
  expectedStateVersion: z.number().int().positive(),
  action: z.enum(["safe", "help", "acknowledge", "resolve"]),
  reason: z.string().trim().max(500).optional()
}).strict();

export const qualitySignalSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  mode: modeSchema,
  type: z.string(),
  sourceType: z.string(),
  sourceId: z.string(),
  dedupeKey: z.string(),
  windowStart: z.string(),
  windowEnd: z.string(),
  status: z.enum(["open", "in_cycle", "closed"]),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string()
});
export const createQualitySignalSchema = z.object({
  mode: modeSchema,
  type: z.string().trim().min(1).max(80),
  sourceType: z.string().trim().min(1).max(80),
  sourceId: z.string().min(1),
  dedupeKey: z.string().trim().min(1).max(300),
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  payload: z.record(z.string(), z.unknown())
}).strict();
export const improvementPhaseSchema = z.enum(["plan", "do", "check", "act"]);
export const improvementEvidenceTypeSchema = z.enum([
  "run", "feedback", "draft_revision", "memory_version", "incident_transition", "outbox_attempt", "evaluation", "human_review"
]);
export const improvementEvidenceInputSchema = z.object({
  sourceType: improvementEvidenceTypeSchema,
  sourceId: z.string().min(1)
}).strict();
export const improvementEvidenceSchema = improvementEvidenceInputSchema.extend({
  id: z.string(),
  cycleId: z.string(),
  createdAt: z.string()
});
export const improvementEvidenceDescriptorSchema = improvementEvidenceInputSchema.extend({
  label: z.string(),
  mode: modeSchema,
  sampleSize: z.number().int().nonnegative(),
  createdAt: z.string()
});
export const presentedImprovementEvidenceSchema = improvementEvidenceSchema.extend({
  label: z.string(),
  mode: modeSchema,
  sampleSize: z.number().int().nonnegative()
});
export const improvementMetricSchema = z.object({
  name: z.string(),
  value: z.number(),
  score: z.number(),
  numerator: z.number().int().nonnegative(),
  denominator: z.number().int().nonnegative(),
  passedCases: z.number().int().nonnegative(),
  totalCases: z.number().int().nonnegative(),
  sampleSize: z.number().int().nonnegative(),
  windowStart: z.string(),
  windowEnd: z.string(),
  sourceType: z.string(),
  sourceId: z.string(),
  sourceIds: z.array(z.string()),
  evidenceId: z.string().nullable(),
  evidenceIds: z.array(z.string())
}).strict();
export const improvementCycleSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  qualitySignalId: z.string().nullable(),
  mode: modeSchema,
  goal: z.string(),
  phase: improvementPhaseSchema,
  baseline: z.record(z.string(), z.unknown()),
  target: z.record(z.string(), z.unknown()),
  baselineSkillVersionId: z.string().nullable(),
  candidateSkillVersionId: z.string().nullable(),
  decision: z.enum(["keep_draft", "canary", "publish", "rollback"]).nullable(),
  status: z.enum(["active", "completed", "cancelled"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  evidence: z.array(improvementEvidenceSchema).default([])
});
export const createImprovementCycleSchema = z.object({
  qualitySignalId: z.string().min(1).optional(),
  mode: modeSchema,
  goal: z.string().trim().min(1).max(2000),
  baseline: z.record(z.string(), z.unknown()),
  target: z.record(z.string(), z.unknown()),
  baselineSkillVersionId: z.string().min(1).optional(),
  candidateSkillVersionId: z.string().min(1).optional(),
  evidence: z.array(improvementEvidenceInputSchema).min(1).max(100)
}).strict();
export const createImprovementDraftSchema = z.object({
  instructions: z.string().trim().min(1).max(6000)
}).strict();
export const improvementEventSchema = z.object({
  id: z.string(),
  cycleId: z.string(),
  fromPhase: improvementPhaseSchema.nullable(),
  toPhase: improvementPhaseSchema,
  reason: z.string(),
  actor: z.string(),
  actorUserId: z.string().nullable(),
  createdAt: z.string()
});
export const transitionImprovementCycleSchema = z.object({
  fromPhase: improvementPhaseSchema,
  toPhase: improvementPhaseSchema,
  reason: z.string().trim().min(1).max(1000),
  candidateSkillVersionId: z.string().min(1).optional(),
  decision: z.enum(["keep_draft", "canary", "publish", "rollback"]).optional()
}).strict();
export const humanReviewSchema = z.object({
  id: z.string(),
  cycleId: z.string(),
  reviewerId: z.string().nullable(),
  rubricVersion: z.string(),
  sampleSize: z.number().int().positive(),
  conclusion: z.enum(["passed", "failed", "changes_requested"]),
  comments: z.string(),
  createdAt: z.string()
});
export const createHumanReviewSchema = z.object({
  rubricVersion: z.string().trim().min(1).max(120),
  sampleSize: z.number().int().positive(),
  conclusion: z.enum(["passed", "failed", "changes_requested"]),
  comments: z.string().trim().min(1).max(5000),
  evidence: z.array(improvementEvidenceInputSchema).min(1).max(100)
}).strict();
export const humanReviewDetailSchema = humanReviewSchema.extend({
  evidence: z.array(presentedImprovementEvidenceSchema)
});
export const improvementCycleDetailSchema = improvementCycleSchema.extend({
  evidence: z.array(presentedImprovementEvidenceSchema),
  metrics: z.array(improvementMetricSchema),
  events: z.array(improvementEventSchema),
  humanReviews: z.array(humanReviewSchema)
});
export const improvementOverviewSchema = z.object({
  signals: z.array(qualitySignalSchema),
  cycles: z.array(improvementCycleDetailSchema),
  evidence: z.array(presentedImprovementEvidenceSchema),
  availableEvidence: z.array(improvementEvidenceDescriptorSchema)
});

export const executionSnapshotSchema = z.object({
  agentVersionId: z.string(),
  systemPrompt: z.string(),
  modelProvider: z.string(),
  modelName: z.string(),
  modelConnection: z.object({
    baseUrl: z.string().url(),
    defaultModel: z.string(),
    temperature: z.number(),
    topP: z.number(),
    numCtx: z.number().int(),
    timeoutMs: z.number().int(),
    keepAlive: z.string()
  }).nullable(),
  toolGrants: z.array(z.string()),
  knowledgeBaseIds: z.array(z.string()).default([]),
  skills: z.array(skillSnapshotSchema).default([]),
  mode: modeSchema.optional(),
  purpose: z.string().max(80).optional(),
  sources: z.array(z.object({ id: z.string(), contentHash: z.string() })).optional(),
  styleProfile: z.object({
    id: z.string(),
    version: z.number().int().positive(),
    sourceHash: z.string(),
    rules: z.record(z.string(), z.unknown())
  }).nullable().optional(),
  memories: z.array(memoryUseSchema).optional(),
  careProfile: z.object({
    id: z.string(),
    policyVersion: z.number().int().positive(),
    policy: z.record(z.string(), z.unknown())
  }).nullable().optional(),
  automationPolicy: z.record(z.string(), z.unknown()).nullable().optional(),
  entitlement: z.object({
    planCode: planCodeSchema,
    allowedModes: z.array(companionModeSchema),
    status: entitlementStatusSchema,
    startsAt: z.string(),
    endsAt: z.string().nullable()
  }).nullable().optional(),
  responseKey: z.string().optional(),
  maxModelTurns: z.number().int().min(1).max(12),
  maxToolCalls: z.number().int().min(1).max(24),
  executionTimeoutMs: z.number().int().min(1000).max(600000)
});

export const DEFAULT_USER_ID = "user-linxia";
export const DEMO_USER_IDS = [DEFAULT_USER_ID, "user-guest"] as const;

export type PersonalityProfile = z.infer<typeof profileSchema>;
export type ProfileOverride = z.infer<typeof profileOverrideSchema>;
export type LearnedAdjustment = z.infer<typeof learnedAdjustmentSchema>;
export type MessageBlock = z.infer<typeof messageBlockSchema>;
export type RunStatus = z.infer<typeof runStatusSchema>;
export type RunEventType = z.infer<typeof runEventTypeSchema>;
export type RunEvent = z.infer<typeof runEventSchema>;
export type ModelToolCall = z.infer<typeof modelToolCallSchema>;
export type ModelMessage = z.infer<typeof modelMessageSchema>;
export type ModelTool = z.infer<typeof modelToolSchema>;
export type ModelConnection = z.infer<typeof modelConnectionSchema>;
export type OllamaModel = z.infer<typeof ollamaModelSchema>;
export type ConnectionTestResult = z.infer<typeof connectionTestResultSchema>;
export type VersionTestResult = z.infer<typeof versionTestResultSchema>;
export type AgentVersion = z.infer<typeof agentVersionSchema>;
export type Agent = z.infer<typeof agentSchema>;
export type Message = z.infer<typeof messageSchema>;
export type Citation = z.infer<typeof citationSchema>;
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;
export type KnowledgeGrant = z.infer<typeof knowledgeGrantSchema>;
export type KnowledgeBase = z.infer<typeof knowledgeBaseSchema>;
export type KnowledgeSearchHit = z.infer<typeof knowledgeSearchHitSchema>;
export type KnowledgeSearchResult = z.infer<typeof knowledgeSearchResultSchema>;
export type RouteAgent = z.infer<typeof routeAgentSchema>;
export type SupervisorRoute = z.infer<typeof supervisorRouteSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type Preference = z.infer<typeof preferenceSchema>;
export type MemoryItem = z.infer<typeof memorySchema>;
export type MemoryExport = z.infer<typeof memoryExportSchema>;
export type CompanionTask = z.infer<typeof taskSchema>;
export type ScheduleItem = z.infer<typeof scheduleItemSchema>;
export type ProactivePurpose = z.infer<typeof proactivePurposeSchema>;
export type ProactiveSchedule = z.infer<typeof proactiveScheduleSchema>;
export type CreateProactiveScheduleInput = z.infer<typeof createProactiveScheduleSchema>;
export type UpdateProactiveScheduleInput = z.infer<typeof updateProactiveScheduleSchema>;
export type ToolCall = z.infer<typeof toolCallSchema>;
export type Approval = z.infer<typeof approvalSchema>;
export type SkillStatus = z.infer<typeof skillStatusSchema>;
export type SkillSnapshot = z.infer<typeof skillSnapshotSchema>;
export type SkillVersion = z.infer<typeof skillVersionSchema>;
export type Skill = z.infer<typeof skillSchema>;
export type EvaluationCase = z.infer<typeof evaluationCaseSchema>;
export type SkillEvaluationResult = z.infer<typeof skillEvaluationResultSchema>;
export type SkillEvaluation = z.infer<typeof skillEvaluationSchema>;
export type TrainingSampleCategory = z.infer<typeof trainingSampleCategorySchema>;
export type TrainingSample = z.infer<typeof trainingSampleSchema>;
export type CreateTrainingDatasetInput = z.infer<typeof createTrainingDatasetSchema>;
export type TrainingDatasetSplits = z.infer<typeof trainingDatasetSplitsSchema>;
export type TrainingDatasetVersion = z.infer<typeof trainingDatasetVersionSchema>;
export type TrainingDataset = z.infer<typeof trainingDatasetSchema>;
export type TrainingConfig = z.infer<typeof trainingConfigSchema>;
export type CreateTrainingJobInput = z.infer<typeof createTrainingJobSchema>;
export type TrainingJob = z.infer<typeof trainingJobSchema>;
export type ModelEvaluationCaseResult = z.infer<typeof modelEvaluationCaseResultSchema>;
export type ModelCandidateEvaluation = z.infer<typeof modelCandidateEvaluationSchema>;
export type ModelCandidate = z.infer<typeof modelCandidateSchema>;
export type TrainingOverview = z.infer<typeof trainingOverviewSchema>;
export type TrainingWorkerTask = z.infer<typeof trainingWorkerTaskSchema>;
export type TrainingWorkerResult = z.infer<typeof trainingWorkerResultSchema>;
export type Mode = z.infer<typeof modeSchema>;
export type CompanionMode = z.infer<typeof companionModeSchema>;
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>;
export type PlanCode = z.infer<typeof planCodeSchema>;
export type EntitlementStatus = z.infer<typeof entitlementStatusSchema>;
export type AuthUser = z.infer<typeof authUserSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type WorkspaceMembership = z.infer<typeof workspaceMembershipSchema>;
export type UserEntitlement = z.infer<typeof userEntitlementSchema>;
export type Me = z.infer<typeof meSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
export type Plan = z.infer<typeof planSchema>;
export type ModeAvailability = z.infer<typeof modeAvailabilitySchema>;
export type DeploymentEnvironment = z.infer<typeof deploymentEnvironmentSchema>;
export type EnvironmentStatus = z.infer<typeof environmentStatusSchema>;
export type VipOverview = z.infer<typeof vipOverviewSchema>;
export type ConsentPurpose = z.infer<typeof consentPurposeSchema>;
export type ConsentRecord = z.infer<typeof consentRecordSchema>;
export type CreateConsentInput = z.infer<typeof createConsentSchema>;
export type RevokeConsentInput = z.infer<typeof revokeConsentSchema>;
export type ChannelConnection = z.infer<typeof channelConnectionSchema>;
export type UpsertChannelConnectionInput = z.infer<typeof upsertChannelConnectionSchema>;
export type AuditRecord = z.infer<typeof auditRecordSchema>;
export type OutboxStatus = z.infer<typeof outboxStatusSchema>;
export type OutboxAttempt = z.infer<typeof outboxAttemptSchema>;
export type OutboxMessage = z.infer<typeof outboxMessageSchema>;
export type SourceKind = z.infer<typeof sourceKindSchema>;
export type SourceItem = z.infer<typeof sourceItemSchema>;
export type ImportSourceInput = z.infer<typeof importSourceSchema>;
export type StyleProfileVersion = z.infer<typeof styleProfileVersionSchema>;
export type CreateStyleProfileVersionInput = z.infer<typeof createStyleProfileVersionSchema>;
export type WorkEvidence = z.infer<typeof workEvidenceSchema>;
export type ReplyDraftRevision = z.infer<typeof replyDraftRevisionSchema>;
export type ReplyDraft = z.infer<typeof replyDraftSchema>;
export type CreateReplyDraftInput = z.infer<typeof createReplyDraftSchema>;
export type PatchReplyDraftInput = z.infer<typeof patchReplyDraftSchema>;
export type SendReplyDraftInput = z.infer<typeof sendReplyDraftSchema>;
export type TaskAssessment = z.infer<typeof taskAssessmentSchema>;
export type ExtractTasksInput = z.infer<typeof extractTasksSchema>;
export type CreateTaskAssessmentInput = z.infer<typeof createTaskAssessmentSchema>;
export type MemoryKind = z.infer<typeof memoryKindSchema>;
export type MemoryVersionStatus = z.infer<typeof memoryVersionStatusSchema>;
export type MemoryEvidence = z.infer<typeof memoryEvidenceSchema>;
export type MemoryVersion = z.infer<typeof memoryVersionSchema>;
export type ProposeMemoryInput = z.infer<typeof proposeMemorySchema>;
export type ReviseMemoryInput = z.infer<typeof reviseMemorySchema>;
export type ReviewMemoryInput = z.infer<typeof reviewMemorySchema>;
export type RelationshipSuggestionStatus = z.infer<typeof relationshipSuggestionStatusSchema>;
export type RelationshipSuggestion = z.infer<typeof relationshipSuggestionSchema>;
export type CreateRelationshipSuggestionInput = z.infer<typeof createRelationshipSuggestionSchema>;
export type ResolveRelationshipSuggestionInput = z.infer<typeof resolveRelationshipSuggestionSchema>;
export type CarePolicy = z.infer<typeof carePolicySchema>;
export type CreateCareProfileInput = z.infer<typeof createCareProfileSchema>;
export type PatchCareProfileInput = z.infer<typeof patchCareProfileSchema>;
export type CreateCareMembershipInput = z.infer<typeof createCareMembershipSchema>;
export type CareProfile = z.infer<typeof careProfileSchema>;
export type CareMembership = z.infer<typeof careMembershipSchema>;
export type CareContact = z.infer<typeof careContactSchema>;
export type CreateCareContactInput = z.infer<typeof createCareContactSchema>;
export type AvatarProfile = z.infer<typeof avatarProfileSchema>;
export type CreateAvatarProfileInput = z.infer<typeof createAvatarProfileSchema>;
export type TranscribeAudioInput = z.infer<typeof transcribeAudioSchema>;
export type ElderTaskExtractInput = z.infer<typeof elderTaskExtractSchema>;
export type SpeechArtifact = z.infer<typeof speechArtifactSchema>;
export type RequestAvatarSpeechInput = z.infer<typeof requestAvatarSpeechSchema>;
export type ConfirmTranscriptInput = z.infer<typeof confirmTranscriptSchema>;
export type IncidentState = z.infer<typeof incidentStateSchema>;
export type IncidentTransition = z.infer<typeof incidentTransitionSchema>;
export type Incident = z.infer<typeof incidentSchema>;
export type IncidentCandidateInput = z.infer<typeof incidentCandidateSchema>;
export type IncidentResponseInput = z.infer<typeof incidentResponseSchema>;
export type QualitySignal = z.infer<typeof qualitySignalSchema>;
export type CreateQualitySignalInput = z.infer<typeof createQualitySignalSchema>;
export type ImprovementPhase = z.infer<typeof improvementPhaseSchema>;
export type ImprovementEvidenceType = z.infer<typeof improvementEvidenceTypeSchema>;
export type ImprovementEvidenceInput = z.infer<typeof improvementEvidenceInputSchema>;
export type ImprovementEvidence = z.infer<typeof improvementEvidenceSchema>;
export type ImprovementEvidenceDescriptor = z.infer<typeof improvementEvidenceDescriptorSchema>;
export type PresentedImprovementEvidence = z.infer<typeof presentedImprovementEvidenceSchema>;
export type ImprovementMetric = z.infer<typeof improvementMetricSchema>;
export type ImprovementCycle = z.infer<typeof improvementCycleSchema>;
export type CreateImprovementCycleInput = z.infer<typeof createImprovementCycleSchema>;
export type CreateImprovementDraftInput = z.infer<typeof createImprovementDraftSchema>;
export type ImprovementEvent = z.infer<typeof improvementEventSchema>;
export type TransitionImprovementCycleInput = z.infer<typeof transitionImprovementCycleSchema>;
export type HumanReview = z.infer<typeof humanReviewSchema>;
export type CreateHumanReviewInput = z.infer<typeof createHumanReviewSchema>;
export type HumanReviewDetail = z.infer<typeof humanReviewDetailSchema>;
export type ImprovementCycleDetail = z.infer<typeof improvementCycleDetailSchema>;
export type ImprovementOverview = z.infer<typeof improvementOverviewSchema>;
export type ExecutionSnapshot = z.infer<typeof executionSnapshotSchema>;
export type AgentRun = z.infer<typeof runSchema>;
export type CompanionTopic = z.infer<typeof topicSchema>;
export type FeedbackKind = z.infer<typeof feedbackKindSchema>;
