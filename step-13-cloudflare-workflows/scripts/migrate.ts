import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withPgClient, type QueryExecutor } from "../src/db";

async function loadDatabaseUrl(): Promise<string> {
  if (process.env.DATABASE_URL?.trim()) {
    return process.env.DATABASE_URL.trim();
  }

  try {
    const devVars = await readFile(resolve(process.cwd(), ".dev.vars"), "utf8");
    for (const rawLine of devVars.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      if (key === "DATABASE_URL" && val) {
        return val;
      }
    }
  } catch {
    // Fall through to missing error
  }

  throw new Error(
    "DATABASE_URL is not set. Add it to .dev.vars or pass DATABASE_URL=... in the environment.",
  );
}

export async function runMigrations(
  db: QueryExecutor,
  migrationsDir = resolve(process.cwd(), "db/migrations"),
): Promise<string[]> {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const files = (await readdir(migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const appliedRes = await db.query<{ filename: string }>(
    `SELECT filename FROM schema_migrations`,
  );
  const applied = new Set(appliedRes.rows.map((r) => r.filename));

  const newlyApplied: string[] = [];
  for (const filename of files) {
    if (applied.has(filename)) {
      continue;
    }

    const sql = await readFile(join(migrationsDir, filename), "utf8");
    await db.query("BEGIN");
    try {
      await db.query(sql);
      await db.query(
        `INSERT INTO schema_migrations (filename) VALUES ($1)`,
        [filename],
      );
      await db.query("COMMIT");
      newlyApplied.push(filename);
    } catch (err) {
      await db.query("ROLLBACK");
      throw new Error(
        `Migration ${filename} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return newlyApplied;
}

// Run when invoked directly via tsx scripts/migrate.ts
const isMain =
  typeof process !== "undefined" &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/migrate.ts");

if (isMain) {
  const databaseUrl = await loadDatabaseUrl();
  const applied = await withPgClient(databaseUrl, (db) => runMigrations(db));
  if (applied.length === 0) {
    console.log("All migrations are already applied.");
  } else {
    console.log(`Applied ${applied.length} migration(s): ${applied.join(", ")}`);
  }
}
