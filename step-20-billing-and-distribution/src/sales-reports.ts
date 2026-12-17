import { z } from "zod";
import { requireBackgroundPlan } from "./billing";
import type { QueryExecutor } from "./db";
import type { TraceContext } from "./observability";
import { isAdminRole, resolveTenantContext } from "./tenant";
import { routeTenantDb } from "./tenant-router";

/**
 * Step 13's durable year-end sales reports.
 *
 * A report is one Workflow run plus one row in `sales_reports`. The Workflow
 * does the slow, multi-step work (count, read pages, merge, save, wait for an
 * approval, publish); this module holds the database work each step needs and
 * the small, serializable values the Workflow saves between steps.
 *
 * Two rules keep the Workflow safe to replay:
 * - Page steps return small partial totals, never raw sales rows, so a saved
 *   step result stays far below the Workflow result limit.
 * - Writes are upserts keyed by (org_id, report_id), so a retried step makes the
 *   same row instead of a second copy.
 */

export const SALES_REPORT_WORKFLOW_NAME = "learn-mcp-step-20-sales-report";

/** Workflow runs are named per environment by cloudflare.config.ts. */
export function salesReportWorkflowName(env: unknown): string {
  const configured = (env as { WORKFLOW_NAME?: unknown } | undefined)?.WORKFLOW_NAME;
  return typeof configured === "string" && configured.trim() ? configured.trim() : SALES_REPORT_WORKFLOW_NAME;
}
export const SALES_REPORT_APPROVAL_EVENT = "report-approval";
export const SALES_REPORT_APPROVAL_TIMEOUT = "7 days";
export const REPORT_PAGE_SIZE = 250;
export const MAX_REPORT_PAGES = 500;

export type ReportStatusValue =
  | "queued"
  | "running"
  | "waiting_for_approval"
  | "published"
  | "refused"
  | "failed";

export type ApprovalStatusValue =
  | "pending"
  | "approved"
  | "declined"
  | "expired";

/** The Workflow's params: the step 7 tenant envelope plus the report itself. */
export interface SalesReportParams {
  orgId: string;
  userId: string;
  requestId: string;
  reportId: string;
  year: number;
  firstYear?: number;
  /**
   * Optional trace context from the creating request, stored beside the tenant
   * envelope so the Workflow run can link back to the tool call that started it.
   */
  trace?: TraceContext;
  /**
   * The instant the tool accepted the request. Every page reads rows created at
   * or before this cutoff, so the page count and each page's contents stay
   * stable when a step is retried after new orders arrive.
   */
  requestedAt: string;
}

export interface ReportApprovalPayload {
  approved: boolean;
  approverId: string;
  note?: string | null;
  decidedAt?: string;
}

export const ReportApprovalPayloadSchema = z.object({
  approved: z.boolean(),
  approverId: z.string().trim().min(1).max(100),
  note: z.string().trim().max(500).optional().nullable(),
  decidedAt: z.string().trim().max(40).optional(),
});

