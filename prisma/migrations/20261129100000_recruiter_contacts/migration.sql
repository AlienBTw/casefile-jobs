-- CreateTable
CREATE TABLE "RecruiterContact" (
    "id" TEXT NOT NULL,
    "company" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL DEFAULT '',
    "role" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT '',
    "confidence" TEXT NOT NULL DEFAULT 'found',
    "domain" TEXT NOT NULL DEFAULT '',
    "foundAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecruiterContact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RecruiterContact_company_email_key" ON "RecruiterContact"("company", "email");

-- CreateIndex
CREATE INDEX "RecruiterContact_company_foundAt_idx" ON "RecruiterContact"("company", "foundAt");
