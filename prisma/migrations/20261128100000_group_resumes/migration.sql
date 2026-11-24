-- CreateTable
CREATE TABLE "GroupResume" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "profileId" TEXT,
    "units" JSONB NOT NULL,
    "themeId" TEXT,
    "writtenWith" TEXT,
    "trimmed" JSONB,
    "language" TEXT NOT NULL DEFAULT '',
    "followThemeLayout" BOOLEAN NOT NULL DEFAULT false,
    "showPhoto" BOOLEAN,
    "fitToPage" BOOLEAN NOT NULL DEFAULT false,
    "sections" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GroupResume_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupResumeVersion" (
    "id" TEXT NOT NULL,
    "groupResumeId" TEXT NOT NULL,
    "units" JSONB NOT NULL,
    "cause" "VersionCause" NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupResumeVersion_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "groupResumeId" TEXT,
ADD COLUMN     "frozenGroupResume" JSONB;

-- CreateIndex
CREATE INDEX "GroupResume_profileId_idx" ON "GroupResume"("profileId");

-- CreateIndex
CREATE INDEX "GroupResume_updatedAt_idx" ON "GroupResume"("updatedAt");

-- CreateIndex
CREATE INDEX "GroupResumeVersion_groupResumeId_createdAt_idx" ON "GroupResumeVersion"("groupResumeId", "createdAt");

-- CreateIndex
CREATE INDEX "Application_groupResumeId_idx" ON "Application"("groupResumeId");

-- AddForeignKey
ALTER TABLE "GroupResume" ADD CONSTRAINT "GroupResume_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupResume" ADD CONSTRAINT "GroupResume_themeId_fkey" FOREIGN KEY ("themeId") REFERENCES "Theme"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupResumeVersion" ADD CONSTRAINT "GroupResumeVersion_groupResumeId_fkey" FOREIGN KEY ("groupResumeId") REFERENCES "GroupResume"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_groupResumeId_fkey" FOREIGN KEY ("groupResumeId") REFERENCES "GroupResume"("id") ON DELETE SET NULL ON UPDATE CASCADE;
