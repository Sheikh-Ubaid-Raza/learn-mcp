import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { seedOrgFromDemo } from "../scripts/seed";
import type { QueryExecutor, QueryResultRow } from "../src/db";
import {
  BUSINESS_QUESTIONS,
  COMPARE_SCENARIOS,
  OrderTargetNotFoundError,
  createOrder,
  describeNormalizedSchema,
  getSalesSummary,
  listOrders,
  runBusinessQuestion,
  runCompareDesigns,
} from "../src/sales-queries";

let pg: PGlite;
let db: QueryExecutor;

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector } });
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
    "005_production_indexes.sql",
    "006_connector_role.sql",
    "007_row_level_security.sql",
    "008_company_settings.sql",
    "009_pgvector_search.sql",
    "010_vector_indexes.sql",
    "011_company_playbook.sql",
    "012_order_imports.sql",
    "013_sales_reports.sql",
    "014_report_tasks.sql",
    "015_events.sql",
    "016_billing.sql",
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
      "005_production_indexes.sql",
      "006_connector_role.sql",
      "007_row_level_security.sql",
      "008_company_settings.sql",
      "009_pgvector_search.sql",
      "010_vector_indexes.sql",
      "011_company_playbook.sql",
      "012_order_imports.sql",
      "013_sales_reports.sql",
      "014_report_tasks.sql",
    "015_events.sql",
    "016_billing.sql",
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

  it("creates the connector role without BYPASSRLS or TRUNCATE", async () => {
    const role = await db.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
      `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_connector_step11'`,
    );
    expect(role.rows).toHaveLength(1);
    expect(role.rows[0].rolbypassrls).toBe(false);
    expect(role.rows[0].rolsuper).toBe(false);

    const truncate = await db.query<{ can_truncate: boolean }>(
      `SELECT has_table_privilege('stockroom_connector_step11', 'orders', 'TRUNCATE') AS can_truncate`,
    );
    expect(truncate.rows[0].can_truncate).toBe(false);

    const create = await db.query<{ can_create: boolean }>(
      `SELECT has_schema_privilege('stockroom_connector_step11', 'public', 'CREATE') AS can_create`,
    );
    expect(create.rows[0].can_create).toBe(false);
  });

  it("pages through orders with a cursor and applies filters", async () => {
    const first = await listOrders(db, "org_demo_stockroom", { limit: 5 });
    expect(first.rowCount).toBe(5);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    expect(first.pageTotal).toMatch(/^\d+\.\d{2}$/);

    const second = await listOrders(db, "org_demo_stockroom", {
      limit: 5,
      cursor: first.nextCursor,
    });
    expect(second.rowCount).toBe(5);
    expect(second.rows.map((r) => r.order_id)).not.toEqual(
      first.rows.map((r) => r.order_id),
    );

    const paid = await listOrders(db, "org_demo_stockroom", {
      status: "paid",
      limit: 50,
    });
    expect(paid.rows.every((r) => r.status === "paid")).toBe(true);

    const byCustomer = await listOrders(db, "org_demo_stockroom", {
      customerId: "cust_01",
      limit: 50,
    });
    expect(byCustomer.rows.length).toBeGreaterThan(0);
    expect(byCustomer.rows.every((r) => r.customer_id === "cust_01")).toBe(true);

    const byProduct = await listOrders(db, "org_demo_stockroom", {
      productId: "prod_printer",
      limit: 50,
    });
    expect(byProduct.rows.length).toBeGreaterThan(0);
  });

  it("summarizes revenue by month, product and customer with bounded rows", async () => {
    const months = await getSalesSummary(db, "org_demo_stockroom", {
      groupBy: "month",
    });
    expect(months.orderCount).toBe(14);
    expect(months.totalRevenue).toBe("4463.00");
    expect(months.rows.length).toBeGreaterThan(0);

    const products = await getSalesSummary(db, "org_demo_stockroom", {
      groupBy: "product",
      limit: 3,
    });
    expect(products.rows).toHaveLength(3);
    expect(Number(products.rows[0].revenue)).toBeGreaterThanOrEqual(
      Number(products.rows[1].revenue),
    );

    const customers = await getSalesSummary(db, "org_demo_stockroom", {
      groupBy: "customer",
      limit: 5,
    });
    expect(customers.rows.length).toBe(5);
  });

  it("creates an order and its lines in one transaction, copying the catalog price", async () => {
    const before = await db.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM orders WHERE org_id = 'org_demo_stockroom'`,
    );

    const created = await createOrder(db, "org_demo_stockroom", {
      customerId: "cust_01",
      orderDate: "2026-12-10",
      status: "paid",
      items: [
        { productId: "prod_printer", quantity: 2 },
        { productId: "prod_paper", quantity: 5 },
      ],
    });

    expect(created.orderId).toMatch(/^ord_[a-f0-9]{12}$/);
    expect(created.items).toHaveLength(2);
    expect(created.items[0].unitPrice).toBe("195.00");
    expect(created.total).toBe("515.00");

    const after = await db.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM orders WHERE org_id = 'org_demo_stockroom'`,
    );
    expect(after.rows[0].cnt).toBe(before.rows[0].cnt + 1);

    const lines = await db.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM order_items WHERE org_id = 'org_demo_stockroom' AND order_id = $1`,
      [created.orderId],
    );
    expect(lines.rows[0].cnt).toBe(2);
  });

  it("returns one identical not-found message for a missing customer or product", async () => {
    await expect(
      createOrder(db, "org_demo_stockroom", {
        customerId: "cust_missing",
        orderDate: "2026-12-10",
        status: "pending",
        items: [{ productId: "prod_printer", quantity: 1 }],
      }),
    ).rejects.toThrow(OrderTargetNotFoundError);

    await expect(
      createOrder(db, "org_demo_stockroom", {
        customerId: "cust_01",
        orderDate: "2026-12-10",
        status: "pending",
        items: [{ productId: "prod_missing", quantity: 1 }],
      }),
    ).rejects.toThrow(
      "The customer or one of the products was not found in your company.",
    );
  });
});
