import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedInventoryOrg } from "../scripts/seed";
import {
  InventoryConflictError,
  InventoryTargetNotFoundError,
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  getInventoryKpis,
  getPurchaseOrder,
  getReorderFormOptions,
  listPurchaseOrders,
  listStock,
  listSuppliers,
  receivePurchaseOrder,
  recordStockMovement,
} from "../src/inventory-queries";
import { createMigratedTestPg, type TestPgHandle } from "./pglite-helper";

let handle: TestPgHandle;
const ORG_A = "org_alpha_inv";

beforeAll(async () => {
  handle = await createMigratedTestPg();
  await seedInventoryOrg(handle.db, ORG_A, "primary");
});

afterAll(async () => {
  await handle.close();
});

describe("Core Stockroom Inventory queries and transactions", () => {
  it("lists stock with low-stock filtering and supplier info", async () => {
    const all = await handle.asTenant(ORG_A, (tx) =>
      listStock(tx, { limit: 25, offset: 0 }),
    );
    expect(all.total).toBe(6);

    const low = await handle.asTenant(ORG_A, (tx) =>
      listStock(tx, { lowStockOnly: true, limit: 25, offset: 0 }),
    );
    expect(low.items.length).toBeGreaterThanOrEqual(3);
    expect(low.items.every((i) => i.stock_status !== "ok")).toBe(true);
  });

  it("records stock movements atomically and rejects negative resulting stock", async () => {
    const suppliers = await handle.asTenant(ORG_A, (tx) => listSuppliers(tx));
    expect(suppliers.length).toBe(3);

    const stock = await handle.asTenant(ORG_A, (tx) =>
      listStock(tx, { limit: 10, offset: 0 }),
    );
    const target = stock.items.find((i) => i.sku === "PKG-TAPE-HD")!;

    const adj = await handle.asTenant(ORG_A, (tx) =>
      recordStockMovement(tx, ORG_A, "usr_1", {
        productId: target.id,
        movementType: "adjustment",
        quantityDelta: -3,
        notes: "Damaged rolls",
      }),
    );
    expect(adj.newOnHand).toBe(target.on_hand - 3);

    await expect(
      handle.asTenant(ORG_A, (tx) =>
        recordStockMovement(tx, ORG_A, "usr_1", {
          productId: target.id,
          movementType: "sale",
          quantityDelta: -9999,
          notes: "Too many",
        }),
      ),
    ).rejects.toThrow(InventoryConflictError);
  });

  it("runs full PO lifecycle: create -> approve -> receive increments stock", async () => {
    const opts = await handle.asTenant(ORG_A, (tx) => getReorderFormOptions(tx));
    const supplier = opts.suppliers[0]!;
    const prod = opts.products.find((p) => p.supplierId === supplier.id)!;
    const beforeAvail = prod.available;

    const created = await handle.asTenant(ORG_A, (tx) =>
      createPurchaseOrder(tx, ORG_A, "usr_staff", {
        supplierId: supplier.id,
        notes: "Urgent restock",
        items: [{ productId: prod.id, quantity: 25 }],
      }),
    );
    expect(created.order.status).toBe("submitted");
    expect(created.items).toHaveLength(1);

    // Cannot receive before approval
    await expect(
      handle.asTenant(ORG_A, (tx) =>
        receivePurchaseOrder(tx, ORG_A, "usr_staff", created.order.id),
      ),
    ).rejects.toThrow(InventoryConflictError);

    const approved = await handle.asTenant(ORG_A, (tx) =>
      approvePurchaseOrder(tx, "usr_mgr", created.order.id),
    );
    expect(approved.order.status).toBe("approved");
    expect(approved.order.approved_by).toBe("usr_mgr");

    const received = await handle.asTenant(ORG_A, (tx) =>
      receivePurchaseOrder(tx, ORG_A, "usr_staff", created.order.id),
    );
    expect(received.order.status).toBe("received");

    const afterStock = await handle.asTenant(ORG_A, (tx) =>
      listStock(tx, { limit: 25, offset: 0 }),
    );
    const updatedProd = afterStock.items.find((p) => p.id === prod.id)!;
    expect(updatedProd.available).toBe(beforeAvail + 25);
  });

  it("cancels submitted POs and computes KPIs", async () => {
    const list = await handle.asTenant(ORG_A, (tx) =>
      listPurchaseOrders(tx, { status: "submitted", limit: 10, offset: 0 }),
    );
    const seededPo = list.orders[0]!;
    const detail = await handle.asTenant(ORG_A, (tx) =>
      getPurchaseOrder(tx, seededPo.id),
    );
    expect(detail.order.id).toBe(seededPo.id);

    const cancelled = await handle.asTenant(ORG_A, (tx) =>
      cancelPurchaseOrder(tx, seededPo.id),
    );
    expect(cancelled.order.status).toBe("cancelled");

    await expect(
      handle.asTenant(ORG_A, (tx) => getPurchaseOrder(tx, "po_missing")),
    ).rejects.toThrow(InventoryTargetNotFoundError);

    const kpis = await handle.asTenant(ORG_A, (tx) => getInventoryKpis(tx));
    expect(kpis.totalSkus).toBe(6);
    expect(kpis.byCategory.length).toBeGreaterThanOrEqual(2);
  });
});
