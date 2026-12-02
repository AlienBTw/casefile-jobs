-- CreateTable
CREATE TABLE "ConnectorAuthCode" (
    "jti" TEXT NOT NULL PRIMARY KEY,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "ConnectorAuthCode_expiresAt_idx" ON "ConnectorAuthCode"("expiresAt");
