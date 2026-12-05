-- Freeze bounded Supervisor handoffs and attribute assistant replies to the executing Agent.
ALTER TABLE "Run" ADD COLUMN "routeSnapshotJson" TEXT;
ALTER TABLE "Message" ADD COLUMN "agentId" TEXT REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Message_agentId_idx" ON "Message"("agentId");
