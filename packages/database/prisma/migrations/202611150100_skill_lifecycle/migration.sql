-- CreateTable
CREATE TABLE "Skill" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Skill_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SkillVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "skillId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "instructions" TEXT NOT NULL,
    "rolloutPercent" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "sourceFeedbackId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SkillVersion_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EvaluationCase" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "requiredKeywordsJson" TEXT NOT NULL DEFAULT '[]',
    "forbiddenKeywordsJson" TEXT NOT NULL DEFAULT '[]',
    "maxChars" INTEGER NOT NULL DEFAULT 1200,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EvaluationCase_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SkillEvaluation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "skillVersionId" TEXT NOT NULL,
    "agentVersionId" TEXT NOT NULL,
    "instructionsHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "score" REAL NOT NULL,
    "totalCases" INTEGER NOT NULL,
    "passedCases" INTEGER NOT NULL,
    "modelProvider" TEXT NOT NULL,
    "modelName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SkillEvaluation_skillVersionId_fkey" FOREIGN KEY ("skillVersionId") REFERENCES "SkillVersion" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SkillEvaluation_agentVersionId_fkey" FOREIGN KEY ("agentVersionId") REFERENCES "AgentVersion" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SkillEvaluationResult" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "evaluationId" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "output" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "failuresJson" TEXT NOT NULL DEFAULT '[]',
    "latencyMs" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SkillEvaluationResult_evaluationId_fkey" FOREIGN KEY ("evaluationId") REFERENCES "SkillEvaluation" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SkillEvaluationResult_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "EvaluationCase" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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
CREATE INDEX "SkillEvaluation_skillVersionId_createdAt_idx" ON "SkillEvaluation"("skillVersionId", "createdAt");

-- CreateIndex
CREATE INDEX "SkillEvaluation_agentVersionId_idx" ON "SkillEvaluation"("agentVersionId");

-- CreateIndex
CREATE INDEX "SkillEvaluationResult_caseId_idx" ON "SkillEvaluationResult"("caseId");

-- CreateIndex
CREATE UNIQUE INDEX "SkillEvaluationResult_evaluationId_caseId_key" ON "SkillEvaluationResult"("evaluationId", "caseId");
