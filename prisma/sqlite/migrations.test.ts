import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

const FOLDER = "prisma/sqlite/migrations";
const MIGRATIONS = readdirSync(FOLDER, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

/** Runs the migrations from `from` up to, not including, `until`, one file at a time and outside a transaction, as the desktop app does. */
function migrate(db: DatabaseSync, from: string, until = "~") {
  for (const name of MIGRATIONS.filter((name) => name >= from && name < until)) {
    db.exec(readFileSync(path.join(FOLDER, name, "migration.sql"), "utf8"));
  }
}

const one = (db: DatabaseSync, sql: string) => db.prepare(sql).get() as Record<string, unknown> | undefined;

describe("the SQLite migrations", () => {
  // Public issue 167: a bare `DEFAULT []` is stored as '', which isn't JSON, and every search from before 1.15 got it.
  it("leave valid JSON in a search from before 1.15, and keep what it found", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "", "20261115100000_positions_library");
      db.exec(`INSERT INTO "PostingSearch" ("id", "source", "query", "postings", "updatedAt") VALUES ('old', 'ADZUNA', '{"keywords":"Designer"}', '[]', CURRENT_TIMESTAMP)`);

      migrate(db, "20261115100000_positions_library", "20261127100000_json_array_defaults");
      expect(one(db, `SELECT "portals" FROM "PostingSearch" WHERE "id" = 'old'`)).toEqual({ portals: "" });
      db.exec(`INSERT INTO "Posting" ("id", "source", "externalId", "updatedAt") VALUES ('p', 'ADZUNA', '1', CURRENT_TIMESTAMP)`);
      db.exec(`INSERT INTO "PostingFind" ("id", "postingId", "searchId", "portal") VALUES ('f', 'p', 'old', 'ADZUNA')`);
      db.exec(`INSERT INTO "PortalCatalog" ("id") VALUES (1)`);

      migrate(db, "20261127100000_json_array_defaults");
      expect(one(db, `SELECT "portals", "postings" FROM "PostingSearch" WHERE "id" = 'old'`)).toEqual({ portals: "[]", postings: "[]" });
      expect(one(db, `SELECT "portals", "withdrawn" FROM "PortalCatalog"`)).toEqual({ portals: "[]", withdrawn: "[]" });
      expect(one(db, `SELECT "searchId" FROM "PostingFind" WHERE "id" = 'f'`)).toEqual({ searchId: "old" });
    } finally {
      db.close();
    }
  });

  it("give every JSON column a default that is JSON", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "");
      const tables = db.prepare(`SELECT "name" FROM sqlite_master WHERE "type" = 'table' AND "name" NOT LIKE 'sqlite_%'`).all() as { name: string }[];
      const defaults = tables.flatMap(({ name }) =>
        (db.prepare(`SELECT "name", "type", "dflt_value" FROM pragma_table_info(?)`).all(name) as { name: string; type: string; dflt_value: string | null }[])
          .filter((column) => column.type === "JSONB" && column.dflt_value !== null)
          .map((column) => ({ column: `${name}.${column.name}`, sql: column.dflt_value! })),
      );
      expect(defaults.length).toBeGreaterThan(0);
      for (const { column, sql } of defaults) {
        // A quoted string literal whose text is JSON: `DEFAULT []` without quotes would be stored as ''.
        expect(sql, column).toMatch(/^'[\s\S]*'$/);
        expect(() => JSON.parse(sql.slice(1, -1).replaceAll("''", "'")), column).not.toThrow();
      }
    } finally {
      db.close();
    }
  });

  it("keeps existing applications unaffected when applying group_resumes migration and supports GroupResume links", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "", "20261128100000_group_resumes");
      db.exec(`INSERT INTO "Application" ("id", "company", "role", "updatedAt") VALUES ('legacy-app', 'Acme', 'Engineer', CURRENT_TIMESTAMP)`);

      migrate(db, "20261128100000_group_resumes");
      expect(one(db, `SELECT "groupResumeId", "frozenGroupResume" FROM "Application" WHERE "id" = 'legacy-app'`)).toEqual({
        groupResumeId: null,
        frozenGroupResume: null,
      });

      db.exec(`INSERT INTO "GroupResume" ("id", "name", "units", "updatedAt") VALUES ('grp-1', 'Junior AI Engineer', '[]', CURRENT_TIMESTAMP)`);
      db.exec(`INSERT INTO "GroupResumeVersion" ("id", "groupResumeId", "units", "cause") VALUES ('ver-1', 'grp-1', '[]', 'WRITTEN')`);
      db.exec(`UPDATE "Application" SET "groupResumeId" = 'grp-1' WHERE "id" = 'legacy-app'`);
      expect(one(db, `SELECT "groupResumeId" FROM "Application" WHERE "id" = 'legacy-app'`)).toEqual({ groupResumeId: "grp-1" });
    } finally {
      db.close();
    }
  });

  it("adds sourceUrl and mxStatus to existing RecruiterContact rows cleanly", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "", "20261201100000_recruiter_provenance");
      db.exec(`INSERT INTO "RecruiterContact" ("id", "company", "email", "source", "confidence", "updatedAt") VALUES ('rc-1', 'Acme', 'jobs@acme.de', 'pattern', 'guess', CURRENT_TIMESTAMP)`);

      migrate(db, "20261201100000_recruiter_provenance");
      expect(one(db, `SELECT "sourceUrl", "mxStatus" FROM "RecruiterContact" WHERE "id" = 'rc-1'`)).toEqual({
        sourceUrl: "",
        mxStatus: "",
      });
    } finally {
      db.close();
    }
  });

  it("enforces AgentSearchWatermark uniqueness and ON DELETE CASCADE", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "");
      db.exec(`PRAGMA foreign_keys = ON`);
      db.exec(`INSERT INTO "AgentSearch" ("id", "name", "query", "updatedAt") VALUES ('s1', 'Design', '{}', CURRENT_TIMESTAMP)`);
      db.exec(`INSERT INTO "AgentSearchWatermark" ("id", "searchId", "portal", "lastSuccessAt", "updatedAt") VALUES ('w1', 's1', 'JSEARCH', '2026-10-20T05:00:00Z', CURRENT_TIMESTAMP)`);

      expect(() =>
        db.exec(`INSERT INTO "AgentSearchWatermark" ("id", "searchId", "portal", "lastSuccessAt", "updatedAt") VALUES ('w2', 's1', 'JSEARCH', '2026-10-20T06:00:00Z', CURRENT_TIMESTAMP)`),
      ).toThrow();

      db.exec(`DELETE FROM "AgentSearch" WHERE "id" = 's1'`);
      expect(one(db, `SELECT COUNT(*) AS count FROM "AgentSearchWatermark" WHERE "searchId" = 's1'`)).toEqual({ count: 0 });
    } finally {
      db.close();
    }
  });

  it("creates ProfileDocument and ApplicationAttachment tables cleanly with cascade delete", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`PRAGMA foreign_keys = ON`);
      migrate(db, "", "20261202110000_profile_documents");
      db.exec(`INSERT INTO "Application" ("id", "company", "role", "updatedAt") VALUES ('app-1', 'Acme', 'Engineer', CURRENT_TIMESTAMP)`);

      migrate(db, "20261202110000_profile_documents");
      db.exec(`INSERT INTO "ProfileDocument" ("id", "title", "category", "originalName", "mimeType", "sizeBytes", "sha256", "storageKey", "updatedAt") VALUES ('doc-1', 'Diploma', 'diploma', 'diploma.pdf', 'application/pdf', 1024, 'abc', '11111111-1111-4111-8111-111111111111.pdf', CURRENT_TIMESTAMP)`);
      db.exec(`INSERT INTO "ProfileDocument" ("id", "title", "category", "originalName", "mimeType", "sizeBytes", "sha256", "storageKey", "updatedAt") VALUES ('doc-2', 'Transcript', 'transcript', 'transcript.pdf', 'application/pdf', 1024, 'def', '22222222-2222-4222-8222-222222222222.pdf', CURRENT_TIMESTAMP)`);
      db.exec(`INSERT INTO "ApplicationAttachment" ("applicationId", "documentId") VALUES ('app-1', 'doc-1')`);
      db.exec(`INSERT INTO "ApplicationAttachment" ("applicationId", "documentId") VALUES ('app-1', 'doc-2')`);
      expect(one(db, `SELECT "documentId" FROM "ApplicationAttachment" WHERE "applicationId" = 'app-1' AND "documentId" = 'doc-1'`)).toEqual({
        documentId: "doc-1",
      });

      // Deleting ProfileDocument cascades to ApplicationAttachment
      db.exec(`DELETE FROM "ProfileDocument" WHERE "id" = 'doc-1'`);
      expect(one(db, `SELECT COUNT(*) AS count FROM "ApplicationAttachment" WHERE "documentId" = 'doc-1'`)).toEqual({
        count: 0,
      });

      // Deleting Application cascades to ApplicationAttachment
      db.exec(`DELETE FROM "Application" WHERE "id" = 'app-1'`);
      expect(one(db, `SELECT COUNT(*) AS count FROM "ApplicationAttachment" WHERE "applicationId" = 'app-1'`)).toEqual({
        count: 0,
      });
    } finally {
      db.close();
    }
  });

  it("keeps a connector authorization code's id once, so a second insert loses", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "");
      db.exec(`INSERT INTO "ConnectorAuthCode" ("jti", "expiresAt") VALUES ('code-1', '2026-12-02T13:05:00Z')`);
      expect(() => db.exec(`INSERT INTO "ConnectorAuthCode" ("jti", "expiresAt") VALUES ('code-1', '2026-12-02T13:06:00Z')`)).toThrow();
      expect(one(db, `SELECT COUNT(*) AS count FROM "ConnectorAuthCode"`)).toEqual({ count: 1 });
    } finally {
      db.close();
    }
  });

  it("keeps each connector refresh token id once", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "");
      db.exec(
        `INSERT INTO "ConnectorRefreshToken" ("jti", "familyId", "clientId", "expiresAt") VALUES ('refresh-1', 'family-1', 'client', '2026-12-02T13:05:00Z')`,
      );
      expect(() =>
        db.exec(`INSERT INTO "ConnectorRefreshToken" ("jti", "familyId", "clientId", "expiresAt") VALUES ('refresh-1', 'family-2', 'client', '2026-12-02T13:06:00Z')`),
      ).toThrow();
      expect(one(db, `SELECT "scope", "rotatedAt" FROM "ConnectorRefreshToken" WHERE "jti" = 'refresh-1'`)).toEqual({ scope: "dossier", rotatedAt: null });
    } finally {
      db.close();
    }
  });

  it("adds a profile grant without changing a refresh token that already exists", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, "", "20261203120000_connector_profile_grants");
      db.exec(
        `INSERT INTO "ConnectorRefreshToken" ("jti", "familyId", "clientId", "expiresAt") VALUES ('refresh-old', 'family-1', 'client', '2026-12-02T13:05:00Z')`,
      );
      migrate(db, "20261203120000_connector_profile_grants");
      expect(one(db, `SELECT "profileIds" FROM "ConnectorRefreshToken" WHERE "jti" = 'refresh-old'`)).toEqual({ profileIds: null });
      db.exec(readFileSync(path.join(FOLDER, "20261203120000_connector_profile_grants", "down.sql"), "utf8"));
      const columns = db.prepare(`SELECT "name" FROM pragma_table_info('ConnectorRefreshToken')`).all() as { name: string }[];
      expect(columns.map((column) => column.name)).not.toContain("profileIds");
    } finally {
      db.close();
    }
  });
});
