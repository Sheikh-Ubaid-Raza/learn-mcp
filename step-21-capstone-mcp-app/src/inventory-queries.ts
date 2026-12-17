import { z } from "zod";
import type { QueryExecutor, QueryResultRow } from "./db";

export class InventoryTargetNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InventoryTargetNotFoundError";
  }
}

export class InventoryConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InventoryConflictError";
  }
}

export const PoStatusSchema = z.enum([
  "draft",
  "submitted",
  "approved",
  "received",
  "cancelled",
]);
export type PoStatus = z.infer<typeof PoStatusSchema>;

export const MovementTypeSchema = z.enum([
  "receipt",
  "adjustment",
  "sale",
  "return",
]);
export type MovementType = z.infer<typeof MovementTypeSchema>;

export const ListStockInputSchema = z.object({
  lowStockOnly: z
    .boolean()
    .optional()
    .describe("When true, return only items where available stock is at or below the reorder point."),
  category: z
    .string()
    .trim()
    .max(64)
    .optional()
    .describe("Optional product category filter."),
  supplierId: z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe("Optional supplier ID filter."),
  limit: z.number().int().min(1).max(100).default(25),
  offset: z.number().int().min(0).max(5000).default(0),
});

export const RecordStockMovementInputSchema = z.object({
  productId: z.string().trim().min(1).max(80),
  movementType: MovementTypeSchema,
  quantityDelta: z
    .number()
    .int()
    .refine((n) => n !== 0, "quantityDelta must be non-zero.")
    .refine((n) => Math.abs(n) <= 100_000, "quantityDelta exceeds single-movement bound (100,000)."),
  referenceId: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(400).default(""),
});

export const ListPurchaseOrdersInputSchema = z.object({
  status: PoStatusSchema.optional().describe("Filter by purchase order status."),
  supplierId: z.string().trim().max(80).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).max(5000).default(0),
});

export const GetPurchaseOrderInputSchema = z.object({
  poId: z.string().trim().min(1).max(80),
});

export const PurchaseOrderLineInputSchema = z.object({
  productId: z.string().trim().min(1).max(80),
  quantity: z.number().int().min(1).max(100_000),
});

export const CreatePurchaseOrderInputSchema = z.object({
  supplierId: z.string().trim().min(1).max(80),
  notes: z.string().trim().max(400).default(""),
  items: z.array(PurchaseOrderLineInputSchema).min(1).max(25),
});

export const PoActionInputSchema = z.object({
  poId: z.string().trim().min(1).max(80),
  notes: z.string().trim().max(400).optional(),
});

export interface StockItemRow extends QueryResultRow {
  id: string;
  sku: string;
  name: string;
  category: string;
  supplier_id: string;
  supplier_name: string;
  unit_cost_cents: number;
  reorder_point: number;
  reorder_quantity: number;
  on_hand: number;
  reserved: number;
  available: number;
  stock_status: "out" | "low" | "ok";
  stock_value_cents: number;
}

export interface SupplierRow extends QueryResultRow {
  id: string;
  name: string;
  contact_email: string | null;
  lead_time_days: number;
  payment_terms: string;
  notes: string;
}

