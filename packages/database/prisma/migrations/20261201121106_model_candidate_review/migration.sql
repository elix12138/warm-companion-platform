-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_ModelCandidate" (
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
    "reviewStatus" TEXT NOT NULL DEFAULT 'pending',
    "reviewReason" TEXT,
    "reviewAt" DATETIME,
    "reviewByUserId" TEXT,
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
INSERT INTO "new_ModelCandidate" ("agentId", "artifactPath", "artifactSha256", "baseModel", "baseModelDigest", "candidateTag", "createdAt", "evaluatedAt", "evaluationJson", "evaluationKey", "evaluationStatus", "id", "jobId", "metricsJson", "modelfilePath", "modelfileSha256", "publishedVersionId", "status", "updatedAt") SELECT "agentId", "artifactPath", "artifactSha256", "baseModel", "baseModelDigest", "candidateTag", "createdAt", "evaluatedAt", "evaluationJson", "evaluationKey", "evaluationStatus", "id", "jobId", "metricsJson", "modelfilePath", "modelfileSha256", "publishedVersionId", "status", "updatedAt" FROM "ModelCandidate";
DROP TABLE "ModelCandidate";
ALTER TABLE "new_ModelCandidate" RENAME TO "ModelCandidate";
CREATE UNIQUE INDEX "ModelCandidate_jobId_key" ON "ModelCandidate"("jobId");
CREATE UNIQUE INDEX "ModelCandidate_candidateTag_key" ON "ModelCandidate"("candidateTag");
CREATE UNIQUE INDEX "ModelCandidate_publishedVersionId_key" ON "ModelCandidate"("publishedVersionId");
CREATE INDEX "ModelCandidate_agentId_createdAt_idx" ON "ModelCandidate"("agentId", "createdAt");
CREATE INDEX "ModelCandidate_status_evaluationStatus_idx" ON "ModelCandidate"("status", "evaluationStatus");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
