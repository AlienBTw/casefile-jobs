import "server-only";

// What went wrong in a database error, for the log. The message itself is never
// copied: a Prisma validation error prints the query's data, PostgreSQL quotes
// the value it refused, and either can be an API key or a profile detail. So a
// description is put together from codes, schema names and sentences written
// here; what isn't recognised is left out.

/** What Prisma's error codes mean (https://www.prisma.io/docs/orm/reference/error-reference). */
const CODES: Record<string, string> = {
  P1000: "authentication failed",
  P1001: "database server not reachable",
  P1002: "database server timed out",
  P1003: "database does not exist",
  P1008: "operation timed out",
  P1010: "access denied",
  P1011: "TLS connection failed",
  P1017: "server closed the connection",
  P2000: "value too long for the column",
  P2002: "unique constraint failed",
  P2003: "foreign key constraint failed",
  P2010: "raw query failed",
  P2011: "null constraint failed",
  P2020: "value out of range",
  P2021: "table does not exist",
  P2022: "column does not exist",
  P2024: "no free database connection in time",
  P2025: "required record not found",
  P2028: "transaction failed",
  P2034: "write conflict or deadlock",
  P2037: "too many database connections",
};

/**
 * The validation errors whose last paragraph is safe to repeat in our own
 * words. Each pattern matches the whole paragraph and captures only argument,
 * type and model names. The name of an unknown argument or field is left out:
 * it is a key of the data passed, which can itself be data.
 */
const VALIDATIONS: [RegExp, string][] = [
  [/^Argument `(\w+)` is missing\.$/, "argument $1 is missing"],
  [/^Argument `(\w+)` must not be null\.$/, "argument $1 must not be null"],
  [/^Argument `(\w+)`: Invalid value provided\. Expected ([\w ,()[\]|-]+), provided (\w+)\.$/, "argument $1: expected $2, provided $3"],
  [/^Invalid value for argument `(\w+)`\. Expected ([\w-]+)\.$/, "invalid value for argument $1, expected $2"],
  [/^Invalid value for argument `(\w+)`: [^`\n]*\. Expected ISO-8601 DateTime\.$/, "invalid value for argument $1, expected ISO-8601 DateTime"],
  [/^Argument `(\w+)` of type (\w+) needs at least one of [`\w, ]+ arguments\. Available options are marked with \?\.$/, "argument $1 of type $2 is missing a unique field"],
  [/^Unknown argument `[^`]*`\.(?: Did you mean `\w+`\?)? Available options are marked with \?\.$/, "unknown argument"],
  [/^Unknown field `[^`]*` for (\w+) statement on model `(\w+)`\. Available options are marked with \?\.$/, "unknown field in $1 on model $2"],
  [/^Unable to fit value [\d.e+-]+ into a 64-bit signed integer for field `(\w+)`$/, "number too large for field $1"],
  [/^Please either use `(\w+)` or `(\w+)`, but not both at the same time\.$/, "both $1 and $2 used"],
];

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields => (typeof value === "object" && value !== null ? (value as Fields) : {});

/** `value` if it looks like a code or a schema name, which hold no spaces or punctuation. */
function name(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const bare = value.replaceAll('"', "");
  return /^[\w.]{1,80}$/.test(bare) ? bare : undefined;
}

/** The query that failed, such as `prisma.setting.create()`: the first thing Prisma's message says. */
function query(message: string): string | undefined {
  const call = /^\s*Invalid `([\w$.]{1,100}\(\))` invocation/.exec(message)?.[1];
  return call && `in ${call}`;
}

/** What the database driver reported: the kind of failure, the database's own code and the names involved. */
function driverDetails(cause: unknown): (string | undefined)[] {
  const { kind, originalCode, table, column, constraint } = fields(cause);
  const { index, fields: columns } = fields(constraint);
  const labelled = (label: string, value: unknown) => name(value) && `${label} ${name(value)}`;
  return [
    name(kind),
    labelled("database code", originalCode),
    labelled("table", table),
    labelled("column", column),
    labelled("constraint", index),
    Array.isArray(columns) && columns.every(name) ? `fields ${columns.map(name).join(", ")}` : undefined,
  ];
}

function validation(message: string): string {
  const reason = message.trimEnd().split("\n\n").at(-1) ?? "";
  const known = VALIDATIONS.find(([pattern]) => pattern.test(reason));
  return known ? reason.replace(...known) : "invalid query";
}

function parts(error: Error): (string | undefined)[] | null {
  const { code, errorCode, meta, cause } = error as Error & Fields;
  switch (error.name) {
    case "PrismaClientKnownRequestError": {
      const { modelName, driverAdapterError, timeout, timeTaken } = fields(meta);
      return [
        CODES[String(code)] ?? "request failed",
        query(error.message),
        name(modelName) && `model ${name(modelName)}`,
        ...driverDetails(fields(driverAdapterError).cause),
        typeof timeout === "number" && typeof timeTaken === "number" ? `timeout ${timeout} ms, ${timeTaken} ms passed` : undefined,
      ];
    }
    case "PrismaClientValidationError":
      return [validation(error.message), query(error.message)];
    case "PrismaClientInitializationError":
      return [CODES[String(errorCode)] ?? "database client could not start", query(error.message)];
    case "PrismaClientUnknownRequestError":
      return ["request failed with no error code", query(error.message)];
    case "PrismaClientRustPanicError":
      return ["database engine crashed", query(error.message)];
    case "DriverAdapterError":
      return ["database driver error", ...driverDetails(cause)];
    default:
      return null;
  }
}

/** A short description of a database error without its data, or null for any other error. */
export function describeDatabaseError(error: Error): string | null {
  return parts(error)?.filter(Boolean).join("; ") ?? null;
}
