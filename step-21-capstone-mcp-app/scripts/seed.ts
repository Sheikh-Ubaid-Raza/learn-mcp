import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  runInTenantTransaction,
  withPgClient,
  type QueryExecutor,
} from "../src/db";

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
 * Seeds realistic Stockroom Inventory data (suppliers, products, stock movements,
 * purchase orders, and company playbook) for one organization inside a single
 * tenant transaction. Safe to re-run (idempotent).
 */
export async function seedInventoryOrg(
  db: QueryExecutor,
  targetOrgId: string,
  variant: "primary" | "secondary" = "primary",
): Promise<{
  suppliers: number;
  products: number;
  movements: number;
  purchaseOrders: number;
}> {
  const orgId = targetOrgId.trim();
  if (!orgId) {
    throw new Error("Target org_id must not be empty.");
  }

  const prefix = orgId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 18);

  const suppliers =
    variant === "primary"
      ? [
          {
            id: `${prefix}_sup_apex`,
            name: "Apex Packaging Supply",
            email: "orders@apexpkg.example",
            lead: 4,
            terms: "Net 30, free freight over $400",
            notes: "Primary shipping cartons and waterproof labels.",
          },
          {
            id: `${prefix}_sup_beacon`,
            name: "Beacon Hardware Co",
            email: "sales@beaconhw.example",
            lead: 7,
            terms: "Net 15, 2% early-pay discount",
            notes: "Barcode scanners and thermal printers.",
          },
          {
            id: `${prefix}_sup_crescent`,
            name: "Crescent Tape & Seal",
            email: "desk@crescentseal.example",
            lead: 3,
            terms: "Prepaid or Net 30",
            notes: "Packing tape and pallet wrap.",
          },
        ]
      : [
          {
            id: `${prefix}_sup_delta`,
            name: "Delta Cold Chain",
            email: "orders@deltacold.example",
            lead: 5,
            terms: "Net 30",
            notes: "Insulated liners and gel packs.",
          },
          {
            id: `${prefix}_sup_echo`,
            name: "Echo Logistics Gear",
            email: "supply@echogear.example",
            lead: 6,
            terms: "Net 45",
            notes: "Handheld terminals and safety vests.",
          },
        ];

  const products =
    variant === "primary"
      ? [
          {
            id: `${prefix}_prd_box_m`,
            sku: "PKG-BOX-M",
            name: "Corrugated Shipping Box 12x10x8",
            category: "Packaging",
            supplierId: suppliers[0]!.id,
            costCents: 145,
            reorderPoint: 120,
            reorderQty: 250,
            onHand: 85,
            reserved: 15,
          },
          {
            id: `${prefix}_prd_lbl_wp`,
            sku: "LBL-WP-4X6",
            name: "Waterproof Thermal Shipping Labels (4x6 Roll)",
            category: "Labels",
            supplierId: suppliers[0]!.id,
            costCents: 1290,
            reorderPoint: 20,
            reorderQty: 40,
            onHand: 14,
            reserved: 2,
          },
          {
            id: `${prefix}_prd_scan_bt`,
            sku: "HW-SCAN-BT",
            name: "Wireless Bluetooth Barcode Scanner",
            category: "Hardware",
            supplierId: suppliers[1]!.id,
            costCents: 6800,
            reorderPoint: 5,
            reorderQty: 10,
            onHand: 3,
            reserved: 0,
          },
          {
            id: `${prefix}_prd_prn_th`,
            sku: "HW-PRN-4X6",
            name: "Direct Thermal Label Printer",
            category: "Hardware",
            supplierId: suppliers[1]!.id,
            costCents: 14500,
            reorderPoint: 2,
            reorderQty: 4,
            onHand: 6,
            reserved: 1,
          },
          {
            id: `${prefix}_prd_tape_hd`,
            sku: "PKG-TAPE-HD",
            name: "Heavy-Duty Packing Tape 2in (36-Pack)",
            category: "Packaging",
            supplierId: suppliers[2]!.id,
            costCents: 3800,
            reorderPoint: 15,
            reorderQty: 30,
            onHand: 28,
            reserved: 4,
          },
          {
            id: `${prefix}_prd_wrap_pl`,
            sku: "PKG-WRAP-18",
            name: "Stretch Pallet Wrap 18in Roll",
            category: "Packaging",
            supplierId: suppliers[2]!.id,
            costCents: 1950,
            reorderPoint: 10,
            reorderQty: 20,
            onHand: 0,
            reserved: 0,
          },
        ]
      : [
          {
            id: `${prefix}_prd_liner`,
            sku: "COLD-LINER-L",
            name: "Insulated Thermal Box Liner",
            category: "Cold Chain",
            supplierId: suppliers[0]!.id,
            costCents: 420,
            reorderPoint: 50,
            reorderQty: 100,
            onHand: 30,
            reserved: 5,
          },
          {
            id: `${prefix}_prd_vest`,
            sku: "SAFE-VEST-HI",
            name: "High-Visibility Warehouse Vest",
            category: "Safety",
            supplierId: suppliers[1]!.id,
            costCents: 1150,
            reorderPoint: 10,
            reorderQty: 25,
            onHand: 22,
            reserved: 0,
          },
        ];

  return runInTenantTransaction(db, orgId, async (tx) => {
    let supplierCount = 0;
    for (const s of suppliers) {
      const r = await tx.query(
        `INSERT INTO suppliers (id, org_id, name, contact_email, lead_time_days, payment_terms, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [s.id, orgId, s.name, s.email, s.lead, s.terms, s.notes],
      );
      supplierCount += r.rowCount ?? 0;
    }

    let productCount = 0;
    let movementCount = 0;
    for (const p of products) {
      const r = await tx.query(
        `INSERT INTO products (id, org_id, sku, name, category, supplier_id, unit_cost_cents, reorder_point, reorder_quantity, on_hand, reserved)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO NOTHING`,
        [
          p.id,
          orgId,
          p.sku,
          p.name,
          p.category,
          p.supplierId,
          p.costCents,
          p.reorderPoint,
          p.reorderQty,
          p.onHand,
          p.reserved,
        ],
      );
      productCount += r.rowCount ?? 0;

      if (p.onHand > 0) {
        const mr = await tx.query(
          `INSERT INTO stock_movements (id, org_id, product_id, movement_type, quantity_delta, reference_id, notes, created_by)
           VALUES ($1, $2, $3, 'receipt', $4, 'seed_init', 'Initial seeded stock count', 'seed_script')
           ON CONFLICT (id) DO NOTHING`,
          [`${prefix}_mov_${p.sku}`, orgId, p.id, p.onHand],
        );
        movementCount += mr.rowCount ?? 0;
      }
    }

    const poId = `${prefix}_po_seed_1`;
    const firstProd = products[0]!;
    const poQty = firstProd.reorderQty;
    const poTotal = poQty * firstProd.costCents;
    const poRes = await tx.query(
      `INSERT INTO purchase_orders (id, org_id, supplier_id, status, notes, total_cents, created_by)
       VALUES ($1, $2, $3, 'submitted', 'Seeded open reorder awaiting manager approval', $4, 'seed_script')
       ON CONFLICT (id) DO NOTHING`,
      [poId, orgId, firstProd.supplierId, poTotal],
    );
    if ((poRes.rowCount ?? 0) > 0) {
      await tx.query(
        `INSERT INTO purchase_order_items (id, org_id, po_id, product_id, quantity, unit_cost_cents)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [`${prefix}_poi_seed_1`, orgId, poId, firstProd.id, poQty, firstProd.costCents],
      );
    }

    await tx.query(
      `INSERT INTO company_playbooks (org_id, reorder_policy, approvers_note, preferred_lead_buffer_days, updated_by)
       VALUES ($1, $2, $3, 2, 'seed_script')
       ON CONFLICT (org_id) DO NOTHING`,
      [
        orgId,
        "Reorder whenever available stock (on_hand - reserved) <= reorder_point. Prefer Apex Packaging orders over $400 for free freight.",
        "Warehouse staff stage PO drafts; Operations Manager approves POs over $250 before receiving.",
      ],
    );

    return {
      suppliers: supplierCount,
      products: productCount,
      movements: movementCount,
      purchaseOrders: poRes.rowCount ?? 0,
    };
  });
}

async function main() {
  const args = process.argv.slice(2);
  const orgIndex = args.indexOf("--org");
  const orgId = orgIndex !== -1 ? args[orgIndex + 1] : undefined;
  const variant = args.includes("--secondary") ? "secondary" : "primary";

  if (!orgId) {
    throw new Error("Usage: npm run db:seed:prod -- --org <ORGANIZATION_ID> [--secondary]");
  }

  const databaseUrl = await loadDatabaseUrl();
  const counts = await withPgClient(databaseUrl, (db) =>
    seedInventoryOrg(db, orgId, variant),
  );
  console.log(
    `Seeded ${orgId} (${variant}): suppliers=${counts.suppliers}, products=${counts.products}, movements=${counts.movements}, purchaseOrders=${counts.purchaseOrders}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