export interface PurchaseOrderSummaryRow extends QueryResultRow {
  id: string;
  supplier_id: string;
  supplier_name: string;
  status: PoStatus;
  notes: string;
  total_cents: number;
  item_count: number;
  created_by: string;
  approved_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PurchaseOrderLineRow extends QueryResultRow {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  quantity: number;
  unit_cost_cents: number;
  line_total_cents: number;
}

export interface PurchaseOrderDetail {
  order: PurchaseOrderSummaryRow;
  items: PurchaseOrderLineRow[];
}

export interface InventoryKpiBreakdown {
  category: string;
  skuCount: number;
  totalUnits: number;
  valueCents: number;
  lowStockCount: number;
}

export interface InventoryKpis {
  totalSkus: number;
  totalUnitsOnHand: number;
  totalInventoryValueCents: number;
  lowStockCount: number;
  outOfStockCount: number;
  openPoCount: number;
  openPoValueCents: number;
  byCategory: InventoryKpiBreakdown[];
}

export async function listStock(
  db: QueryExecutor,
  input: z.infer<typeof ListStockInputSchema>,
): Promise<{ items: StockItemRow[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (input.lowStockOnly) {
    conditions.push("(p.on_hand - p.reserved) <= p.reorder_point");
  }
  if (input.category) {
    params.push(input.category);
    conditions.push(`LOWER(p.category) = LOWER($${params.length})`);
  }
  if (input.supplierId) {
    params.push(input.supplierId);
    conditions.push(`p.supplier_id = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const countResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM products p ${where}`,
    params,
  );

  params.push(input.limit, input.offset);
  const rowsResult = await db.query<StockItemRow>(
    `SELECT
       p.id,
       p.sku,
       p.name,
       p.category,
       p.supplier_id,
       s.name AS supplier_name,
       p.unit_cost_cents,
       p.reorder_point,
       p.reorder_quantity,
       p.on_hand,
       p.reserved,
       (p.on_hand - p.reserved)::int AS available,
       CASE
         WHEN p.on_hand = 0 THEN 'out'
         WHEN (p.on_hand - p.reserved) <= p.reorder_point THEN 'low'
         ELSE 'ok'
       END AS stock_status,
       (p.on_hand * p.unit_cost_cents)::int AS stock_value_cents
     FROM products p
     JOIN suppliers s ON s.id = p.supplier_id
     ${where}
     ORDER BY
       CASE WHEN p.on_hand = 0 THEN 0 WHEN (p.on_hand - p.reserved) <= p.reorder_point THEN 1 ELSE 2 END,
       p.sku ASC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    items: rowsResult.rows,
    total: countResult.rows[0]?.total ?? 0,
  };
}

export async function listSuppliers(db: QueryExecutor): Promise<SupplierRow[]> {
  const res = await db.query<SupplierRow>(
    `SELECT id, name, contact_email, lead_time_days, payment_terms, notes
     FROM suppliers
     ORDER BY name ASC`,
  );
  return res.rows;
}

export async function recordStockMovement(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  input: z.infer<typeof RecordStockMovementInputSchema>,
): Promise<{
  movementId: string;
  productId: string;
  sku: string;
  previousOnHand: number;
  newOnHand: number;
}> {
  const locked = await db.query<{ id: string; sku: string; on_hand: number }>(
    `SELECT id, sku, on_hand FROM products WHERE id = $1 FOR UPDATE`,
    [input.productId],
  );
  const product = locked.rows[0];
  if (!product) {
    throw new InventoryTargetNotFoundError(
      `Product "${input.productId}" was not found in this company.`,
    );
  }

  const nextOnHand = product.on_hand + input.quantityDelta;
  if (nextOnHand < 0) {
    throw new InventoryConflictError(
      `Cannot adjust ${product.sku} by ${input.quantityDelta}: on_hand (${product.on_hand}) would become negative.`,
    );
  }

  await db.query(
    `UPDATE products SET on_hand = $1, updated_at = now() WHERE id = $2`,
    [nextOnHand, product.id],
  );

  const movementId = `mov_${crypto.randomUUID().slice(0, 12)}`;
  await db.query(
    `INSERT INTO stock_movements (id, org_id, product_id, movement_type, quantity_delta, reference_id, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      movementId,
      orgId,
      product.id,
      input.movementType,
      input.quantityDelta,
      input.referenceId ?? null,
      input.notes,
      userId,
    ],
  );

  return {
    movementId,
    productId: product.id,
    sku: product.sku,
    previousOnHand: product.on_hand,
    newOnHand: nextOnHand,
  };
}

export async function listPurchaseOrders(
  db: QueryExecutor,
  input: z.infer<typeof ListPurchaseOrdersInputSchema>,
): Promise<{ orders: PurchaseOrderSummaryRow[]; total: number }> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (input.status) {
    params.push(input.status);
    conditions.push(`po.status = $${params.length}`);
  }
  if (input.supplierId) {
    params.push(input.supplierId);
    conditions.push(`po.supplier_id = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const countResult = await db.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM purchase_orders po ${where}`,
    params,
  );

  params.push(input.limit, input.offset);
  const rowsResult = await db.query<PurchaseOrderSummaryRow>(
    `SELECT
       po.id,
       po.supplier_id,
       s.name AS supplier_name,
       po.status,
       po.notes,
       po.total_cents,
       (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.po_id = po.id) AS item_count,
       po.created_by,
       po.approved_by,
       po.created_at::text,
       po.updated_at::text
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     ${where}
     ORDER BY po.created_at DESC, po.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    orders: rowsResult.rows,
    total: countResult.rows[0]?.total ?? 0,
  };
}

export async function getPurchaseOrder(
  db: QueryExecutor,
  poId: string,
): Promise<PurchaseOrderDetail> {
  const orderRes = await db.query<PurchaseOrderSummaryRow>(
    `SELECT
       po.id,
       po.supplier_id,
       s.name AS supplier_name,
       po.status,
       po.notes,
       po.total_cents,
       (SELECT COUNT(*)::int FROM purchase_order_items poi WHERE poi.po_id = po.id) AS item_count,
       po.created_by,
       po.approved_by,
       po.created_at::text,
       po.updated_at::text
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     WHERE po.id = $1
     LIMIT 1`,
    [poId],
  );
  const order = orderRes.rows[0];
  if (!order) {
    throw new InventoryTargetNotFoundError(
      `Purchase order "${poId}" was not found in this company.`,
    );
  }

  const itemsRes = await db.query<PurchaseOrderLineRow>(
    `SELECT
       poi.id,
       poi.product_id,
       p.sku,
       p.name AS product_name,
       poi.quantity,
       poi.unit_cost_cents,
       (poi.quantity * poi.unit_cost_cents)::int AS line_total_cents
     FROM purchase_order_items poi
     JOIN products p ON p.id = poi.product_id
     WHERE poi.po_id = $1
     ORDER BY p.sku ASC`,
    [poId],
  );

  return { order, items: itemsRes.rows };
}

export async function createPurchaseOrder(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  input: z.infer<typeof CreatePurchaseOrderInputSchema>,
  poIdOverride?: string,
): Promise<PurchaseOrderDetail> {
  const supplierRes = await db.query<{ id: string }>(
    `SELECT id FROM suppliers WHERE id = $1 LIMIT 1`,
    [input.supplierId],
  );
  if (!supplierRes.rows[0]) {
    throw new InventoryTargetNotFoundError(
      `Supplier "${input.supplierId}" was not found in this company.`,
    );
  }

  const mergedQuantities = new Map<string, number>();
  for (const line of input.items) {
    mergedQuantities.set(
      line.productId,
      (mergedQuantities.get(line.productId) ?? 0) + line.quantity,
    );
  }

  const productIds = Array.from(mergedQuantities.keys());
  const productsRes = await db.query<{
    id: string;
    supplier_id: string;
    unit_cost_cents: number;
  }>(
    `SELECT id, supplier_id, unit_cost_cents
     FROM products
     WHERE id = ANY($1::text[])`,
    [productIds],
  );

  const productMap = new Map(productsRes.rows.map((p) => [p.id, p]));
  for (const pid of productIds) {
    if (!productMap.has(pid)) {
      throw new InventoryTargetNotFoundError(
        `Product "${pid}" was not found in this company.`,
      );
    }
  }

  let totalCents = 0;
  for (const [pid, qty] of mergedQuantities.entries()) {
    const product = productMap.get(pid)!;
    totalCents += product.unit_cost_cents * qty;
  }

  const poId = poIdOverride ?? `po_${crypto.randomUUID().slice(0, 12)}`;
  await db.query(
    `INSERT INTO purchase_orders (id, org_id, supplier_id, status, notes, total_cents, created_by)
     VALUES ($1, $2, $3, 'submitted', $4, $5, $6)`,
    [poId, orgId, input.supplierId, input.notes, totalCents, userId],
  );

  for (const [pid, qty] of mergedQuantities.entries()) {
    const product = productMap.get(pid)!;
    await db.query(
      `INSERT INTO purchase_order_items (id, org_id, po_id, product_id, quantity, unit_cost_cents)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `poi_${crypto.randomUUID().slice(0, 12)}`,
        orgId,
        poId,
        pid,
        qty,
        product.unit_cost_cents,
      ],
    );
  }

  return getPurchaseOrder(db, poId);
}

export async function approvePurchaseOrder(
  db: QueryExecutor,
  userId: string,
  poId: string,
): Promise<PurchaseOrderDetail> {
  const res = await db.query<{ id: string; status: PoStatus }>(
    `SELECT id, status FROM purchase_orders WHERE id = $1 FOR UPDATE`,
    [poId],
  );
  const po = res.rows[0];
  if (!po) {
    throw new InventoryTargetNotFoundError(
      `Purchase order "${poId}" was not found in this company.`,
    );
  }
  if (po.status !== "submitted") {
    throw new InventoryConflictError(
      `Purchase order "${poId}" is "${po.status}" and can only be approved when "submitted".`,
    );
  }

  await db.query(
    `UPDATE purchase_orders
     SET status = 'approved', approved_by = $1, updated_at = now()
     WHERE id = $2`,
    [userId, poId],
  );

  return getPurchaseOrder(db, poId);
}

export async function receivePurchaseOrder(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  poId: string,
): Promise<PurchaseOrderDetail> {
  const res = await db.query<{ id: string; status: PoStatus }>(
    `SELECT id, status FROM purchase_orders WHERE id = $1 FOR UPDATE`,
    [poId],
  );
  const po = res.rows[0];
  if (!po) {
    throw new InventoryTargetNotFoundError(
      `Purchase order "${poId}" was not found in this company.`,
    );
  }
  if (po.status !== "approved") {
    throw new InventoryConflictError(
      `Purchase order "${poId}" is "${po.status}" and must be "approved" before receiving stock.`,
    );
  }

  const itemsRes = await db.query<{ product_id: string; quantity: number }>(
    `SELECT product_id, quantity FROM purchase_order_items WHERE po_id = $1`,
    [poId],
  );

  for (const item of itemsRes.rows) {
    await db.query(
      `UPDATE products
       SET on_hand = on_hand + $1, updated_at = now()
       WHERE id = $2`,
      [item.quantity, item.product_id],
    );
    await db.query(
      `INSERT INTO stock_movements (id, org_id, product_id, movement_type, quantity_delta, reference_id, notes, created_by)
       VALUES ($1, $2, $3, 'receipt', $4, $5, $6, $7)`,
      [
        `mov_${crypto.randomUUID().slice(0, 12)}`,
        orgId,
        item.product_id,
        item.quantity,
        poId,
        `Received via ${poId}`,
        userId,
      ],
    );
  }

  await db.query(
    `UPDATE purchase_orders SET status = 'received', updated_at = now() WHERE id = $1`,
    [poId],
  );

  return getPurchaseOrder(db, poId);
}

export async function cancelPurchaseOrder(
  db: QueryExecutor,
  poId: string,
): Promise<PurchaseOrderDetail> {
  const res = await db.query<{ id: string; status: PoStatus }>(
    `SELECT id, status FROM purchase_orders WHERE id = $1 FOR UPDATE`,
    [poId],
  );
  const po = res.rows[0];
  if (!po) {
    throw new InventoryTargetNotFoundError(
      `Purchase order "${poId}" was not found in this company.`,
    );
  }
  if (!["draft", "submitted"].includes(po.status)) {
    throw new InventoryConflictError(
      `Purchase order "${poId}" is "${po.status}" and cannot be cancelled.`,
    );
  }

  await db.query(
    `UPDATE purchase_orders SET status = 'cancelled', updated_at = now() WHERE id = $1`,
    [poId],
  );

  return getPurchaseOrder(db, poId);
}

export async function getReorderFormOptions(db: QueryExecutor): Promise<{
  suppliers: Array<{ id: string; name: string; leadTimeDays: number }>;
  products: Array<{
    id: string;
    sku: string;
    name: string;
    supplierId: string;
    unitCostCents: number;
    available: number;
    reorderPoint: number;
    reorderQuantity: number;
  }>;
}> {
  const suppliers = await db.query<{ id: string; name: string; lead_time_days: number }>(
    `SELECT id, name, lead_time_days FROM suppliers ORDER BY name ASC`,
  );
  const products = await db.query<{
    id: string;
    sku: string;
    name: string;
    supplier_id: string;
    unit_cost_cents: number;
    available: number;
    reorder_point: number;
    reorder_quantity: number;
  }>(
    `SELECT
       id, sku, name, supplier_id, unit_cost_cents,
       (on_hand - reserved)::int AS available,
       reorder_point, reorder_quantity
     FROM products
     ORDER BY ((on_hand - reserved) <= reorder_point) DESC, sku ASC
     LIMIT 100`,
  );

  return {
    suppliers: suppliers.rows.map((s) => ({
      id: s.id,
      name: s.name,
      leadTimeDays: s.lead_time_days,
    })),
    products: products.rows.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      supplierId: p.supplier_id,
      unitCostCents: p.unit_cost_cents,
      available: p.available,
      reorderPoint: p.reorder_point,
      reorderQuantity: p.reorder_quantity,
    })),
  };
}

