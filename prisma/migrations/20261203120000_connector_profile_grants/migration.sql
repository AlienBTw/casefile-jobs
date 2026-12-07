-- Profiles an MCP app may use. SQL NULL means every profile, including ones
-- created later (legacy tokens and the explicit all-profiles choice). A JSON
-- array is a fixed list. No default, so rows that already exist stay NULL.
-- Not part of the data export. Take a backup before applying this (Settings
-- → Data and backups, or the copy desktop/server-tools/migrate.mjs keeps).
-- Roll back with down.sql. The desktop migrator does not run down.sql; restore
-- the file copy it wrote before this migration.

-- AlterTable
ALTER TABLE "ConnectorRefreshToken" ADD COLUMN "profileIds" JSONB;
