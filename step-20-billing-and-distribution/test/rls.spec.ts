import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { seedOrgFromDemo } from "../scripts/seed";
import type { QueryExecutor, QueryResultRow } from "../src/db";
import {
  OrderTargetNotFoundError,
  createOrder,
  getSalesSummary,
  listOrders,
  runBusinessQuestion,
} from "../src/sales-queries";

const ORG_A = "org_demo_stockroom";
const ORG_B = "org_matrix_b";
const MARKER_CUSTOMER = "cust_leak_marker";
const MARKER_PRODUCT = "prod_leak_marker";
const MARKER_ORDER = "ord_leak_marker";
const BUSINESS_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
] as const;

let pg: PGlite;
let db: QueryExecutor;

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector } });
  db = {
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
  await seedOrgFromDemo(db, ORG_B);
  await db.query("INSERT INTO company_billing(org_id,plan_id) VALUES ($1,'free'),($2,'pro')", [ORG_A, ORG_B]);
  await db.query("INSERT INTO billing_checkout_sessions(org_id,session_id,plan_id) VALUES ($1,'cs_test_rlsA','pro'),($2,'cs_test_rlsB','pro')", [ORG_A, ORG_B]);
  await db.query("INSERT INTO billing_processed_events(org_id,event_id) VALUES ($1,'evt_rls_a'),($2,'evt_rls_b')", [ORG_A, ORG_B]);

  // A row only org B owns, so a leak is easy to spot in any result.
  await db.query(
    `INSERT INTO customers (org_id, customer_id, name, email, city)
     VALUES ($1, $2, 'Leak Marker Foods', 'leak-marker@example.test', 'Lahore')`,
    [ORG_B, MARKER_CUSTOMER],
  );
  await db.query(
    `INSERT INTO products (org_id, product_id, category_id, name, catalog_price)
     SELECT $1, $2, category_id, 'Leak Marker Gadget', 999.99
     FROM products WHERE org_id = $1 LIMIT 1`,
    [ORG_B, MARKER_PRODUCT],
  );
  await db.query(
    `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
     VALUES ($1, $2, $3, '2030-01-01', 'paid')`,
    [ORG_B, MARKER_ORDER, MARKER_CUSTOMER],
  );
  await db.query(
    `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
     SELECT $1, $2, 1, $3, 7, 999.99
     FROM products WHERE org_id = $1 AND product_id = $3`,
    [ORG_B, MARKER_ORDER, MARKER_PRODUCT],
  );

  // Test-only role that bypasses row-level security. It models a query that
  // runs without the guard, so the query check can prove org_id filters exist.
  await db.query(`CREATE ROLE stockroom_auditor BYPASSRLS`);
  await db.query(
    `GRANT SELECT ON ALL TABLES IN SCHEMA public TO stockroom_auditor`,
  );
});

afterAll(async () => {
  await pg.close();
});

