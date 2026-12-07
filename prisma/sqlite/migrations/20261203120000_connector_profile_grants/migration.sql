-- Profiles an MCP app may use. SQL NULL means every profile, including ones
-- created later (legacy tokens and the explicit all-profiles choice). A JSON
-- array is a fixed list. No default, so rows that already exist stay NULL.
-- ADD COLUMN of nullable JSON does not rebuild the table, so the Theme
-- trigger and COLLATE NOCASE stay. Not part of the data export.
-- Take a backup first. On the desktop, migrate.mjs copies the database
-- before it applies this file (the last three copies). It does not run
-- down.sql and it does not wrap the batch in a transaction. Roll back by
-- restoring that copy, or run down.sql yourself on a server SQLite file.

-- AlterTable
ALTER TABLE "ConnectorRefreshToken" ADD COLUMN "profileIds" JSONB;
