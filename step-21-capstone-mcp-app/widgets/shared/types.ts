export interface StockItemView {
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

export interface StockTableResult {
  orgId: string;
  total: number;
  lowStockOnly: boolean;
  items: StockItemView[];
}

export interface ReorderSupplierOption {
  id: string;
  name: string;
  leadTimeDays: number;
}

export interface ReorderProductOption {
  id: string;
  sku: string;
  name: string;
  supplierId: string;
  unitCostCents: number;
  available: number;
  reorderPoint: number;
  reorderQuantity: number;
}

export interface ReorderFormOptionsResult {
  orgId: string;
  suppliers: ReorderSupplierOption[];
  products: ReorderProductOption[];
}

export interface PoSummaryView {
  id: string;
  supplier_id: string;
  supplier_name: string;
  status: string;
  notes: string;
  total_cents: number;
  item_count: number;
  created_by: string;
  approved_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PoLineView {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  quantity: number;
  unit_cost_cents: number;
  line_total_cents: number;
}

export interface PoCardResult {
  orgId: string;
  order?: PoSummaryView;
  items?: PoLineView[];
  orders?: PoSummaryView[];
  total?: number;
}

export interface InventoryKpiCategory {
  category: string;
  skuCount: number;
  totalUnits: number;
  valueCents: number;
  lowStockCount: number;
}

export interface InventoryKpiResult {
  orgId: string;
  totalSkus: number;
  totalUnitsOnHand: number;
  totalInventoryValueCents: number;
  lowStockCount: number;
  outOfStockCount: number;
  openPoCount: number;
  openPoValueCents: number;
  byCategory: InventoryKpiCategory[];
}

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
