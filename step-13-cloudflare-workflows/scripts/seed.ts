import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  runInTenantTransaction,
  withPgClient,
  type QueryExecutor,
} from "../src/db";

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
 * Copies the Stockroom demo sales dataset from the 2NF staging tables into
 * targetOrgId. It reads the staging tables rather than the demo company's rows,
 * so the whole copy runs inside ONE tenant transaction: row-level security is
 * forced on the business tables, and a connection may only see one company.
 *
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

  return runInTenantTransaction(db, orgId, async (tx) => {
    const cust = await tx.query(
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT DISTINCT ON (customer_id)
         $1,
         customer_id,
         customer_name,
         customer_email,
         CASE WHEN customer_id = 'cust_01' THEN 'Karachi' ELSE customer_city END
       FROM staging.orders_2nf
       ORDER BY customer_id, order_date ASC
       ON CONFLICT (org_id, customer_id) DO NOTHING`,
      [orgId],
    );

    const cat = await tx.query(
      `INSERT INTO categories (org_id, category_id, name)
       SELECT DISTINCT
         $1,
         'cat_' || lower(regexp_replace(category_name, '[^a-zA-Z0-9]+', '_', 'g')),
         category_name
       FROM staging.products_2nf
       ON CONFLICT (org_id, category_id) DO NOTHING`,
      [orgId],
    );

    const prod = await tx.query(
      `INSERT INTO products (org_id, product_id, category_id, name, catalog_price)
       SELECT
         $1,
         product_id,
         'cat_' || lower(regexp_replace(category_name, '[^a-zA-Z0-9]+', '_', 'g')),
         product_name,
         catalog_price
       FROM staging.products_2nf
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [orgId],
    );

    const ord = await tx.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
       SELECT $1, order_id, customer_id, order_date, status
       FROM staging.orders_2nf
       ON CONFLICT (org_id, order_id) DO NOTHING`,
      [orgId],
    );

    const items = await tx.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, order_id, line_no, product_id, quantity, unit_price
       FROM staging.order_items_2nf
       ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
      [orgId],
    );

    return {
      customers: cust.rowCount ?? 0,
      categories: cat.rowCount ?? 0,
      products: prod.rowCount ?? 0,
      orders: ord.rowCount ?? 0,
      orderItems: items.rowCount ?? 0,
    };
  });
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
