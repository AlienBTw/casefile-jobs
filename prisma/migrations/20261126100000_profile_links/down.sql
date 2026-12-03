-- Restore Website, LinkedIn and GitHub back to ProfileField (first matching link per label, ignoring case)
INSERT INTO "ProfileField" ("key", "value", "updatedAt")
SELECT
    mapped."key",
    mapped."url",
    mapped."updatedAt"
FROM (
    SELECT
        CASE LOWER(TRIM("label"))
            WHEN 'website' THEN 'website'
            WHEN 'linkedin' THEN 'linkedin'
            WHEN 'github' THEN 'github'
        END AS "key",
        TRIM("url") AS "url",
        "updatedAt",
        ROW_NUMBER() OVER (
            PARTITION BY CASE LOWER(TRIM("label"))
                WHEN 'website' THEN 'website'
                WHEN 'linkedin' THEN 'linkedin'
                WHEN 'github' THEN 'github'
            END
            ORDER BY "sort" ASC, "createdAt" ASC
        ) AS rn
    FROM "ProfileLink"
    WHERE LOWER(TRIM("label")) IN ('website', 'linkedin', 'github')
      AND TRIM("url") <> ''
) AS mapped
WHERE mapped.rn = 1
ON CONFLICT ("key") DO UPDATE SET
    "value" = EXCLUDED."value",
    "updatedAt" = EXCLUDED."updatedAt";

-- AlterTable
ALTER TABLE "Theme" DROP COLUMN "linkStyle";

-- DropEnum
DROP TYPE "LinkStyle";

-- DropTable
DROP TABLE "ProfileLink";
