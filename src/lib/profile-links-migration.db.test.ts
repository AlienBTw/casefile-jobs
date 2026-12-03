import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

import { Client } from "pg";
import { describe, expect, it } from "vitest";

import { isSqliteUrl } from "@/lib/database";
import { testDatabaseUrl } from "@/test/db";

type MigratedState = {
  links: { id: string; label: string; url: string; sort: number }[];
  remainingFields: { key: string; value: string }[];
  themeLinkStyles: { id: string; linkStyle: string }[];
  restoredFields: { key: string; value: string }[];
  tableDropped: boolean;
  columnDropped: boolean;
};

const SEED_FIELDS: [string, string][] = [
  ["name", "Jane Doe"],
  ["website", " https://example.com "],
  ["linkedin", "   "],
  ["github", "https://github.com/janedoe"],
];

async function roundtripSqlite(): Promise<MigratedState> {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec('CREATE TABLE "ProfileField" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL DEFAULT \'\', "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    db.exec('CREATE TABLE "Theme" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL)');
    for (const [key, value] of SEED_FIELDS) db.prepare('INSERT INTO "ProfileField" ("key", "value") VALUES (?, ?)').run(key, value);
    db.prepare('INSERT INTO "Theme" ("id", "name") VALUES (?, ?)').run("classic", "Classic");

    db.exec(await readFile("prisma/sqlite/migrations/20261126100000_profile_links/migration.sql", "utf8"));
    const links = db.prepare('SELECT "id", "label", "url", "sort" FROM "ProfileLink" ORDER BY "sort" ASC').all() as MigratedState["links"];
    const remainingFields = db.prepare('SELECT "key", "value" FROM "ProfileField" ORDER BY "key" ASC').all() as MigratedState["remainingFields"];
    const themeLinkStyles = db.prepare('SELECT "id", "linkStyle" FROM "Theme"').all() as MigratedState["themeLinkStyles"];

    db.exec(await readFile("prisma/sqlite/migrations/20261126100000_profile_links/down.sql", "utf8"));
    const restoredFields = db.prepare('SELECT "key", "value" FROM "ProfileField" ORDER BY "key" ASC').all() as MigratedState["restoredFields"];
    const tableDropped = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ProfileLink'").all().length === 0;
    const themeColumns = db.prepare('PRAGMA table_info("Theme")').all() as { name: string }[];
    const columnDropped = !themeColumns.some((col) => col.name === "linkStyle");
    return { links, remainingFields, themeLinkStyles, restoredFields, tableDropped, columnDropped };
  } finally {
    db.close();
  }
}

async function roundtripPostgres(): Promise<MigratedState> {
  const db = new Client({ connectionString: testDatabaseUrl() });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("CREATE SCHEMA profile_links_migration_test");
    await db.query("SET LOCAL search_path TO profile_links_migration_test");
    await db.query('CREATE TABLE "ProfileField" ("key" text PRIMARY KEY, "value" text NOT NULL DEFAULT \'\', "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    await db.query('CREATE TABLE "Theme" ("id" text PRIMARY KEY, "name" text NOT NULL)');
    for (const [key, value] of SEED_FIELDS) await db.query('INSERT INTO "ProfileField" ("key", "value") VALUES ($1, $2)', [key, value]);
    await db.query('INSERT INTO "Theme" ("id", "name") VALUES ($1, $2)', ["classic", "Classic"]);

    await db.query(await readFile("prisma/migrations/20261126100000_profile_links/migration.sql", "utf8"));
    const links = (await db.query('SELECT "id", "label", "url", "sort" FROM "ProfileLink" ORDER BY "sort" ASC')).rows;
    const remainingFields = (await db.query('SELECT "key", "value" FROM "ProfileField" ORDER BY "key" ASC')).rows;
    const themeLinkStyles = (await db.query('SELECT "id", "linkStyle"::text AS "linkStyle" FROM "Theme"')).rows;

    await db.query(await readFile("prisma/migrations/20261126100000_profile_links/down.sql", "utf8"));
    const restoredFields = (await db.query('SELECT "key", "value" FROM "ProfileField" ORDER BY "key" ASC')).rows;
    const tableDropped = (await db.query("SELECT to_regclass('profile_links_migration_test.\"ProfileLink\"') AS t")).rows[0].t === null;
    const columnDropped =
      (await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'profile_links_migration_test' AND table_name = 'Theme' AND column_name = 'linkStyle'")).rows
        .length === 0;
    return { links, remainingFields, themeLinkStyles, restoredFields, tableDropped, columnDropped };
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
}

describe("profile links SQL migration (#87, #140)", () => {
  it("migrates website/linkedin/github ProfileField rows to ProfileLink and restores them on rollback", async () => {
    const state = await (isSqliteUrl(testDatabaseUrl()) ? roundtripSqlite() : roundtripPostgres());

    expect(state.links).toEqual([
      { id: "migrated-website", label: "Website", url: "https://example.com", sort: 0 },
      { id: "migrated-github", label: "GitHub", url: "https://github.com/janedoe", sort: 1 },
    ]);
    expect(state.remainingFields).toEqual([{ key: "name", value: "Jane Doe" }]);
    expect(state.themeLinkStyles).toEqual([{ id: "classic", linkStyle: "LABEL" }]);

    expect(state.restoredFields).toEqual([
      { key: "github", value: "https://github.com/janedoe" },
      { key: "name", value: "Jane Doe" },
      { key: "website", value: "https://example.com" },
    ]);
    expect(state.tableDropped).toBe(true);
    expect(state.columnDropped).toBe(true);
  });
});
