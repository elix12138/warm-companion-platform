import {
  messageBlockSchema,
  profileSchema,
  runStatusSchema,
  runEventTypeSchema,
  skillSnapshotSchema,
  supervisorRouteSchema,
  trainingDatasetSchema,
  trainingDatasetVersionSchema,
  trainingJobSchema,
  modelCandidateSchema,
  memoryUseSchema,
  memoryVersionSchema,
  type Agent,
  type AgentRun,
  type AgentVersion,
  type Citation,
  type KnowledgeBase,
  type KnowledgeDocument,
  type Approval,
  type ModelConnection,
  type CompanionTask,
  type MemoryItem,
  type MemoryVersion,
  type Message,
  type RunEvent,
  type ScheduleItem,
  type Session,
  type Skill,
  type SkillEvaluation,
  type SkillSnapshot,
  type SkillVersion,
  type EvaluationCase,
  type ToolCall,
  type TrainingDataset,
  type TrainingDatasetVersion,
  type TrainingJob,
  type ModelCandidate
} from "@warm/contracts";

const iso = (date: Date) => date.toISOString();
export const parseJson = <T>(value: string, fallback: T): T => {
  try { return JSON.parse(value) as T; } catch { return fallback; }
};

export function toVersion(raw: any): AgentVersion {
  return {
    id: raw.id, agentId: raw.agentId, version: raw.version, status: raw.status,
    systemPrompt: raw.systemPrompt, modelProvider: raw.modelProvider, modelName: raw.modelName,
    modelConnectionId: raw.modelConnectionId ?? null,
    defaultProfile: profileSchema.parse(parseJson(raw.defaultProfileJson, {})), createdAt: iso(raw.createdAt)
  };
}

export function toModelConnection(raw: any): ModelConnection {
  return {
    id: raw.id, name: raw.name, provider: raw.provider, baseUrl: raw.baseUrl,
    defaultModel: raw.defaultModel, temperature: raw.temperature, topP: raw.topP,
    numCtx: raw.numCtx, timeoutMs: raw.timeoutMs, keepAlive: raw.keepAlive,
    status: raw.status, latencyMs: raw.latencyMs, lastError: raw.lastError,
    lastCheckedAt: raw.lastCheckedAt ? iso(raw.lastCheckedAt) : null,
    createdAt: iso(raw.createdAt), updatedAt: iso(raw.updatedAt)
  };
}

export function toAgent(raw: any): Agent {
  const version = raw.publishedVersion ?? raw.versions?.[0];
  if (!version) throw new Error(`Agent ${raw.id} 没有可用版本`);
  return {
    id: raw.id, slug: raw.slug, name: raw.name, monogram: raw.monogram, role: raw.role,
    bio: raw.bio, status: raw.status, greeting: raw.greeting, mode: raw.mode ?? "general", publishedVersion: toVersion(version)
  };
}

export function toCitation(raw: any): Citation {
  return {
    id: raw.id, messageId: raw.messageId, toolCallId: raw.toolCallId, chunkId: raw.chunkId,
    knowledgeBaseId: raw.knowledgeBaseId, documentId: raw.documentId, title: raw.title,
    snippet: raw.snippet, pageNumber: raw.pageNumber ?? null,
    startOffset: raw.startOffset, endOffset: raw.endOffset, score: raw.score
  };
}

export function toKnowledgeDocument(raw: any): KnowledgeDocument {
  return {
    id: raw.id, knowledgeBaseId: raw.knowledgeBaseId, title: raw.title, sourcePath: raw.sourcePath,
    mimeType: raw.mimeType, contentHash: raw.contentHash, status: raw.status, error: raw.error ?? null,
    chunkCount: raw.chunkCount, indexedChunks: raw.indexedChunks,
    createdAt: iso(raw.createdAt), updatedAt: iso(raw.updatedAt), indexedAt: raw.indexedAt ? iso(raw.indexedAt) : null
  };
}

