import { z } from "zod";
import type { QueryExecutor } from "./db";
import { getImportStatus } from "./order-imports";
import { getReportStatus } from "./sales-reports";
import {
  SalesSummaryInputSchema,
  OrderStatusSchema,
  getSalesSummary,
  listOrders,
} from "./sales-queries";
import { isAdminRole } from "./tenant";
import type { DraftView } from "./user-state";

/**
 * Step 20's server-validated dashboard composer.
 *
 * The model chooses from the library's approved widget types (KPI cards,
 * table, chart, form and report). It never sends rows or raw HTML. The server
 * validates the layout with Zod, then loads every value inside the caller's
 * tenant transaction (or from the caller's own Durable Object), omitting data
 * the caller's role may not see. An invalid layout returns text instead of a
 * widget.
 */

export const KPI_METRICS = [
  "revenue",
  "paid_orders",
  "average_order_value",
  "units",
  "top_product",
  "top_customer",
  "pending_orders",
  "threshold_gap",
  "top_customer_contact",
] as const;

export const KpiMetricSchema = z.enum(KPI_METRICS);

const IsoDateSchema = z.iso.date();
const DateRangeFields = {
  dateFrom: IsoDateSchema.optional().describe(
    "Earliest order date to include, inclusive, as YYYY-MM-DD.",
  ),
  dateTo: IsoDateSchema.optional().describe(
    "Latest order date to include, inclusive, as YYYY-MM-DD.",
  ),
};

export const DashboardKpiBlockInputSchema = z
  .strictObject({
    type: z
      .literal("kpi")
      .describe("A row of KPI cards (revenue, paid orders, average order value, units, top product or customer, pending orders, threshold gap)."),
    metrics: z
      .array(KpiMetricSchema)
      .min(1)
      .max(5)
      .describe(
        "One to five metrics: revenue, paid_orders, average_order_value, units, top_product, top_customer, pending_orders, threshold_gap, or top_customer_contact (owners and admins only).",
      ),
    ...DateRangeFields,
  });

export const DashboardChartBlockInputSchema = z
  .strictObject({
    type: z
      .literal("chart")
      .describe("A bar chart of paid revenue grouped by month, product or customer."),
    groupBy: SalesSummaryInputSchema.shape.groupBy,
    ...DateRangeFields,
    limit: z
      .number()
      .int()
      .min(1)
      .max(25)
      .optional()
      .describe("Maximum bars to show. Defaults to 12 for months and 10 otherwise."),
  });

export const DashboardTableBlockInputSchema = z.strictObject({
  type: z
    .literal("table")
    .describe("A table of orders, the caller's draft order, or the caller's recent order imports."),
  source: z
    .enum(["orders", "draft", "imports"])
    .describe(
      "orders reads the company's Neon orders; draft reads the signed-in user's Durable Object draft; imports reads that user's recent queue import status from Neon.",
    ),
  status: OrderStatusSchema.optional().describe(
    "For source orders only: filter by pending, paid or refunded.",
  ),
  ...DateRangeFields,
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("For source orders only: maximum rows (1 to 25, default 10)."),
  importId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("For source imports only: one import ID; omit to list the five most recent."),
});

export const DashboardReportBlockInputSchema = z.strictObject({
  type: z
    .literal("report")
    .describe("A sales report status and published summary when available."),
  reportId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional report ID; omit to show the five most recent reports visible to you."),
});

export const DashboardFormBlockInputSchema = z.strictObject({
  type: z
    .literal("form")
    .describe("The interactive new-order form; the user reviews and confirms before anything is saved."),
});

export const DashboardBlockInputSchema = z
  .discriminatedUnion("type", [
    DashboardKpiBlockInputSchema,
    DashboardChartBlockInputSchema,
    DashboardTableBlockInputSchema,
    DashboardReportBlockInputSchema,
    DashboardFormBlockInputSchema,
  ])
  .describe(
    "One approved widget block: kpi, chart, table, report or form. Raw HTML, unknown widget names and caller-supplied rows are rejected.",
  );

