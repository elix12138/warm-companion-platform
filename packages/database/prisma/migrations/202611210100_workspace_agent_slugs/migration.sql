-- Agent slug 只需在工作空间内唯一，允许每个租户拥有自己的标准陪伴角色。
DROP INDEX "Agent_slug_key";
CREATE UNIQUE INDEX "Agent_workspaceId_slug_key" ON "Agent"("workspaceId", "slug");