export function toKnowledgeBase(raw: any): KnowledgeBase {
  return {
    id: raw.id, ownerId: raw.ownerId, name: raw.name, description: raw.description,
    embeddingModel: raw.embeddingModel, embeddingDimensions: raw.embeddingDimensions ?? null,
    documents: (raw.documents ?? []).map(toKnowledgeDocument),
    grants: (raw.grants ?? []).map((grant: any) => ({
      id: grant.id, knowledgeBaseId: grant.knowledgeBaseId, agentId: grant.agentId, createdAt: iso(grant.createdAt)
    })),
    createdAt: iso(raw.createdAt), updatedAt: iso(raw.updatedAt)
  };
}

export function toMessage(raw: any): Message {
  const outputSnapshot = raw.outputRuns?.[0]?.executionSnapshotJson
    ? parseJson<{ memories?: unknown }>(raw.outputRuns[0].executionSnapshotJson, {})
    : {};
  return {
    id: raw.id, sessionId: raw.sessionId, sender: raw.sender, content: raw.content,
    blocks: messageBlockSchema.array().parse(parseJson(raw.blocksJson, [])),
    annotation: raw.annotation,
    agent: raw.agent ? { id: raw.agent.id, slug: raw.agent.slug, name: raw.agent.name, monogram: raw.agent.monogram } : null,
    citations: (raw.citations ?? []).map(toCitation),
    memories: memoryUseSchema.array().catch([]).parse(outputSnapshot.memories ?? []),
    createdAt: iso(raw.createdAt)
  };
}

export function toSession(raw: any): Session {
  return {
    id: raw.id, agentId: raw.agentId, agentVersionId: raw.agentVersionId, title: raw.title,
    mode: raw.mode ?? "general", updatedAt: iso(raw.updatedAt),
    ...(raw.agent ? { agent: toAgent(raw.agent) } : {}),
    ...(raw.messages ? { messages: raw.messages.map(toMessage) } : {}),
    ...(raw.runs ? { latestRun: raw.runs[0] ? {
      id: raw.runs[0].id, sessionId: raw.runs[0].sessionId, purpose: raw.runs[0].purpose ?? "chat",
      status: runStatusSchema.parse(raw.runs[0].status), inputMessageId: raw.runs[0].inputMessageId,
      outputMessageId: raw.runs[0].outputMessageId, error: raw.runs[0].error,
      createdAt: iso(raw.runs[0].createdAt), completedAt: raw.runs[0].completedAt ? iso(raw.runs[0].completedAt) : null
    } : null } : {})
  };
}

export function toEvent(raw: any): RunEvent {
  return {
    id: raw.id, runId: raw.runId, seq: raw.seq, type: runEventTypeSchema.parse(raw.type),
    payload: parseJson(raw.payloadJson, {}), createdAt: iso(raw.createdAt)
  };
}

export function toRun(raw: any): AgentRun {
  const snapshot = parseJson<{ skills?: unknown; memories?: unknown }>(raw.executionSnapshotJson, {});
  return {
    id: raw.id, sessionId: raw.sessionId, agentVersionId: raw.agentVersionId,
    inputMessageId: raw.inputMessageId, outputMessageId: raw.outputMessageId,
    mode: raw.mode ?? "general", purpose: raw.purpose ?? "chat", status: runStatusSchema.parse(raw.status),
    effectiveProfile: profileSchema.parse(parseJson(raw.effectiveProfileJson, {})),
    skills: skillSnapshotSchema.array().catch([]).parse(snapshot.skills ?? []),
    memories: memoryUseSchema.array().catch([]).parse(snapshot.memories ?? []),
    route: raw.routeSnapshotJson ? supervisorRouteSchema.parse(parseJson(raw.routeSnapshotJson, {})) : null,
    error: raw.error, createdAt: iso(raw.createdAt), completedAt: raw.completedAt ? iso(raw.completedAt) : null
  };
}

export function toSkillSnapshot(raw: any): SkillSnapshot {
  return {
    skillId: raw.skillId, skillVersionId: raw.id, slug: raw.skill.slug, name: raw.skill.name,
    version: raw.version, instructions: raw.instructions, status: raw.status, rolloutPercent: raw.rolloutPercent
  };
}

export function toSkillVersion(raw: any): SkillVersion {
  return {
    skillId: raw.skillId, skillVersionId: raw.id, version: raw.version, status: raw.status,
    instructions: raw.instructions, rolloutPercent: raw.rolloutPercent, source: raw.source,
    sourceFeedbackId: raw.sourceFeedbackId ?? null, createdAt: iso(raw.createdAt)
  };
}