export function parseReportApprovalPayload(
  value: unknown,
): ReportApprovalPayload | null {
  const parsed = ReportApprovalPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface ReportMonthTotal {
  month: string;
  orders: number;
  units: number;
  revenue: number;
}

export interface ReportProductTotal {
  productId: string;
  name: string;
  units: number;
  revenue: number;
}

export interface ReportCustomerTotal {
  customerId: string;
  name: string;
  orders: number;
  units: number;
  revenue: number;
}

export interface SalesReportSummary {
  reportId: string;
  year: number;
  currency: string;
  snapshotAt: string;
  generatedAt: string;
  totals: {
    orders: number;
    units: number;
    revenue: number;
  };
  months: ReportMonthTotal[];
  topProducts: ReportProductTotal[];
  topCustomers: ReportCustomerTotal[];
}

interface PageMonthTotal {
  month: string;
  orders: number;
  units: number;
  revenueCents: number;
}

interface PageProductTotal {
  productId: string;
  name: string;
  units: number;
  revenueCents: number;
}

interface PageCustomerTotal {
  customerId: string;
  name: string;
  orders: number;
  units: number;
  revenueCents: number;
}

/**
 * One page's partial totals. Every order is wholly inside one page because the
 * page query selects orders, not order lines, so `orderCount` and each monthly
 * and customer order count can be summed across pages without double counting.
 */
export interface ReportPageResult {
  page: number;
  orderCount: number;
  months: PageMonthTotal[];
  products: PageProductTotal[];
  customers: PageCustomerTotal[];
}

export interface ReportStatus {
  reportId: string;
  year: number;
  status: ReportStatusValue;
  currentStep: string | null;
  snapshotAt: string;
  summary: SalesReportSummary | null;
  approvalStatus: ApprovalStatusValue;
  approvedBy: string | null;
  approvalNote: string | null;
  refusalReason: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  /** Filled in by the status tool after it asks the Workflow instance. */
  workflowStatus?: string;
  workflowError?: string | null;
}

export interface ReportStatusResult {
  orgId: string;
  reports: ReportStatus[];
}

export interface ReportApprovalState {
  status: ReportStatusValue;
  approvalStatus: ApprovalStatusValue;
  createdBy: string;
}

export interface ReportDatabaseEnv {
  DB: D1Database;
  HYPERDRIVE?: { connectionString: string };
  HYPERDRIVE_ENTERPRISE?: { connectionString: string };
}

export function createReportId(): string {
  return `rep_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

function yearBounds(year: number, firstYear = year): { start: string; endExclusive: string } {
  return {
    start: `${firstYear.toString().padStart(4, "0")}-01-01`,
    endExclusive: `${(year + 1).toString().padStart(4, "0")}-01-01`,
  };
}

export async function insertReport(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  reportId: string,
  year: number,
  requestedAt: string,
  taskFirstYear?: number,
): Promise<void> {
  if (taskFirstYear !== undefined) {
    await db.query(
      `INSERT INTO sales_reports (
         org_id, report_id, created_by, report_year, status, current_step,
         snapshot_at, task_first_year
       ) VALUES ($1, $2, $3, $4, 'queued', 'queued', $5::timestamptz, $6)
       ON CONFLICT (org_id, report_id) DO NOTHING`,
      [orgId, reportId, userId, year, requestedAt, taskFirstYear],
    );
    return;
  }
  await db.query(
    `INSERT INTO sales_reports (
       org_id, report_id, created_by, report_year, status, current_step,
       snapshot_at, approval_status
     )
     VALUES ($1, $2, $3, $4, 'queued', 'queued', $5::timestamptz, 'pending')
     ON CONFLICT (org_id, report_id) DO NOTHING`,
    [orgId, reportId, userId, year, requestedAt],
  );
}

export async function markReportRunning(
  db: QueryExecutor,
  orgId: string,
  reportId: string,
  currentStep: string,
): Promise<void> {
  await db.query(
    `UPDATE sales_reports
     SET status = 'running', current_step = $3, updated_at = now()
     WHERE org_id = $1 AND report_id = $2
       AND status IN ('queued', 'running')`,
    [orgId, reportId, currentStep],
  );
}

export async function markReportCurrentStep(
  db: QueryExecutor,
  orgId: string,
  reportId: string,
  currentStep: string,
): Promise<void> {
  await db.query(
    `UPDATE sales_reports
     SET current_step = $3, updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status = 'running'`,
    [orgId, reportId, currentStep],
  );
}

/**
 * Saves the finished summary and moves the report to waiting for approval.
 * The upsert is keyed by the run id, so retrying the step cannot make a second
 * report. A report that has already reached a terminal state is not reopened.
 */
export async function saveReportSummary(
  db: QueryExecutor,
  orgId: string,
  reportId: string,
  createdBy: string,
  summary: SalesReportSummary,
): Promise<void> {
  await db.query(
    `INSERT INTO sales_reports (
       org_id, report_id, created_by, report_year, status, current_step,
       snapshot_at, summary, approval_status
     )
     VALUES (
       $1, $2, $3, $4, 'waiting_for_approval', 'waiting_for_approval',
       $5::timestamptz, $6::jsonb, 'pending'
     )
     ON CONFLICT (org_id, report_id) DO UPDATE SET
       summary = EXCLUDED.summary,
       status = 'waiting_for_approval',
       current_step = 'waiting_for_approval',
       updated_at = now()
     WHERE sales_reports.status NOT IN ('published', 'refused', 'failed')`,
    [
      orgId,
      reportId,
      createdBy,
      summary.year,
      summary.snapshotAt,
      JSON.stringify(summary),
    ],
  );
}

export async function markReportRefused(
  db: QueryExecutor,
  orgId: string,
  reportId: string,
  reason: string,
  approvalStatus?: ApprovalStatusValue,
): Promise<void> {
  await db.query(
    `UPDATE sales_reports
     SET status = 'refused',
         current_step = 'refused',
         refusal_reason = $3,
         approval_status = COALESCE($4, approval_status),
         finished_at = now(),
         updated_at = now()
     WHERE org_id = $1 AND report_id = $2 AND status NOT IN ('published', 'refused', 'failed')`,
    [orgId, reportId, reason, approvalStatus ?? null],
  );
}

export async function markReportFailed(
  db: QueryExecutor,
  orgId: string,
  reportId: string,
  reason: string,
): Promise<void> {
  await db.query(
    `UPDATE sales_reports
     SET status = 'failed',
         current_step = 'failed',
         refusal_reason = $3,
         finished_at = now(),
         updated_at = now()
     WHERE org_id = $1 AND report_id = $2
       AND status NOT IN ('published', 'refused')`,
    [orgId, reportId, reason],
  );
}

export type PublishOutcome =
  | "published"
  | "already_published"
  | "not_waiting";

/**
 * The final write. Updating only from `waiting_for_approval` makes a replayed
 * publish step idempotent: the first attempt wins and the second sees that the
 * row is no longer waiting.
 */
export async function publishReportRow(
  db: QueryExecutor,
  orgId: string,
  reportId: string,
  approverId: string,
  note: string | null,
): Promise<PublishOutcome> {
  const updated = await db.query<{ report_id: string }>(
    `UPDATE sales_reports
     SET status = 'published',
         current_step = 'published',
         approval_status = 'approved',
         approved_by = $3,
         approval_note = $4,
         refusal_reason = NULL,
         finished_at = now(),
         updated_at = now()
     WHERE org_id = $1 AND report_id = $2
       AND status = 'waiting_for_approval'
     RETURNING report_id`,
    [orgId, reportId, approverId, note],
  );
  if ((updated.rowCount ?? updated.rows.length) > 0) {
    return "published";
  }

  const current = await db.query<{ status: string }>(
    `SELECT status FROM sales_reports
     WHERE org_id = $1 AND report_id = $2`,
    [orgId, reportId],
  );
  return current.rows[0]?.status === "published"
    ? "already_published"
    : "not_waiting";
}

/**
 * Authority at the moment of the consequential action. The approval tool checks
 * the caller's role, but the Workflow re-checks both people just before it
 * publishes, because either right may have been taken away while it waited.
 */
export async function checkPublishAuthority(
  db: D1Database,
  params: {
    orgId: string;
    approverId: string;
    starterId: string;
    requestId: string;
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const approver = await resolveTenantContext(
    db,
    { sub: params.approverId, org_id: params.orgId },
    params.requestId,
  );
  if (!approver.ok) {
    return {
      ok: false,
      reason:
        "The approving manager is no longer a member of this company, so the report was not published.",
    };
  }
  if (!isAdminRole(approver.context.role)) {
    return {
      ok: false,
      reason:
        "The approving manager is no longer an admin of this company, so the report was not published.",
    };
  }

  const starter = await resolveTenantContext(
    db,
    { sub: params.starterId, org_id: params.orgId },
    params.requestId,
  );
  if (!starter.ok) {
    return {
      ok: false,
      reason:
        "The user who started the report is no longer a member of this company, so the report was not published.",
    };
  }

  return { ok: true };
}

export async function resolveOrgDatabaseBinding(
  db: D1Database,
  orgId: string,
): Promise<string> {
  const row = await db
    .prepare(
      `SELECT tier, database_binding FROM tenants WHERE org_id = ? LIMIT 1`,
    )
    .bind(orgId)
    .first<{ tier: string; database_binding: string }>();
  if (row?.database_binding?.trim()) {
    return row.database_binding.trim();
  }
  return row?.tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
}

async function withOrgDatabase(
  env: ReportDatabaseEnv,
  orgId: string,
  fn: (db: QueryExecutor) => Promise<void>,
): Promise<void> {
  const databaseBinding = await resolveOrgDatabaseBinding(env.DB, orgId);
  await routeTenantDb(
    env as unknown as Record<string, unknown>,
    { orgId, databaseBinding },
    fn,
  );
}

/**
 * Refuses a report when there is no valid caller context to route with, for
 * example the starter was removed before the run began. The company still owns
 * the row, so the connector may update it inside a company transaction.
 */
export async function markReportRefusedWithoutTenant(
  env: ReportDatabaseEnv,
  orgId: string,
  reportId: string,
  reason: string,
  approvalStatus?: ApprovalStatusValue,
): Promise<void> {
  await withOrgDatabase(env, orgId, (db) =>
    markReportRefused(db, orgId, reportId, reason, approvalStatus),
  );
}

export async function markReportFailedWithoutTenant(
  env: ReportDatabaseEnv,
  orgId: string,
  reportId: string,
  reason: string,
): Promise<void> {
  await withOrgDatabase(env, orgId, (db) =>
    markReportFailed(db, orgId, reportId, reason),
  );
}

export async function countReportOrders(
  db: QueryExecutor,
  orgId: string,
  year: number,
  snapshotAt: string,
  firstYear = year,
): Promise<{ orders: number; currency: string }> {
  const { start, endExclusive } = yearBounds(year, firstYear);
  const counts = await db.query<{ orders: number }>(
    `SELECT COUNT(*)::int AS orders
     FROM orders o
     WHERE o.org_id = $1
       AND o.order_date >= $2::date
       AND o.order_date < $3::date
       AND o.status = 'paid'
       AND o.created_at <= $4::timestamptz
       AND EXISTS (
         SELECT 1 FROM order_items oi
         WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id
       )`,
    [orgId, start, endExclusive, snapshotAt],
  );

  const settings = await db.query<{ currency: string }>(
    `SELECT currency FROM company_settings WHERE org_id = $1 LIMIT 1`,
    [orgId],
  );

  return {
    orders: counts.rows[0]?.orders ?? 0,
    currency: settings.rows[0]?.currency ?? "USD",
  };
}

export async function readReportPage(
  db: QueryExecutor,
  orgId: string,
  year: number,
  snapshotAt: string,
  page: number,
  pageSize: number = REPORT_PAGE_SIZE,
  firstYear = year,
): Promise<ReportPageResult> {
  if (!Number.isInteger(page) || page < 0) {
    throw new Error(`Report page must be a whole number from 0, received ${page}.`);
  }
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new Error(`Report page size must be a positive whole number, received ${pageSize}.`);
  }

  const { start, endExclusive } = yearBounds(year, firstYear);
  const offset = page * pageSize;

  const rows = await db.query<{
    order_id: string;
    customer_id: string;
    customer_name: string;
    order_date: string;
    product_id: string;
    product_name: string;
    quantity: number;
    unit_price: string;
  }>(
    `WITH page AS (
       SELECT o.order_id, o.customer_id, o.order_date
       FROM orders o
       WHERE o.org_id = $1
         AND o.order_date >= $2::date
         AND o.order_date < $3::date
         AND o.status = 'paid'
         AND o.created_at <= $4::timestamptz
         AND EXISTS (
           SELECT 1 FROM order_items oi
           WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id
         )
       ORDER BY o.order_date, o.order_id
       LIMIT $5 OFFSET $6
     )
     SELECT
       o.order_id,
       o.customer_id,
       c.name AS customer_name,
       o.order_date::text AS order_date,
       oi.product_id,
       p.name AS product_name,
       oi.quantity::int AS quantity,
       oi.unit_price::text AS unit_price
     FROM page o
     JOIN customers c
       ON c.org_id = $1 AND c.customer_id = o.customer_id
     JOIN order_items oi
       ON oi.org_id = $1 AND oi.order_id = o.order_id
     JOIN products p
       ON p.org_id = $1 AND p.product_id = oi.product_id
     ORDER BY o.order_date, o.order_id, oi.line_no`,
    [orgId, start, endExclusive, snapshotAt, pageSize, offset],
  );

  const months = new Map<string, PageMonthTotal>();
  const products = new Map<string, PageProductTotal>();
  const customers = new Map<string, PageCustomerTotal>();
  let orderCount = 0;
  let lastOrderId: string | null = null;

  for (const row of rows.rows) {
    if (row.order_id !== lastOrderId) {
      orderCount += 1;
      lastOrderId = row.order_id;

      const monthKey = row.order_date.slice(0, 7);
      const month = months.get(monthKey) ?? {
        month: monthKey,
        orders: 0,
        units: 0,
        revenueCents: 0,
      };
      month.orders += 1;
      months.set(monthKey, month);

      const customer = customers.get(row.customer_id) ?? {
        customerId: row.customer_id,
        name: row.customer_name,
        orders: 0,
        units: 0,
        revenueCents: 0,
      };
      customer.orders += 1;
      customers.set(row.customer_id, customer);
    }

    const quantity = Number(row.quantity);
    const revenueCents = Math.round(Number(row.unit_price) * 100) * quantity;

    const monthKey = row.order_date.slice(0, 7);
    const month = months.get(monthKey);
    if (!month) {
      throw new Error(`Missing month total for ${monthKey}.`);
    }
    month.units += quantity;
    month.revenueCents += revenueCents;

    const product = products.get(row.product_id) ?? {
      productId: row.product_id,
      name: row.product_name,
      units: 0,
      revenueCents: 0,
    };
    product.units += quantity;
    product.revenueCents += revenueCents;
    products.set(row.product_id, product);

    const customer = customers.get(row.customer_id);
    if (!customer) {
      throw new Error(`Missing customer total for ${row.customer_id}.`);
    }
    customer.units += quantity;
    customer.revenueCents += revenueCents;
  }

  return {
    page,
    orderCount,
    months: [...months.values()].sort((a, b) =>
      a.month.localeCompare(b.month),
    ),
    products: [...products.values()].sort((a, b) =>
      a.productId.localeCompare(b.productId),
    ),
    customers: [...customers.values()].sort((a, b) =>
      a.customerId.localeCompare(b.customerId),
    ),
  };
}

function centsToAmount(cents: number): number {
  return Math.round(cents) / 100;
}

function byRevenueThenUnits(
  a: { revenue: number; units: number; name: string },
  b: { revenue: number; units: number; name: string },
): number {
  return b.revenue - a.revenue || b.units - a.units || a.name.localeCompare(b.name);
}

/**
 * Merges the small page totals into the report. This is a pure function, so the
 * Workflow step that calls it is deterministic and safe to replay.
 */
export function mergeReportPages(params: {
  reportId: string;
  year: number;
  currency: string;
  snapshotAt: string;
  generatedAt?: string;
  pages: ReportPageResult[];
  firstYear?: number;
}): SalesReportSummary {
  const months = new Map<string, PageMonthTotal>();
  const products = new Map<string, PageProductTotal>();
  const customers = new Map<string, PageCustomerTotal>();
  let totalOrders = 0;

  for (const page of params.pages) {
    totalOrders += page.orderCount;

    for (const part of page.months) {
      const month = months.get(part.month) ?? {
        month: part.month,
        orders: 0,
        units: 0,
        revenueCents: 0,
      };
      month.orders += part.orders;
      month.units += part.units;
      month.revenueCents += part.revenueCents;
      months.set(part.month, month);
    }

    for (const part of page.products) {
      const product = products.get(part.productId) ?? {
        productId: part.productId,
        name: part.name,
        units: 0,
        revenueCents: 0,
      };
      product.units += part.units;
      product.revenueCents += part.revenueCents;
      products.set(part.productId, product);
    }

    for (const part of page.customers) {
      const customer = customers.get(part.customerId) ?? {
        customerId: part.customerId,
        name: part.name,
        orders: 0,
        units: 0,
        revenueCents: 0,
      };
      customer.orders += part.orders;
      customer.units += part.units;
      customer.revenueCents += part.revenueCents;
      customers.set(part.customerId, customer);
    }
  }

  let totalUnits = 0;
  let totalRevenueCents = 0;
  const monthTotals: ReportMonthTotal[] = [];
  const firstYear = params.firstYear ?? params.year;
  const monthsInRange = (params.year - firstYear + 1) * 12;
  for (let monthIndex = 0; monthIndex < monthsInRange; monthIndex += 1) {
    const year = firstYear + Math.floor(monthIndex / 12);
    const monthNumber = (monthIndex % 12) + 1;
    const key = `${year}-${String(monthNumber).padStart(2, "0")}`;
    const month = months.get(key) ?? {
      month: key,
      orders: 0,
      units: 0,
      revenueCents: 0,
    };
    totalUnits += month.units;
    totalRevenueCents += month.revenueCents;
    monthTotals.push({
      month: key,
      orders: month.orders,
      units: month.units,
      revenue: centsToAmount(month.revenueCents),
    });
  }

  const topProducts = [...products.values()]
    .map<ReportProductTotal>((product) => ({
      productId: product.productId,
      name: product.name,
      units: product.units,
      revenue: centsToAmount(product.revenueCents),
    }))
    .sort(byRevenueThenUnits)
    .slice(0, 5);

  const topCustomers = [...customers.values()]
    .map<ReportCustomerTotal>((customer) => ({
      customerId: customer.customerId,
      name: customer.name,
      orders: customer.orders,
      units: customer.units,
      revenue: centsToAmount(customer.revenueCents),
    }))
    .sort(
      (a, b) =>
        b.revenue - a.revenue ||
        b.orders - a.orders ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 5);

  return {
    reportId: params.reportId,
    year: params.year,
    currency: params.currency,
    snapshotAt: params.snapshotAt,
    generatedAt: params.generatedAt ?? new Date().toISOString(),
    totals: {
      orders: totalOrders,
      units: totalUnits,
      revenue: centsToAmount(totalRevenueCents),
    },
    months: monthTotals,
    topProducts,
    topCustomers,
  };
}

function parseSummary(value: unknown): SalesReportSummary | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as SalesReportSummary;
    } catch {
      return null;
    }
  }
  if (typeof value === "object") {
    return value as SalesReportSummary;
  }
  return null;
}

export async function getReportStatus(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  isAdmin: boolean,
  reportId?: string,
): Promise<ReportStatusResult> {
  const rows = await db.query<{
    report_id: string;
    report_year: number;
    status: string;
    current_step: string | null;
    snapshot_at: string;
    summary: unknown;
    approval_status: string;
    approved_by: string | null;
    approval_note: string | null;
    refusal_reason: string | null;
    created_at: string;
    updated_at: string;
    finished_at: string | null;
  }>(
    `SELECT
       report_id,
       report_year,
       status,
       current_step,
       snapshot_at::text AS snapshot_at,
       summary,
       approval_status,
       approved_by,
       approval_note,
       refusal_reason,
       created_at::text AS created_at,
       updated_at::text AS updated_at,
       finished_at::text AS finished_at
     FROM sales_reports
     WHERE org_id = $1
       AND ($3::text IS NULL OR report_id = $3)
       AND (created_by = $2 OR $4::boolean)
     ORDER BY created_at DESC
     LIMIT 5`,
    [orgId, userId, reportId ?? null, isAdmin],
  );

  return {
    orgId,
    reports: rows.rows.map((row) => ({
      reportId: row.report_id,
      year: row.report_year,
      status: row.status as ReportStatusValue,
      currentStep: row.current_step,
      snapshotAt: row.snapshot_at,
      summary: parseSummary(row.summary),
      approvalStatus: row.approval_status as ApprovalStatusValue,
      approvedBy: row.approved_by,
      approvalNote: row.approval_note,
      refusalReason: row.refusal_reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      finishedAt: row.finished_at,
    })),
  };
}

export async function getReportApprovalState(
  db: QueryExecutor,
  orgId: string,
  reportId: string,
): Promise<ReportApprovalState | null> {
  const result = await db.query<{
    status: string;
    approval_status: string;
    created_by: string;
  }>(
    `SELECT status, approval_status, created_by
     FROM sales_reports
     WHERE org_id = $1 AND report_id = $2`,
    [orgId, reportId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    status: row.status as ReportStatusValue,
    approvalStatus: row.approval_status as ApprovalStatusValue,
    createdBy: row.created_by,
  };
}

function formatMoney(amount: number, currency: string): string {
  return `${currency} ${amount.toFixed(2)}`;
}

function formatSummaryLines(summary: SalesReportSummary): string[] {
  const lines = [
    `  Totals: ${summary.totals.orders} paid orders, ${summary.totals.units} units, ${formatMoney(summary.totals.revenue, summary.currency)}.`,
  ];
  if (summary.topProducts.length > 0) {
    lines.push(
      `  Top products: ${summary.topProducts
        .slice(0, 3)
        .map(
          (product) =>
            `${product.name} (${product.units} units, ${formatMoney(product.revenue, summary.currency)})`,
        )
        .join("; ")}.`,
    );
  }
  if (summary.topCustomers.length > 0) {
    lines.push(
      `  Top customers: ${summary.topCustomers
        .slice(0, 3)
        .map(
          (customer) =>
            `${customer.name} (${customer.orders} orders, ${formatMoney(customer.revenue, summary.currency)})`,
        )
        .join("; ")}.`,
    );
  }
  const bestMonth = [...summary.months].sort(
    (a, b) => b.revenue - a.revenue,
  )[0];
  if (bestMonth && bestMonth.revenue > 0) {
    lines.push(
      `  Best month: ${bestMonth.month} (${formatMoney(bestMonth.revenue, summary.currency)}).`,
    );
  }
  return lines;
}

export function formatReportStatusText(result: ReportStatusResult): string {
  if (result.reports.length === 0) {
    return "No sales reports yet. Call start_sales_report with a four-digit year.";
  }

  const lines: string[] = [];
  for (const report of result.reports) {
    const firstYear = report.summary?.months[0]?.month.slice(0, 4);
    const period = firstYear && firstYear !== String(report.year)
      ? `${firstYear}–${report.year}`
      : String(report.year);
    lines.push(
      `Report ${report.reportId} (${period}): status ${report.status}, step ${report.currentStep ?? "unknown"}, approval ${report.approvalStatus}.`,
    );

    if (report.workflowStatus === "errored") {
      lines.push(
        `  The Workflow run errored${report.workflowError ? `: ${report.workflowError}` : ""}. Start a new report; a failed run cannot be resumed.`,
      );
    }

    if (report.approvedBy) {
      lines.push(
        `  Approved by ${report.approvedBy}${report.approvalNote ? `: ${report.approvalNote}` : "."}`,
      );
    }

    if (report.refusalReason) {
      lines.push(`  ${report.refusalReason}`);
    }

    if (report.status === "waiting_for_approval") {
      lines.push(
        "  An admin can call approve_report with this reportId. The publish step re-checks that admin's role and the starter's membership.",
      );
    }

    if (
      report.summary &&
      (report.status === "waiting_for_approval" ||
        report.status === "published")
    ) {
      lines.push(...formatSummaryLines(report.summary));
    }

    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/** Recheck before every durable step, including the final publish step. */
export async function checkReportEntitlement(db: QueryExecutor, org: string): Promise<void> {
  await requireBackgroundPlan(db, org);
}

export async function withReportEntitlement<T>(db: QueryExecutor, org: string, work: () => Promise<T>): Promise<T> {
  await checkReportEntitlement(db, org);
  return work();
}
