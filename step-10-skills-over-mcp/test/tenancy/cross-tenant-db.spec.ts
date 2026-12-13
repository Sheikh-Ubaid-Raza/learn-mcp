import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../scripts/migrate";
import { seedOrgFromDemo } from "../../scripts/seed";
import {
  getCompanySettings,
  updateCompanySettings,
} from "../../src/company-settings";
import {
  getCompanyPlaybook,
  updateCompanyPlaybook,
} from "../../src/company-playbook";
import { runInTenantTransaction, type QueryExecutor, type QueryResultRow } from "../../src/db";
import {
  OrderTargetNotFoundError,
  createOrder,
  getSalesSummary,
  listOrders,
  runBusinessQuestion,
} from "../../src/sales-queries";
import { tenantKey } from "../../src/tenant";

const SHARED_ORG_A = "org_shared_a";
const SHARED_ORG_C = "org_shared_c";
const ENTERPRISE_ORG_B = "org_enterprise_b";

const MARKER_CUST_C = "cust_shared_c_marker";
const MARKER_ORDER_C = "ord_shared_c_marker";
const MARKER_CUST_B = "cust_ent_b_marker";
const MARKER_ORDER_B = "ord_ent_b_marker";

function wrapPglite(pg: PGlite): QueryExecutor {
  return {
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
}

let sharedPg: PGlite;
let enterprisePg: PGlite;
let sharedDb: QueryExecutor;
let enterpriseDb: QueryExecutor;

beforeAll(async () => {
  sharedPg = new PGlite({ extensions: { vector } });
  enterprisePg = new PGlite({ extensions: { vector } });
  sharedDb = wrapPglite(sharedPg);
  enterpriseDb = wrapPglite(enterprisePg);

  // Apply identical numbered migrations (001..011) to both databases.
  await runMigrations(sharedDb);
  await runMigrations(enterpriseDb);

  // Seed Company A and Company C in the shared database.
  await seedOrgFromDemo(sharedDb, SHARED_ORG_A);
  await seedOrgFromDemo(sharedDb, SHARED_ORG_C);
  await sharedDb.query(
    `INSERT INTO customers (org_id, customer_id, name, email, city)
     VALUES ($1, $2, 'Company C Secret Customer', 'c@example.test', 'Multan')`,
    [SHARED_ORG_C, MARKER_CUST_C],
  );
  await sharedDb.query(
    `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
     VALUES ($1, $2, $3, '2031-05-01', 'paid')`,
    [SHARED_ORG_C, MARKER_ORDER_C, MARKER_CUST_C],
  );

  // Seed Company B in its dedicated enterprise database.
  await seedOrgFromDemo(enterpriseDb, ENTERPRISE_ORG_B);
  await enterpriseDb.query(
    `INSERT INTO customers (org_id, customer_id, name, email, city)
     VALUES ($1, $2, 'Enterprise B Secret Customer', 'b@example.test', 'Karachi')`,
    [ENTERPRISE_ORG_B, MARKER_CUST_B],
  );
  await enterpriseDb.query(
    `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
     VALUES ($1, $2, $3, '2031-06-01', 'paid')`,
    [ENTERPRISE_ORG_B, MARKER_ORDER_B, MARKER_CUST_B],
  );
}, 30_000);

afterAll(async () => {
  await sharedPg.close();
  await enterprisePg.close();
});

async function asSharedTenant<T>(
  orgId: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  return runInTenantTransaction(sharedDb, orgId, async (tx) => {
    await tx.query("SET LOCAL ROLE stockroom_connector_step10");
    return fn(tx);
  });
}

async function asEnterpriseTenant<T>(
  orgId: string,
  fn: (db: QueryExecutor) => Promise<T>,
): Promise<T> {
  return runInTenantTransaction(enterpriseDb, orgId, async (tx) => {
    await tx.query("SET LOCAL ROLE stockroom_connector_step10");
    return fn(tx);
  });
}

describe("Step 10 cross-tenant database & KV isolation (shared + dedicated)", () => {
  it("Company A (shared) cannot see Company C (shared) or Company B (dedicated) in orders, summaries, or questions", async () => {
    const ordersA = await asSharedTenant(SHARED_ORG_A, (db) =>
      listOrders(db, SHARED_ORG_A, { limit: 50 }),
    );
    const idsA = ordersA.rows.map((r) => r.order_id);
    expect(idsA).not.toContain(MARKER_ORDER_C);
    expect(idsA).not.toContain(MARKER_ORDER_B);

    const summaryA = await asSharedTenant(SHARED_ORG_A, (db) =>
      getSalesSummary(db, SHARED_ORG_A, { groupBy: "customer", limit: 50 }),
    );
    expect(JSON.stringify(summaryA)).not.toContain(MARKER_CUST_C);
    expect(JSON.stringify(summaryA)).not.toContain(MARKER_CUST_B);

    const questionA = await asSharedTenant(SHARED_ORG_A, (db) =>
      runBusinessQuestion(db, SHARED_ORG_A, "recent_orders"),
    );
    expect(JSON.stringify(questionA)).not.toContain(MARKER_ORDER_C);
    expect(JSON.stringify(questionA)).not.toContain(MARKER_ORDER_B);
  });

  it("Company A cannot create an order referencing a guessed customer ID from Company C or B", async () => {
    await expect(
      asSharedTenant(SHARED_ORG_A, (db) =>
        createOrder(db, SHARED_ORG_A, {
          customerId: MARKER_CUST_C,
          orderDate: "2026-12-12",
          status: "paid",
          items: [{ productId: "prod_01", quantity: 1 }],
        }),
      ),
    ).rejects.toThrow(OrderTargetNotFoundError);

    await expect(
      asSharedTenant(SHARED_ORG_A, (db) =>
        createOrder(db, SHARED_ORG_A, {
          customerId: MARKER_CUST_B,
          orderDate: "2026-12-12",
          status: "paid",
          items: [{ productId: "prod_01", quantity: 1 }],
        }),
      ),
    ).rejects.toThrow(OrderTargetNotFoundError);
  });

  it("RLS still blocks Company C rows even if a query's WHERE clause is removed", async () => {
    const rows = await asSharedTenant(SHARED_ORG_A, async (db) => {
      // Deliberately omit WHERE org_id = ... to prove RLS enforces isolation.
      const res = await db.query<{ order_id: string; org_id: string }>(
        `SELECT order_id, org_id FROM orders`,
      );
      return res.rows;
    });

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.org_id === SHARED_ORG_A)).toBe(true);
    expect(rows.some((r) => r.order_id === MARKER_ORDER_C)).toBe(false);
  });

  it("Company settings and KV keys are isolated between shared and enterprise companies", async () => {
    const store = new Map<string, string>();
    const fakeKv = {
      get: async (key: string) => {
        const raw = store.get(key);
        return raw ? JSON.parse(raw) : null;
      },
      put: async (key: string, val: string) => {
        store.set(key, val);
      },
      delete: async (key: string) => {
        store.delete(key);
      },
    } as unknown as KVNamespace;

    await updateCompanySettings(
      fakeKv,
      { orgId: SHARED_ORG_A },
      (fn) => asSharedTenant(SHARED_ORG_A, fn),
      { currency: "PKR", fiscalYearStart: 7, salesThreshold: 5000 },
    );

    await updateCompanySettings(
      fakeKv,
      { orgId: ENTERPRISE_ORG_B },
      (fn) => asEnterpriseTenant(ENTERPRISE_ORG_B, fn),
      { currency: "GBP", fiscalYearStart: 4, salesThreshold: 25000 },
    );

    const aSettings = await getCompanySettings(
      fakeKv,
      { orgId: SHARED_ORG_A },
      (fn) => asSharedTenant(SHARED_ORG_A, fn),
    );
    const bSettings = await getCompanySettings(
      fakeKv,
      { orgId: ENTERPRISE_ORG_B },
      (fn) => asEnterpriseTenant(ENTERPRISE_ORG_B, fn),
    );

    expect(aSettings.settings.currency).toBe("PKR");
    expect(bSettings.settings.currency).toBe("GBP");
    expect(store.has(tenantKey({ orgId: SHARED_ORG_A }, "settings"))).toBe(true);
    expect(store.has(tenantKey({ orgId: ENTERPRISE_ORG_B }, "settings"))).toBe(
      true,
    );
  });

  it("keeps each company's playbook in its own database, invisible to the other company", async () => {
    // Company A (shared database) gets one playbook.
    const savedA = await updateCompanyPlaybook(
      (fn) => asSharedTenant(SHARED_ORG_A, fn),
      SHARED_ORG_A,
      { salesTargets: "Shared A target: PKR 100000" },
    );
    expect(savedA.orgId).toBe(SHARED_ORG_A);
    expect(savedA.salesTargets).toContain("Shared A target");

    // Company B (dedicated database) gets a different one, with the same helper.
    const savedB = await updateCompanyPlaybook(
      (fn) => asEnterpriseTenant(ENTERPRISE_ORG_B, fn),
      ENTERPRISE_ORG_B,
      { salesTargets: "Enterprise B target: GBP 40000" },
    );
    expect(savedB.salesTargets).toContain("Enterprise B target");

    // Each company reads back only its own row.
    const readA = await getCompanyPlaybook(
      (fn) => asSharedTenant(SHARED_ORG_A, fn),
      SHARED_ORG_A,
    );
    const readB = await getCompanyPlaybook(
      (fn) => asEnterpriseTenant(ENTERPRISE_ORG_B, fn),
      ENTERPRISE_ORG_B,
    );
    expect(readA.salesTargets).toBe(savedA.salesTargets);
    expect(readA.salesTargets).not.toContain("Enterprise B");

    // Removing the WHERE clause still returns only the caller's rows: RLS is
    // the boundary, not the query.
    const rows = await asSharedTenant(SHARED_ORG_A, async (db) => {
      const res = await db.query<{ org_id: string; sales_targets: string }>(
        `SELECT org_id, sales_targets FROM company_playbook`,
      );
      return res.rows;
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.org_id === SHARED_ORG_A)).toBe(true);
  });
});
