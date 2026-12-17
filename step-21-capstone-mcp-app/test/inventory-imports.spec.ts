import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedInventoryOrg } from "../scripts/seed";
import {
  MAX_IMPORT_ROWS,
  buildImportBatches,
  createImportId,
  getImportStatus,
  insertImportRecord,
  parseInventoryCsv,
} from "../src/inventory-imports";
import { createMigratedTestPg, type TestPgHandle } from "./pglite-helper";

let handle: TestPgHandle;
const ORG_A = "org_alpha_imp";

beforeAll(async () => {
  handle = await createMigratedTestPg();
  await seedInventoryOrg(handle.db, ORG_A, "primary");
});

afterAll(async () => {
  await handle.close();
});

describe("Extra 4: Bounded CSV inventory imports and failed-row reporting", () => {
  it("parses valid rows, reports invalid rows, and enforces row bounds", () => {
    const csv = [
      "sku,on_hand,notes",
      "PKG-BOX-M,150,Cycle count",
      "PKG-TAPE-HD,-5,Negative invalid",
      ",10,Missing SKU",
    ].join("\n");

    const parsed = parseInventoryCsv("stock_counts", csv);
    expect(parsed.totalRows).toBe(3);
    expect(parsed.valid).toHaveLength(1);
    expect(parsed.invalid).toHaveLength(2);
    expect(parsed.invalid[0]!.rowNumber).toBe(3);

    const tooMany = ["sku,on_hand", ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `SKU-${i},10`)].join("\n");
    expect(() => parseInventoryCsv("stock_counts", tooMany)).toThrow(/exceeding the free-tier bound/);
  });

  it("records import status and error summary under tenant RLS", async () => {
    const importId = createImportId();
    const parsed = parseInventoryCsv(
      "supplier_prices",
      "sku,unit_cost_cents\nPKG-BOX-M,155\nBAD-SKU,notanumber",
    );
    const batches = buildImportBatches(
      importId,
      "supplier_prices",
      { orgId: ORG_A, userId: "usr_1", requestId: "req_1" },
      parsed.valid,
    );
    expect(batches).toHaveLength(1);

    await handle.asTenant(ORG_A, (tx) =>
      insertImportRecord(
        tx,
        ORG_A,
        "usr_1",
        importId,
        "supplier_prices",
        parsed.totalRows,
        parsed.invalid,
        batches.length,
      ),
    );

    const status = await handle.asTenant(ORG_A, (tx) => getImportStatus(tx, importId));
    expect(status).not.toBeNull();
    expect(status!.status).toBe("queued");
    expect(status!.failedRows).toBe(1);
    expect(status!.errors[0]!.rowNumber).toBe(3);
  });
});
