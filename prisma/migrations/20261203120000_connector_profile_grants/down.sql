-- Undo 20261203120000_connector_profile_grants. Drops the grant column.
-- Existing tokens go back to having no profile list. Apply only when no
-- narrowed grant needs to be kept. The desktop migrator does not run this
-- file; restore the pre-migration database copy instead.

ALTER TABLE "ConnectorRefreshToken" DROP COLUMN "profileIds";
