import type { CallToolResult } from "@modelcontextprotocol/client";

/**
 * The shapes below mirror the structuredContent the server returns. They are
 * duplicated (not imported from src/) on purpose: the widget bundle is browser
 * code and must not pull in Worker code such as node-postgres.
 */

export interface OrderRow {
  order_id: string;
  order_date: string;
  status: string;
  customer_id: string;
  customer_name: string;
  line_count: number;
  units: number;
  order_total: string;
}

export interface ListOrdersResult {
  orgId: string;
  filters: Record<string, unknown>;
  rowCount: number;
  pageTotal: string;
  rows: OrderRow[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface SalesSummaryRow {
  key: string;
  label: string;
  order_count?: number;
  units?: number;
  revenue: string;
}

export interface SalesSummaryResult {
  orgId: string;
  groupBy: "month" | "product" | "customer";
  dateFrom?: string;
  dateTo?: string;
  orderCount: number;
  totalRevenue: string;
  rowCount: number;
  rows: SalesSummaryRow[];
  note?: string;
}

export interface CreatedOrderItem {
  lineNo: number;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
}

export interface CreateOrderResult {
  orgId: string;
  orderId: string;
  customerId: string;
  customerName: string;
  orderDate: string;
  status: string;
  items: CreatedOrderItem[];
  total: string;
}

export interface OrderFormCustomer {
  customerId: string;
  name: string;
  city: string | null;
}

export interface OrderFormProduct {
  productId: string;
  name: string;
  categoryName: string;
  catalogPrice: string;
}

export interface OrderFormOptions {
  orgId: string;
  customers: OrderFormCustomer[];
  products: OrderFormProduct[];
  truncated: boolean;
  note?: string;
}

/*
 * Composable dashboard types. The server's `src/dashboard.ts` returns the
 * same shapes as `structuredContent`; keep the two in step when changing one.
 */

export interface DashboardKpiCard {
  id: string;
  label: string;
  value: string;
  detail?: string;
  tone?: "default" | "positive" | "warning";
}

export interface DashboardChartBlock {
  kind: "chart";
  title: string;
  subtitle?: string;
  currency: string;
  groupBy: "month" | "product" | "customer";
  orderCount: number;
  totalRevenue: string;
  rows: Array<{
    key: string;
    label: string;
    value: number;
    detail?: string;
  }>;
  note?: string;
}

export interface DashboardTableBlock {
  kind: "table";
  title: string;
  subtitle?: string;
  columns: Array<{
    key: string;
    label: string;
    align?: "left" | "right";
    format?: "text" | "number" | "money" | "date" | "badge" | "id";
  }>;
  rows: Array<Record<string, string | number | null>>;
  emptyText?: string;
  note?: string;
}

export interface DashboardReportBlock {
  kind: "report";
  title: string;
  subtitle?: string;
  report: {
    status: string;
    currentStep?: string | null;
    year?: number;
    reportId?: string;
    approvalStatus?: string;
    refusalReason?: string | null;
    summary?: {
      currency: string;
      totals: { orders: number; units: number; revenue: number };
      months?: Array<{ month: string; revenue: number }>;
      topProducts: Array<{ name: string; units: number; revenue: number }>;
      topCustomers?: Array<{ name: string; revenue: number }>;
    } | null;
  } | null;
  message?: string;
}

export interface DashboardFormBlock {
  kind: "form";
  title: string;
  subtitle?: string;
}

export interface DashboardKpiBlock {
  kind: "kpi";
  title?: string;
  cards: DashboardKpiCard[];
}

export type DashboardBlock =
  | DashboardKpiBlock
  | DashboardChartBlock
  | DashboardTableBlock
  | DashboardReportBlock
  | DashboardFormBlock;

export interface DashboardComposition {
  orgId: string;
  title: string;
  subtitle?: string;
  viewerRole: string;
  generatedAt: string;
  blocks: DashboardBlock[];
  notes?: string[];
  /** The validated layout, sent back to compose_dashboard on refresh. */
  layout: DashboardLayout;
}

export interface DashboardKpiLayoutBlock {
  type: "kpi";
  metrics: string[];
  dateFrom?: string;
  dateTo?: string;
}

export interface DashboardChartLayoutBlock {
  type: "chart";
  groupBy: "month" | "product" | "customer";
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

export interface DashboardTableLayoutBlock {
  type: "table";
  source: "orders" | "draft" | "imports";
  status?: "pending" | "paid" | "refunded";
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  importId?: string;
}

export interface DashboardReportLayoutBlock {
  type: "report";
  reportId?: string;
}

export interface DashboardFormLayoutBlock {
  type: "form";
}

export type DashboardLayoutBlock =
  | DashboardKpiLayoutBlock
  | DashboardChartLayoutBlock
  | DashboardTableLayoutBlock
  | DashboardReportLayoutBlock
  | DashboardFormLayoutBlock;

export interface DashboardLayout {
  title: string;
  subtitle?: string;
  blocks: DashboardLayoutBlock[];
}

/**
 * The host sends the normal MCP tool result. `structuredContent` is preferred,
 * and the text content is parsed as a fallback, so a host that drops structured
 * content still renders the widget.
 */
export function readStructured<T>(
  result: CallToolResult | null | undefined,
): T | null {
  if (!result || result.isError) {
    return null;
  }
  if (result.structuredContent) {
    return result.structuredContent as T;
  }
  const text = result.content?.find(
    (block): block is { type: "text"; text: string } =>
      block.type === "text" && typeof block.text === "string",
  )?.text;
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** A short, human-readable error from a failed tool result. */
export function readError(result: CallToolResult | null | undefined): string {
  if (!result) {
    return "The server did not answer.";
  }
  const text = result.content?.find(
    (block): block is { type: "text"; text: string } =>
      block.type === "text" && typeof block.text === "string",
  )?.text;
  return text ?? "The tool returned an error without a message.";
}
