-- CreateTable
CREATE TABLE "TrainingDataset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TrainingDataset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TrainingDatasetVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrainingDatasetVersion_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "TrainingDataset" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TrainingJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    CONSTRAINT "TrainingJob_datasetVersionId_fkey" FOREIGN KEY ("datasetVersionId") REFERENCES "TrainingDatasetVersion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TrainingJob_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ModelCandidate" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "evaluationStatus" TEXT NOT NULL DEFAULT 'pending',
    "evaluationKey" TEXT,
    "evaluationJson" TEXT,
    "metricsJson" TEXT NOT NULL DEFAULT '{}',
    "publishedVersionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "evaluatedAt" DATETIME,
    CONSTRAINT "ModelCandidate_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "TrainingJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ModelCandidate_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ModelCandidate_publishedVersionId_fkey" FOREIGN KEY ("publishedVersionId") REFERENCES "AgentVersion" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "TrainingDataset_ownerId_name_key" ON "TrainingDataset"("ownerId", "name");
CREATE INDEX "TrainingDataset_ownerId_updatedAt_idx" ON "TrainingDataset"("ownerId", "updatedAt");
CREATE UNIQUE INDEX "TrainingDatasetVersion_datasetId_version_key" ON "TrainingDatasetVersion"("datasetId", "version");
CREATE UNIQUE INDEX "TrainingDatasetVersion_datasetId_contentHash_key" ON "TrainingDatasetVersion"("datasetId", "contentHash");
CREATE INDEX "TrainingDatasetVersion_datasetId_createdAt_idx" ON "TrainingDatasetVersion"("datasetId", "createdAt");
CREATE UNIQUE INDEX "TrainingJob_candidateTag_key" ON "TrainingJob"("candidateTag");
CREATE INDEX "TrainingJob_datasetVersionId_createdAt_idx" ON "TrainingJob"("datasetVersionId", "createdAt");
CREATE INDEX "TrainingJob_agentId_status_idx" ON "TrainingJob"("agentId", "status");
CREATE INDEX "TrainingJob_status_updatedAt_idx" ON "TrainingJob"("status", "updatedAt");
CREATE UNIQUE INDEX "ModelCandidate_jobId_key" ON "ModelCandidate"("jobId");
CREATE UNIQUE INDEX "ModelCandidate_candidateTag_key" ON "ModelCandidate"("candidateTag");
CREATE UNIQUE INDEX "ModelCandidate_publishedVersionId_key" ON "ModelCandidate"("publishedVersionId");
CREATE INDEX "ModelCandidate_agentId_createdAt_idx" ON "ModelCandidate"("agentId", "createdAt");
CREATE INDEX "ModelCandidate_status_evaluationStatus_idx" ON "ModelCandidate"("status", "evaluationStatus");
