import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { withPgClient, type QueryExecutor } from "../src/db";

const DEMO_ORG_ID = "org_demo_stockroom";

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
    // Fall through
  }

  throw new Error(
    "DATABASE_URL is not set. Add it to .dev.vars or pass DATABASE_URL=... in the environment.",
  );
}

/**
 * Copies the Stockroom demo sales dataset from org_demo_stockroom into targetOrgId.
 * Idempotent: safe to run multiple times for the same company.
 */
export async function seedOrgFromDemo(
  db: QueryExecutor,
  targetOrgId: string,
): Promise<{
  customers: number;
  categories: number;
  products: number;
  orders: number;
  orderItems: number;
}> {
  const orgId = targetOrgId.trim();
  if (!orgId) {
    throw new Error("Target org_id must not be empty.");
  }
  if (orgId === DEMO_ORG_ID) {
    throw new Error("Target org_id must be different from org_demo_stockroom.");
  }

  await db.query("BEGIN");
  try {
    const cust = await db.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
       FROM customers WHERE org_id = $2
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );

    const cat = await db.query(
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name
       FROM categories WHERE org_id = $2
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );

    const prod = await db.query(
      `INSERT INTO products (org_id, product_id, category_id, name, catalog_price)
       SELECT $1, product_id, category_id, name, catalog_price
       FROM products WHERE org_id = $2
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );

    const ord = await db.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
       SELECT $1, order_id, customer_id, order_date, status
       FROM orders WHERE org_id = $2
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );

    const items = await db.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, order_id, line_no, product_id, quantity, unit_price
       FROM order_items WHERE org_id = $2
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [orgId, DEMO_ORG_ID],
    );

    await db.query("COMMIT");
    return {
      customers: cust.rowCount ?? 0,
      categories: cat.rowCount ?? 0,
      products: prod.rowCount ?? 0,
      orders: ord.rowCount ?? 0,
      orderItems: items.rowCount ?? 0,
    };
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/seed.ts");

if (isMain) {
  const orgFlagIdx = process.argv.indexOf("--org");
  const orgArg = orgFlagIdx !== -1 ? process.argv[orgFlagIdx + 1] : process.argv[2];
  if (!orgArg || orgArg.startsWith("-")) {
    console.error("Usage: npm run db:seed -- --org <your_org_id>");
    process.exit(1);
  }

  const databaseUrl = await loadDatabaseUrl();
  const counts = await withPgClient(databaseUrl, (db) =>
    seedOrgFromDemo(db, orgArg),
  );
  console.log(`Seeded org "${orgArg}":`, counts);
}
