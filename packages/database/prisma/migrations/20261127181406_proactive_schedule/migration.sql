-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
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
    "purpose" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "recurrenceRule" TEXT,
    "nextRunAt" DATETIME,
    "lastRunAt" DATETIME,
    "lastRunId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ScheduleItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_ScheduleItem" ("agentId", "createdAt", "id", "mode", "note", "sourceMessageId", "sourceRunId", "startsAt", "timezone", "title", "updatedAt", "userId") SELECT "agentId", "createdAt", "id", "mode", "note", "sourceMessageId", "sourceRunId", "startsAt", "timezone", "title", "updatedAt", "userId" FROM "ScheduleItem";
DROP TABLE "ScheduleItem";
ALTER TABLE "new_ScheduleItem" RENAME TO "ScheduleItem";
CREATE INDEX "ScheduleItem_userId_startsAt_idx" ON "ScheduleItem"("userId", "startsAt");
CREATE INDEX "ScheduleItem_userId_mode_startsAt_idx" ON "ScheduleItem"("userId", "mode", "startsAt");
CREATE INDEX "ScheduleItem_enabled_nextRunAt_idx" ON "ScheduleItem"("enabled", "nextRunAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
