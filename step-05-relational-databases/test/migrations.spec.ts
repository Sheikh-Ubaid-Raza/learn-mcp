import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { seedOrgFromDemo } from "../scripts/seed";
import type { QueryExecutor, QueryResultRow } from "../src/db";
import {
  BUSINESS_QUESTIONS,
  COMPARE_SCENARIOS,
  describeNormalizedSchema,
  runBusinessQuestion,
  runCompareDesigns,
} from "../src/sales-queries";

let pg: PGlite;
let db: QueryExecutor;

beforeAll(async () => {
  pg = new PGlite();
  db = {
    query: async <T extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: unknown[],
    ) => {
      // PGlite uses query() for parameterized single statements and exec() for multi-statement SQL scripts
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

  const applied = await runMigrations(db);
  expect(applied).toEqual([
    "001_staging_flat_sales.sql",
    "002_1nf_atomic_cells.sql",
    "003_2nf_no_partial_dependencies.sql",
    "004_3nf_normalized_schema.sql",
  ]);
});

afterAll(async () => {
  await pg.close();
});

describe("Step 05 Neon Postgres migrations and 3NF schema", () => {
  it("records applied migrations and is idempotent on re-run", async () => {
    const secondRun = await runMigrations(db);
    expect(secondRun).toEqual([]);

    const rows = await db.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations ORDER BY filename`,
    );
    expect(rows.rows.map((r) => r.filename)).toEqual([
      "001_staging_flat_sales.sql",
      "002_1nf_atomic_cells.sql",
      "003_2nf_no_partial_dependencies.sql",
      "004_3nf_normalized_schema.sql",
    ]);
  });

  it("enforces CHECK, NOT NULL, UNIQUE, and multi-tenant composite foreign keys", async () => {
    // CHECK (quantity > 0) rejects negative quantity
    await expect(
      db.query(
        `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ('org_demo_stockroom', 'ord_1001', 99, 'prod_printer', -3, 180.00)`,
      ),
    ).rejects.toThrow();

    // UNIQUE (org_id, email) rejects duplicate email in the same org
    await expect(
      db.query(
        `INSERT INTO customers (org_id, customer_id, name, email, city)
         VALUES ('org_demo_stockroom', 'cust_dup', 'Dup', 'orders@karachifoods.pk', 'Karachi')`,
      ),
    ).rejects.toThrow();

    // Cross-tenant FK protection: an order in org_other cannot reference a customer in org_demo_stockroom
    await expect(
      db.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
         VALUES ('org_other', 'ord_leak', 'cust_01', '2026-12-01', 'paid')`,
      ),
    ).rejects.toThrow();
  });

  it("describes the 5 normalized 3NF tables with PKs and FKs and no sample rows", async () => {
    const schema = await describeNormalizedSchema(db);
    expect(schema.tables.map((t) => t.table)).toEqual([
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
    ]);

    const ordersTable = schema.tables.find((t) => t.table === "orders")!;
    expect(ordersTable.primaryKey).toEqual(["org_id", "order_id"]);
    expect(ordersTable.foreignKeys[0]).toEqual({
      columns: ["org_id", "customer_id"],
      referencesTable: "customers",
      referencesColumns: ["org_id", "customer_id"],
    });
  });

  it("runs all 10 parameterized business questions accurately", async () => {
    for (const q of BUSINESS_QUESTIONS) {
      const res = await runBusinessQuestion(db, "org_demo_stockroom", q);
      expect(res.question).toBe(q);
      expect(res.orgId).toBe("org_demo_stockroom");
      expect(res.rowCount).toBeGreaterThan(0);
    }

    const drift = await runBusinessQuestion(
      db,
      "org_demo_stockroom",
      "price_drift_check",
    );
    expect(drift.rows.some((r) => r.order_id === "ord_1008")).toBe(true);
  });

  it("compares flat spreadsheet anomalies against 3NF tables", async () => {
    for (const scenario of COMPARE_SCENARIOS) {
      const res = await runCompareDesigns(db, "org_demo_stockroom", scenario);
      expect(res.flatSpreadsheetRows.length).toBeGreaterThan(0);
      expect(res.normalized3nfRows.length).toBeGreaterThan(0);
    }

    const cities = await runCompareDesigns(
      db,
      "org_demo_stockroom",
      "customer_cities",
    );
    const karachiFoodsRows = cities.flatSpreadsheetRows.filter(
      (r) => r.customer_id === "cust_01",
    );
    expect(karachiFoodsRows.length).toBe(2); // Karachi and Lahore anomaly in flat table

    const normKarachiFoods = cities.normalized3nfRows.filter(
      (r) => r.customer_id === "cust_01",
    );
    expect(normKarachiFoods).toHaveLength(1);
    expect(normKarachiFoods[0].customer_city).toBe("Karachi");
  });

  it("seeds a new company from org_demo_stockroom idempotently and isolates tenants", async () => {
    const first = await seedOrgFromDemo(db, "org_test_co");
    expect(first.customers).toBe(5);
    expect(first.orders).toBe(16);
    expect(first.orderItems).toBe(21);

    const second = await seedOrgFromDemo(db, "org_test_co");
    expect(second.customers).toBe(0);
    expect(second.orders).toBe(0);

    const emptyOrg = await runBusinessQuestion(
      db,
      "org_empty_co",
      "monthly_revenue",
    );
    expect(emptyOrg.rowCount).toBe(0);
    expect(emptyOrg.hint).toContain("npm run db:seed -- --org org_empty_co");
  });
});
