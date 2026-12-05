-- CreateTable
CREATE TABLE "AuthSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuthSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "WorkspaceMembership" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" DATETIME,
    CONSTRAINT "WorkspaceMembership_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkspaceMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "UserEntitlement" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "allowedModesJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "startsAt" DATETIME NOT NULL,
    "endsAt" DATETIME,
    "source" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UserEntitlement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "UserEntitlement_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ConsentRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "grantedByUserId" TEXT,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "scopeJson" TEXT NOT NULL DEFAULT '{}',
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "grantedAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ConsentRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ConsentRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ConsentRecord_grantedByUserId_fkey" FOREIGN KEY ("grantedByUserId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ChannelConnection" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "lastCheckedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ChannelConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AuditRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT,
    "actorUserId" TEXT,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "requestId" TEXT,
    "payloadJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AuditRecord_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SourceItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "receivedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SourceItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SourceItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SourceItem_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ChannelConnection" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SourceItem_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StyleProfileVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "sampleIdsJson" TEXT NOT NULL DEFAULT '[]',
    "sourceHash" TEXT NOT NULL,
    "rulesJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StyleProfileVersion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ReplyDraft" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "sourceItemId" TEXT NOT NULL,
    "runId" TEXT,
    "styleProfileVersionId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "recipient" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "currentRevision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ReplyDraft_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ReplyDraft_sourceItemId_fkey" FOREIGN KEY ("sourceItemId") REFERENCES "SourceItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ReplyDraft_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ReplyDraft_styleProfileVersionId_fkey" FOREIGN KEY ("styleProfileVersionId") REFERENCES "StyleProfileVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ReplyDraftRevision" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "draftId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "evidenceJson" TEXT NOT NULL DEFAULT '[]',
    "actor" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReplyDraftRevision_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "ReplyDraft" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TaskAssessment" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaskAssessment_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskAssessment_sourceItemId_fkey" FOREIGN KEY ("sourceItemId") REFERENCES "SourceItem" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MemoryVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "memoryId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "emotion" TEXT,
    "confidence" REAL,
    "actor" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "runId" TEXT,
    "supersedesVersionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MemoryVersion_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "MemoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MemoryVersion_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "MemoryVersion_supersedesVersionId_fkey" FOREIGN KEY ("supersedesVersionId") REFERENCES "MemoryVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MemoryEvidence" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "memoryVersionId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "excerpt" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MemoryEvidence_memoryVersionId_fkey" FOREIGN KEY ("memoryVersionId") REFERENCES "MemoryVersion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MemoryEvidence_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MemoryEvidence_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RelationshipSuggestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "context" TEXT NOT NULL,
    "memoryVersionIdsJson" TEXT NOT NULL,
    "optionsJson" TEXT NOT NULL,
    "reasonsJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'shown',
    "chosenOptionIndex" INTEGER,
    "editedText" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "resolvedAt" DATETIME,
    CONSTRAINT "RelationshipSuggestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CareProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "elderUserId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "displayName" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "status" TEXT NOT NULL DEFAULT 'active',
    "policyVersion" INTEGER NOT NULL DEFAULT 1,
    "policyJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CareProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CareProfile_elderUserId_fkey" FOREIGN KEY ("elderUserId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CareMembership" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "careProfileId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" DATETIME,
    CONSTRAINT "CareMembership_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CareMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CareContact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "careProfileId" TEXT NOT NULL,
    "userId" TEXT,
    "consentRecordId" TEXT,
    "name" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "priority" INTEGER NOT NULL,
    "authorizationStatus" TEXT NOT NULL DEFAULT 'pending',
    "channelStatus" TEXT NOT NULL DEFAULT 'unknown',
    "verifiedAt" DATETIME,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CareContact_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CareContact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "CareContact_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AvatarProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "careProfileId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "styleProfileVersionId" TEXT,
    "consentRecordId" TEXT,
    "voiceVersion" TEXT,
    "voiceModel" TEXT,
    "referenceAudioHash" TEXT,
    "disclosureText" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    CONSTRAINT "AvatarProfile_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AvatarProfile_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AvatarProfile_styleProfileVersionId_fkey" FOREIGN KEY ("styleProfileVersionId") REFERENCES "StyleProfileVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AvatarProfile_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SpeechArtifact" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "retentionUntil" DATETIME,
    "deletedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SpeechArtifact_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SpeechArtifact_avatarProfileId_fkey" FOREIGN KEY ("avatarProfileId") REFERENCES "AvatarProfile" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SpeechArtifact_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "SpeechArtifact_consentRecordId_fkey" FOREIGN KEY ("consentRecordId") REFERENCES "ConsentRecord" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Incident" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "nextActionAt" DATETIME,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "contactCursor" INTEGER NOT NULL DEFAULT 0,
    "dedupeKey" TEXT,
    "detectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" DATETIME,
    "resolvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Incident_careProfileId_fkey" FOREIGN KEY ("careProfileId") REFERENCES "CareProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Incident_sourceRunId_fkey" FOREIGN KEY ("sourceRunId") REFERENCES "Run" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Incident_sourceMessageId_fkey" FOREIGN KEY ("sourceMessageId") REFERENCES "Message" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "IncidentTransition" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "incidentId" TEXT NOT NULL,
    "fromState" TEXT,
    "toState" TEXT NOT NULL,
    "stateVersion" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "evidenceJson" TEXT NOT NULL DEFAULT '{}',
    "nextActionAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IncidentTransition_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OutboxMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "notBeforeAt" DATETIME,
    "nextAttemptAt" DATETIME,
    "leaseOwner" TEXT,
    "leaseExpiresAt" DATETIME,
    "policyVersion" TEXT,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "sentAt" DATETIME,
    "cancelledAt" DATETIME,
    CONSTRAINT "OutboxMessage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OutboxMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OutboxMessage_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "ReplyDraftRevision" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "OutboxMessage_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "OutboxMessage_careContactId_fkey" FOREIGN KEY ("careContactId") REFERENCES "CareContact" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "OutboxMessage_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ChannelConnection" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OutboxAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "outboxMessageId" TEXT NOT NULL,
    "attemptNo" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "requestedAt" DATETIME NOT NULL,
    "respondedAt" DATETIME,
    "providerMessageId" TEXT,
    "responseJson" TEXT,
    "errorClass" TEXT,
    "latencyMs" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OutboxAttempt_outboxMessageId_fkey" FOREIGN KEY ("outboxMessageId") REFERENCES "OutboxMessage" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "QualitySignal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "type" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "windowStart" DATETIME NOT NULL,
    "windowEnd" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "payloadJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "QualitySignal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ImprovementCycle" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "completedAt" DATETIME,
    CONSTRAINT "ImprovementCycle_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementCycle_qualitySignalId_fkey" FOREIGN KEY ("qualitySignalId") REFERENCES "QualitySignal" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ImprovementCycle_baselineSkillVersionId_fkey" FOREIGN KEY ("baselineSkillVersionId") REFERENCES "SkillVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "ImprovementCycle_candidateSkillVersionId_fkey" FOREIGN KEY ("candidateSkillVersionId") REFERENCES "SkillVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HumanReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cycleId" TEXT NOT NULL,
    "reviewerId" TEXT,
    "rubricVersion" TEXT NOT NULL,
    "sampleSize" INTEGER NOT NULL,
    "conclusion" TEXT NOT NULL,
    "comments" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HumanReview_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "ImprovementCycle" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HumanReview_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ImprovementEvidence" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ImprovementEvidence_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "ImprovementCycle" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_feedbackId_fkey" FOREIGN KEY ("feedbackId") REFERENCES "Feedback" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "ReplyDraftRevision" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_memoryVersionId_fkey" FOREIGN KEY ("memoryVersionId") REFERENCES "MemoryVersion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_incidentTransitionId_fkey" FOREIGN KEY ("incidentTransitionId") REFERENCES "IncidentTransition" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_outboxAttemptId_fkey" FOREIGN KEY ("outboxAttemptId") REFERENCES "OutboxAttempt" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "SkillEvaluation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvidence_humanReviewId_fkey" FOREIGN KEY ("humanReviewId") REFERENCES "HumanReview" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ImprovementEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cycleId" TEXT NOT NULL,
    "fromPhase" TEXT,
    "toPhase" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "actorUserId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ImprovementEvent_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "ImprovementCycle" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ImprovementEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Agent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "monogram" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "bio" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "greeting" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Agent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Agent" ("bio", "createdAt", "greeting", "id", "monogram", "name", "role", "slug", "status", "workspaceId") SELECT "bio", "createdAt", "greeting", "id", "monogram", "name", "role", "slug", "status", "workspaceId" FROM "Agent";
DROP TABLE "Agent";
ALTER TABLE "new_Agent" RENAME TO "Agent";
CREATE UNIQUE INDEX "Agent_slug_key" ON "Agent"("slug");
CREATE INDEX "Agent_workspaceId_mode_idx" ON "Agent"("workspaceId", "mode");
CREATE TABLE "new_Approval" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "toolCallId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "argumentsJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT NOT NULL,
    "draftRevisionId" TEXT,
    "recipient" TEXT,
    "contentHash" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME,
    CONSTRAINT "Approval_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Approval_toolCallId_fkey" FOREIGN KEY ("toolCallId") REFERENCES "ToolCall" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Approval_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "ReplyDraftRevision" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Approval" ("argumentsJson", "createdAt", "id", "reason", "resolvedAt", "runId", "status", "toolCallId", "toolName") SELECT "argumentsJson", "createdAt", "id", "reason", "resolvedAt", "runId", "status", "toolCallId", "toolName" FROM "Approval";
DROP TABLE "Approval";
ALTER TABLE "new_Approval" RENAME TO "Approval";
CREATE UNIQUE INDEX "Approval_toolCallId_key" ON "Approval"("toolCallId");
CREATE INDEX "Approval_runId_status_idx" ON "Approval"("runId", "status");
CREATE INDEX "Approval_draftRevisionId_idx" ON "Approval"("draftRevisionId");
CREATE TABLE "new_EvaluationCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EvaluationCase_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_EvaluationCase" ("agentId", "category", "createdAt", "enabled", "forbiddenKeywordsJson", "id", "maxChars", "name", "prompt", "requiredKeywordsJson") SELECT "agentId", "category", "createdAt", "enabled", "forbiddenKeywordsJson", "id", "maxChars", "name", "prompt", "requiredKeywordsJson" FROM "EvaluationCase";
DROP TABLE "EvaluationCase";
ALTER TABLE "new_EvaluationCase" RENAME TO "EvaluationCase";
CREATE INDEX "EvaluationCase_agentId_enabled_idx" ON "EvaluationCase"("agentId", "enabled");
CREATE INDEX "EvaluationCase_agentId_mode_enabled_idx" ON "EvaluationCase"("agentId", "mode", "enabled");
CREATE TABLE "new_MemoryItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "agentId" TEXT,
    "sourceMessageId" TEXT,
    "label" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MemoryItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_MemoryItem" ("agentId", "createdAt", "deletedAt", "id", "label", "source", "sourceMessageId", "userId") SELECT "agentId", "createdAt", "deletedAt", "id", "label", "source", "sourceMessageId", "userId" FROM "MemoryItem";
DROP TABLE "MemoryItem";
ALTER TABLE "new_MemoryItem" RENAME TO "MemoryItem";
CREATE INDEX "MemoryItem_userId_deletedAt_createdAt_idx" ON "MemoryItem"("userId", "deletedAt", "createdAt");
CREATE INDEX "MemoryItem_userId_mode_deletedAt_createdAt_idx" ON "MemoryItem"("userId", "mode", "deletedAt", "createdAt");
CREATE TABLE "new_Run" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "completedAt" DATETIME,
    CONSTRAINT "Run_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_agentVersionId_fkey" FOREIGN KEY ("agentVersionId") REFERENCES "AgentVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Run_inputMessageId_fkey" FOREIGN KEY ("inputMessageId") REFERENCES "Message" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Run_outputMessageId_fkey" FOREIGN KEY ("outputMessageId") REFERENCES "Message" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Run_styleProfileVersionId_fkey" FOREIGN KEY ("styleProfileVersionId") REFERENCES "StyleProfileVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Run" ("agentVersionId", "completedAt", "createdAt", "effectiveProfileJson", "error", "executionSnapshotJson", "id", "inputMessageId", "outputMessageId", "routeSnapshotJson", "sessionId", "status", "updatedAt", "userId") SELECT "agentVersionId", "completedAt", "createdAt", "effectiveProfileJson", "error", "executionSnapshotJson", "id", "inputMessageId", "outputMessageId", "routeSnapshotJson", "sessionId", "status", "updatedAt", "userId" FROM "Run";
DROP TABLE "Run";
ALTER TABLE "new_Run" RENAME TO "Run";
CREATE UNIQUE INDEX "Run_inputMessageId_key" ON "Run"("inputMessageId");
CREATE UNIQUE INDEX "Run_outputMessageId_key" ON "Run"("outputMessageId");
CREATE INDEX "Run_sessionId_createdAt_idx" ON "Run"("sessionId", "createdAt");
CREATE INDEX "Run_userId_createdAt_idx" ON "Run"("userId", "createdAt");
CREATE INDEX "Run_userId_mode_createdAt_idx" ON "Run"("userId", "mode", "createdAt");
CREATE INDEX "Run_styleProfileVersionId_idx" ON "Run"("styleProfileVersionId");
CREATE TABLE "new_ScheduleItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "agentId" TEXT,
    "sourceRunId" TEXT,
    "sourceMessageId" TEXT,
    "title" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "startsAt" DATETIME NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ScheduleItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ScheduleItem" ("agentId", "createdAt", "id", "note", "sourceMessageId", "sourceRunId", "startsAt", "timezone", "title", "updatedAt", "userId") SELECT "agentId", "createdAt", "id", "note", "sourceMessageId", "sourceRunId", "startsAt", "timezone", "title", "updatedAt", "userId" FROM "ScheduleItem";
DROP TABLE "ScheduleItem";
ALTER TABLE "new_ScheduleItem" RENAME TO "ScheduleItem";
CREATE INDEX "ScheduleItem_userId_startsAt_idx" ON "ScheduleItem"("userId", "startsAt");
CREATE INDEX "ScheduleItem_userId_mode_startsAt_idx" ON "ScheduleItem"("userId", "mode", "startsAt");
CREATE TABLE "new_Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "agentVersionId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Session_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Session_agentVersionId_fkey" FOREIGN KEY ("agentVersionId") REFERENCES "AgentVersion" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Session" ("agentId", "agentVersionId", "createdAt", "id", "title", "updatedAt", "userId") SELECT "agentId", "agentVersionId", "createdAt", "id", "title", "updatedAt", "userId" FROM "Session";
DROP TABLE "Session";
ALTER TABLE "new_Session" RENAME TO "Session";
CREATE INDEX "Session_userId_updatedAt_idx" ON "Session"("userId", "updatedAt");
CREATE INDEX "Session_userId_mode_updatedAt_idx" ON "Session"("userId", "mode", "updatedAt");
CREATE TABLE "new_Task" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "agentId" TEXT,
    "sourceRunId" TEXT,
    "sourceMessageId" TEXT,
    "sourceItemId" TEXT,
    "dedupeKey" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'general',
    "title" TEXT NOT NULL,
    "timeLabel" TEXT NOT NULL,
    "dueAt" DATETIME,
    "timezone" TEXT,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Task_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Task_sourceItemId_fkey" FOREIGN KEY ("sourceItemId") REFERENCES "SourceItem" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Task" ("agentId", "createdAt", "done", "dueAt", "id", "sourceMessageId", "sourceRunId", "timeLabel", "timezone", "title", "updatedAt", "userId") SELECT "agentId", "createdAt", "done", "dueAt", "id", "sourceMessageId", "sourceRunId", "timeLabel", "timezone", "title", "updatedAt", "userId" FROM "Task";
DROP TABLE "Task";
ALTER TABLE "new_Task" RENAME TO "Task";
CREATE INDEX "Task_userId_createdAt_idx" ON "Task"("userId", "createdAt");
CREATE INDEX "Task_userId_mode_createdAt_idx" ON "Task"("userId", "mode", "createdAt");
CREATE INDEX "Task_sourceItemId_idx" ON "Task"("sourceItemId");
CREATE UNIQUE INDEX "Task_userId_mode_dedupeKey_key" ON "Task"("userId", "mode", "dedupeKey");
CREATE TABLE "new_User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "email" TEXT,
    "passwordHash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "emailVerifiedAt" DATETIME,
    "lastLoginAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "User_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_User" ("createdAt", "displayName", "id", "workspaceId") SELECT "createdAt", "displayName", "id", "workspaceId" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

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

-- Backfill legacy memories as immutable first versions
INSERT INTO "MemoryVersion" (
    "id", "memoryId", "version", "kind", "content", "emotion",
    "confidence", "actor", "status", "runId", "supersedesVersionId", "createdAt"
)
SELECT
    'legacy-' || "id", "id", 1, 'preference',
    CASE WHEN "deletedAt" IS NULL THEN "label" ELSE '' END,
    NULL, NULL, 'legacy_migration',
    CASE WHEN "deletedAt" IS NULL THEN 'accepted' ELSE 'deleted' END,
    NULL, NULL, "createdAt"
FROM "MemoryItem";

-- Backfill evidence only when the source is a real message owned by the same user
INSERT INTO "MemoryEvidence" (
    "id", "memoryVersionId", "messageId", "userId", "mode", "excerpt", "createdAt"
)
SELECT
    'legacy-evidence-' || memory."id",
    'legacy-' || memory."id",
    message."id",
    memory."userId",
    memory."mode",
    CASE WHEN memory."deletedAt" IS NULL THEN message."content" ELSE NULL END,
    memory."createdAt"
FROM "MemoryItem" AS memory
INNER JOIN "Message" AS message
    ON message."id" = memory."sourceMessageId"
    AND message."userId" = memory."userId";
