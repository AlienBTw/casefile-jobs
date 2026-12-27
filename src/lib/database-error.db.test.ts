import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createTestClient, resetDatabase } from "@/test/db";

import { describeDatabaseError } from "./database-error";

// The descriptions lean on how Prisma words its errors, so these make real ones.

const db = createTestClient();

beforeEach(() => resetDatabase(db));
afterAll(() => db.$disconnect());

async function describeFailure(query: () => Promise<unknown>): Promise<string> {
  const error = await query().then(
    () => new Error("the query succeeded"),
    (cause: Error) => cause,
  );
  return describeDatabaseError(error) ?? error.message;
}

const data = { key: "apiKey", value: "sk-ant-SECRET" };

describe("a real database error", () => {
  it("says which constraint failed", async () => {
    await db.setting.create({ data });
    const description = await describeFailure(() => db.setting.create({ data }));
    expect(description).toMatch(/^unique constraint failed; in [\w.]+\(\); model Setting; UniqueConstraintViolation; /);
    expect(description).not.toContain("SECRET");
  });

  it("says which argument was wrong", async () => {
    const description = await describeFailure(() => db.setting.create({ data: { ...data, value: 5 as unknown as string } }));
    expect(description).toMatch(/^argument value: expected String, provided Int; in [\w.]+\(\)$/);
  });

  it("doesn't repeat the name of an unknown argument", async () => {
    const description = await describeFailure(() => db.setting.create({ data: { ...data, [data.value]: 1 } }));
    expect(description).toMatch(/^unknown argument; in [\w.]+\(\)$/);
  });
});
