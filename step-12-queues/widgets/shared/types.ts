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
