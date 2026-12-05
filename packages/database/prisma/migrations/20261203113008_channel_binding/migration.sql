-- CreateTable
CREATE TABLE "ChannelBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "channelConnectionId" TEXT NOT NULL,
    "externalOpenId" TEXT NOT NULL,
    "externalUnionId" TEXT,
    "userId" TEXT NOT NULL,
    "activeSessionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "ChannelBinding_channelConnectionId_fkey" FOREIGN KEY ("channelConnectionId") REFERENCES "ChannelConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ChannelBinding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "ChannelBinding_userId_idx" ON "ChannelBinding"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelBinding_channelConnectionId_externalOpenId_key" ON "ChannelBinding"("channelConnectionId", "externalOpenId");
