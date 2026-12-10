// `yarn generate`: makes both Prisma clients, PostgreSQL's and SQLite's.
//
// prisma7.config.ts picks the schema from DATABASE_URL, so a bare
// `prisma generate` only makes the client of whichever database .env names, and
// leaves the other one stale. Generating never connects, so each run gets a URL
// of its own kind just to select its schema.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const prisma = createRequire(import.meta.url).resolve("prisma/build/index.js");
const real = process.env.DATABASE_URL ?? "";
const runs = [
  { name: "PostgreSQL", url: real && !real.startsWith("file:") ? real : "postgresql://generate:generate@localhost:5432/generate", args: [] },
  { name: "SQLite", url: "file:./generate.db", args: ["--schema", "prisma/sqlite/schema.prisma"] },
];

for (const { name, url, args } of runs) {
  console.log(`Generating the ${name} client`);
  const { status } = spawnSync(process.execPath, [prisma, "generate", ...args], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: url },
  });
  if (status !== 0) process.exit(status ?? 1);
}
