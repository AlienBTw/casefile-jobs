-- CreateEnum
CREATE TYPE "LinkStyle" AS ENUM ('LABEL', 'ADDRESS');

-- CreateTable
CREATE TABLE "ProfileLink" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL DEFAULT '',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfileLink_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Theme" ADD COLUMN     "linkStyle" "LinkStyle" NOT NULL DEFAULT 'LABEL';

-- Migrate existing website, linkedin and github ProfileField rows into ProfileLink without data loss (#87, #140)
INSERT INTO "ProfileLink" ("id", "label", "url", "sort", "createdAt", "updatedAt")
SELECT
    'migrated-' || "key",
    CASE "key"
        WHEN 'website' THEN 'Website'
        WHEN 'linkedin' THEN 'LinkedIn'
        WHEN 'github' THEN 'GitHub'
    END,
    TRIM("value"),
    ROW_NUMBER() OVER (ORDER BY CASE "key" WHEN 'website' THEN 0 WHEN 'linkedin' THEN 1 ELSE 2 END) - 1,
    CURRENT_TIMESTAMP,
    "updatedAt"
FROM "ProfileField"
WHERE "key" IN ('website', 'linkedin', 'github') AND TRIM("value") <> '';

DELETE FROM "ProfileField" WHERE "key" IN ('website', 'linkedin', 'github');
