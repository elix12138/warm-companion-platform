-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_SkillEvaluation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "skillVersionId" TEXT NOT NULL,
    "agentVersionId" TEXT NOT NULL,
    "instructionsHash" TEXT NOT NULL,
    "contextHash" TEXT NOT NULL DEFAULT '',
    "evaluationSetHash" TEXT NOT NULL DEFAULT '',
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
INSERT INTO "new_SkillEvaluation" ("agentVersionId", "contextHash", "createdAt", "id", "instructionsHash", "modelName", "modelProvider", "passedCases", "score", "skillVersionId", "status", "totalCases") SELECT "agentVersionId", "contextHash", "createdAt", "id", "instructionsHash", "modelName", "modelProvider", "passedCases", "score", "skillVersionId", "status", "totalCases" FROM "SkillEvaluation";
DROP TABLE "SkillEvaluation";
ALTER TABLE "new_SkillEvaluation" RENAME TO "SkillEvaluation";
CREATE INDEX "SkillEvaluation_skillVersionId_createdAt_idx" ON "SkillEvaluation"("skillVersionId", "createdAt");
CREATE INDEX "SkillEvaluation_agentVersionId_idx" ON "SkillEvaluation"("agentVersionId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
