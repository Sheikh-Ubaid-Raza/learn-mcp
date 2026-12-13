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
 * Opens a short-lived node-postgres client. In the Worker this string comes from
 * the Hyperdrive binding, so Hyperdrive owns the pool and the Worker never holds
 * a database credential. The migration and seed scripts use the same helper with
 * the owner connection string.
 */
export async function withPgClient<T>(
  connectionString: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  if (!connectionString || !connectionString.trim()) {
    throw new Error(
      "Missing database connection. The Worker reads it from the HYPERDRIVE binding; scripts read DATABASE_URL from .dev.vars.",
    );
  }

  const client = new Client({ connectionString });
  client.on("error", (err) => {
    // Never log the connection string: it contains a password.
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

/**
 * Runs one tool call as one company (book lesson 19.9).
 *
 * set_config(..., true) is transaction-local, so a pooled Hyperdrive connection
 * never carries a company into the next request. Every business query runs inside
 * this transaction, and row-level security reads the same setting.
 */
export async function runInTenantTransaction<T>(
  db: QueryExecutor,
  orgId: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  if (!orgId.trim()) {
    throw new Error("Missing company identity for this request.");
  }

  await db.query("BEGIN");
  try {
    // The company is a bound parameter, never part of the SQL text.
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {
      // The original error is more useful than a failed rollback.
    });
    throw err;
  }
}

/**
 * Opens a Hyperdrive connection and runs the work inside one tenant transaction.
 * Tools never call this with a company taken from their input: it comes from the
 * verified token (step 6's caller context).
 */
export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  return withPgClient(connectionString, (db) =>
    runInTenantTransaction(db, orgId, fn),
  );
}
