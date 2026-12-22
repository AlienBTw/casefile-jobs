import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrate, NewerDatabase } from "../../desktop/server-tools/migrate.mjs";

// The desktop app's migration runner, on a real SQLite file in a temp folder.

// Required as migrate.mjs does: the package has no types of its own.
const Database = createRequire(import.meta.url)("better-sqlite3");

let folder: string;
let file: string;
let migrations: string;

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "casefile-migrate-"));
  file = path.join(folder, "app.db");
  migrations = path.join(folder, "migrations");
  mkdirSync(migrations);
  add("001_first", "CREATE TABLE a (id INTEGER);");
  run("1.0.0");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function add(name: string, sql: string) {
  mkdirSync(path.join(migrations, name));
  writeFileSync(path.join(migrations, name, "migration.sql"), sql);
}

const run = (version: string) => migrate({ file, migrations, version, Database });
const copyOf = (version: string) => `${file}.before-${version}`;
const copies = () => readdirSync(folder).filter((name) => name.includes(".before-")).sort();
const failure = (version: string): Error & { copy: string | null } => {
  try {
    run(version);
  } catch (error) {
    return error as Error & { copy: string | null };
  }
  throw new Error("The migration didn't fail.");
};

describe("desktop migrate", () => {
  it("copies the database as it was before an update", () => {
    const before = readFileSync(file);
    add("002_second", "CREATE TABLE b (id INTEGER);");

    expect(run("1.1.0")).toEqual({ applied: ["002_second"], copy: copyOf("1.1.0") });
    expect(readFileSync(copyOf("1.1.0"))).toEqual(before);
  });

  it("never overwrites an existing copy", () => {
    writeFileSync(copyOf("1.1.0"), "the only good one");
    add("002_second", "CREATE TABLE b (id INTEGER);");

    expect(run("1.1.0").copy).toBe(`${copyOf("1.1.0")}-2`);
    expect(readFileSync(copyOf("1.1.0"), "utf8")).toBe("the only good one");
  });

  it("copies and removes nothing after a failed migration, and names this version's copy", () => {
    add("002_broken", "CREATE TABLE b (id INTEGER); NOT SQL;");
    expect(failure("1.1.0").copy).toBe(copyOf("1.1.0"));
    // More copies than are kept: a copy or a pruning now would change the list.
    for (const [age, version] of ["0.1", "0.2", "0.3"].entries()) {
      writeFileSync(copyOf(version), version);
      utimesSync(copyOf(version), 1000 + age, 1000 + age);
    }
    const before = copies();

    expect(failure("1.1.0").copy).toBe(copyOf("1.1.0"));
    expect(copies()).toEqual(before);
  });

  it("names the newest copy when another version's update fails on the half-done database", () => {
    writeFileSync(copyOf("0.9.0"), "old");
    utimesSync(copyOf("0.9.0"), 1000, 1000);
    add("002_broken", "CREATE TABLE b (id INTEGER); NOT SQL;");
    failure("1.1.0");

    expect(failure("1.2.0").copy).toBe(copyOf("1.1.0"));
    expect(existsSync(copyOf("1.2.0"))).toBe(false);
  });

  it("refuses a database from a newer version and leaves it alone", () => {
    add("002_second", "CREATE TABLE b (id INTEGER);");
    run("1.1.0");
    rmSync(path.join(migrations, "002_second"), { recursive: true });
    const before = readFileSync(file);
    const kept = copies();

    expect(() => run("1.0.0")).toThrow(NewerDatabase);
    expect(readFileSync(file)).toEqual(before);
    expect(copies()).toEqual(kept);
  });
});
