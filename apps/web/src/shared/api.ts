import type {
  Agent, AgentRun, AgentVersion, Approval, Citation, CompanionTask, CompanionTopic, ConnectionTestResult,
  CreateTrainingDatasetInput, CreateTrainingJobInput, EvaluationCase, KnowledgeBase, KnowledgeDocument,
  KnowledgeSearchResult, MemoryExport, MemoryItem, Message, ModelCandidate, ModelConnection, OllamaModel, Preference,
  RunEvent, RunStatus, Session, Skill, SkillEvaluation, ToolCall, TrainingDataset, TrainingJob,
  TrainingOverview, VersionTestResult, ChannelConnection, ConsentRecord, CreateConsentInput,
  CreateReplyDraftInput, CreateStyleProfileVersionInput, CreateTaskAssessmentInput, ExtractTasksInput,
  ImportSourceInput, OutboxMessage, PatchReplyDraftInput, ReplyDraft, SendReplyDraftInput, SourceItem,
  StyleProfileVersion, TaskAssessment, UpsertChannelConnectionInput, RelationshipSuggestion,
  ProposeMemoryInput, ReviseMemoryInput, ReviewMemoryInput, CreateRelationshipSuggestionInput,
  ResolveRelationshipSuggestionInput, CareProfile, CareMembership, CareContact, CreateCareProfileInput,
  PatchCareProfileInput, CreateCareMembershipInput, CreateCareContactInput, AvatarProfile,
  CreateAvatarProfileInput, TranscribeAudioInput, ElderTaskExtractInput, SpeechArtifact,
  RequestAvatarSpeechInput, ConfirmTranscriptInput, Incident, IncidentCandidateInput, IncidentResponseInput,
  VipOverview, ImprovementOverview, ImprovementCycleDetail, HumanReviewDetail,
  CreateQualitySignalInput, CreateImprovementCycleInput, CreateImprovementDraftInput,
  TransitionImprovementCycleInput, CreateHumanReviewInput,
  ProactiveSchedule, CreateProactiveScheduleInput, UpdateProactiveScheduleInput
} from "@warm/contracts";

const API_BASE = "/api";
export const AUTH_UNAUTHORIZED_EVENT = "warm:auth-unauthorized";

export interface AuthUser { id: string; email: string | null; displayName: string; workspaceId: string }
export interface AuthResponse { user: AuthUser }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

const allowTestUserHeaders = import.meta.env.DEV && import.meta.env.VITE_ALLOW_TEST_USER_HEADERS === "true";
const demoUserId = import.meta.env.VITE_DEMO_USER_ID || "user-linxia";

function requestHeaders(headers?: HeadersInit, json = false): Headers {
  const result = new Headers(headers);
  if (json && !result.has("Content-Type")) result.set("Content-Type", "application/json");
  if (allowTestUserHeaders) result.set("x-user-id", demoUserId);
  return result;
}

function emitUnauthorized() {
  window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
}

async function responseError(response: Response, fallback: string): Promise<ApiError> {
  if (response.status === 401) emitUnauthorized();
  const body = await response.json().catch(() => null) as { message?: string | unknown[] } | null;
  const message = typeof body?.message === "string"
    ? body.message
    : Array.isArray(body?.message) && body.message.every((item) => typeof item === "string")
      ? body.message.join("；")
      : `${fallback}（${response.status}）`;
  return new ApiError(message, response.status);
}

export interface RunDetail extends AgentRun {
  outputMessage: Message | null;
  toolCalls: ToolCall[];
  approvals: Approval[];
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: "same-origin",
    headers: requestHeaders(options.headers, true)
  });
  if (!response.ok) throw await responseError(response, "请求失败");
  return response.json() as Promise<T>;
}

async function requestBlob(path: string): Promise<Blob> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: "same-origin", headers: requestHeaders()
  });
  if (!response.ok) throw await responseError(response, "音频读取失败");
  return response.blob();
}

export interface AuditLogEntry {
  id: string; action: string; actorUserId: string | null;
  targetType: string | null; targetId: string | null;
  details: Record<string, unknown>; createdAt: string;
}

