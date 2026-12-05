-- CreateTable
CREATE TABLE "ModelConnection" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'ollama',
  "baseUrl" TEXT NOT NULL,
  "defaultModel" TEXT NOT NULL,
  "temperature" REAL NOT NULL DEFAULT 0.7,
  "topP" REAL NOT NULL DEFAULT 0.9,
  "numCtx" INTEGER NOT NULL DEFAULT 4096,
  "timeoutMs" INTEGER NOT NULL DEFAULT 120000,
  "keepAlive" TEXT NOT NULL DEFAULT '10m',
  "status" TEXT NOT NULL DEFAULT 'unknown',
  "latencyMs" INTEGER,
  "lastError" TEXT,
  "lastCheckedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);

-- AlterTable
ALTER TABLE "AgentVersion" ADD COLUMN "modelConnectionId" TEXT
  REFERENCES "ModelConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "AgentVersion_modelConnectionId_idx" ON "AgentVersion"("modelConnectionId");
