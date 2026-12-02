-- CreateTable
CREATE TABLE "ConnectorRefreshToken" (
    "jti" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "resource" TEXT NOT NULL DEFAULT '',
    "scope" TEXT NOT NULL DEFAULT 'dossier',
    "rotatedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectorRefreshToken_pkey" PRIMARY KEY ("jti")
);

-- CreateIndex
CREATE INDEX "ConnectorRefreshToken_familyId_idx" ON "ConnectorRefreshToken"("familyId");

-- CreateIndex
CREATE INDEX "ConnectorRefreshToken_expiresAt_idx" ON "ConnectorRefreshToken"("expiresAt");
