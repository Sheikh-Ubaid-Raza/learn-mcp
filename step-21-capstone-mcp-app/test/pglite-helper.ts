import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { runMigrations } from "../scripts/migrate";
import { runInTenantTransaction, type QueryExecutor, type QueryResultRow } from "../src/db";

export interface TestPgHandle {
  pg: PGlite;
  db: QueryExecutor;
  asTenant: <T>(orgId: string, fn: (tx: QueryExecutor) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
}

export async function createMigratedTestPg(): Promise<TestPgHandle> {
  const pg = new PGlite({ extensions: { vector } });
  const db: QueryExecutor = {
    query: async <T extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: unknown[],
    ) => {
      if (!params || params.length === 0) {
        const results = await pg.exec(sql);
        const last = results[results.length - 1];
        return {
          rows: (last?.rows ?? []) as T[],
          rowCount: last?.affectedRows ?? last?.rows.length ?? 0,
        };
      }
      const res = await pg.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length,
      };
    },
  };

  await runMigrations(db);

  return {
    pg,
    db,
    asTenant: <T>(orgId: string, fn: (tx: QueryExecutor) => Promise<T>) =>
      runInTenantTransaction(db, orgId, async (tx) => {
        await tx.query("SET LOCAL ROLE stockroom_connector");
        return fn(tx);
      }),
    close: () => pg.close(),
  };
}