export async function getInventoryKpis(db: QueryExecutor): Promise<InventoryKpis> {
  const summaryRes = await db.query<{
    total_skus: number;
    total_units: number;
    total_value_cents: number;
    low_stock_count: number;
    out_of_stock_count: number;
  }>(
    `SELECT
       COUNT(*)::int AS total_skus,
       COALESCE(SUM(on_hand), 0)::int AS total_units,
       COALESCE(SUM(on_hand * unit_cost_cents), 0)::int AS total_value_cents,
       COALESCE(SUM(CASE WHEN (on_hand - reserved) <= reorder_point THEN 1 ELSE 0 END), 0)::int AS low_stock_count,
       COALESCE(SUM(CASE WHEN on_hand = 0 THEN 1 ELSE 0 END), 0)::int AS out_of_stock_count
     FROM products`,
  );

  const poRes = await db.query<{ open_count: number; open_value_cents: number }>(
    `SELECT
       COUNT(*)::int AS open_count,
       COALESCE(SUM(total_cents), 0)::int AS open_value_cents
     FROM purchase_orders
     WHERE status IN ('draft', 'submitted', 'approved')`,
  );

  const catRes = await db.query<{
    category: string;
    sku_count: number;
    total_units: number;
    value_cents: number;
    low_stock_count: number;
  }>(
    `SELECT
       category,
       COUNT(*)::int AS sku_count,
       COALESCE(SUM(on_hand), 0)::int AS total_units,
       COALESCE(SUM(on_hand * unit_cost_cents), 0)::int AS value_cents,
       COALESCE(SUM(CASE WHEN (on_hand - reserved) <= reorder_point THEN 1 ELSE 0 END), 0)::int AS low_stock_count
     FROM products
     GROUP BY category
     ORDER BY value_cents DESC, category ASC`,
  );

  const s = summaryRes.rows[0];
  const p = poRes.rows[0];

  return {
    totalSkus: s?.total_skus ?? 0,
    totalUnitsOnHand: s?.total_units ?? 0,
    totalInventoryValueCents: s?.total_value_cents ?? 0,
    lowStockCount: s?.low_stock_count ?? 0,
    outOfStockCount: s?.out_of_stock_count ?? 0,
    openPoCount: p?.open_count ?? 0,
    openPoValueCents: p?.open_value_cents ?? 0,
    byCategory: catRes.rows.map((r) => ({
      category: r.category,
      skuCount: r.sku_count,
      totalUnits: r.total_units,
      valueCents: r.value_cents,
      lowStockCount: r.low_stock_count,
    })),
  };
}
