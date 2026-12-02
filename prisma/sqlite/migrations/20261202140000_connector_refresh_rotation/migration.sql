-- CreateTable
CREATE TABLE "ConnectorRefreshToken" (
    "jti" TEXT NOT NULL PRIMARY KEY,
    "familyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "resource" TEXT NOT NULL DEFAULT '',
    "scope" TEXT NOT NULL DEFAULT 'dossier',
    "rotatedAt" DATETIME,
    "revokedAt" DATETIME,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "ConnectorRefreshToken_familyId_idx" ON "ConnectorRefreshToken"("familyId");

-- CreateIndex
CREATE INDEX "ConnectorRefreshToken_expiresAt_idx" ON "ConnectorRefreshToken"("expiresAt");
