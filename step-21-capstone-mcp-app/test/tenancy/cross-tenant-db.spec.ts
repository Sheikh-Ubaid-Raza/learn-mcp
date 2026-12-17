import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { embedInventoryOrg } from "../../scripts/embed";
import { seedInventoryOrg } from "../../scripts/seed";
import { readCompanyPlaybook, updateCompanyPlaybook } from "../../src/company-playbook";
import { createImportId, getImportStatus, insertImportRecord } from "../../src/inventory-imports";
import {
  InventoryTargetNotFoundError,
  createPurchaseOrder,
  getPurchaseOrder,
  listPurchaseOrders,
  listStock,
  listSuppliers,
} from "../../src/inventory-queries";
import { findProductsByMeaning, searchSupplierTerms } from "../../src/policy-search";
import { createMigratedTestPg, type TestPgHandle } from "../pglite-helper";

let handle: TestPgHandle;
const ORG_A = "org_iso_alpha";
const ORG_B = "org_iso_beta";

beforeAll(async () => {
  handle = await createMigratedTestPg();
  await seedInventoryOrg(handle.db, ORG_A, "primary");
  await seedInventoryOrg(handle.db, ORG_B, "secondary");
  await embedInventoryOrg(handle.db, ORG_A, { mode: "test" });
  await embedInventoryOrg(handle.db, ORG_B, { mode: "test" });
});

afterAll(async () => {
  await handle.close();
});

describe("Cross-tenant database isolation (RLS)", () => {
  it("isolates suppliers, products, purchase orders, vectors, playbooks, and imports", async () => {
    const supA = await handle.asTenant(ORG_A, (tx) => listSuppliers(tx));
    const supB = await handle.asTenant(ORG_B, (tx) => listSuppliers(tx));
    expect(supA.map((s) => s.name)).not.toContain("Delta Cold Chain");
    expect(supB.map((s) => s.name)).not.toContain("Apex Packaging Supply");

    const stockA = await handle.asTenant(ORG_A, (tx) =>
      listStock(tx, { limit: 50, offset: 0 }),
    );
    const stockB = await handle.asTenant(ORG_B, (tx) =>
      listStock(tx, { limit: 50, offset: 0 }),
    );
    expect(stockA.items.some((i) => i.sku === "COLD-LINER-L")).toBe(false);
    expect(stockB.items.some((i) => i.sku === "PKG-BOX-M")).toBe(false);

    // Company A cannot read Company B's purchase order by ID
    const poBList = await handle.asTenant(ORG_B, (tx) =>
      listPurchaseOrders(tx, { limit: 10, offset: 0 }),
    );
    const poBId = poBList.orders[0]!.id;
    await expect(
      handle.asTenant(ORG_A, (tx) => getPurchaseOrder(tx, poBId)),
    ).rejects.toThrow(InventoryTargetNotFoundError);

    // Company A cannot create a PO against Company B's supplier or product
    await expect(
      handle.asTenant(ORG_A, (tx) =>
        createPurchaseOrder(tx, ORG_A, "usr_a", {
          supplierId: supB[0]!.id,
          notes: "Cross-tenant attempt",
          items: [{ productId: stockB.items[0]!.id, quantity: 5 }],
        }),
      ),
    ).rejects.toThrow(InventoryTargetNotFoundError);

    // Vector search only returns caller's products/passages
    const vecB = await handle.asTenant(ORG_B, (tx) =>
      findProductsByMeaning(tx, { query: "shipping box", limit: 10 }, { mode: "test" }),
    );
    expect(vecB.every((p) => !p.sku.startsWith("PKG-"))).toBe(true);

    const docsB = await handle.asTenant(ORG_B, (tx) =>
      searchSupplierTerms(tx, { query: "Apex Packaging", limit: 5 }, { mode: "test" }, 0.01),
    );
    expect(docsB.citations.every((c) => !c.documentId.includes(ORG_A.slice(0, 10)))).toBe(true);

    // Playbooks stay isolated
    await handle.asTenant(ORG_A, (tx) =>
      updateCompanyPlaybook(
        tx,
        { orgId: ORG_A, userId: "mgr_a" },
        { reorderPolicy: "Alpha secret policy" },
      ),
    );
    const pbB = await handle.asTenant(ORG_B, (tx) => readCompanyPlaybook(tx, ORG_B));
    expect(pbB.reorderPolicy).not.toContain("Alpha secret policy");

    // Imports stay isolated
    const impId = createImportId();
    await handle.asTenant(ORG_A, (tx) =>
      insertImportRecord(tx, ORG_A, "usr_a", impId, "stock_counts", 1, [], 0),
    );
    const impFromB = await handle.asTenant(ORG_B, (tx) => getImportStatus(tx, impId));
    expect(impFromB).toBeNull();
  });
});