export const DashboardInputSchema = z
  .strictObject({
    title: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .describe("Short dashboard heading, for example 'Q4 2026 sales review'."),
    subtitle: z
      .string()
      .trim()
      .max(140)
      .optional()
      .describe("Optional one-line context under the heading."),
    blocks: z
      .array(DashboardBlockInputSchema)
      .min(1)
      .max(5)
      .describe(
        "One to five approved widget blocks. Choose only what the user's intent needs, for example kpi + chart + table for a quarter review.",
      ),
  });

export type DashboardInput = z.infer<typeof DashboardInputSchema>;

export const GetDashboardKpisInputSchema = z.strictObject({
  metrics: z
    .array(KpiMetricSchema)
    .min(1)
    .max(5)
    .optional()
    .describe(
      "Optional metrics to show (defaults to revenue, paid_orders, average_order_value and pending_orders). Only metrics the caller may see are returned.",
    ),
  ...DateRangeFields,
});

export type GetDashboardKpisInput = z.infer<typeof GetDashboardKpisInputSchema>;

export interface DashboardKpiCard {
  id: string;
  label: string;
  value: string;
  detail?: string;
  tone?: "default" | "positive" | "warning";
}

export type DashboardBlock =
  | { kind: "kpi"; title?: string; cards: DashboardKpiCard[] }
  | {
      kind: "chart";
      title: string;
      subtitle?: string;
      currency: string;
      groupBy: "month" | "product" | "customer";
      orderCount: number;
      totalRevenue: string;
      rows: Array<{ key: string; label: string; value: number; detail?: string }>;
      note?: string;
    }
  | {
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
  | {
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
  | { kind: "form"; title: string; subtitle?: string };

export interface DashboardComposition {
  orgId: string;
  title: string;
  subtitle?: string;
  viewerRole: string;
  generatedAt: string;
  blocks: DashboardBlock[];
  notes?: string[];
  /**
   * The validated layout the model asked for. The widget sends it back to
   * compose_dashboard when the user refreshes, so the server re-checks and
   * re-reads every value inside a fresh tenant transaction.
   */
  layout: DashboardInput;
}

export interface DashboardIntent {
  id: string;
  example: string;
  /** Model-visible tools used for this intent, in the order to call them. */
  tools: string[];
  /** Widget resources the intent should show. */
  widgets: Array<
    "dashboard" | "sales-chart" | "orders-table" | "order-form" | "task-status"
  >;
  /** Block families a composed dashboard uses for this intent. */
  blocks?: Array<"kpi" | "chart" | "table" | "report" | "form">;
  /** Skill the model should load for the full procedure, when one exists. */
  skill?: string;
}

/**
 * The ten example intents the skill and docs map to tools and widgets. Tests
 * check every tool, widget and block family named here still exists.
 */
export const DASHBOARD_INTENTS: DashboardIntent[] = [
  {
    id: "quarter-review",
    example: "How did we do last quarter?",
    tools: ["compose_dashboard"],
    widgets: ["dashboard"],
    blocks: ["kpi", "chart", "table"],
    skill: "monthly-sales-review",
  },
  {
    id: "monthly-revenue-trend",
    example: "How did our paid revenue trend across 2026, month by month?",
    tools: ["get_sales_summary"],
    widgets: ["sales-chart"],
  },
  {
    id: "top-products",
    example: "Which products made the most paid revenue?",
    tools: ["get_sales_summary"],
    widgets: ["sales-chart"],
  },
  {
    id: "top-customers",
    example: "Who are our best customers this year?",
    tools: ["compose_dashboard"],
    widgets: ["dashboard"],
    blocks: ["chart", "table"],
  },
  {
    id: "pending-orders",
    example: "Show every pending order from November 2026 so I can chase what is still open.",
    tools: ["list_orders"],
    widgets: ["orders-table"],
  },
  {
    id: "monthly-sales-review",
    example: "Prepare our monthly sales review for November 2026.",
    tools: ["get_company_settings", "get_sales_summary", "list_orders", "compose_dashboard"],
    widgets: ["dashboard", "sales-chart", "orders-table"],
    blocks: ["kpi", "chart", "table"],
    skill: "monthly-sales-review",
  },
  {
    id: "new-order-form",
    example: "Open the order form so I can enter a new order myself.",
    tools: ["open_order_form"],
    widgets: ["order-form"],
    blocks: ["form"],
  },
  {
    id: "draft-and-imports",
    example: "Show my draft order and how my recent order imports went.",
    tools: ["compose_dashboard"],
    widgets: ["dashboard"],
    blocks: ["table", "table"],
  },
  {
    id: "sales-report-status",
    example: "Start a year-end sales report for 2026 and show its status.",
    tools: ["start_sales_report", "get_report_status"],
    widgets: ["task-status", "dashboard"],
    blocks: ["report"],
  },
  {
    id: "events-and-threshold",
    example: "What are the latest company events, and are we above our sales threshold?",
    tools: ["list_recent_events", "get_dashboard_kpis"],
    widgets: ["dashboard"],
    blocks: ["kpi"],
  },
];

export type DashboardParseResult =
  | { ok: true; data: DashboardInput }
  | { ok: false; fallbackText: string };

/**
 * Validates a composition value at runtime. Anything outside the approved
 * library falls back to a short text explanation instead of a widget.
 */
export function parseDashboardInput(value: unknown): DashboardParseResult {
  const parsed = DashboardInputSchema.safeParse(value);
  if (parsed.success) {
    return { ok: true, data: parsed.data };
  }
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? issue.path.join(".") : "dashboard";
  const reason = issue?.message ?? "The composition did not match the approved widget schema.";
  return {
    ok: false,
    fallbackText:
      `Could not render a composed dashboard because ${where} was not approved (${reason}). ` +
      "Use one of the approved widget blocks (kpi, chart, table, report or form), or show the numbers as text.",
  };
}

function formatMoneyAmount(amount: number): string {
  return amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatCurrency(currency: string, amount: number): string {
  return `${currency} ${formatMoneyAmount(amount)}`;
}

async function readCompanyBasics(
  db: QueryExecutor,
  orgId: string,
): Promise<{ currency: string; salesThreshold: number }> {
  const res = await db.query<{ currency: string; sales_threshold: string | number }>(
    `SELECT currency, sales_threshold
     FROM company_settings
     WHERE org_id = $1`,
    [orgId],
  );
  const row = res.rows[0];
  const threshold = Number(row?.sales_threshold ?? 1000);
  return {
    currency: row?.currency ?? "USD",
    salesThreshold: Number.isFinite(threshold) ? threshold : 1000,
  };
}

interface PaidTotals {
  orderCount: number;
  units: number;
  revenue: number;
}

async function readPaidTotals(
  db: QueryExecutor,
  orgId: string,
  dateFrom?: string,
  dateTo?: string,
): Promise<PaidTotals> {
  const res = await db.query<{
    order_count: number;
    units: number;
    revenue: string;
  }>(
    `SELECT
       COUNT(DISTINCT o.order_id)::int AS order_count,
       COALESCE(SUM(oi.quantity), 0)::int AS units,
       ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::text AS revenue
     FROM orders o
     JOIN order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1
       AND o.status = 'paid'
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)`,
    [orgId, dateFrom ?? null, dateTo ?? null],
  );
  const row = res.rows[0];
  return {
    orderCount: row?.order_count ?? 0,
    units: row?.units ?? 0,
    revenue: Number(row?.revenue ?? 0),
  };
}

async function readPendingOrders(
  db: QueryExecutor,
  orgId: string,
  dateFrom?: string,
  dateTo?: string,
): Promise<number> {
  const res = await db.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count
     FROM orders o
     WHERE o.org_id = $1
       AND o.status = 'pending'
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)`,
    [orgId, dateFrom ?? null, dateTo ?? null],
  );
  return res.rows[0]?.count ?? 0;
}

async function buildKpiBlock(
  db: QueryExecutor,
  orgId: string,
  role: string,
  input: z.infer<typeof DashboardKpiBlockInputSchema>,
  notes: string[],
): Promise<{ kind: "kpi"; cards: DashboardKpiCard[] }> {
  const admin = isAdminRole(role);
  const metrics = [...new Set(input.metrics)];
  const basics = await readCompanyBasics(db, orgId);
  const totals = await readPaidTotals(db, orgId, input.dateFrom, input.dateTo);
  const average = totals.orderCount > 0 ? totals.revenue / totals.orderCount : 0;
  const cards: DashboardKpiCard[] = [];

  let topProduct: { label: string; revenue: string } | undefined;
  let topCustomer: { key: string; label: string; revenue: string } | undefined;

  for (const metric of metrics) {
    switch (metric) {
      case "revenue": {
        cards.push({
          id: metric,
          label: "Paid revenue",
          value: formatCurrency(basics.currency, totals.revenue),
          detail: `${totals.orderCount} paid order(s)`,
          tone: totals.revenue > 0 ? "positive" : "default",
        });
        break;
      }
      case "paid_orders": {
        cards.push({
          id: metric,
          label: "Paid orders",
          value: String(totals.orderCount),
          detail: input.dateFrom || input.dateTo ? "In this date range" : "All time",
        });
        break;
      }
      case "average_order_value": {
        cards.push({
          id: metric,
          label: "Average order value",
          value: formatCurrency(basics.currency, average),
          detail: totals.orderCount > 0 ? "Across paid orders" : "No paid orders yet",
        });
        break;
      }
      case "units": {
        cards.push({
          id: metric,
          label: "Units sold",
          value: String(totals.units),
          detail: "Units on paid orders",
        });
        break;
      }
      case "top_product": {
        if (!topProduct) {
          const summary = await getSalesSummary(db, orgId, {
            groupBy: "product",
            ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
            ...(input.dateTo ? { dateTo: input.dateTo } : {}),
            limit: 1,
          });
          topProduct = summary.rows[0]
            ? { label: summary.rows[0].label, revenue: summary.rows[0].revenue }
            : undefined;
        }
        cards.push({
          id: metric,
          label: "Top product",
          value: topProduct?.label ?? "No paid products",
          detail: topProduct
            ? `${formatCurrency(basics.currency, Number(topProduct.revenue))} revenue`
            : "No paid orders in range",
        });
        break;
      }
      case "top_customer": {
        if (!topCustomer) {
          const summary = await getSalesSummary(db, orgId, {
            groupBy: "customer",
            ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
            ...(input.dateTo ? { dateTo: input.dateTo } : {}),
            limit: 1,
          });
          const row = summary.rows[0];
          topCustomer = row
            ? { key: row.key, label: row.label, revenue: row.revenue }
            : undefined;
        }
        if (!topCustomer) {
          cards.push({
            id: metric,
            label: "Top customer",
            value: "No paid customers",
            detail: "No paid orders in range",
          });
          break;
        }
        if (admin) {
          // Contact details are shown only to owners and admins, on the server.
          const contact = await db.query<{ email: string }>(
            `SELECT email FROM customers
             WHERE org_id = $1 AND customer_id = $2`,
            [orgId, topCustomer.key],
          );
          const email = contact.rows[0]?.email;
          cards.push({
            id: metric,
            label: "Top customer",
            value: topCustomer.label,
            detail: `${formatCurrency(basics.currency, Number(topCustomer.revenue))} revenue${email ? ` - ${email}` : ""}`,
          });
        } else {
          cards.push({
            id: metric,
            label: "Top customer",
            value: topCustomer.label,
            detail: `${formatCurrency(basics.currency, Number(topCustomer.revenue))} revenue`,
          });
        }
        break;
      }
      case "top_customer_contact": {
        if (!admin) {
          notes.push(
            "Customer contact details are visible only to company owners and admins, so that card was omitted.",
          );
          break;
        }
        if (!topCustomer) {
          const summary = await getSalesSummary(db, orgId, {
            groupBy: "customer",
            ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
            ...(input.dateTo ? { dateTo: input.dateTo } : {}),
            limit: 1,
          });
          const row = summary.rows[0];
          topCustomer = row
            ? { key: row.key, label: row.label, revenue: row.revenue }
            : undefined;
        }
        if (!topCustomer) {
          cards.push({
            id: metric,
            label: "Top customer contact",
            value: "No contact",
            detail: "No paid customer in range",
          });
          break;
        }
        const contact = await db.query<{ email: string }>(
          `SELECT email FROM customers
           WHERE org_id = $1 AND customer_id = $2`,
          [orgId, topCustomer.key],
        );
        cards.push({
          id: metric,
          label: "Top customer contact",
          value: contact.rows[0]?.email ?? "No contact on file",
          detail: `Owner/admin view for ${topCustomer.label}`,
        });
        break;
      }
      case "pending_orders": {
        const pending = await readPendingOrders(db, orgId, input.dateFrom, input.dateTo);
        cards.push({
          id: metric,
          label: "Pending orders",
          value: String(pending),
          detail: "Not yet paid",
          tone: pending > 0 ? "warning" : "default",
        });
        break;
      }
      case "threshold_gap": {
        const gap = totals.revenue - basics.salesThreshold;
        cards.push({
          id: metric,
          label: "Revenue vs threshold",
          value: formatCurrency(basics.currency, Math.abs(gap)),
          detail: `${gap >= 0 ? "Above" : "Below"} the ${formatCurrency(basics.currency, basics.salesThreshold)} threshold`,
          tone: gap >= 0 ? "positive" : "warning",
        });
        break;
      }
    }
  }
  return { kind: "kpi", cards };
}

async function buildChartBlock(
  db: QueryExecutor,
  orgId: string,
  input: z.infer<typeof DashboardChartBlockInputSchema>,
): Promise<Extract<DashboardBlock, { kind: "chart" }>> {
  const basics = await readCompanyBasics(db, orgId);
  const summary = await getSalesSummary(db, orgId, {
    groupBy: input.groupBy,
    ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
    ...(input.dateTo ? { dateTo: input.dateTo } : {}),
    ...(input.limit ? { limit: input.limit } : {}),
  });
  const range =
    input.dateFrom || input.dateTo
      ? `${input.dateFrom ?? "start"} to ${input.dateTo ?? "today"}`
      : "All dates";
  return {
    kind: "chart",
    title:
      input.groupBy === "month"
        ? "Revenue by month"
        : input.groupBy === "product"
          ? "Revenue by product"
          : "Revenue by customer",
    subtitle: `${range} - ${summary.orderCount} paid order(s)`,
    currency: basics.currency,
    groupBy: input.groupBy,
    orderCount: summary.orderCount,
    totalRevenue: summary.totalRevenue,
    rows: summary.rows.map((row) => ({
      key: row.key,
      label: row.label,
      value: Number(row.revenue) || 0,
      detail:
        input.groupBy === "product"
          ? `${row.units ?? 0} unit(s)`
          : `${row.order_count ?? 0} order(s)`,
    })),
    ...(summary.note ? { note: summary.note } : {}),
  };
}

async function buildTableBlock(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  input: z.infer<typeof DashboardTableBlockInputSchema>,
  draftView: DraftView | null,
): Promise<Extract<DashboardBlock, { kind: "table" }>> {
  if (input.source === "orders") {
    const limit = input.limit ?? 10;
    const result = await listOrders(db, orgId, {
      ...(input.status ? { status: input.status } : {}),
      ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
      ...(input.dateTo ? { dateTo: input.dateTo } : {}),
      limit,
    });
    return {
      kind: "table",
      title: "Orders",
      subtitle: `${result.rowCount} order(s)${result.hasMore ? " - more available" : ""}`,
      columns: [
        { key: "order_date", label: "Date", format: "date" },
        { key: "order_id", label: "Order", format: "id" },
        { key: "customer_name", label: "Customer" },
        { key: "status", label: "Status", format: "badge" },
        { key: "units", label: "Units", align: "right", format: "number" },
        { key: "order_total", label: "Total", align: "right", format: "money" },
      ],
      rows: result.rows.map((row) => ({
        order_date: row.order_date,
        order_id: row.order_id,
        customer_name: row.customer_name,
        status: row.status,
        units: row.units,
        order_total: row.order_total,
      })),
      emptyText: "No orders match this view.",
      note: `Page total ${result.pageTotal}`,
    };
  }

  if (input.source === "draft") {
    const draft = draftView?.draft ?? null;
    const rows = draft
      ? draft.items.map((item) => ({
          product_id: item.productId,
          quantity: item.quantity,
        }))
      : [];
    const missing = draftView?.missing ?? [];
    return {
      kind: "table",
      title: "Draft order",
      subtitle: draft
        ? `Customer ${draft.customerId ?? "(not chosen)"} - date ${draft.orderDate ?? "(not set)"} - ${draft.status}`
        : "No draft order is open for this user",
      columns: [
        { key: "product_id", label: "Product", format: "id" },
        { key: "quantity", label: "Quantity", align: "right", format: "number" },
      ],
      rows,
      emptyText: draft
        ? "The draft has no product lines yet."
        : "Use add_to_draft or open_order_form to start an order for this user.",
      ...(draft && missing.length > 0
        ? { note: `Not ready to submit; missing ${missing.join(", ")}.` }
        : draft
          ? { note: `Ready to submit - ${draftView?.totalUnits ?? 0} unit(s) in this draft.` }
          : {}),
    };
  }

  const result = await getImportStatus(db, orgId, userId, input.importId);
  const refusalNote = result.imports
    .filter((item) => item.status === "refused" && Boolean(item.refusalReason))
    .map((item) => `${item.importId}: ${item.refusalReason ?? ""}`)
    .join("; ");
  return {
    kind: "table",
    title: "Order imports",
    subtitle: `${result.imports.length} recent import(s) for this user`,
    columns: [
      { key: "import_id", label: "Import", format: "id" },
      { key: "source_name", label: "File" },
      { key: "status", label: "Status", format: "badge" },
      { key: "rows_done", label: "Done", align: "right", format: "number" },
      { key: "rows_failed", label: "Failed", align: "right", format: "number" },
      { key: "pending_rows", label: "Pending", align: "right", format: "number" },
    ],
    rows: result.imports.map((item) => ({
      import_id: item.importId,
      source_name: item.sourceName,
      status: item.status,
      rows_done: item.rowsDone,
      rows_failed: item.rowsFailed,
      pending_rows: item.pendingRows,
    })),
    emptyText: "No order imports yet for this user.",
    ...(refusalNote ? { note: `Refused: ${refusalNote}` } : {}),
  };
}

async function buildReportBlock(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  role: string,
  input: z.infer<typeof DashboardReportBlockInputSchema>,
): Promise<Extract<DashboardBlock, { kind: "report" }>> {
  const result = await getReportStatus(
    db,
    orgId,
    userId,
    isAdminRole(role),
    input.reportId,
  );
  const report = result.reports[0];
  if (!report) {
    return {
      kind: "report",
      title: "Sales report status",
      report: null,
      message: input.reportId
        ? `No report with id ${input.reportId} is visible to you in this company.`
        : "No sales reports yet. Use start_sales_report with a four-digit year to start a durable report.",
    };
  }
  const summary = report.summary;
  return {
    kind: "report",
    title: "Sales report status",
    subtitle: `${report.year} report`,
    report: {
      status: report.status,
      currentStep: report.currentStep,
      year: report.year,
      reportId: report.reportId,
      approvalStatus: report.approvalStatus,
      refusalReason: report.refusalReason,
      summary: summary
        ? {
            currency: summary.currency,
            totals: summary.totals,
            months: summary.months.map((month) => ({
              month: month.month,
              revenue: month.revenue,
            })),
            topProducts: summary.topProducts.map((product) => ({
              name: product.name,
              units: product.units,
              revenue: product.revenue,
            })),
            topCustomers: summary.topCustomers.map((customer) => ({
              name: customer.name,
              revenue: customer.revenue,
            })),
          }
        : null,
    },
  };
}

export interface BuildDashboardDeps {
  db: QueryExecutor;
  orgId: string;
  userId: string;
  role: string;
  draftView?: DraftView | null;
}

export async function buildDashboardComposition(
  deps: BuildDashboardDeps,
  input: DashboardInput,
): Promise<DashboardComposition> {
  const notes: string[] = [];
  const blocks: DashboardBlock[] = [];

  for (const block of input.blocks) {
    switch (block.type) {
      case "kpi":
        blocks.push(await buildKpiBlock(deps.db, deps.orgId, deps.role, block, notes));
        break;
      case "chart":
        blocks.push(await buildChartBlock(deps.db, deps.orgId, block));
        break;
      case "table":
        blocks.push(
          await buildTableBlock(
            deps.db,
            deps.orgId,
            deps.userId,
            block,
            deps.draftView ?? null,
          ),
        );
        break;
      case "report":
        blocks.push(
          await buildReportBlock(deps.db, deps.orgId, deps.userId, deps.role, block),
        );
        break;
      case "form":
        blocks.push({
          kind: "form",
          title: "Enter a new order",
          subtitle:
            "Pick a customer and products, review the total, then confirm; nothing is saved until you confirm.",
        });
        break;
    }
  }

  return {
    orgId: deps.orgId,
    title: input.title,
    ...(input.subtitle ? { subtitle: input.subtitle } : {}),
    viewerRole: deps.role,
    generatedAt: new Date().toISOString(),
    blocks,
    ...(notes.length > 0 ? { notes } : {}),
    layout: input,
  };
}

export async function buildKpisComposition(
  deps: BuildDashboardDeps,
  input: GetDashboardKpisInput,
): Promise<DashboardComposition> {
  const metrics = input.metrics ?? [
    "revenue",
    "paid_orders",
    "average_order_value",
    "pending_orders",
  ];
  return buildDashboardComposition(deps, {
    title: "Sales KPIs",
    subtitle:
      input.dateFrom || input.dateTo
        ? `${input.dateFrom ?? "start"} to ${input.dateTo ?? "today"}`
        : "Paid sales for your company",
    blocks: [
      {
        type: "kpi",
        metrics,
        ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
        ...(input.dateTo ? { dateTo: input.dateTo } : {}),
      },
    ],
  });
}

/** Short text summary returned beside structuredContent for the model. */
export function formatDashboardText(composition: DashboardComposition): string {
  const lines: string[] = [
    `${composition.title} - company ${composition.orgId} (${composition.blocks.length} widget block(s)).`,
  ];
  if (composition.subtitle) {
    lines.push(composition.subtitle);
  }
  for (const block of composition.blocks) {
    if (block.kind === "kpi") {
      for (const card of block.cards) {
        lines.push(`- ${card.label}: ${card.value}${card.detail ? ` (${card.detail})` : ""}`);
      }
    } else if (block.kind === "chart") {
      lines.push(
        `- Chart ${block.title}: ${block.orderCount} paid order(s), revenue ${block.totalRevenue} ${block.currency}, ${block.rows.length} bar(s).`,
      );
    } else if (block.kind === "table") {
      lines.push(
        `- Table ${block.title}: ${block.rows.length} row(s)${block.note ? ` - ${block.note}` : ""}.`,
      );
    } else if (block.kind === "report") {
      lines.push(
        `- Report ${block.title}: ${block.report ? `${block.report.status}${block.report.reportId ? ` (${block.report.reportId})` : ""}` : block.message ?? "no report"}.`,
      );
    } else if (block.kind === "form") {
      lines.push(`- Form ${block.title}: opens the interactive order form.`);
    }
  }
  for (const note of composition.notes ?? []) {
    lines.push(`Note: ${note}`);
  }
  return lines.join("\n");
}
