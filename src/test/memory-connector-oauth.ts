/**
 * In-memory stand-in for the connector code and refresh tables, for unit tests
 * that mint tokens without a database. The real single-use behaviour is covered
 * in oauth.db.test.ts.
 */
type RefreshRow = {
  jti: string;
  familyId: string;
  clientId: string;
  resource: string;
  scope: string;
  rotatedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date;
  /** SQL NULL is JavaScript null. An array is a fixed grant. */
  profileIds: unknown;
};

type MemoryDb = {
  connectorAuthCode: {
    deleteMany: () => Promise<{ count: number }>;
    createMany: (args: { data: { jti: string }[] }) => Promise<{ count: number }>;
  };
  connectorRefreshToken: {
    deleteMany: () => Promise<{ count: number }>;
    findUnique: (args: { where: { jti: string } }) => Promise<RefreshRow | null>;
    findMany: (args: { where?: Record<string, unknown> }) => Promise<RefreshRow[]>;
    create: (args: { data: RefreshRow }) => Promise<RefreshRow>;
    createMany: (args: { data: RefreshRow[] }) => Promise<{ count: number }>;
    updateMany: (args: { where: Record<string, unknown>; data: Partial<RefreshRow> }) => Promise<{ count: number }>;
  };
  $queryRaw: (query?: { strings?: string[]; values?: unknown[] }) => Promise<unknown[]>;
  $executeRaw: (query: { strings?: string[]; values?: unknown[] }) => Promise<number>;
  $transaction: <T>(fn: (tx: MemoryDb) => Promise<T>) => Promise<T>;
  reset: () => void;
};

const stored = (data: RefreshRow): RefreshRow => ({
  jti: data.jti,
  familyId: data.familyId,
  clientId: data.clientId,
  resource: data.resource ?? "",
  scope: data.scope ?? "dossier",
  rotatedAt: data.rotatedAt ?? null,
  revokedAt: data.revokedAt ?? null,
  expiresAt: data.expiresAt,
  profileIds: data.profileIds === undefined ? null : data.profileIds,
});

export function memoryConnectorOauth() {
  const codes = new Set<string>();
  const tokens = new Map<string, RefreshRow>();

  const matches = (row: RefreshRow, where: Record<string, unknown>) =>
    (where.jti === undefined || row.jti === where.jti) &&
    (where.familyId === undefined || row.familyId === where.familyId) &&
    (!("rotatedAt" in where) || row.rotatedAt === where.rotatedAt) &&
    (!("revokedAt" in where) || row.revokedAt === where.revokedAt);

  const api: MemoryDb = {
    connectorAuthCode: {
      deleteMany: async () => ({ count: 0 }),
      createMany: async ({ data }: { data: { jti: string }[] }) => {
        let count = 0;
        for (const row of data) {
          if (codes.has(row.jti)) continue;
          codes.add(row.jti);
          count += 1;
        }
        return { count };
      },
    },
    connectorRefreshToken: {
      deleteMany: async () => ({ count: 0 }),
      findUnique: async ({ where }: { where: { jti: string } }) => tokens.get(where.jti) ?? null,
      findMany: async ({ where }: { where?: Record<string, unknown> } = {}) => [...tokens.values()].filter((row) => !where || matches(row, where)),
      create: async ({ data }: { data: RefreshRow }) => {
        const row = stored(data);
        tokens.set(row.jti, row);
        return row;
      },
      createMany: async ({ data }: { data: RefreshRow[] }) => {
        let count = 0;
        for (const row of data) {
          if (tokens.has(row.jti)) continue;
          tokens.set(row.jti, stored(row));
          count += 1;
        }
        return { count };
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<RefreshRow> }) => {
        let count = 0;
        for (const row of tokens.values()) {
          if (!matches(row, where)) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    $queryRaw: async (query?: { strings?: string[]; values?: unknown[] }) => {
      const sql = (query?.strings ?? []).join(" ");
      if (!sql.includes("profileIds")) return [];
      const row = tokens.get(String(query?.values?.[0] ?? ""));
      if (!row) return [];
      return [{ sqlNull: row.profileIds == null ? 1 : 0 }];
    },
    $executeRaw: async (query: { strings?: string[]; values?: unknown[] }) => {
      const sql = (query.strings ?? []).join(" ");
      const values = query.values ?? [];
      if (sql.includes("ConnectorAuthCode")) {
        const jti = String(values[0]);
        if (codes.has(jti)) return 0;
        codes.add(jti);
        return 1;
      }
      if (sql.includes("ConnectorRefreshToken")) {
        const jti = String(values[0]);
        if (tokens.has(jti)) return 0;
        tokens.set(jti, {
          jti,
          familyId: String(values[1]),
          clientId: String(values[2]),
          resource: String(values[3] ?? ""),
          scope: String(values[4] ?? "dossier"),
          rotatedAt: (values[5] as Date | null) ?? null,
          revokedAt: null,
          expiresAt: values[6] as Date,
          profileIds: null,
        });
        return 1;
      }
      return 0;
    },
    $transaction: async <T>(fn: (tx: MemoryDb) => Promise<T>) => fn(api),
    reset() {
      codes.clear();
      tokens.clear();
    },
  };
  return api;
}