export const api = {
  login: (input: { email: string; password: string }) => request<AuthResponse>("/auth/login", { method: "POST", body: JSON.stringify(input) }),
  register: (input: { email: string; password: string; displayName: string }) => request<AuthResponse>("/auth/register", { method: "POST", body: JSON.stringify(input) }),
  logout: () => request<{ loggedOut: true }>("/auth/logout", { method: "POST" }),
  me: () => request<AuthResponse>("/auth/me"),
  exportAudit: () => request<AuditLogEntry[]>("/auth/audit/export"),
  agents: () => request<Agent[]>("/agents"),
  topics: () => request<CompanionTopic[]>("/topics"),
  sessions: () => request<Session[]>("/sessions"),
  session: (id: string) => request<Session>(`/sessions/${id}`),
  createSession: (agentId: string, title?: string) => request<Session>("/sessions", { method: "POST", body: JSON.stringify({ agentId, title }) }),
  sendMessage: (sessionId: string, content: string, key: string, responseKey?: string) => request<{ runId: string; messageId: string; reused: boolean }>(`/sessions/${sessionId}/messages`, {
    method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify({ content, responseKey })
  }),
  tasks: () => request<CompanionTask[]>("/me/tasks"),
  patchTask: (id: string, done: boolean) => request<CompanionTask>(`/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ done }) }),
  memories: () => request<MemoryItem[]>("/me/memories"),
  deleteMemory: (id: string) => request<{ deleted: boolean }>(`/me/memories/${id}`, { method: "DELETE" }),
  preference: (agentId: string) => request<Preference>(`/me/agents/${agentId}/preference`),
  patchPreference: (agentId: string, override: Preference["override"]) => request<Preference>(`/me/agents/${agentId}/preference`, { method: "PATCH", body: JSON.stringify({ override }) }),
  feedback: (messageId: string, kind: "like" | "less_detail") => request<Preference>(`/messages/${messageId}/feedback`, { method: "POST", body: JSON.stringify({ kind }) }),
  run: (id: string) => request<RunDetail>(`/runs/${id}`),
  cancelRun: (id: string) => request<{ runId: string; status: RunStatus }>(`/runs/${id}/cancel`, { method: "POST" }),
  resumeRun: (id: string) => request<{ runId: string; status: RunStatus }>(`/runs/${id}/resume`, { method: "POST" }),
  approvals: () => request<Approval[]>("/me/approvals"),
  decideApproval: (id: string, decision: "approved" | "rejected") => request<Approval>(`/approvals/${id}/${decision === "approved" ? "approve" : "reject"}`, { method: "POST" })
};

export type CreatedRelationshipSuggestion = RelationshipSuggestion & { generationRunId: string };

export const emotionalApi = {
  memories: () => request<MemoryItem[]>("/emotional/memories"),
  exportMemories: () => request<MemoryExport>("/emotional/memories/export"),
  proposeMemory: (input: ProposeMemoryInput) => request<MemoryItem>("/emotional/memories", { method: "POST", body: JSON.stringify(input) }),
  reviseMemory: (id: string, input: ReviseMemoryInput) => request<MemoryItem>(`/emotional/memories/${id}/revisions`, { method: "POST", body: JSON.stringify(input) }),
  reviewMemory: (id: string, input: ReviewMemoryInput) => request<MemoryItem | { id: string; deleted: boolean }>(`/emotional/memories/${id}/review`, { method: "POST", body: JSON.stringify(input) }),
  suggestions: () => request<RelationshipSuggestion[]>("/emotional/relationship-suggestions"),
  createSuggestion: (input: CreateRelationshipSuggestionInput) => request<CreatedRelationshipSuggestion>("/emotional/relationship-suggestions", { method: "POST", body: JSON.stringify(input) }),
  resolveSuggestion: (id: string, input: ResolveRelationshipSuggestionInput) => request<RelationshipSuggestion>(`/emotional/relationship-suggestions/${id}/resolve`, { method: "POST", body: JSON.stringify(input) })
};

export type WorkTask = CompanionTask & { assessments: TaskAssessment[] };
export interface WorkSendResult { approval: Approval; outbox: OutboxMessage | null; draft: ReplyDraft }

export const workApi = {
  consents: () => request<ConsentRecord[]>("/work/consents"),
  grantConsent: (input: CreateConsentInput) => request<ConsentRecord>("/work/consents", { method: "POST", body: JSON.stringify(input) }),
  revokeConsent: (id: string, reason: string) => request<ConsentRecord>(`/work/consents/${id}/revoke`, { method: "POST", body: JSON.stringify({ reason }) }),
  sources: () => request<SourceItem[]>("/work/sources"),
  importSource: (input: ImportSourceInput) => request<SourceItem>("/work/sources", { method: "POST", body: JSON.stringify(input) }),
  askSources: (query: string) => request<{ answer: string; citations: Array<{ sourceId: string; subject: string | null; excerpt: string }> }>("/work/sources/ask", { method: "POST", body: JSON.stringify({ query }) }),
  styles: () => request<StyleProfileVersion[]>("/work/style-versions"),
  createStyle: (input: CreateStyleProfileVersionInput) => request<StyleProfileVersion>("/work/style-versions", { method: "POST", body: JSON.stringify(input) }),
  publishStyle: (id: string) => request<StyleProfileVersion>(`/work/style-versions/${id}/publish`, { method: "POST" }),
  drafts: () => request<ReplyDraft[]>("/work/drafts"),
  createDraft: (input: CreateReplyDraftInput) => request<ReplyDraft>("/work/drafts", { method: "POST", body: JSON.stringify(input) }),
  reviseDraft: (id: string, input: PatchReplyDraftInput) => request<ReplyDraft>(`/work/drafts/${id}/revisions`, { method: "POST", body: JSON.stringify(input) }),
  suggestReplies: (id: string) => request<{ suggestions: Array<{ tone: string; body: string }> }>(`/work/drafts/${id}/suggestions`, { method: "POST" }),
  sendDraft: (id: string, input: SendReplyDraftInput) => request<WorkSendResult>(`/work/drafts/${id}/send`, { method: "POST", body: JSON.stringify(input) }),
  tasks: () => request<WorkTask[]>("/work/tasks"),
  extractTasks: (input: ExtractTasksInput) => request<WorkTask[]>("/work/tasks/extract", { method: "POST", body: JSON.stringify(input) }),
  assessTask: (id: string, input: CreateTaskAssessmentInput) => request<TaskAssessment>(`/work/tasks/${id}/assessments`, { method: "POST", body: JSON.stringify(input) }),
  channels: () => request<ChannelConnection[]>("/work/channels"),
  upsertChannel: (input: UpsertChannelConnectionInput) => request<ChannelConnection>("/work/channels", { method: "POST", body: JSON.stringify(input) }),
  testChannel: (id: string) => request<ChannelConnection>(`/work/channels/${id}/test`, { method: "POST" }),
  outbox: () => request<OutboxMessage[]>("/outbox")
};

export interface OutboxSummary {
  total: number;
  counts: Record<string, number>;
  cancellableNow: number;
  recent: Array<{
    id: string; status: string; recipient: string;
    createdAt: string; sentAt: string | null;
    cancellableUntil: string | null; lastError: string | null;
  }>;
  policy: {
    modelDirectSend: boolean;
    cancelWindowMinutes: number;
    description: string;
  };
}

export const outboxApi = {
  cancel: (id: string) => request<OutboxMessage>(`/outbox/${id}/cancel`, { method: "POST" }),
  summary: () => request<OutboxSummary>("/outbox/summary")
};

export interface ProactiveSummary {
  total: number;
  enabled: number;
  disabled: number;
  nextRunAt: string | null;
  lastFiredAt: string | null;
  policy: {
    deterministicTrigger: boolean;
    modelOnlyGeneratesContent: boolean;
    sendThroughOutbox: boolean;
    description: string;
  };
}

export const proactiveApi = {
  list: () => request<ProactiveSchedule[]>("/proactive"),
  summary: () => request<ProactiveSummary>("/proactive/summary"),
  create: (input: CreateProactiveScheduleInput) => request<ProactiveSchedule>("/proactive", { method: "POST", body: JSON.stringify(input) }),
  update: (id: string, input: UpdateProactiveScheduleInput) => request<ProactiveSchedule>(`/proactive/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  remove: (id: string) => request<void>(`/proactive/${id}`, { method: "DELETE" })
};

export interface ElderProfile extends CareProfile { memberships: CareMembership[]; contacts: CareContact[] }
export interface ElderTask extends CompanionTask { assessments: TaskAssessment[]; dedupeKey?: string | null }
export interface ElderIncident extends Incident { deliveries: OutboxMessage[] }
export interface SpeechPreflightSection {
  status: "ready" | "blocked";
  ready?: boolean;
  device?: string | null;
  errors?: string[];
  [key: string]: unknown;
}
export interface SpeechPreflight { schemaVersion: 1; asr: SpeechPreflightSection; tts: SpeechPreflightSection }
export interface VoiceChallenge { challengeText: string; challengeToken: string; expiresAt: string }

export const elderApi = {
  profiles: () => request<ElderProfile[]>("/elder/profiles"),
  createProfile: (input: CreateCareProfileInput) => request<ElderProfile>("/elder/profiles", { method: "POST", body: JSON.stringify(input) }),
  profile: (id: string) => request<ElderProfile>(`/elder/profiles/${id}`),
  patchProfile: (id: string, input: PatchCareProfileInput) => request<ElderProfile>(`/elder/profiles/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  addMembership: (id: string, input: CreateCareMembershipInput) => request<ElderProfile>(`/elder/profiles/${id}/memberships`, { method: "POST", body: JSON.stringify(input) }),
  revokeMembership: (id: string, membershipId: string) => request<ElderProfile>(`/elder/profiles/${id}/memberships/${membershipId}`, { method: "DELETE" }),
  consents: (id: string) => request<ConsentRecord[]>(`/elder/profiles/${id}/consents`),
  grantConsent: (id: string, input: CreateConsentInput) => request<ConsentRecord>(`/elder/profiles/${id}/consents`, { method: "POST", body: JSON.stringify(input) }),
  addContact: (id: string, input: CreateCareContactInput) => request<ElderProfile>(`/elder/profiles/${id}/contacts`, { method: "POST", body: JSON.stringify(input) }),
  revokeContact: (id: string, contactId: string) => request<ElderProfile>(`/elder/profiles/${id}/contacts/${contactId}`, { method: "DELETE" }),
  tasks: (id: string) => request<ElderTask[]>(`/elder/profiles/${id}/tasks`),
  extractTask: (id: string, input: ElderTaskExtractInput) => request<ElderTask>(`/elder/profiles/${id}/tasks/extract`, { method: "POST", body: JSON.stringify(input) }),
  confirmTranscript: (input: ConfirmTranscriptInput) => request<{ runId: string; messageId: string; reused: boolean; artifactId: string }>("/elder/speech/confirm", { method: "POST", body: JSON.stringify(input) }),
  incidents: (id: string) => request<ElderIncident[]>(`/elder/profiles/${id}/incidents`),
  createCandidate: (id: string, input: Omit<IncidentCandidateInput, "careProfileId">) => request<ElderIncident>(`/elder/profiles/${id}/incidents/candidates`, { method: "POST", body: JSON.stringify(input) }),
  requestHelp: (id: string) => request<ElderIncident>(`/elder/profiles/${id}/help`, { method: "POST" }),
  respond: (id: string, input: IncidentResponseInput) => request<ElderIncident>(`/elder/incidents/${id}/respond`, { method: "POST", body: JSON.stringify(input) }),
  preflight: () => request<SpeechPreflight>("/elder/speech/preflight"),
  transcribe: (id: string, input: TranscribeAudioInput) => request<SpeechArtifact>(`/elder/profiles/${id}/asr`, { method: "POST", body: JSON.stringify(input) }),
  artifacts: (id: string) => request<SpeechArtifact[]>(`/elder/profiles/${id}/artifacts`),
  audio: (id: string) => requestBlob(`/elder/artifacts/${id}/audio`),
  challenge: (id: string) => request<VoiceChallenge>(`/elder/profiles/${id}/avatars/challenge`, { method: "POST" }),
  createAvatar: (id: string, input: CreateAvatarProfileInput, challengeToken: string) => request<AvatarProfile>(`/elder/profiles/${id}/avatars`, {
    method: "POST", headers: { "x-voice-challenge-token": challengeToken }, body: JSON.stringify(input)
  }),
  avatars: (id: string) => request<AvatarProfile[]>(`/elder/profiles/${id}/avatars`),
  revokeAvatar: (id: string) => request<AvatarProfile>(`/elder/avatars/${id}/revoke`, { method: "POST" }),
  tts: (id: string, input: RequestAvatarSpeechInput) => request<SpeechArtifact>(`/elder/profiles/${id}/tts`, { method: "POST", body: JSON.stringify(input) })
};

export interface StudioAgent extends Agent { versions: AgentVersion[] }
export interface StudioRun extends AgentRun {
  agentName: string; agentSlug: string; sessionAgentName: string; sessionAgentSlug: string;
  userName: string; sessionTitle: string;
}
export interface StudioRunUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number | null;
  turnCount: number;
  costUsdEstimate: number | null;
}
export interface McpConnectionView {
  id: string; name: string; baseUrl: string; status: string;
  latencyMs: number | null; lastError: string | null; lastCheckedAt: string | null;
  enabledTools: string[]; createdAt: string;
}
export interface StudioRunDetail extends StudioRun {
  modelProvider: string; modelName: string; systemPrompt: string;
  memories: Array<{ id: string; version: number; content: string; contentHash: string }>;
  input: { content: string; createdAt: string };
  output: { content: string; annotation: string | null; citations: Citation[] } | null;
  usage: StudioRunUsage;
  events: RunEvent[];
  toolCalls: ToolCall[];
  approvals: Approval[];
}

export interface FlowCanvasNode {
  id: string;
  label: string;
  type: "agent" | "skill" | "mcp" | "approval" | "outbox";
  status: string;
  version?: number;
  detail?: string;
}
export interface FlowCanvas {
  nodes: FlowCanvasNode[];
  edges: Array<{ from: string; to: string }>;
  trustMarkers: { versionedAgents: boolean; canaryRollout: boolean; humanApproval: boolean; outboxCancellable: boolean };
}

export type ModelConnectionPatch = Partial<Pick<ModelConnection,
  "name" | "baseUrl" | "defaultModel" | "temperature" | "topP" | "numCtx" | "timeoutMs" | "keepAlive"
>>;
export type AgentVersionPatch = Partial<Pick<AgentVersion,
  "systemPrompt" | "modelConnectionId" | "modelName" | "defaultProfile"
>>;
export interface StudioSkills { skills: Skill[]; evaluationCases: EvaluationCase[] }

export interface SkillRegressionDiff {
  scoreDelta: number;
  newlyFailedCases: string[];
  newlyPassedCases: string[];
  evaluationSetChanged: boolean;
}
export interface SkillRegressionItem {
  evaluation: SkillEvaluation;
  diff: SkillRegressionDiff | null;
}
export interface SkillRegressionReport {
  skillVersionId: string;
  totalRuns: number;
  latest: SkillRegressionItem | null;
  items: SkillRegressionItem[];
}
export interface CreateSkillInput { slug: string; name: string; description: string; instructions: string }
export interface CreateKnowledgeBaseInput { name: string; description: string }
export interface ImportKnowledgeDocumentInput { fileName: string; mimeType?: string; contentBase64: string }
export interface KnowledgeSearchInput { query: string; knowledgeBaseId?: string; agentId?: string; limit: number }
export interface KnowledgeGrantInput { agentId: string; enabled: boolean }
export interface KnowledgeDocumentImportResult { document: KnowledgeDocument; duplicate: boolean }

export const studioApi = {
  agents: () => request<StudioAgent[]>("/studio/agents"),
  runs: () => request<StudioRun[]>("/studio/runs"),
  run: (id: string) => request<StudioRunDetail>(`/studio/runs/${id}`),
  exportRunTrace: (id: string) => request<{ exported: boolean; path: string | null; reason: string }>(`/studio/runs/${id}/export-trace`, { method: "POST" }),
  connections: () => request<ModelConnection[]>("/studio/connections"),
  patchConnection: (id: string, input: ModelConnectionPatch) => request<ModelConnection>(`/studio/connections/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  models: (id: string) => request<OllamaModel[]>(`/studio/connections/${id}/models`),
  testConnection: (id: string) => request<ConnectionTestResult>(`/studio/connections/${id}/test`, { method: "POST" }),
  mcpConnections: () => request<McpConnectionView[]>("/mcp-connections"),
  createMcpConnection: (input: { name: string; baseUrl: string; apiKey?: string }) => request<McpConnectionView>("/mcp-connections", { method: "POST", body: JSON.stringify(input) }),
  deleteMcpConnection: (id: string) => request<{ removed: boolean }>(`/mcp-connections/${id}`, { method: "DELETE" }),
  mcpRemoteTools: (id: string) => request<Array<{ name: string; description: string }>>(`/mcp-connections/${id}/tools`),
  mcpTest: (id: string) => request<{ ok: boolean; status: string; latencyMs: number; toolCount: number; error: string | null; checkedAt: string }>(`/mcp-connections/${id}/test`, { method: "POST" }),
  mcpEnableTool: (id: string, input: { toolName: string; agentId: string }) => request<{ toolName: string; enabled: boolean }>(`/mcp-connections/${id}/tools/enable`, { method: "POST", body: JSON.stringify(input) }),
  mcpDisableTool: (id: string, input: { toolName: string; agentId: string }) => request<{ toolName: string; enabled: boolean }>(`/mcp-connections/${id}/tools/disable`, { method: "POST", body: JSON.stringify(input) }),
  createDraft: (agentId: string, sourceId: string) => request<AgentVersion>(`/studio/agents/${agentId}/versions/${sourceId}/draft`, { method: "POST" }),
  patchVersion: (id: string, input: AgentVersionPatch) => request<AgentVersion>(`/studio/versions/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  publishVersion: (id: string) => request<AgentVersion>(`/studio/versions/${id}/publish`, { method: "POST" }),
  archiveVersion: (id: string) => request<AgentVersion>(`/studio/versions/${id}/archive`, { method: "POST" }),
  rollbackVersion: (agentId: string, sourceId: string) => request<AgentVersion>(`/studio/agents/${agentId}/versions/${sourceId}/rollback`, { method: "POST" }),
  testVersion: (id: string) => request<VersionTestResult>(`/studio/versions/${id}/test`, { method: "POST" }),
  skills: (agentId: string) => request<StudioSkills>(`/studio/agents/${agentId}/skills`),
  createSkill: (agentId: string, input: CreateSkillInput) => request<Skill>(`/studio/agents/${agentId}/skills`, { method: "POST", body: JSON.stringify(input) }),
  patchSkillVersion: (id: string, input: { instructions: string }) => request<Skill["versions"][number]>(`/studio/skill-versions/${id}`, { method: "PATCH", body: JSON.stringify(input) }),
  evaluateSkill: (id: string) => request<SkillEvaluation>(`/studio/skill-versions/${id}/evaluate`, { method: "POST" }),
  skillEvaluationHistory: (id: string) => request<SkillRegressionReport>(`/studio/skill-versions/${id}/evaluations`),
  archiveSkill: (id: string) => request<Skill["versions"][number]>(`/studio/skill-versions/${id}/archive`, { method: "POST" }),
  flowCanvas: () => request<FlowCanvas>("/studio/flow-canvas"),
  knowledge: () => request<KnowledgeBase[]>("/studio/knowledge"),
  createKnowledgeBase: (input: CreateKnowledgeBaseInput) => request<KnowledgeBase>("/studio/knowledge", { method: "POST", body: JSON.stringify(input) }),
  searchKnowledge: (input: KnowledgeSearchInput) => request<KnowledgeSearchResult>("/studio/knowledge/search", { method: "POST", body: JSON.stringify(input) }),
  importKnowledgeDocument: (id: string, input: ImportKnowledgeDocumentInput) => request<KnowledgeDocumentImportResult>(`/studio/knowledge/${id}/documents`, { method: "POST", body: JSON.stringify(input) }),
  retryKnowledgeDocument: (documentId: string) => request<KnowledgeDocument>(`/studio/knowledge/documents/${documentId}/retry`, { method: "POST" }),
  deleteKnowledgeDocument: (documentId: string) => request<{ deleted: boolean }>(`/studio/knowledge/documents/${documentId}`, { method: "DELETE" }),
  setKnowledgeGrant: (id: string, input: KnowledgeGrantInput) => request<KnowledgeBase>(`/studio/knowledge/${id}/grants`, { method: "POST", body: JSON.stringify(input) }),
  deleteKnowledgeBase: (id: string) => request<{ deleted: boolean }>(`/studio/knowledge/${id}`, { method: "DELETE" }),
  training: () => request<TrainingOverview>("/studio/training"),
  createTrainingDataset: (input: CreateTrainingDatasetInput) => request<TrainingDataset>("/studio/training/datasets", { method: "POST", body: JSON.stringify(input) }),
  createTrainingJob: (input: CreateTrainingJobInput) => request<TrainingJob>("/studio/training/jobs", { method: "POST", body: JSON.stringify(input) }),
  recoverTrainingJob: (id: string) => request<TrainingJob>(`/studio/training/jobs/${id}/recover`, { method: "POST" }),
  evaluateModelCandidate: (id: string) => request<ModelCandidate>(`/studio/training/candidates/${id}/evaluate`, { method: "POST" }),
  publishModelCandidate: (id: string) => request<{ version: AgentVersion; candidate: ModelCandidate }>(`/studio/training/candidates/${id}/publish`, { method: "POST" }),
  reviewModelCandidate: (id: string, input: { decision: "approved" | "rejected"; reason?: string }) => request<ModelCandidate>(`/studio/training/candidates/${id}/review`, { method: "POST", body: JSON.stringify(input) })
};

export const vipApi = {
  overview: () => request<VipOverview>("/vip/overview")
};

export const improvementsApi = {
  overview: () => request<ImprovementOverview>("/studio/improvements"),
  createSignal: (input: CreateQualitySignalInput) => request<ImprovementOverview["signals"][number]>("/studio/improvements/signals", { method: "POST", body: JSON.stringify(input) }),
  createCycle: (input: CreateImprovementCycleInput) => request<ImprovementCycleDetail>("/studio/improvements/cycles", { method: "POST", body: JSON.stringify(input) }),
  createDraft: (id: string, input: CreateImprovementDraftInput) => request<ImprovementCycleDetail>(`/studio/improvements/cycles/${id}/draft`, { method: "POST", body: JSON.stringify(input) }),
  transition: (id: string, input: TransitionImprovementCycleInput) => request<ImprovementCycleDetail>(`/studio/improvements/cycles/${id}/transitions`, { method: "POST", body: JSON.stringify(input) }),
  createReview: (id: string, input: CreateHumanReviewInput) => request<HumanReviewDetail>(`/studio/improvements/cycles/${id}/reviews`, { method: "POST", body: JSON.stringify(input) })
};

interface StreamHandlers {
  onEvent: (event: RunEvent) => void;
  onError: (error: Error) => void;
  onComplete: (status: RunStatus) => void;
}

/** fetch 读取 SSE，断线使用最后 seq 重放；返回取消函数。 */
export function streamRun(runId: string, handlers: StreamHandlers): () => void {
  let after = 0;
  let stopped = false;
  let retries = 0;
  let controller: AbortController | null = null;

  const connect = async () => {
    while (!stopped) {
      controller = new AbortController();
      try {
        const response = await fetch(`${API_BASE}/runs/${runId}/events?after=${after}`, {
          credentials: "same-origin", headers: requestHeaders({ Accept: "text/event-stream" }), signal: controller.signal
        });
        if (response.status === 401) {
          stopped = true;
          emitUnauthorized();
          return;
        }
        if (!response.ok || !response.body) throw new Error(`事件流连接失败（${response.status}）`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let closed = false;
        let terminalStatus: RunStatus | null = null;
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          const packets = buffer.split("\n\n");
          buffer = packets.pop() ?? "";
          for (const packet of packets) {
            const eventName = packet.match(/^event:\s*(.+)$/m)?.[1]?.trim();
            const id = packet.match(/^id:\s*(\d+)$/m)?.[1];
            const data = packet.match(/^data:\s*(.*)$/m)?.[1] ?? "{}";
            if (id) after = Math.max(after, Number(id));
            if (eventName === "close") {
              closed = true;
              terminalStatus = (JSON.parse(data) as { status: RunStatus }).status;
              break;
            }
            if (["heartbeat", undefined].includes(eventName)) continue;
            handlers.onEvent(JSON.parse(data) as RunEvent);
          }
          if (closed) break;
        }
        if (closed) { handlers.onComplete(terminalStatus ?? "failed"); return; }
        retries += 1;
        if (retries > 3) throw new Error("事件流已断开，请刷新后重试");
        await new Promise((resolve) => setTimeout(resolve, 350));
      } catch (error) {
        if (stopped) return;
        if (retries >= 3) { handlers.onError(error instanceof Error ? error : new Error("事件流失败")); return; }
        retries += 1;
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }
  };
  void connect();
  return () => { stopped = true; controller?.abort(); };
}

