-- CreateTable
CREATE TABLE "AiBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "concurrency" INTEGER NOT NULL DEFAULT 1,
    "externalBatchId" TEXT,
    "inputFileId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "total" INTEGER NOT NULL DEFAULT 0,
    "succeeded" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "jobId" TEXT,
    "profileId" TEXT,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AiBatchItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "customId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "input" JSONB NOT NULL,
    "result" JSONB,
    "error" TEXT,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AiBatchItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "AiBatch" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AiBatch_status_createdAt_idx" ON "AiBatch"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AiBatch_kind_createdAt_idx" ON "AiBatch"("kind", "createdAt");

-- CreateIndex
CREATE INDEX "AiBatchItem_batchId_status_idx" ON "AiBatchItem"("batchId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AiBatchItem_batchId_itemKey_key" ON "AiBatchItem"("batchId", "itemKey");

-- CreateIndex
CREATE UNIQUE INDEX "AiBatchItem_batchId_customId_key" ON "AiBatchItem"("batchId", "customId");