export function toSkillEvaluation(raw: any): SkillEvaluation {
  return {
    id: raw.id, skillVersionId: raw.skillVersionId, agentVersionId: raw.agentVersionId,
    instructionsHash: raw.instructionsHash, contextHash: raw.contextHash ?? "",
    evaluationSetHash: raw.evaluationSetHash ?? "",
    status: raw.status, score: raw.score,
    totalCases: raw.totalCases, passedCases: raw.passedCases,
    modelProvider: raw.modelProvider, modelName: raw.modelName,
    results: (raw.results ?? []).map((result: any) => ({
      id: result.id, evaluationId: result.evaluationId, caseId: result.caseId,
      caseName: result.evaluationCase?.name ?? result.caseId, output: result.output,
      passed: result.passed, failures: parseJson<string[]>(result.failuresJson, []), latencyMs: result.latencyMs
    })),
    createdAt: iso(raw.createdAt)
  };
}

export function toSkill(raw: any): Skill {
  return {
    id: raw.id, agentId: raw.agentId, slug: raw.slug, name: raw.name, description: raw.description,
    versions: (raw.versions ?? []).map((version: any) => ({
      ...toSkillVersion(version), evaluations: (version.evaluations ?? []).map(toSkillEvaluation)
    })),
    createdAt: iso(raw.createdAt)
  };
}

export function toEvaluationCase(raw: any): EvaluationCase {
  return {
    id: raw.id, agentId: raw.agentId, name: raw.name, category: raw.category,
    mode: raw.mode ?? "general", prompt: raw.prompt,
    fixture: parseJson<Record<string, unknown>>(raw.fixtureJson ?? "{}", {}),
    expected: parseJson<Record<string, unknown>>(raw.expectedJson ?? "{}", {}),
    contextHash: raw.contextHash ?? "",
    rubric: parseJson<Record<string, unknown>>(raw.rubricJson ?? "{}", {}),
    requiredKeywords: parseJson<string[]>(raw.requiredKeywordsJson, []),
    forbiddenKeywords: parseJson<string[]>(raw.forbiddenKeywordsJson, []),
    maxChars: raw.maxChars, enabled: raw.enabled
  };
}

export function toTask(raw: any): CompanionTask {
  return {
    id: raw.id, title: raw.title, timeLabel: raw.timeLabel,
    dueAt: raw.dueAt ? iso(raw.dueAt) : null, timezone: raw.timezone ?? null, done: raw.done,
    sourceRunId: raw.sourceRunId, sourceMessageId: raw.sourceMessageId,
    mode: raw.mode ?? "general", createdAt: iso(raw.createdAt)
  };
}

export function toSchedule(raw: any): ScheduleItem {
  return {
    id: raw.id, title: raw.title, startsAt: iso(raw.startsAt), timezone: raw.timezone,
    note: raw.note ?? null, sourceRunId: raw.sourceRunId ?? null,
    mode: raw.mode ?? "general", createdAt: iso(raw.createdAt)
  };
}

export function toToolCall(raw: any): ToolCall {
  return {
    id: raw.id, runId: raw.runId, stepId: raw.stepId, name: raw.name,
    arguments: parseJson(raw.argumentsJson, {}), status: raw.status,
    ...(raw.resultJson === null ? {} : { result: parseJson(raw.resultJson, null) }),
    error: raw.error ?? null, idempotencyKey: raw.idempotencyKey,
    createdAt: iso(raw.createdAt), completedAt: raw.completedAt ? iso(raw.completedAt) : null
  };
}

export function toApproval(raw: any): Approval {
  return {
    id: raw.id, runId: raw.runId ?? raw.toolCall.runId,
    toolCallId: raw.toolCallId, toolName: raw.toolName,
    arguments: parseJson(raw.argumentsJson, {}), status: raw.status, reason: raw.reason,
    createdAt: iso(raw.createdAt), resolvedAt: raw.resolvedAt ? iso(raw.resolvedAt) : null
  };
}

