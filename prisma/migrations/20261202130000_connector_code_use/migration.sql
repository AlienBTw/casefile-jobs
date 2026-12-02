-- CreateTable
CREATE TABLE "ConnectorAuthCode" (
    "jti" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectorAuthCode_pkey" PRIMARY KEY ("jti")
);

-- CreateIndex
CREATE INDEX "ConnectorAuthCode_expiresAt_idx" ON "ConnectorAuthCode"("expiresAt");
