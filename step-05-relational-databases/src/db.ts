import { Client } from "pg";

export interface QueryResultRow {
  [column: string]: unknown;
}

export interface QueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number | null;
}

export interface QueryExecutor {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
}

/**
 * Opens a short-lived node-postgres Client with an error listener attached so
 * dropped connections are logged instead of crashing the Worker as an unhandled error.
 * Step 6 replaces direct connections with Hyperdrive pooling.
 */
export async function withPgClient<T>(
  connectionString: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  if (!connectionString || !connectionString.trim()) {
    throw new Error(
      "Missing DATABASE_URL secret. Set it in .dev.vars for local runs or via `npx wrangler secret put DATABASE_URL`.",
    );
  }

  const client = new Client({ connectionString });
  client.on("error", (err) => {
    console.error("Postgres client error:", err.message);
  });

  await client.connect();
  try {
    return await fn({
      query: async <R extends QueryResultRow = QueryResultRow>(
        sql: string,
        params?: unknown[],
      ) => {
        const res = await client.query<R>(sql, params);
        return {
          rows: res.rows,
          rowCount: res.rowCount,
        };
      },
    });
  } finally {
    await client.end().catch((err: unknown) => {
      console.error("Error closing Postgres client:", err);
    });
  }
}
