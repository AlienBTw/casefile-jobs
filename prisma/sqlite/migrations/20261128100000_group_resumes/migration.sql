-- CreateTable
CREATE TABLE "GroupResume" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "GroupResume_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "GroupResume_themeId_fkey" FOREIGN KEY ("themeId") REFERENCES "Theme" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GroupResumeVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "groupResumeId" TEXT NOT NULL,
    "units" JSONB NOT NULL,
    "cause" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GroupResumeVersion_groupResumeId_fkey" FOREIGN KEY ("groupResumeId") REFERENCES "GroupResume" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable
ALTER TABLE "Application" ADD COLUMN "groupResumeId" TEXT REFERENCES "GroupResume" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Application" ADD COLUMN "frozenGroupResume" JSONB;

-- CreateIndex
CREATE INDEX "GroupResume_profileId_idx" ON "GroupResume"("profileId");

-- CreateIndex
CREATE INDEX "GroupResume_updatedAt_idx" ON "GroupResume"("updatedAt");

-- CreateIndex
CREATE INDEX "GroupResumeVersion_groupResumeId_createdAt_idx" ON "GroupResumeVersion"("groupResumeId", "createdAt");

-- CreateIndex
CREATE INDEX "Application_groupResumeId_idx" ON "Application"("groupResumeId");