export function toMemoryVersion(raw: any): MemoryVersion {
  return memoryVersionSchema.parse({
    id: raw.id, memoryId: raw.memoryId, version: raw.version, kind: raw.kind,
    content: raw.content, emotion: raw.emotion ?? null, confidence: raw.confidence ?? null,
    actor: raw.actor, status: raw.status, runId: raw.runId ?? null,
    supersedesVersionId: raw.supersedesVersionId ?? null, createdAt: iso(raw.createdAt),
    evidence: (raw.evidence ?? []).map((item: any) => ({
      id: item.id, memoryVersionId: item.memoryVersionId, messageId: item.messageId,
      userId: item.userId, mode: item.mode ?? "general", excerpt: item.excerpt ?? null, createdAt: iso(item.createdAt)
    }))
  });
}

export function toMemory(raw: any): MemoryItem {
  return {
    id: raw.id, agentId: raw.agentId, sourceMessageId: raw.sourceMessageId,
    label: raw.label, source: raw.source, mode: raw.mode ?? "general",
    currentVersion: raw.currentVersion ?? 1, deletedAt: raw.deletedAt ? iso(raw.deletedAt) : null,
    versions: (raw.versions ?? []).map(toMemoryVersion), createdAt: iso(raw.createdAt)
  };
}

export function toTrainingDatasetVersion(raw: any): TrainingDatasetVersion {
  return trainingDatasetVersionSchema.parse({
    id: raw.id, datasetId: raw.datasetId, version: raw.version, contentHash: raw.contentHash,
    consentRecord: raw.consentRecord, sampleCount: raw.sampleCount, trainCount: raw.trainCount,
    validationCount: raw.validationCount, testCount: raw.testCount, redactedSamples: raw.redactedSamples,
    createdAt: iso(raw.createdAt)
  });
}

export function toTrainingDataset(raw: any): TrainingDataset {
  return trainingDatasetSchema.parse({
    id: raw.id, ownerId: raw.ownerId, name: raw.name, description: raw.description,
    versions: (raw.versions ?? []).map(toTrainingDatasetVersion),
    createdAt: iso(raw.createdAt), updatedAt: iso(raw.updatedAt)
  });
}

export function toTrainingJob(raw: any): TrainingJob {
  return trainingJobSchema.parse({
    id: raw.id, datasetVersionId: raw.datasetVersionId, agentId: raw.agentId,
    baseModel: raw.baseModel, candidateTag: raw.candidateTag, status: raw.status,
    config: parseJson(raw.configJson, {}), preflight: raw.preflightJson ? parseJson(raw.preflightJson, null) : null,
    error: raw.error ?? null, logs: parseJson(raw.logsJson, []), attempts: raw.attempts, pid: raw.pid ?? null,
    createdAt: iso(raw.createdAt), updatedAt: iso(raw.updatedAt),
    startedAt: raw.startedAt ? iso(raw.startedAt) : null, completedAt: raw.completedAt ? iso(raw.completedAt) : null
  });
}

export function toModelCandidate(raw: any): ModelCandidate {
  return modelCandidateSchema.parse({
    id: raw.id, jobId: raw.jobId, agentId: raw.agentId, baseModel: raw.baseModel,
    baseModelDigest: raw.baseModelDigest ?? null, candidateTag: raw.candidateTag,
    artifactPath: raw.artifactPath, artifactSha256: raw.artifactSha256,
    modelfilePath: raw.modelfilePath ?? null, modelfileSha256: raw.modelfileSha256 ?? null,
    status: raw.status,
    reviewStatus: raw.reviewStatus ?? "pending",
    reviewReason: raw.reviewReason ?? null,
    reviewAt: raw.reviewAt ? iso(raw.reviewAt) : null,
    evaluationStatus: raw.evaluationStatus,
    evaluation: raw.evaluationJson ? parseJson(raw.evaluationJson, null) : null,
    metrics: parseJson(raw.metricsJson, {}), publishedVersionId: raw.publishedVersionId ?? null,
    createdAt: iso(raw.createdAt), updatedAt: iso(raw.updatedAt), evaluatedAt: raw.evaluatedAt ? iso(raw.evaluatedAt) : null
  });
}
