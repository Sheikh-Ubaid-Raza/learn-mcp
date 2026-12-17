import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedTestPg, type TestPgHandle } from "./pglite-helper";

let handle: TestPgHandle;

beforeAll(async () => {
  handle = await createMigratedTestPg();
});

afterAll(async () => {
  await handle.close();
});

describe("Step 21 Neon migrations and forced RLS", () => {
  it("enables and forces RLS on every Stockroom Inventory tenant table", async () => {
    const res = await handle.db.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relkind = 'r'
         AND relname <> 'schema_migrations'
       ORDER BY relname`,
    );

    const names = res.rows.map((r) => r.relname);
    expect(names).toEqual([
      "company_playbooks",
      "document_passages",
      "inventory_imports",
      "product_embeddings",
      "products",
      "purchase_order_items",
      "purchase_orders",
      "stock_movements",
      "supplier_documents",
      "suppliers",
    ]);

    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });
});
