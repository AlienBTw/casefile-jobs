-- Undo 20261203120000_connector_profile_grants on SQLite. DROP COLUMN needs
-- SQLite 3.35 or newer. The desktop migrator does not run this file; restore
-- the pre-migration copy migrate.mjs wrote.

ALTER TABLE "ConnectorRefreshToken" DROP COLUMN "profileIds";