async function asConnector<T>(fn: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL ROLE stockroom_connector_step11");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [ORG_A]);
    const result = await fn();
    await db.query("ROLLBACK");
    return result;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function asAuditor<T>(fn: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL ROLE stockroom_auditor");
    const result = await fn();
    await db.query("ROLLBACK");
    return result;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

describe("Step 06 row-level security", () => {
  it("forces billing RLS, denies cross-company mutation and hides the routing table/catalog writes", async () => {
    const tables = ["company_billing", "billing_checkout_sessions", "billing_processed_events"];
    const policies = await db.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname = ANY($1)", [tables]);
    expect(policies.rows).toHaveLength(3);
    expect(policies.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
    for (const table of tables) {
      const result = await asConnector(() => db.query(`SELECT org_id FROM ${table}`));
      expect(result.rows).toEqual([{ org_id: ORG_A }]);
    }
    const update = await asConnector(() => db.query("UPDATE company_billing SET plan_id='team' WHERE org_id=$1", [ORG_B]));
    expect(update.rowCount).toBe(0);
    await expect(asConnector(() => db.query("SELECT * FROM billing_lookup"))).rejects.toThrow(/permission denied/i);
    await expect(asConnector(() => db.query("UPDATE billing_plans SET monthly_units=999999"))).rejects.toThrow(/permission denied/i);
    await expect(asConnector(() => db.query("INSERT INTO company_billing(org_id) VALUES ($1)", ["org_forged"]))).rejects.toThrow(/row-level security/i);
  });
  it("enables and forces RLS on every business table", async () => {
    const rows = await db.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname = ANY($1)
       ORDER BY relname`,
      [[...BUSINESS_TABLES]],
    );

    expect(rows.rows).toHaveLength(BUSINESS_TABLES.length);
    for (const row of rows.rows) {
      expect(row.relrowsecurity, row.relname).toBe(true);
      expect(row.relforcerowsecurity, row.relname).toBe(true);
    }
  });

  it("data matrix: as company A, every table and route hides company B", async () => {
    // Every table is empty of B's rows.
    await asConnector(async () => {
      for (const table of BUSINESS_TABLES) {
        const rows = await db.query<{ org_id: string }>(
          `SELECT org_id FROM ${table}`,
        );
        expect(
          rows.rows.some((row) => row.org_id === ORG_B),
          table,
        ).toBe(false);
      }
    });

    // A known B row cannot be read.
    await asConnector(async () => {
      const bRows = await db.query(
        `SELECT * FROM orders WHERE order_id = $1`,
        [MARKER_ORDER],
      );
      expect(bRows.rows).toHaveLength(0);
    });

    // A write for another company is refused by WITH CHECK.
    await asConnector(async () => {
      await expect(
        db.query(
          `INSERT INTO customers (org_id, customer_id, name, email, city)
           VALUES ($1, 'cust_forbidden', 'Forbidden', 'forbidden@example.test', 'Karachi')`,
          [ORG_B],
        ),
      ).rejects.toThrow();
    });

    // Updates and deletes affect no B row.
    await asConnector(async () => {
      const updated = await db.query(
        `UPDATE orders SET status = 'refunded' WHERE org_id = $1`,
        [ORG_B],
      );
      expect(updated.rowCount).toBe(0);

      const deleted = await db.query(
        `DELETE FROM order_items WHERE org_id = $1`,
        [ORG_B],
      );
      expect(deleted.rowCount).toBe(0);
    });

    // The tools see A's data, and B's marker never appears.
    await asConnector(async () => {
      const orders = await listOrders(db, ORG_A, { limit: 50 });
      // Own rows must be visible: a query that runs outside the tenant
      // transaction would return nothing here, so this also catches that bug.
      expect(orders.rowCount).toBe(16);
      expect(orders.rows.some((row) => row.order_id === MARKER_ORDER)).toBe(
        false,
      );

      const customers = await getSalesSummary(db, ORG_A, {
        groupBy: "customer",
        limit: 50,
      });
      expect(customers.rows.some((row) => row.key === MARKER_CUSTOMER)).toBe(
        false,
      );

      const recent = await runBusinessQuestion(db, ORG_A, "recent_orders");
      expect(JSON.stringify(recent.rows)).not.toContain(MARKER_ORDER);
    });
  });

  it("data matrix: another company's customer is the same not-found message", async () => {
    await asConnector(async () => {
      await expect(
        createOrder(db, ORG_A, {
          customerId: MARKER_CUSTOMER,
          orderDate: "2026-12-10",
          status: "pending",
          items: [{ productId: "prod_printer", quantity: 1 }],
        }),
      ).rejects.toThrow(OrderTargetNotFoundError);
    });
  });

  it("fails closed when a query runs without the tenant transaction", async () => {
    // A connection that never calls set_config sees no rows at all, rather than
    // every company's rows. This is the property that makes a forgotten
    // forTenant call visible instead of dangerous.
    await db.query("BEGIN");
    await db.query("SET LOCAL ROLE stockroom_connector_step11");
    const rows = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM orders",
    );
    await db.query("ROLLBACK");
    expect(rows.rows[0].n).toBe(0);
  });

  it("query check: with RLS bypassed, every tool query still filters on org_id", async () => {
    await asAuditor(async () => {
      const orders = await listOrders(db, ORG_A, { limit: 50 });
      expect(orders.rows.some((row) => row.order_id === MARKER_ORDER)).toBe(
        false,
      );

      const products = await getSalesSummary(db, ORG_A, {
        groupBy: "product",
        limit: 50,
      });
      expect(products.rows.some((row) => row.key === MARKER_PRODUCT)).toBe(
        false,
      );

      const months = await getSalesSummary(db, ORG_A, { groupBy: "month" });
      expect(months.totalRevenue).toBe("4463.00");

      for (const question of [
        "monthly_revenue",
        "top_products",
        "best_customers",
        "revenue_by_category",
        "revenue_by_city",
        "average_order_value",
        "repeat_customers",
        "order_status_breakdown",
        "price_drift_check",
        "recent_orders",
      ] as const) {
        const result = await runBusinessQuestion(db, ORG_A, question);
        expect(JSON.stringify(result.rows), question).not.toContain(
          MARKER_CUSTOMER,
        );
        expect(JSON.stringify(result.rows), question).not.toContain(
          MARKER_ORDER,
        );
      }

      await expect(
        createOrder(db, ORG_A, {
          customerId: MARKER_CUSTOMER,
          orderDate: "2026-12-10",
          status: "pending",
          items: [{ productId: "prod_printer", quantity: 1 }],
        }),
      ).rejects.toThrow(OrderTargetNotFoundError);
    });
  });
});
