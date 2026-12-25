import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@/generated/prisma/client";

import { logServerError } from "./log";

// The messages are Prisma 7's, as captured from real failing queries.

const KEY = "sk-ant-api03-SECRETKEY";
const PERSON = "Jane Doe, +31 6 1234 5678";
const clientVersion = "7.10.1";

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

/** What `logServerError` wrote for `error`, after checking none of the data is in it. */
function logged(error: unknown): string {
  vi.mocked(console.error).mockClear();
  logServerError("action", error);
  const line = String(vi.mocked(console.error).mock.calls[0]![0]);
  expect(line).not.toContain("SECRET");
  expect(line).not.toContain("Jane Doe");
  return line;
}

const firstLine = (error: unknown) => logged(error).split("\n", 1)[0];

/** A message as Prisma writes it where it can show the calling code. */
const message = (call: string, detail: string, args = "") =>
  `\nInvalid \`${call}\` invocation in\n/app/.next/server/chunks/ssr/profile.js:12:34\n\n` +
  `  10 const apiKey = "${KEY}";\n  11 \n→ 12 await ${call.slice(0, -1)}${args}\n${detail}`;

const known = (code: string, detail: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(message("db.setting.create()", detail), { code, clientVersion, meta });

const driver = (cause: Record<string, unknown>) => ({ name: "DriverAdapterError", cause });

describe("a known request error", () => {
  it("is described by its code, the model and the constraint", () => {
    const error = known("P2002", "Unique constraint failed on the constraint: `Setting_pkey`", {
      modelName: "Setting",
      driverAdapterError: driver({
        originalCode: "23505",
        originalMessage: `duplicate key value violates unique constraint: Key (key)=(${KEY}) already exists`,
        kind: "UniqueConstraintViolation",
        constraint: { index: "Setting_pkey" },
        table: "Setting",
      }),
    });
    expect(firstLine(error)).toBe(
      "[action] PrismaClientKnownRequestError (P2002): unique constraint failed; in db.setting.create(); model Setting; " +
        "UniqueConstraintViolation; database code 23505; table Setting; constraint Setting_pkey",
    );
  });

  it("names SQLite's columns", () => {
    const error = known("P2002", "Unique constraint failed on the fields: (`key`)", {
      modelName: "Setting",
      driverAdapterError: driver({ originalCode: "SQLITE_CONSTRAINT_PRIMARYKEY", kind: "UniqueConstraintViolation", constraint: { fields: ['"key"'] } }),
    });
    expect(firstLine(error)).toContain("database code SQLITE_CONSTRAINT_PRIMARYKEY; fields key");
  });

  it("leaves out the value PostgreSQL quotes from a raw query", () => {
    const refused = `invalid input syntax for type integer: "${KEY}"`;
    const error = new Prisma.PrismaClientKnownRequestError(
      `\nInvalid \`prisma.$queryRaw()\` invocation:\n\n\nRaw query failed. Code: \`22P02\`. Message: \`${refused}\``,
      { code: "P2010", clientVersion, meta: { driverAdapterError: driver({ originalCode: "22P02", originalMessage: refused, kind: "InvalidInputValue", message: refused }) } },
    );
    expect(firstLine(error)).toBe(
      "[action] PrismaClientKnownRequestError (P2010): raw query failed; in prisma.$queryRaw(); InvalidInputValue; database code 22P02",
    );
  });

  it("says how long an expired transaction took", () => {
    const error = known("P2028", "Transaction API error: A query cannot be executed on an expired transaction.", { modelName: "Setting", timeout: 5000, timeTaken: 5307 });
    expect(firstLine(error)).toContain("transaction failed; in db.setting.create(); model Setting; timeout 5000 ms, 5307 ms passed");
  });

  it("is described when the message is one line, without the server's address or database name", () => {
    const error = new Prisma.PrismaClientKnownRequestError("Database `jane_SECRET` does not exist on the database server", {
      code: "P1003",
      clientVersion,
      meta: { driverAdapterError: driver({ originalCode: "3D000", kind: "DatabaseDoesNotExist", db: "jane_SECRET" }) },
    });
    expect(firstLine(error)).toBe("[action] PrismaClientKnownRequestError (P1003): database does not exist; DatabaseDoesNotExist; database code 3D000");
  });

  it("still says something for a code it doesn't know, and keeps out fields that aren't names", () => {
    const error = known("P2999", PERSON, { modelName: PERSON, driverAdapterError: driver({ kind: PERSON, column: PERSON, constraint: { fields: ["key", PERSON] } }) });
    expect(firstLine(error)).toBe("[action] PrismaClientKnownRequestError (P2999): request failed; in db.setting.create()");
  });

  it("keeps the stack frames", () => {
    expect(logged(known("P2025", "No record was found for an update."))).toMatch(/\n\s+at .*log\.test\.ts/);
  });
});

describe("a validation error", () => {
  const args = `({\n       data: {\n         value: "${KEY}",\n         note: "${PERSON}",\n     +   key: String\n       }\n     })\n`;
  const validation = (detail: string) => new Prisma.PrismaClientValidationError(message("db.setting.create()", detail, args), { clientVersion });

  it.each([
    ["Argument `key` is missing.", "argument key is missing"],
    ["Argument `value` must not be null.", "argument value must not be null"],
    [
      "Argument `value`: Invalid value provided. Expected String or StringFieldUpdateOperationsInput, provided Int.",
      "argument value: expected String or StringFieldUpdateOperationsInput, provided Int",
    ],
    ["Invalid value for argument `status`. Expected ApplicationStatus.", "invalid value for argument status, expected ApplicationStatus"],
    ["Invalid value for argument `createdAt`: input contains invalid characters. Expected ISO-8601 DateTime.", "invalid value for argument createdAt, expected ISO-8601 DateTime"],
    ["Argument `where` of type SettingWhereUniqueInput needs at least one of `key` arguments. Available options are marked with ?.", "argument where of type SettingWhereUniqueInput is missing a unique field"],
    ["Unable to fit value 1e+30 into a 64-bit signed integer for field `agentScore`", "number too large for field agentScore"],
    ["Please either use `include` or `select`, but not both at the same time.", "both include and select used"],
    [`Unknown argument \`${KEY}\`. Available options are marked with ?.`, "unknown argument"],
    ["Unknown argument `nope`. Did you mean `name`? Available options are marked with ?.", "unknown argument"],
    [`Unknown field \`${KEY}\` for select statement on model \`Setting\`. Available options are marked with ?.`, "unknown field in select on model Setting"],
    [`Something new about ${PERSON}.`, "invalid query"],
    // Inside a Json value Prisma calls a key of the data an argument.
    [`Invalid value for argument \`${KEY}\`: Provided Date object is invalid. Expected Date.`, "invalid query"],
    [`Invalid value for argument \`${KEY}[0]\`: Can not use \`undefined\` value within array. Use \`null\` or filter out \`undefined\` values.`, "invalid query"],
    // A key of the data with a blank line in it, made to pass for the reason.
    ["Unknown argument `x\n\nArgument `SECRET` is missing.`. Available options are marked with ?.", "invalid query"],
  ])("describes %j", (detail, description) => {
    expect(firstLine(validation(detail))).toBe(`[action] PrismaClientValidationError: ${description}; in db.setting.create()`);
  });
});

describe("other database errors", () => {
  it.each([
    ["P1000", "authentication failed"],
    [undefined, "database client could not start"],
  ])("describes an initialization error with code %s", (errorCode, description) => {
    const error = new Prisma.PrismaClientInitializationError(
      `\nInvalid \`prisma.setting.findMany()\` invocation:\n\n\nAuthentication failed for postgresql://jane:${KEY}@db:5432/app`,
      clientVersion,
      errorCode,
    );
    const code = errorCode ? ` (${errorCode})` : "";
    expect(firstLine(error)).toBe(`[action] PrismaClientInitializationError${code}: ${description}; in prisma.setting.findMany()`);
  });

  it("describes an unknown request error and an engine panic", () => {
    const unknown = new Prisma.PrismaClientUnknownRequestError(message("db.setting.create()", `ConnectorError: ${KEY}`), { clientVersion });
    expect(firstLine(unknown)).toBe("[action] PrismaClientUnknownRequestError: request failed with no error code; in db.setting.create()");
    const panic = new Prisma.PrismaClientRustPanicError(`panicked at ${KEY}`, clientVersion);
    expect(firstLine(panic)).toBe("[action] PrismaClientRustPanicError: database engine crashed");
  });

  it("describes a driver error that reaches the app as it is", () => {
    const refused = `invalid input syntax for type integer: "${KEY}"`;
    const error = Object.assign(new Error(refused), { name: "DriverAdapterError", cause: { originalCode: "22P02", kind: "InvalidInputValue", message: refused } });
    expect(firstLine(error)).toBe("[action] DriverAdapterError: database driver error; InvalidInputValue; database code 22P02");
  });
});

describe("any error", () => {
  it("keeps the first line of the message and the frames", () => {
    const line = logged(new TypeError(`Cannot read the profile\n${PERSON}`));
    expect(line).toMatch(/^\[action\] TypeError: Cannot read the profile\n\s+at /);
  });

  it("doesn't take a line of the message for a stack frame", () => {
    logged(new Error(`Refused\n    at ${KEY}`));
    logged(known("P2010", `Message: \`x\n    at ${KEY}\``));
  });

  it("drops a database error's stack when it doesn't hold the message", () => {
    const error = known("P2025", `\n    at ${KEY}`);
    expect(error.stack).toContain(KEY); // formatted when first read
    error.message = "changed since";
    expect(logged(error)).not.toContain("\n");
  });

  it("says only the type of something thrown that isn't an error", () => {
    expect(logged(KEY)).toBe("[action] Unexpected error (string thrown)");
  });
});
