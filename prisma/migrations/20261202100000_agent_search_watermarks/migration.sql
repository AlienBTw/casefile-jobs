-- CreateTable
CREATE TABLE "AgentSearchWatermark" (
    "id" TEXT NOT NULL,
    "searchId" TEXT NOT NULL,
    "portal" TEXT NOT NULL,
    "lastSuccessAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentSearchWatermark_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentSearchWatermark_searchId_idx" ON "AgentSearchWatermark"("searchId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentSearchWatermark_searchId_portal_key" ON "AgentSearchWatermark"("searchId", "portal");

-- AddForeignKey
ALTER TABLE "AgentSearchWatermark" ADD CONSTRAINT "AgentSearchWatermark_searchId_fkey" FOREIGN KEY ("searchId") REFERENCES "AgentSearch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
