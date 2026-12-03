-- CreateTable
CREATE TABLE "AgentSearchWatermark" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "searchId" TEXT NOT NULL,
    "portal" TEXT NOT NULL,
    "lastSuccessAt" DATETIME NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentSearchWatermark_searchId_fkey" FOREIGN KEY ("searchId") REFERENCES "AgentSearch" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AgentSearchWatermark_searchId_idx" ON "AgentSearchWatermark"("searchId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentSearchWatermark_searchId_portal_key" ON "AgentSearchWatermark"("searchId", "portal");
