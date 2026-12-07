-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "email" TEXT,
    "passwordHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "emailVerifiedAt" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Agent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "monogram" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "bio" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "greeting" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Agent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelConnection" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'ollama',
    "baseUrl" TEXT NOT NULL,
    "defaultModel" TEXT NOT NULL,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.7,
    "topP" DOUBLE PRECISION NOT NULL DEFAULT 0.9,
    "numCtx" INTEGER NOT NULL DEFAULT 4096,
    "timeoutMs" INTEGER NOT NULL DEFAULT 120000,
    "keepAlive" TEXT NOT NULL DEFAULT '10m',
    "status" TEXT NOT NULL DEFAULT 'unknown',
    "latencyMs" INTEGER,
    "lastError" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ModelConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentVersion" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'published',
    "systemPrompt" TEXT NOT NULL,
    "modelProvider" TEXT NOT NULL DEFAULT 'mock',
    "modelName" TEXT NOT NULL DEFAULT 'warm-mock-v1',
    "modelConnectionId" TEXT,
    "defaultProfileJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "agentVersionId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "blocksJson" TEXT NOT NULL,
    "annotation" TEXT,
    "agentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Run" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentVersionId" TEXT NOT NULL,
    "inputMessageId" TEXT NOT NULL,
    "outputMessageId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "mode" TEXT NOT NULL DEFAULT 'general',
    "purpose" TEXT NOT NULL DEFAULT 'chat',
    "styleProfileVersionId" TEXT,
    "effectiveProfileJson" TEXT NOT NULL,
    "executionSnapshotJson" TEXT NOT NULL DEFAULT '{}',
    "routeSnapshotJson" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RunEvent" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "payloadJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RunEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserAgentPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "overrideJson" TEXT NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserAgentPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserAgentLearning" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "adjustmentJson" TEXT NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserAgentLearning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT,
    "sourceMessageId" TEXT,
    "label" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Feedback" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "runId" TEXT,
    "kind" TEXT NOT NULL,
    "adjustmentJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT,
    "sourceRunId" TEXT,
    "sourceMessageId" TEXT,
    "sourceItemId" TEXT,
    "dedupeKey" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "title" TEXT NOT NULL,
    "timeLabel" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "timezone" TEXT,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduleItem" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT,
    "sourceRunId" TEXT,
    "sourceMessageId" TEXT,
    "title" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "note" TEXT,
    "purpose" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "recurrenceRule" TEXT,
    "nextRunAt" TIMESTAMP(3),
    "lastRunAt" TIMESTAMP(3),
    "lastRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduleItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentToolGrant" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentToolGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RunStep" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "inputJson" TEXT NOT NULL,
    "outputJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RunStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolCall" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "argumentsJson" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "resultJson" TEXT,
    "error" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ToolCall_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Approval" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "toolCallId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "argumentsJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT NOT NULL,
    "draftRevisionId" TEXT,
    "recipient" TEXT,
    "contentHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeBase" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "embeddingModel" TEXT NOT NULL DEFAULT 'nomic-embed-text',
    "embeddingDimensions" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeBase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeDocument" (
    "id" TEXT NOT NULL,
    "knowledgeBaseId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourcePath" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sourceContent" BYTEA NOT NULL,
    "contentHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "chunkCount" INTEGER NOT NULL DEFAULT 0,
    "indexedChunks" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "indexedAt" TIMESTAMP(3),

    CONSTRAINT "KnowledgeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeChunk" (
    "id" TEXT NOT NULL,
    "knowledgeBaseId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "embedding" BYTEA NOT NULL,
    "embeddingModel" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "startOffset" INTEGER NOT NULL,
    "endOffset" INTEGER NOT NULL,
    "pageNumber" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeGrant" (
    "id" TEXT NOT NULL,
    "knowledgeBaseId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Citation" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "toolCallId" TEXT NOT NULL,
    "chunkId" TEXT NOT NULL,
    "knowledgeBaseId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "snippet" TEXT NOT NULL,
    "pageNumber" INTEGER,
    "startOffset" INTEGER NOT NULL,
    "endOffset" INTEGER NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Citation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Skill" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Skill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SkillVersion" (
    "id" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "instructions" TEXT NOT NULL,
    "rolloutPercent" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "sourceFeedbackId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SkillVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvaluationCase" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "prompt" TEXT NOT NULL,
    "fixtureJson" TEXT NOT NULL DEFAULT '{}',
    "expectedJson" TEXT NOT NULL DEFAULT '{}',
    "contextHash" TEXT NOT NULL DEFAULT '',
    "rubricJson" TEXT NOT NULL DEFAULT '{}',
    "requiredKeywordsJson" TEXT NOT NULL DEFAULT '[]',
    "forbiddenKeywordsJson" TEXT NOT NULL DEFAULT '[]',
    "maxChars" INTEGER NOT NULL DEFAULT 1200,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvaluationCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SkillEvaluation" (
    "id" TEXT NOT NULL,
    "skillVersionId" TEXT NOT NULL,
    "agentVersionId" TEXT NOT NULL,
    "instructionsHash" TEXT NOT NULL,
    "contextHash" TEXT NOT NULL DEFAULT '',
    "evaluationSetHash" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "totalCases" INTEGER NOT NULL,
    "passedCases" INTEGER NOT NULL,
    "modelProvider" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SkillEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SkillEvaluationResult" (
    "id" TEXT NOT NULL,
    "evaluationId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "output" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "failuresJson" TEXT NOT NULL DEFAULT '[]',
    "latencyMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SkillEvaluationResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingDataset" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrainingDataset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingDatasetVersion" (
    "id" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "contentHash" TEXT NOT NULL,
    "consentRecord" TEXT NOT NULL,
    "samplesJson" TEXT NOT NULL,
    "sampleCount" INTEGER NOT NULL,
    "trainCount" INTEGER NOT NULL,
    "validationCount" INTEGER NOT NULL,
    "testCount" INTEGER NOT NULL,
    "redactedSamples" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrainingDatasetVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingJob" (
    "id" TEXT NOT NULL,
    "datasetVersionId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "baseModel" TEXT NOT NULL,
    "candidateTag" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "configJson" TEXT NOT NULL,
    "preflightJson" TEXT,
    "logsJson" TEXT NOT NULL DEFAULT '[]',
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "pid" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "TrainingJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelCandidate" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "baseModel" TEXT NOT NULL,
    "baseModelDigest" TEXT,
    "candidateTag" TEXT NOT NULL,
    "artifactPath" TEXT NOT NULL,
    "artifactSha256" TEXT NOT NULL,
    "modelfilePath" TEXT,
    "modelfileSha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ready',
    "reviewStatus" TEXT NOT NULL DEFAULT 'pending',
    "reviewReason" TEXT,
    "reviewAt" TIMESTAMP(3),
    "reviewByUserId" TEXT,
    "evaluationStatus" TEXT NOT NULL DEFAULT 'pending',
    "evaluationKey" TEXT,
    "evaluationJson" TEXT,
    "metricsJson" TEXT NOT NULL DEFAULT '{}',
    "publishedVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "evaluatedAt" TIMESTAMP(3),

    CONSTRAINT "ModelCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthSession" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceMembership" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "WorkspaceMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserEntitlement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "allowedModesJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserEntitlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedByUserId" TEXT,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "scopeJson" TEXT NOT NULL DEFAULT '{}',
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "grantedAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConsentRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "provider" TEXT NOT NULL,
    "officialAppId" TEXT,
    "configJson" TEXT NOT NULL DEFAULT '{}',
    "credentialRef" TEXT,
    "permissionsJson" TEXT NOT NULL DEFAULT '[]',
    "automationPolicyJson" TEXT NOT NULL DEFAULT '{"enabled":false}',
    "status" TEXT NOT NULL DEFAULT 'unknown',
    "lastError" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChannelBinding" (
    "id" TEXT NOT NULL,
    "channelConnectionId" TEXT NOT NULL,
    "externalOpenId" TEXT NOT NULL,
    "externalUnionId" TEXT,
    "userId" TEXT NOT NULL,
    "activeSessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChannelBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "actorUserId" TEXT,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "requestId" TEXT,
    "payloadJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "connectionId" TEXT,
    "consentRecordId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT,
    "contentHash" TEXT NOT NULL,
    "sender" TEXT,
    "recipientsJson" TEXT NOT NULL DEFAULT '[]',
    "subject" TEXT,
    "content" TEXT NOT NULL,
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StyleProfileVersion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "sampleIdsJson" TEXT NOT NULL DEFAULT '[]',
    "sourceHash" TEXT NOT NULL,
    "rulesJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StyleProfileVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplyDraft" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sourceItemId" TEXT NOT NULL,
    "runId" TEXT,
    "styleProfileVersionId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "recipient" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "currentRevision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReplyDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplyDraftRevision" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "evidenceJson" TEXT NOT NULL DEFAULT '[]',
    "actor" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReplyDraftRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskAssessment" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "sourceItemId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "version" INTEGER NOT NULL,
    "importance" INTEGER NOT NULL,
    "deadline" INTEGER NOT NULL,
    "risk" INTEGER NOT NULL,
    "relationship" INTEGER NOT NULL,
    "manualOffset" INTEGER NOT NULL DEFAULT 0,
    "totalScore" INTEGER NOT NULL,
    "formulaVersion" TEXT NOT NULL,
    "reasonsJson" TEXT NOT NULL DEFAULT '{}',
    "evidenceJson" TEXT NOT NULL DEFAULT '[]',
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskAssessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryVersion" (
    "id" TEXT NOT NULL,
    "memoryId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "emotion" TEXT,
    "confidence" DOUBLE PRECISION,
    "actor" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "runId" TEXT,
    "supersedesVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemoryEvidence" (
    "id" TEXT NOT NULL,
    "memoryVersionId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "excerpt" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MemoryEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RelationshipSuggestion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "context" TEXT NOT NULL,
    "memoryVersionIdsJson" TEXT NOT NULL,
    "optionsJson" TEXT NOT NULL,
    "reasonsJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'shown',
    "chosenOptionIndex" INTEGER,
    "editedText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "RelationshipSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CareProfile" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "elderUserId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "displayName" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "status" TEXT NOT NULL DEFAULT 'active',
    "policyVersion" INTEGER NOT NULL DEFAULT 1,
    "policyJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CareProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CareMembership" (
    "id" TEXT NOT NULL,
    "careProfileId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "CareMembership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CareContact" (
    "id" TEXT NOT NULL,
    "careProfileId" TEXT NOT NULL,
    "userId" TEXT,
    "consentRecordId" TEXT,
    "name" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "priority" INTEGER NOT NULL,
    "authorizationStatus" TEXT NOT NULL DEFAULT 'pending',
    "channelStatus" TEXT NOT NULL DEFAULT 'unknown',
    "verifiedAt" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CareContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AvatarProfile" (
    "id" TEXT NOT NULL,
    "careProfileId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "styleProfileVersionId" TEXT,
    "consentRecordId" TEXT,
    "voiceVersion" TEXT,
    "voiceModel" TEXT,
    "referenceAudioHash" TEXT,
    "disclosureText" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AvatarProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpeechArtifact" (
    "id" TEXT NOT NULL,
    "careProfileId" TEXT NOT NULL,
    "avatarProfileId" TEXT,
    "runId" TEXT,
    "consentRecordId" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "audioHash" TEXT,
    "transcript" TEXT,
    "model" TEXT,
    "device" TEXT,
    "mimeType" TEXT,
    "storagePath" TEXT,
    "sizeBytes" INTEGER,
    "durationMs" INTEGER,
    "latencyMs" INTEGER,
    "error" TEXT,
    "retentionUntil" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SpeechArtifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Incident" (
    "id" TEXT NOT NULL,
    "careProfileId" TEXT NOT NULL,
    "sourceRunId" TEXT,
    "sourceMessageId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'detected',
    "summary" TEXT NOT NULL,
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "policyVersion" INTEGER NOT NULL DEFAULT 1,
    "stateVersion" INTEGER NOT NULL DEFAULT 1,
    "nextActionAt" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "contactCursor" INTEGER NOT NULL DEFAULT 0,
    "dedupeKey" TEXT,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncidentTransition" (
    "id" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "stateVersion" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "nextActionAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncidentTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxMessage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "draftRevisionId" TEXT,
    "incidentId" TEXT,
    "careContactId" TEXT,
    "connectionId" TEXT,
    "recipient" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "notBeforeAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "policyVersion" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),

    CONSTRAINT "OutboxMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxAttempt" (
    "id" TEXT NOT NULL,
    "outboxMessageId" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "responseJson" TEXT,
    "errorClass" TEXT,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboxAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QualitySignal" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "type" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "payloadJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QualitySignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImprovementCycle" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "qualitySignalId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "goal" TEXT NOT NULL,
    "phase" TEXT NOT NULL DEFAULT 'plan',
    "baselineJson" TEXT NOT NULL DEFAULT '{}',
    "targetJson" TEXT NOT NULL DEFAULT '{}',
    "baselineSkillVersionId" TEXT,
    "candidateSkillVersionId" TEXT,
    "decision" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ImprovementCycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HumanReview" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "reviewerId" TEXT,
    "rubricVersion" TEXT NOT NULL,
    "sampleSize" INTEGER NOT NULL,
    "conclusion" TEXT NOT NULL,
    "comments" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HumanReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImprovementEvidence" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "runId" TEXT,
    "feedbackId" TEXT,
    "draftRevisionId" TEXT,
    "memoryVersionId" TEXT,
    "incidentTransitionId" TEXT,
    "outboxAttemptId" TEXT,
    "evaluationId" TEXT,
    "humanReviewId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImprovementEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImprovementEvent" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "fromPhase" TEXT,
    "toPhase" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImprovementEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "apiKey" TEXT,
    "status" TEXT NOT NULL DEFAULT 'unknown',
    "latencyMs" INTEGER,
    "lastError" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "enabledToolsJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "Agent_workspaceId_mode_idx" ON "Agent"("workspaceId", "mode");

-- CreateIndex
CREATE UNIQUE INDEX "Agent_workspaceId_slug_key" ON "Agent"("workspaceId", "slug");

-- CreateIndex
CREATE INDEX "AgentVersion_modelConnectionId_idx" ON "AgentVersion"("modelConnectionId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentVersion_agentId_version_key" ON "AgentVersion"("agentId", "version");

-- CreateIndex
CREATE INDEX "Session_userId_updatedAt_idx" ON "Session"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "Session_userId_mode_updatedAt_idx" ON "Session"("userId", "mode", "updatedAt");

-- CreateIndex
CREATE INDEX "Message_sessionId_createdAt_idx" ON "Message"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "Message_agentId_idx" ON "Message"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "Run_inputMessageId_key" ON "Run"("inputMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "Run_outputMessageId_key" ON "Run"("outputMessageId");

-- CreateIndex
CREATE INDEX "Run_sessionId_createdAt_idx" ON "Run"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "Run_userId_createdAt_idx" ON "Run"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Run_userId_mode_createdAt_idx" ON "Run"("userId", "mode", "createdAt");

-- CreateIndex
CREATE INDEX "Run_styleProfileVersionId_idx" ON "Run"("styleProfileVersionId");

-- CreateIndex
CREATE INDEX "RunEvent_runId_seq_idx" ON "RunEvent"("runId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "RunEvent_runId_seq_key" ON "RunEvent"("runId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_userId_key_key" ON "IdempotencyRecord"("userId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "UserAgentPreference_userId_agentId_key" ON "UserAgentPreference"("userId", "agentId");

-- CreateIndex
CREATE UNIQUE INDEX "UserAgentLearning_userId_agentId_key" ON "UserAgentLearning"("userId", "agentId");

-- CreateIndex
CREATE INDEX "MemoryItem_userId_deletedAt_createdAt_idx" ON "MemoryItem"("userId", "deletedAt", "createdAt");

-- CreateIndex
CREATE INDEX "MemoryItem_userId_mode_deletedAt_createdAt_idx" ON "MemoryItem"("userId", "mode", "deletedAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Feedback_userId_messageId_key" ON "Feedback"("userId", "messageId");

-- CreateIndex
CREATE INDEX "Task_userId_createdAt_idx" ON "Task"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Task_userId_mode_createdAt_idx" ON "Task"("userId", "mode", "createdAt");

-- CreateIndex
CREATE INDEX "Task_sourceItemId_idx" ON "Task"("sourceItemId");

-- CreateIndex
CREATE UNIQUE INDEX "Task_userId_mode_dedupeKey_key" ON "Task"("userId", "mode", "dedupeKey");

-- CreateIndex
CREATE INDEX "ScheduleItem_userId_startsAt_idx" ON "ScheduleItem"("userId", "startsAt");

-- CreateIndex
CREATE INDEX "ScheduleItem_userId_mode_startsAt_idx" ON "ScheduleItem"("userId", "mode", "startsAt");

-- CreateIndex
CREATE INDEX "ScheduleItem_enabled_nextRunAt_idx" ON "ScheduleItem"("enabled", "nextRunAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentToolGrant_agentId_toolName_key" ON "AgentToolGrant"("agentId", "toolName");

-- CreateIndex
CREATE UNIQUE INDEX "RunStep_runId_ordinal_key" ON "RunStep"("runId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "ToolCall_idempotencyKey_key" ON "ToolCall"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ToolCall_runId_createdAt_idx" ON "ToolCall"("runId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Approval_toolCallId_key" ON "Approval"("toolCallId");

-- CreateIndex
CREATE INDEX "Approval_runId_status_idx" ON "Approval"("runId", "status");

-- CreateIndex
CREATE INDEX "Approval_draftRevisionId_idx" ON "Approval"("draftRevisionId");

-- CreateIndex
CREATE INDEX "KnowledgeBase_ownerId_updatedAt_idx" ON "KnowledgeBase"("ownerId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeBase_ownerId_name_key" ON "KnowledgeBase"("ownerId", "name");

-- CreateIndex
CREATE INDEX "KnowledgeDocument_knowledgeBaseId_status_idx" ON "KnowledgeDocument"("knowledgeBaseId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeDocument_knowledgeBaseId_contentHash_key" ON "KnowledgeDocument"("knowledgeBaseId", "contentHash");

-- CreateIndex
CREATE INDEX "KnowledgeChunk_knowledgeBaseId_documentId_idx" ON "KnowledgeChunk"("knowledgeBaseId", "documentId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeChunk_documentId_ordinal_key" ON "KnowledgeChunk"("documentId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeChunk_documentId_contentHash_key" ON "KnowledgeChunk"("documentId", "contentHash");

-- CreateIndex
CREATE INDEX "KnowledgeGrant_agentId_idx" ON "KnowledgeGrant"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeGrant_knowledgeBaseId_agentId_key" ON "KnowledgeGrant"("knowledgeBaseId", "agentId");

-- CreateIndex
CREATE INDEX "Citation_toolCallId_idx" ON "Citation"("toolCallId");

-- CreateIndex
CREATE UNIQUE INDEX "Citation_messageId_chunkId_key" ON "Citation"("messageId", "chunkId");

-- CreateIndex
CREATE INDEX "Skill_agentId_idx" ON "Skill"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "Skill_agentId_slug_key" ON "Skill"("agentId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "SkillVersion_sourceFeedbackId_key" ON "SkillVersion"("sourceFeedbackId");

-- CreateIndex
CREATE INDEX "SkillVersion_skillId_status_idx" ON "SkillVersion"("skillId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SkillVersion_skillId_version_key" ON "SkillVersion"("skillId", "version");

-- CreateIndex
CREATE INDEX "EvaluationCase_agentId_enabled_idx" ON "EvaluationCase"("agentId", "enabled");

-- CreateIndex
CREATE INDEX "EvaluationCase_agentId_mode_enabled_idx" ON "EvaluationCase"("agentId", "mode", "enabled");

-- CreateIndex
CREATE INDEX "SkillEvaluation_skillVersionId_createdAt_idx" ON "SkillEvaluation"("skillVersionId", "createdAt");

-- CreateIndex
CREATE INDEX "SkillEvaluation_agentVersionId_idx" ON "SkillEvaluation"("agentVersionId");

-- CreateIndex
CREATE INDEX "SkillEvaluationResult_caseId_idx" ON "SkillEvaluationResult"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "SkillEvaluationResult_evaluationId_caseId_key" ON "SkillEvaluationResult"("evaluationId", "caseId");

-- CreateIndex
CREATE INDEX "TrainingDataset_ownerId_updatedAt_idx" ON "TrainingDataset"("ownerId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingDataset_ownerId_name_key" ON "TrainingDataset"("ownerId", "name");

-- CreateIndex
CREATE INDEX "TrainingDatasetVersion_datasetId_createdAt_idx" ON "TrainingDatasetVersion"("datasetId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingDatasetVersion_datasetId_version_key" ON "TrainingDatasetVersion"("datasetId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingDatasetVersion_datasetId_contentHash_key" ON "TrainingDatasetVersion"("datasetId", "contentHash");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingJob_candidateTag_key" ON "TrainingJob"("candidateTag");

-- CreateIndex
CREATE INDEX "TrainingJob_datasetVersionId_createdAt_idx" ON "TrainingJob"("datasetVersionId", "createdAt");

-- CreateIndex
CREATE INDEX "TrainingJob_agentId_status_idx" ON "TrainingJob"("agentId", "status");

-- CreateIndex
CREATE INDEX "TrainingJob_status_updatedAt_idx" ON "TrainingJob"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ModelCandidate_jobId_key" ON "ModelCandidate"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelCandidate_candidateTag_key" ON "ModelCandidate"("candidateTag");

-- CreateIndex
CREATE UNIQUE INDEX "ModelCandidate_publishedVersionId_key" ON "ModelCandidate"("publishedVersionId");

-- CreateIndex
CREATE INDEX "ModelCandidate_agentId_createdAt_idx" ON "ModelCandidate"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "ModelCandidate_status_evaluationStatus_idx" ON "ModelCandidate"("status", "evaluationStatus");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_tokenHash_key" ON "AuthSession"("tokenHash");

-- CreateIndex
CREATE INDEX "AuthSession_userId_expiresAt_idx" ON "AuthSession"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "AuthSession_expiresAt_revokedAt_idx" ON "AuthSession"("expiresAt", "revokedAt");

-- CreateIndex
CREATE INDEX "WorkspaceMembership_userId_revokedAt_idx" ON "WorkspaceMembership"("userId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceMembership_workspaceId_userId_key" ON "WorkspaceMembership"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "UserEntitlement_userId_status_endsAt_idx" ON "UserEntitlement"("userId", "status", "endsAt");

-- CreateIndex
CREATE INDEX "UserEntitlement_workspaceId_status_idx" ON "UserEntitlement"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "ConsentRecord_workspaceId_subjectType_subjectId_purpose_idx" ON "ConsentRecord"("workspaceId", "subjectType", "subjectId", "purpose");

-- CreateIndex
CREATE INDEX "ConsentRecord_userId_mode_purpose_revokedAt_idx" ON "ConsentRecord"("userId", "mode", "purpose", "revokedAt");

-- CreateIndex
CREATE INDEX "ConsentRecord_grantedByUserId_idx" ON "ConsentRecord"("grantedByUserId");

-- CreateIndex
CREATE INDEX "ChannelConnection_workspaceId_mode_status_idx" ON "ChannelConnection"("workspaceId", "mode", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelConnection_workspaceId_mode_provider_officialAppId_key" ON "ChannelConnection"("workspaceId", "mode", "provider", "officialAppId");

-- CreateIndex
CREATE INDEX "ChannelBinding_userId_idx" ON "ChannelBinding"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelBinding_channelConnectionId_externalOpenId_key" ON "ChannelBinding"("channelConnectionId", "externalOpenId");

-- CreateIndex
CREATE INDEX "AuditRecord_workspaceId_createdAt_idx" ON "AuditRecord"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditRecord_actorUserId_createdAt_idx" ON "AuditRecord"("actorUserId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditRecord_targetType_targetId_createdAt_idx" ON "AuditRecord"("targetType", "targetId", "createdAt");

-- CreateIndex
CREATE INDEX "SourceItem_userId_mode_receivedAt_idx" ON "SourceItem"("userId", "mode", "receivedAt");

-- CreateIndex
CREATE INDEX "SourceItem_connectionId_idx" ON "SourceItem"("connectionId");

-- CreateIndex
CREATE INDEX "SourceItem_consentRecordId_idx" ON "SourceItem"("consentRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceItem_workspaceId_provider_externalId_key" ON "SourceItem"("workspaceId", "provider", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceItem_userId_mode_contentHash_key" ON "SourceItem"("userId", "mode", "contentHash");

-- CreateIndex
CREATE INDEX "StyleProfileVersion_userId_mode_status_idx" ON "StyleProfileVersion"("userId", "mode", "status");

-- CreateIndex
CREATE UNIQUE INDEX "StyleProfileVersion_userId_mode_version_key" ON "StyleProfileVersion"("userId", "mode", "version");

-- CreateIndex
CREATE INDEX "ReplyDraft_userId_mode_updatedAt_idx" ON "ReplyDraft"("userId", "mode", "updatedAt");

-- CreateIndex
CREATE INDEX "ReplyDraft_sourceItemId_status_idx" ON "ReplyDraft"("sourceItemId", "status");

-- CreateIndex
CREATE INDEX "ReplyDraft_runId_idx" ON "ReplyDraft"("runId");

-- CreateIndex
CREATE INDEX "ReplyDraft_styleProfileVersionId_idx" ON "ReplyDraft"("styleProfileVersionId");

-- CreateIndex
CREATE INDEX "ReplyDraftRevision_contentHash_idx" ON "ReplyDraftRevision"("contentHash");

-- CreateIndex
CREATE UNIQUE INDEX "ReplyDraftRevision_draftId_revision_key" ON "ReplyDraftRevision"("draftId", "revision");

-- CreateIndex
CREATE INDEX "TaskAssessment_taskId_createdAt_idx" ON "TaskAssessment"("taskId", "createdAt");

-- CreateIndex
CREATE INDEX "TaskAssessment_sourceItemId_idx" ON "TaskAssessment"("sourceItemId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskAssessment_taskId_version_key" ON "TaskAssessment"("taskId", "version");

-- CreateIndex
CREATE INDEX "MemoryVersion_memoryId_status_version_idx" ON "MemoryVersion"("memoryId", "status", "version");

-- CreateIndex
CREATE INDEX "MemoryVersion_runId_idx" ON "MemoryVersion"("runId");

-- CreateIndex
CREATE INDEX "MemoryVersion_supersedesVersionId_idx" ON "MemoryVersion"("supersedesVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "MemoryVersion_memoryId_version_key" ON "MemoryVersion"("memoryId", "version");

-- CreateIndex
CREATE INDEX "MemoryEvidence_messageId_userId_mode_idx" ON "MemoryEvidence"("messageId", "userId", "mode");

-- CreateIndex
CREATE INDEX "MemoryEvidence_userId_mode_createdAt_idx" ON "MemoryEvidence"("userId", "mode", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MemoryEvidence_memoryVersionId_messageId_key" ON "MemoryEvidence"("memoryVersionId", "messageId");

-- CreateIndex
CREATE INDEX "RelationshipSuggestion_userId_mode_status_createdAt_idx" ON "RelationshipSuggestion"("userId", "mode", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CareProfile_workspaceId_status_idx" ON "CareProfile"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CareProfile_workspaceId_elderUserId_mode_key" ON "CareProfile"("workspaceId", "elderUserId", "mode");

-- CreateIndex
CREATE INDEX "CareMembership_userId_revokedAt_idx" ON "CareMembership"("userId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CareMembership_careProfileId_userId_key" ON "CareMembership"("careProfileId", "userId");

-- CreateIndex
CREATE INDEX "CareContact_careProfileId_enabled_priority_idx" ON "CareContact"("careProfileId", "enabled", "priority");

-- CreateIndex
CREATE INDEX "CareContact_userId_idx" ON "CareContact"("userId");

-- CreateIndex
CREATE INDEX "CareContact_consentRecordId_idx" ON "CareContact"("consentRecordId");

-- CreateIndex
CREATE UNIQUE INDEX "CareContact_careProfileId_channel_destination_key" ON "CareContact"("careProfileId", "channel", "destination");

-- CreateIndex
CREATE INDEX "AvatarProfile_careProfileId_status_idx" ON "AvatarProfile"("careProfileId", "status");

-- CreateIndex
CREATE INDEX "AvatarProfile_ownerUserId_idx" ON "AvatarProfile"("ownerUserId");

-- CreateIndex
CREATE INDEX "AvatarProfile_styleProfileVersionId_idx" ON "AvatarProfile"("styleProfileVersionId");

-- CreateIndex
CREATE INDEX "AvatarProfile_consentRecordId_idx" ON "AvatarProfile"("consentRecordId");

-- CreateIndex
CREATE INDEX "SpeechArtifact_careProfileId_createdAt_idx" ON "SpeechArtifact"("careProfileId", "createdAt");

-- CreateIndex
CREATE INDEX "SpeechArtifact_status_updatedAt_idx" ON "SpeechArtifact"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "SpeechArtifact_avatarProfileId_idx" ON "SpeechArtifact"("avatarProfileId");

-- CreateIndex
CREATE INDEX "SpeechArtifact_runId_idx" ON "SpeechArtifact"("runId");

-- CreateIndex
CREATE INDEX "SpeechArtifact_consentRecordId_idx" ON "SpeechArtifact"("consentRecordId");

-- CreateIndex
CREATE INDEX "SpeechArtifact_retentionUntil_deletedAt_idx" ON "SpeechArtifact"("retentionUntil", "deletedAt");

-- CreateIndex
CREATE INDEX "Incident_careProfileId_state_detectedAt_idx" ON "Incident"("careProfileId", "state", "detectedAt");

-- CreateIndex
CREATE INDEX "Incident_state_nextActionAt_idx" ON "Incident"("state", "nextActionAt");

-- CreateIndex
CREATE INDEX "Incident_sourceRunId_idx" ON "Incident"("sourceRunId");

-- CreateIndex
CREATE INDEX "Incident_sourceMessageId_idx" ON "Incident"("sourceMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "Incident_careProfileId_dedupeKey_key" ON "Incident"("careProfileId", "dedupeKey");

-- CreateIndex
CREATE INDEX "IncidentTransition_incidentId_createdAt_idx" ON "IncidentTransition"("incidentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IncidentTransition_incidentId_stateVersion_key" ON "IncidentTransition"("incidentId", "stateVersion");

-- CreateIndex
CREATE INDEX "OutboxMessage_status_nextAttemptAt_idx" ON "OutboxMessage"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "OutboxMessage_leaseExpiresAt_status_idx" ON "OutboxMessage"("leaseExpiresAt", "status");

-- CreateIndex
CREATE INDEX "OutboxMessage_workspaceId_mode_createdAt_idx" ON "OutboxMessage"("workspaceId", "mode", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxMessage_draftRevisionId_idx" ON "OutboxMessage"("draftRevisionId");

-- CreateIndex
CREATE INDEX "OutboxMessage_incidentId_idx" ON "OutboxMessage"("incidentId");

-- CreateIndex
CREATE INDEX "OutboxMessage_careContactId_idx" ON "OutboxMessage"("careContactId");

-- CreateIndex
CREATE INDEX "OutboxMessage_connectionId_idx" ON "OutboxMessage"("connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxMessage_workspaceId_idempotencyKey_key" ON "OutboxMessage"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "OutboxAttempt_outboxMessageId_createdAt_idx" ON "OutboxAttempt"("outboxMessageId", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxAttempt_providerMessageId_idx" ON "OutboxAttempt"("providerMessageId");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxAttempt_outboxMessageId_attemptNo_key" ON "OutboxAttempt"("outboxMessageId", "attemptNo");

-- CreateIndex
CREATE INDEX "QualitySignal_workspaceId_mode_status_createdAt_idx" ON "QualitySignal"("workspaceId", "mode", "status", "createdAt");

-- CreateIndex
CREATE INDEX "QualitySignal_sourceType_sourceId_idx" ON "QualitySignal"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "QualitySignal_windowStart_windowEnd_idx" ON "QualitySignal"("windowStart", "windowEnd");

-- CreateIndex
CREATE UNIQUE INDEX "QualitySignal_workspaceId_dedupeKey_key" ON "QualitySignal"("workspaceId", "dedupeKey");

-- CreateIndex
CREATE INDEX "ImprovementCycle_workspaceId_mode_status_updatedAt_idx" ON "ImprovementCycle"("workspaceId", "mode", "status", "updatedAt");

-- CreateIndex
CREATE INDEX "ImprovementCycle_qualitySignalId_idx" ON "ImprovementCycle"("qualitySignalId");

-- CreateIndex
CREATE INDEX "ImprovementCycle_baselineSkillVersionId_idx" ON "ImprovementCycle"("baselineSkillVersionId");

-- CreateIndex
CREATE INDEX "ImprovementCycle_candidateSkillVersionId_idx" ON "ImprovementCycle"("candidateSkillVersionId");

-- CreateIndex
CREATE INDEX "HumanReview_cycleId_createdAt_idx" ON "HumanReview"("cycleId", "createdAt");

-- CreateIndex
CREATE INDEX "HumanReview_reviewerId_idx" ON "HumanReview"("reviewerId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_runId_idx" ON "ImprovementEvidence"("runId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_feedbackId_idx" ON "ImprovementEvidence"("feedbackId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_draftRevisionId_idx" ON "ImprovementEvidence"("draftRevisionId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_memoryVersionId_idx" ON "ImprovementEvidence"("memoryVersionId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_incidentTransitionId_idx" ON "ImprovementEvidence"("incidentTransitionId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_outboxAttemptId_idx" ON "ImprovementEvidence"("outboxAttemptId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_evaluationId_idx" ON "ImprovementEvidence"("evaluationId");

-- CreateIndex
CREATE INDEX "ImprovementEvidence_humanReviewId_idx" ON "ImprovementEvidence"("humanReviewId");

-- CreateIndex
CREATE UNIQUE INDEX "ImprovementEvidence_cycleId_sourceType_sourceId_key" ON "ImprovementEvidence"("cycleId", "sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "ImprovementEvent_cycleId_createdAt_idx" ON "ImprovementEvent"("cycleId", "createdAt");

-- CreateIndex
CREATE INDEX "ImprovementEvent_actorUserId_idx" ON "ImprovementEvent"("actorUserId");

-- CreateIndex
CREATE INDEX "McpConnection_workspaceId_idx" ON "McpConnection"("workspaceId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Agent" ADD CONSTRAINT "Agent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentVersion" ADD CONSTRAINT "AgentVersion_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentVersion" ADD CONSTRAINT "AgentVersion_modelConnectionId_fkey" FOREIGN KEY ("modelConnectionId") REFERENCES "ModelConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_agentVersionId_fkey" FOREIGN KEY ("agentVersionId") REFERENCES "AgentVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_agentVersionId_fkey" FOREIGN KEY ("agentVersionId") REFERENCES "AgentVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_inputMessageId_fkey" FOREIGN KEY ("inputMessageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_outputMessageId_fkey" FOREIGN KEY ("outputMessageId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Run" ADD CONSTRAINT "Run_styleProfileVersionId_fkey" FOREIGN KEY ("styleProfileVersionId") REFERENCES "StyleProfileVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RunEvent" ADD CONSTRAINT "RunEvent_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAgentPreference" ADD CONSTRAINT "UserAgentPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAgentPreference" ADD CONSTRAINT "UserAgentPreference_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAgentLearning" ADD CONSTRAINT "UserAgentLearning_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserAgentLearning" ADD CONSTRAINT "UserAgentLearning_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryItem" ADD CONSTRAINT "MemoryItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_sourceItemId_fkey" FOREIGN KEY ("sourceItemId") REFERENCES "SourceItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduleItem" ADD CONSTRAINT "ScheduleItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentToolGrant" ADD CONSTRAINT "AgentToolGrant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RunStep" ADD CONSTRAINT "RunStep_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolCall" ADD CONSTRAINT "ToolCall_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolCall" ADD CONSTRAINT "ToolCall_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "RunStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_toolCallId_fkey" FOREIGN KEY ("toolCallId") REFERENCES "ToolCall"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "ReplyDraftRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeBase" ADD CONSTRAINT "KnowledgeBase_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeDocument" ADD CONSTRAINT "KnowledgeDocument_knowledgeBaseId_fkey" FOREIGN KEY ("knowledgeBaseId") REFERENCES "KnowledgeBase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_knowledgeBaseId_fkey" FOREIGN KEY ("knowledgeBaseId") REFERENCES "KnowledgeBase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "KnowledgeDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeGrant" ADD CONSTRAINT "KnowledgeGrant_knowledgeBaseId_fkey" FOREIGN KEY ("knowledgeBaseId") REFERENCES "KnowledgeBase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeGrant" ADD CONSTRAINT "KnowledgeGrant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Citation" ADD CONSTRAINT "Citation_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Citation" ADD CONSTRAINT "Citation_toolCallId_fkey" FOREIGN KEY ("toolCallId") REFERENCES "ToolCall"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Citation" ADD CONSTRAINT "Citation_chunkId_fkey" FOREIGN KEY ("chunkId") REFERENCES "KnowledgeChunk"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Skill" ADD CONSTRAINT "Skill_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillVersion" ADD CONSTRAINT "SkillVersion_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvaluationCase" ADD CONSTRAINT "EvaluationCase_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillEvaluation" ADD CONSTRAINT "SkillEvaluation_skillVersionId_fkey" FOREIGN KEY ("skillVersionId") REFERENCES "SkillVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillEvaluation" ADD CONSTRAINT "SkillEvaluation_agentVersionId_fkey" FOREIGN KEY ("agentVersionId") REFERENCES "AgentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillEvaluationResult" ADD CONSTRAINT "SkillEvaluationResult_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "SkillEvaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SkillEvaluationResult" ADD CONSTRAINT "SkillEvaluationResult_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "EvaluationCase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingDataset" ADD CONSTRAINT "TrainingDataset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingDatasetVersion" ADD CONSTRAINT "TrainingDatasetVersion_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "TrainingDataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingJob" ADD CONSTRAINT "TrainingJob_datasetVersionId_fkey" FOREIGN KEY ("datasetVersionId") REFERENCES "TrainingDatasetVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingJob" ADD CONSTRAINT "TrainingJob_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelCandidate" ADD CONSTRAINT "ModelCandidate_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "TrainingJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelCandidate" ADD CONSTRAINT "ModelCandidate_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelCandidate" ADD CONSTRAINT "ModelCandidate_publishedVersionId_fkey" FOREIGN KEY ("publishedVersionId") REFERENCES "AgentVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceMembership" ADD CONSTRAINT "WorkspaceMembership_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceMembership" ADD CONSTRAINT "WorkspaceMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserEntitlement" ADD CONSTRAINT "UserEntitlement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserEntitlement" ADD CONSTRAINT "UserEntitlement_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConsentRecord" ADD CONSTRAINT "ConsentRecord_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelConnection" ADD CONSTRAINT "ChannelConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelBinding" ADD CONSTRAINT "ChannelBinding_channelConnectionId_fkey" FOREIGN KEY ("channelConnectionId") REFERENCES "ChannelConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChannelBinding" ADD CONSTRAINT "ChannelBinding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditRecord" ADD CONSTRAINT "AuditRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditRecord" ADD CONSTRAINT "AuditRecord_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceItem" ADD CONSTRAINT "SourceItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceItem" ADD CONSTRAINT "SourceItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceItem" ADD CONSTRAINT "SourceItem_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ChannelConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceItem" ADD CONSTRAINT "SourceItem_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StyleProfileVersion" ADD CONSTRAINT "StyleProfileVersion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_sourceItemId_fkey" FOREIGN KEY ("sourceItemId") REFERENCES "SourceItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_styleProfileVersionId_fkey" FOREIGN KEY ("styleProfileVersionId") REFERENCES "StyleProfileVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraftRevision" ADD CONSTRAINT "ReplyDraftRevision_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "ReplyDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskAssessment" ADD CONSTRAINT "TaskAssessment_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskAssessment" ADD CONSTRAINT "TaskAssessment_sourceItemId_fkey" FOREIGN KEY ("sourceItemId") REFERENCES "SourceItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryVersion" ADD CONSTRAINT "MemoryVersion_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "MemoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryVersion" ADD CONSTRAINT "MemoryVersion_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryVersion" ADD CONSTRAINT "MemoryVersion_supersedesVersionId_fkey" FOREIGN KEY ("supersedesVersionId") REFERENCES "MemoryVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryEvidence" ADD CONSTRAINT "MemoryEvidence_memoryVersionId_fkey" FOREIGN KEY ("memoryVersionId") REFERENCES "MemoryVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryEvidence" ADD CONSTRAINT "MemoryEvidence_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemoryEvidence" ADD CONSTRAINT "MemoryEvidence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RelationshipSuggestion" ADD CONSTRAINT "RelationshipSuggestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareProfile" ADD CONSTRAINT "CareProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareProfile" ADD CONSTRAINT "CareProfile_elderUserId_fkey" FOREIGN KEY ("elderUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareMembership" ADD CONSTRAINT "CareMembership_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareMembership" ADD CONSTRAINT "CareMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareContact" ADD CONSTRAINT "CareContact_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareContact" ADD CONSTRAINT "CareContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareContact" ADD CONSTRAINT "CareContact_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AvatarProfile" ADD CONSTRAINT "AvatarProfile_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AvatarProfile" ADD CONSTRAINT "AvatarProfile_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AvatarProfile" ADD CONSTRAINT "AvatarProfile_styleProfileVersionId_fkey" FOREIGN KEY ("styleProfileVersionId") REFERENCES "StyleProfileVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AvatarProfile" ADD CONSTRAINT "AvatarProfile_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpeechArtifact" ADD CONSTRAINT "SpeechArtifact_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpeechArtifact" ADD CONSTRAINT "SpeechArtifact_avatarProfileId_fkey" FOREIGN KEY ("avatarProfileId") REFERENCES "AvatarProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpeechArtifact" ADD CONSTRAINT "SpeechArtifact_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpeechArtifact" ADD CONSTRAINT "SpeechArtifact_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_sourceRunId_fkey" FOREIGN KEY ("sourceRunId") REFERENCES "Run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_sourceMessageId_fkey" FOREIGN KEY ("sourceMessageId") REFERENCES "Message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IncidentTransition" ADD CONSTRAINT "IncidentTransition_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxMessage" ADD CONSTRAINT "OutboxMessage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxMessage" ADD CONSTRAINT "OutboxMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxMessage" ADD CONSTRAINT "OutboxMessage_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "ReplyDraftRevision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxMessage" ADD CONSTRAINT "OutboxMessage_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxMessage" ADD CONSTRAINT "OutboxMessage_careContactId_fkey" FOREIGN KEY ("careContactId") REFERENCES "CareContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxMessage" ADD CONSTRAINT "OutboxMessage_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ChannelConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxAttempt" ADD CONSTRAINT "OutboxAttempt_outboxMessageId_fkey" FOREIGN KEY ("outboxMessageId") REFERENCES "OutboxMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QualitySignal" ADD CONSTRAINT "QualitySignal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementCycle" ADD CONSTRAINT "ImprovementCycle_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementCycle" ADD CONSTRAINT "ImprovementCycle_qualitySignalId_fkey" FOREIGN KEY ("qualitySignalId") REFERENCES "QualitySignal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementCycle" ADD CONSTRAINT "ImprovementCycle_baselineSkillVersionId_fkey" FOREIGN KEY ("baselineSkillVersionId") REFERENCES "SkillVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementCycle" ADD CONSTRAINT "ImprovementCycle_candidateSkillVersionId_fkey" FOREIGN KEY ("candidateSkillVersionId") REFERENCES "SkillVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HumanReview" ADD CONSTRAINT "HumanReview_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "ImprovementCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HumanReview" ADD CONSTRAINT "HumanReview_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "ImprovementCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_feedbackId_fkey" FOREIGN KEY ("feedbackId") REFERENCES "Feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "ReplyDraftRevision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_memoryVersionId_fkey" FOREIGN KEY ("memoryVersionId") REFERENCES "MemoryVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_incidentTransitionId_fkey" FOREIGN KEY ("incidentTransitionId") REFERENCES "IncidentTransition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_outboxAttemptId_fkey" FOREIGN KEY ("outboxAttemptId") REFERENCES "OutboxAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "SkillEvaluation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvidence" ADD CONSTRAINT "ImprovementEvidence_humanReviewId_fkey" FOREIGN KEY ("humanReviewId") REFERENCES "HumanReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvent" ADD CONSTRAINT "ImprovementEvent_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "ImprovementCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImprovementEvent" ADD CONSTRAINT "ImprovementEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
