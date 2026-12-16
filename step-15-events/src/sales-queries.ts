import { z } from "zod";
import type { QueryExecutor, QueryResultRow } from "./db";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "order_status_breakdown",
  "price_drift_check",
  "recent_orders",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const BusinessQuestionSchema = z.enum(BUSINESS_QUESTIONS);

export const COMPARE_SCENARIOS = [
  "customer_cities",
  "product_prices",
  "multi_product_cells",
  "category_revenue",
] as const;

export type CompareScenario = (typeof COMPARE_SCENARIOS)[number];

export const CompareScenarioSchema = z.enum(COMPARE_SCENARIOS);

const NORMALIZED_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
] as const;

export interface SchemaColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
}

export interface SchemaForeignKeyInfo {
  columns: string[];
  referencesTable: string;
  referencesColumns: string[];
}

export interface SchemaTableInfo {
  table: string;
  columns: SchemaColumnInfo[];
  primaryKey: string[];
  foreignKeys: SchemaForeignKeyInfo[];
}

export interface DescribeSchemaResult {
  tables: SchemaTableInfo[];
  designNotes: string[];
}

export async function describeNormalizedSchema(
  db: QueryExecutor,
): Promise<DescribeSchemaResult> {
  const colsRes = await db.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `SELECT table_name, column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = ANY($1)
     ORDER BY table_name, ordinal_position`,
    [[...NORMALIZED_TABLES]],
  );

  const pkRes = await db.query<{
    table_name: string;
    column_name: string;
  }>(
    `SELECT tc.table_name, kcu.column_name
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON tc.constraint_name = kcu.constraint_name
      AND tc.table_schema = kcu.table_schema
     WHERE tc.table_schema = 'public'
       AND tc.constraint_type = 'PRIMARY KEY'
       AND tc.table_name = ANY($1)
     ORDER BY tc.table_name, kcu.ordinal_position`,
    [[...NORMALIZED_TABLES]],
  );

  const fkRes = await db.query<{
    table_name: string;
    constraint_name: string;
    column_name: string;
    foreign_table_name: string;
    foreign_column_name: string;
  }>(
    `SELECT
       tc.table_name,
       tc.constraint_name,
       kcu.column_name,
       r_kcu.table_name AS foreign_table_name,
       r_kcu.column_name AS foreign_column_name
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON kcu.constraint_name = tc.constraint_name
      AND kcu.table_schema = tc.table_schema
     JOIN information_schema.referential_constraints rc
       ON rc.constraint_name = tc.constraint_name
      AND rc.constraint_schema = tc.table_schema
     JOIN information_schema.key_column_usage r_kcu
       ON r_kcu.constraint_name = rc.unique_constraint_name
      AND r_kcu.constraint_schema = rc.unique_constraint_schema
      AND r_kcu.ordinal_position = kcu.position_in_unique_constraint
     WHERE tc.table_schema = 'public'
       AND tc.constraint_type = 'FOREIGN KEY'
       AND tc.table_name = ANY($1)
     ORDER BY tc.table_name, tc.constraint_name, kcu.ordinal_position`,
    [[...NORMALIZED_TABLES]],
  );

  const tableMap = new Map<string, SchemaTableInfo>();
  for (const table of NORMALIZED_TABLES) {
    tableMap.set(table, {
      table,
      columns: [],
      primaryKey: [],
      foreignKeys: [],
    });
  }

  for (const row of colsRes.rows) {
    tableMap.get(row.table_name)?.columns.push({
      name: row.column_name,
      type: row.data_type,
      nullable: row.is_nullable === "YES",
    });
  }

  for (const row of pkRes.rows) {
    tableMap.get(row.table_name)?.primaryKey.push(row.column_name);
  }

  const fkGroup = new Map<string, SchemaForeignKeyInfo>();
  for (const row of fkRes.rows) {
    const key = `${row.table_name}:${row.constraint_name}`;
    let entry = fkGroup.get(key);
    if (!entry) {
      entry = {
        columns: [],
        referencesTable: row.foreign_table_name,
        referencesColumns: [],
      };
      fkGroup.set(key, entry);
      tableMap.get(row.table_name)?.foreignKeys.push(entry);
    }
    if (!entry.columns.includes(row.column_name)) {
      entry.columns.push(row.column_name);
    }
    if (!entry.referencesColumns.includes(row.foreign_column_name)) {
      entry.referencesColumns.push(row.foreign_column_name);
    }
  }

  return {
    tables: Array.from(tableMap.values()),
    designNotes: [
      "3NF design: customer facts live in customers, category names live in categories, product catalog prices live in products.",
      "Tenant-scoped composite keys: org_id is part of every primary key and every foreign key so no row can reference another company's row.",
      "Deliberate copy on purpose: order_items.unit_price stores the sale price at checkout so catalog_price updates never rewrite historical invoices.",
    ],
  };
}

interface QuestionSpec {
  description: string;
  sql: string;
}

const QUESTION_QUERIES: Record<BusinessQuestion, QuestionSpec> = {
  monthly_revenue: {
    description: "Monthly paid revenue and order count, ordered chronologically.",
    sql: `
      SELECT
        to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
      FROM orders o
      JOIN order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 AND o.status = 'paid'
      GROUP BY date_trunc('month', o.order_date)
      ORDER BY month ASC
    `,
  },
  top_products: {
    description: "Top 5 products by paid revenue.",
    sql: `
      SELECT
        p.product_id,
        p.name AS product_name,
        c.name AS category_name,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
      FROM order_items oi
      JOIN orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p
        ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories c
        ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE oi.org_id = $1 AND o.status = 'paid'
      GROUP BY p.product_id, p.name, c.name
      ORDER BY SUM(oi.quantity * oi.unit_price) DESC, units_sold DESC
      LIMIT 5
    `,
  },
  best_customers: {
    description: "Top 5 customers by total paid spend.",
    sql: `
      SELECT
        cu.customer_id,
        cu.name AS customer_name,
        cu.city,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS total_spend
      FROM customers cu
      JOIN orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      JOIN order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE cu.org_id = $1 AND o.status = 'paid'
      GROUP BY cu.customer_id, cu.name, cu.city
      ORDER BY SUM(oi.quantity * oi.unit_price) DESC
      LIMIT 5
    `,
  },
  revenue_by_category: {
    description: "Paid revenue and units sold grouped by product category.",
    sql: `
      SELECT
        c.name AS category_name,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
      FROM categories c
      JOIN products p
        ON p.org_id = c.org_id AND p.category_id = c.category_id
      JOIN order_items oi
        ON oi.org_id = p.org_id AND oi.product_id = p.product_id
      JOIN orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      WHERE c.org_id = $1 AND o.status = 'paid'
      GROUP BY c.category_id, c.name
      ORDER BY SUM(oi.quantity * oi.unit_price) DESC
    `,
  },
  revenue_by_city: {
    description: "Paid revenue and order count grouped by customer city.",
    sql: `
      SELECT
        cu.city,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
      FROM customers cu
      JOIN orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      JOIN order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE cu.org_id = $1 AND o.status = 'paid'
      GROUP BY cu.city
      ORDER BY SUM(oi.quantity * oi.unit_price) DESC
    `,
  },
  average_order_value: {
    description: "Overall paid order count, total revenue, and average order value.",
    sql: `
      WITH order_totals AS (
        SELECT
          o.order_id,
          SUM(oi.quantity * oi.unit_price) AS order_total
        FROM orders o
        JOIN order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND o.status = 'paid'
        GROUP BY o.order_id
      )
      SELECT
        COUNT(*)::int AS paid_order_count,
        ROUND(COALESCE(SUM(order_total), 0), 2)::text AS total_revenue,
        ROUND(COALESCE(AVG(order_total), 0), 2)::text AS average_order_value
      FROM order_totals
    `,
  },
  repeat_customers: {
    description: "Customers with 2 or more orders (any status).",
    sql: `
      SELECT
        cu.customer_id,
        cu.name AS customer_name,
        cu.city,
        COUNT(o.order_id)::int AS order_count
      FROM customers cu
      JOIN orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
      WHERE cu.org_id = $1
      GROUP BY cu.customer_id, cu.name, cu.city
      HAVING COUNT(o.order_id) >= 2
      ORDER BY order_count DESC, cu.name ASC
    `,
  },
  order_status_breakdown: {
    description: "Order count and gross line value by order status.",
    sql: `
      SELECT
        o.status,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS gross_value
      FROM orders o
      JOIN order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.status
      ORDER BY order_count DESC, o.status ASC
    `,
  },
  price_drift_check: {
    description:
      "Order lines where historical unit_price differs from current products.catalog_price (shows why unit_price is kept on order_items).",
    sql: `
      SELECT
        o.order_id,
        o.order_date::text AS order_date,
        p.name AS product_name,
        oi.unit_price::text AS sale_unit_price,
        p.catalog_price::text AS current_catalog_price,
        (oi.unit_price - p.catalog_price)::text AS difference
      FROM order_items oi
      JOIN orders o
        ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p
        ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE oi.org_id = $1 AND oi.unit_price <> p.catalog_price
      ORDER BY o.order_date ASC, o.order_id ASC
    `,
  },
  recent_orders: {
    description: "10 most recent orders with customer name, status, and total.",
    sql: `
      SELECT
        o.order_id,
        o.order_date::text AS order_date,
        cu.name AS customer_name,
        o.status,
        ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS order_total
      FROM orders o
      JOIN customers cu
        ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1
      GROUP BY o.order_id, o.order_date, cu.name, o.status
      ORDER BY o.order_date DESC, o.order_id DESC
      LIMIT 10
    `,
  },
};

export interface BusinessQuestionResult {
  question: BusinessQuestion;
  description: string;
  orgId: string;
  rowCount: number;
  rows: QueryResultRow[];
  hint?: string;
}

export async function runBusinessQuestion(
  db: QueryExecutor,
  orgId: string,
  question: BusinessQuestion,
): Promise<BusinessQuestionResult> {
  const spec = QUESTION_QUERIES[question];
  const res = await db.query(spec.sql, [orgId]);

  let hint: string | undefined;
  if (res.rows.length === 0) {
    const custCount = await db.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM customers WHERE org_id = $1`,
      [orgId],
    );
    if ((custCount.rows[0]?.cnt ?? 0) === 0) {
      hint = `No sales data found for company "${orgId}". Run \`npm run db:seed -- --org ${orgId}\` to copy the Stockroom demo dataset into this company.`;
    }
  }

  return {
    question,
    description: spec.description,
    orgId,
    rowCount: res.rows.length,
    rows: res.rows,
    ...(hint ? { hint } : {}),
  };
}

export interface CompareDesignsResult {
  scenario: CompareScenario;
  orgId: string;
  anomalyExplanation: string;
  flatSpreadsheetRows: QueryResultRow[];
  normalized3nfRows: QueryResultRow[];
}

export const ORDER_STATUSES = ["pending", "paid", "refunded"] as const;
export const OrderStatusSchema = z.enum(ORDER_STATUSES);

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use an ISO date such as 2026-12-10.");

export const ListOrdersInputSchema = z.object({
  dateFrom: IsoDateSchema.optional().describe(
    "Earliest order date to include, inclusive, as YYYY-MM-DD.",
  ),
  dateTo: IsoDateSchema.optional().describe(
    "Latest order date to include, inclusive, as YYYY-MM-DD.",
  ),
  customerId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Only orders for this customer_id."),
  productId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Only orders containing this product_id."),
  status: OrderStatusSchema.optional().describe(
    "Only orders with this status: pending, paid or refunded.",
  ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("Page size, 1 to 50. The default is 20."),
  cursor: z
    .string()
    .max(500)
    .optional()
    .describe(
      "nextCursor from the previous page. Omit it for the first page.",
    ),
});

export type ListOrdersInput = z.infer<typeof ListOrdersInputSchema>;

export interface OrderListRow extends QueryResultRow {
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
  filters: Omit<ListOrdersInput, "cursor" | "limit"> & { limit: number };
  rowCount: number;
  pageTotal: string;
  rows: OrderListRow[];
  hasMore: boolean;
  nextCursor?: string;
}

interface DecodedCursor {
  orderDate: string;
  orderId: string;
}

function encodeCursor(row: OrderListRow): string {
  return Buffer.from(
    JSON.stringify({ d: row.order_date, o: row.order_id }),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(cursor: string): DecodedCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    ) as { d?: unknown; o?: unknown };
    if (typeof parsed.d !== "string" || typeof parsed.o !== "string") {
      throw new Error("bad cursor");
    }
    return { orderDate: parsed.d, orderId: parsed.o };
  } catch {
    // A damaged cursor is a caller mistake, not a database error.
    throw new Error(
      "Invalid cursor. Start again without a cursor to get the first page.",
    );
  }
}

function roundMoney(values: string[]): string {
  const cents = values.reduce((sum, value) => sum + Math.round(Number(value) * 100), 0);
  return (cents / 100).toFixed(2);
}

/**
 * Cursor pagination keeps the model's context small: a page of orders plus a
 * summary, never the whole table. The cursor is based on (order_date, order_id),
 * which matches the index added in migration 005.
 */
export async function listOrders(
  db: QueryExecutor,
  orgId: string,
  input: ListOrdersInput,
): Promise<ListOrdersResult> {
  const cursor = input.cursor ? decodeCursor(input.cursor) : null;
  const limit = input.limit;

  const res = await db.query<OrderListRow>(
    `SELECT
       o.order_id,
       o.order_date::text AS order_date,
       o.status,
       cu.customer_id,
       cu.name AS customer_name,
       COUNT(oi.line_no)::int AS line_count,
       COALESCE(SUM(oi.quantity), 0)::int AS units,
       ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::text AS order_total
     FROM orders o
     JOIN customers cu
       ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
     LEFT JOIN order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
       AND ($4::text IS NULL OR o.customer_id = $4)
       AND (
         $5::text IS NULL OR EXISTS (
           SELECT 1 FROM order_items x
           WHERE x.org_id = o.org_id
             AND x.order_id = o.order_id
             AND x.product_id = $5
         )
       )
       AND ($6::text IS NULL OR o.status = $6)
       AND (
         $7::date IS NULL
         OR (o.order_date, o.order_id) < ($7::date, $8::text)
       )
     GROUP BY o.order_id, o.order_date, o.status, cu.customer_id, cu.name
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT $9`,
    [
      orgId,
      input.dateFrom ?? null,
      input.dateTo ?? null,
      input.customerId ?? null,
      input.productId ?? null,
      input.status ?? null,
      cursor?.orderDate ?? null,
      cursor?.orderId ?? null,
      limit + 1,
    ],
  );

  const hasMore = res.rows.length > limit;
  const rows = hasMore ? res.rows.slice(0, limit) : res.rows;

  return {
    orgId,
    filters: {
      ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
      ...(input.dateTo ? { dateTo: input.dateTo } : {}),
      ...(input.customerId ? { customerId: input.customerId } : {}),
      ...(input.productId ? { productId: input.productId } : {}),
      ...(input.status ? { status: input.status } : {}),
      limit,
    },
    rowCount: rows.length,
    pageTotal: roundMoney(rows.map((row) => row.order_total)),
    rows,
    hasMore,
    ...(hasMore && rows.length > 0
      ? { nextCursor: encodeCursor(rows[rows.length - 1]) }
      : {}),
  };
}

export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export const SummaryGroupSchema = z.enum(SUMMARY_GROUPS);

export const SalesSummaryInputSchema = z.object({
  groupBy: SummaryGroupSchema.describe(
    "How to group paid revenue: month (chronological), product or customer (top rows by revenue).",
  ),
  dateFrom: IsoDateSchema.optional().describe(
    "Earliest order date to include, inclusive, as YYYY-MM-DD.",
  ),
  dateTo: IsoDateSchema.optional().describe(
    "Latest order date to include, inclusive, as YYYY-MM-DD.",
  ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe(
      "Maximum rows to return. Defaults to 12 for months and 10 for products or customers.",
    ),
});

export type SalesSummaryInput = z.infer<typeof SalesSummaryInputSchema>;

export interface SalesSummaryRow extends QueryResultRow {
  key: string;
  label: string;
  order_count?: number;
  units?: number;
  revenue: string;
}

export interface SalesSummaryResult {
  orgId: string;
  groupBy: (typeof SUMMARY_GROUPS)[number];
  dateFrom?: string;
  dateTo?: string;
  orderCount: number;
  totalRevenue: string;
  rowCount: number;
  rows: SalesSummaryRow[];
  note?: string;
}

export async function getSalesSummary(
  db: QueryExecutor,
  orgId: string,
  input: SalesSummaryInput,
): Promise<SalesSummaryResult> {
  const limit = input.limit ?? (input.groupBy === "month" ? 12 : 10);
  const dateFilter = `
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
  `;
  const params = [orgId, input.dateFrom ?? null, input.dateTo ?? null];

  const totals = await db.query<{ order_count: number; total_revenue: string }>(
    `SELECT
       COUNT(DISTINCT o.order_id)::int AS order_count,
       ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::text AS total_revenue
     FROM orders o
     JOIN order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1
       AND o.status = 'paid'
       ${dateFilter}`,
    params,
  );

  let rows: SalesSummaryRow[];
  if (input.groupBy === "month") {
    const res = await db.query<SalesSummaryRow>(
      `SELECT
         to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS key,
         to_char(date_trunc('month', o.order_date), 'FMMonth YYYY') AS label,
         COUNT(DISTINCT o.order_id)::int AS order_count,
         ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
       FROM orders o
       JOIN order_items oi
         ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE o.org_id = $1
         AND o.status = 'paid'
         ${dateFilter}
       GROUP BY date_trunc('month', o.order_date)
       ORDER BY key ASC
       LIMIT $4`,
      [...params, limit],
    );
    rows = res.rows;
  } else if (input.groupBy === "product") {
    const res = await db.query<SalesSummaryRow>(
      `SELECT
         p.product_id AS key,
         p.name AS label,
         SUM(oi.quantity)::int AS units,
         ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
       FROM products p
       JOIN order_items oi
         ON oi.org_id = p.org_id AND oi.product_id = p.product_id
       JOIN orders o
         ON o.org_id = oi.org_id AND o.order_id = oi.order_id
       WHERE oi.org_id = $1
         AND o.status = 'paid'
         ${dateFilter}
       GROUP BY p.product_id, p.name
       ORDER BY SUM(oi.quantity * oi.unit_price) DESC, p.name ASC
       LIMIT $4`,
      [...params, limit],
    );
    rows = res.rows;
  } else {
    const res = await db.query<SalesSummaryRow>(
      `SELECT
         cu.customer_id AS key,
         cu.name AS label,
         COUNT(DISTINCT o.order_id)::int AS order_count,
         ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
       FROM customers cu
       JOIN orders o
         ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
       JOIN order_items oi
         ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE cu.org_id = $1
         AND o.status = 'paid'
         ${dateFilter}
       GROUP BY cu.customer_id, cu.name
       ORDER BY SUM(oi.quantity * oi.unit_price) DESC, cu.name ASC
       LIMIT $4`,
      [...params, limit],
    );
    rows = res.rows;
  }

  const orderCount = totals.rows[0]?.order_count ?? 0;
  const totalRevenue = totals.rows[0]?.total_revenue ?? "0.00";
  const shown = roundMoney(rows.map((row) => row.revenue));
  const truncated = Number(shown) < Number(totalRevenue);

  return {
    orgId,
    groupBy: input.groupBy,
    ...(input.dateFrom ? { dateFrom: input.dateFrom } : {}),
    ...(input.dateTo ? { dateTo: input.dateTo } : {}),
    orderCount,
    totalRevenue,
    rowCount: rows.length,
    rows,
    ...(truncated
      ? {
          note: `Showing the top ${rows.length} rows (${shown} of ${totalRevenue}). Narrow the dates or raise the limit for more.`,
        }
      : {}),
  };
}

export interface OrderFormCustomer extends QueryResultRow {
  customerId: string;
  name: string;
  city: string | null;
}

export interface OrderFormProduct extends QueryResultRow {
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
 * Bounded pick-lists for the order form widget. The form needs the company's
 * real customer and product ids, but asking the model to fetch and repeat ids
 * is slow and error-prone, so this app-only tool hands them straight to the
 * widget. It is still scoped like every other tool: the company comes from the
 * verified token.
 */
export async function getOrderFormOptions(
  db: QueryExecutor,
  orgId: string,
  limitPerList = 200,
): Promise<OrderFormOptions> {
  const [customers, products] = await Promise.all([
    db.query<OrderFormCustomer>(
      `SELECT customer_id AS "customerId", name, city
       FROM customers
       WHERE org_id = $1
       ORDER BY name ASC
       LIMIT $2`,
      [orgId, limitPerList],
    ),
    db.query<OrderFormProduct>(
      `SELECT p.product_id AS "productId", p.name, c.name AS "categoryName",
              p.catalog_price::text AS "catalogPrice"
       FROM products p
       JOIN categories c
         ON c.org_id = p.org_id AND c.category_id = p.category_id
       WHERE p.org_id = $1
       ORDER BY p.name ASC
       LIMIT $2`,
      [orgId, limitPerList],
    ),
  ]);

  const counts = await db.query<{
    customer_count: number;
    product_count: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM customers WHERE org_id = $1) AS customer_count,
       (SELECT COUNT(*)::int FROM products WHERE org_id = $1) AS product_count`,
    [orgId],
  );

  const customerCount = counts.rows[0]?.customer_count ?? customers.rows.length;
  const productCount = counts.rows[0]?.product_count ?? products.rows.length;
  const truncated =
    customerCount > customers.rows.length || productCount > products.rows.length;

  return {
    orgId,
    customers: customers.rows,
    products: products.rows,
    truncated,
    ...(truncated
      ? {
          note: `Showing up to ${limitPerList} customers (${customerCount} total) and products (${productCount} total).`,
        }
      : {}),
  };
}

export const CreateOrderItemInputSchema = z.object({
  productId: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(1).max(1000),
});

export const CreateOrderInputSchema = z.object({
  customerId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("Existing customer_id in your company."),
  orderDate: IsoDateSchema.describe("Order date as YYYY-MM-DD."),
  status: OrderStatusSchema.default("pending").describe(
    "pending (default), paid or refunded.",
  ),
  items: z
    .array(CreateOrderItemInputSchema)
    .min(1)
    .max(50)
    .describe("One to 50 order lines. Each unit_price comes from the product catalog."),
});

export type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;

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
  /** True when a retried idempotent submit found the order already saved. */
  alreadyExisted?: boolean;
}

export interface CreateOrderOptions {
  eventEnvelope?: import("./tenant").TenantEnvelope;
  /**
   * A caller-supplied order id, used by submit_draft so a retry after a
   * successful write but a failed reply returns the same order instead of
   * creating a second one.
   */
  orderId?: string;
}

/**
 * One message for a missing customer, a missing product and another company's
 * row, so a caller cannot use the wording to learn that an ID exists elsewhere
 * (book lesson 19.10).
 */
export class OrderTargetNotFoundError extends Error {
  constructor() {
    super(
      "The customer or one of the products was not found in your company.",
    );
    this.name = "OrderTargetNotFoundError";
  }
}

/**
 * Reads an order back in the same shape createOrder returns, so an idempotent
 * retry can answer with the order already saved.
 */
async function loadExistingOrder(
  db: QueryExecutor,
  orgId: string,
  orderId: string,
): Promise<CreateOrderResult | null> {
  const order = await db.query<{
    order_id: string;
    customer_id: string;
    customer_name: string;
    order_date: string;
    status: string;
  }>(
    `SELECT
       o.order_id,
       o.customer_id,
       cu.name AS customer_name,
       o.order_date::text AS order_date,
       o.status
     FROM orders o
     JOIN customers cu
       ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
     WHERE o.org_id = $1 AND o.order_id = $2`,
    [orgId, orderId],
  );
  if (order.rows.length === 0) {
    return null;
  }

  const lines = await db.query<{
    line_no: number;
    product_id: string;
    product_name: string;
    quantity: number;
    unit_price: string;
  }>(
    `SELECT
       oi.line_no,
       oi.product_id,
       p.name AS product_name,
       oi.quantity,
       oi.unit_price::text AS unit_price
     FROM order_items oi
     JOIN products p
       ON p.org_id = oi.org_id AND p.product_id = oi.product_id
     WHERE oi.org_id = $1 AND oi.order_id = $2
     ORDER BY oi.line_no ASC`,
    [orgId, orderId],
  );

  const row = order.rows[0];
  const items: CreatedOrderItem[] = lines.rows.map((line) => {
    const lineCents =
      Math.round(Number(line.unit_price) * 100) * line.quantity;
    return {
      lineNo: line.line_no,
      productId: line.product_id,
      productName: line.product_name,
      quantity: line.quantity,
      unitPrice: line.unit_price,
      lineTotal: (lineCents / 100).toFixed(2),
    };
  });

  return {
    orgId,
    orderId: row.order_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    orderDate: row.order_date,
    status: row.status,
    items,
    total: roundMoney(items.map((item) => item.lineTotal)),
    alreadyExisted: true,
  };
}

export async function createOrder(
  db: QueryExecutor,
  orgId: string,
  input: CreateOrderInput,
  options: CreateOrderOptions = {},
): Promise<CreateOrderResult> {
  // Serialize Step 15 order commits per company, including threshold reads and cursor allocation.
  // Hash collisions only serialize unrelated companies; all data queries still use RLS.
  if (options.eventEnvelope) {
    if (options.eventEnvelope.orgId !== orgId) throw new Error("Event company mismatch.");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 15))", [orgId]);
  }
  const orderId =
    options.orderId ??
    `ord_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

  /**
   * A retried submit uses the same order id. If the first attempt saved the
   * order but its reply was lost, return that order instead of writing twice.
   */
  if (options.orderId) {
    const existing = await loadExistingOrder(db, orgId, options.orderId);
    if (existing) {
      return existing;
    }
  }

  const customer = await db.query<{ customer_id: string; name: string }>(
    `SELECT customer_id, name
     FROM customers
     WHERE org_id = $1 AND customer_id = $2`,
    [orgId, input.customerId],
  );
  if (customer.rows.length === 0) {
    throw new OrderTargetNotFoundError();
  }

  const productIds = [...new Set(input.items.map((item) => item.productId))];
  const products = await db.query<{
    product_id: string;
    name: string;
    catalog_price: string;
  }>(
    `SELECT product_id, name, catalog_price::text AS catalog_price
     FROM products
     WHERE org_id = $1 AND product_id = ANY($2::text[])`,
    [orgId, productIds],
  );
  if (products.rows.length !== productIds.length) {
    throw new OrderTargetNotFoundError();
  }

  const productMap = new Map(
    products.rows.map((product) => [product.product_id, product]),
  );

  /**
   * ON CONFLICT keeps two simultaneous submit calls for the same draft from
   * failing the tenant transaction: the second insert does nothing and then
   * reads the order the first call wrote.
   */
  const inserted = await db.query<{ order_id: string }>(
    `INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
     VALUES ($1, $2, $3, $4::date, $5)
     ON CONFLICT (org_id, order_id) DO NOTHING
     RETURNING order_id`,
    [orgId, orderId, input.customerId, input.orderDate, input.status],
  );

  if (inserted.rows.length === 0) {
    const existing = await loadExistingOrder(db, orgId, orderId);
    if (existing) {
      return existing;
    }
    throw new Error(
      `Order ${orderId} already exists but its lines could not be read.`,
    );
  }

  const createdItems: CreatedOrderItem[] = [];
  for (const [index, item] of input.items.entries()) {
    const product = productMap.get(item.productId);
    if (!product) {
      // Defensive: the length check above already covers this.
      throw new OrderTargetNotFoundError();
    }
    const lineNo = index + 1;
    await db.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       VALUES ($1, $2, $3, $4, $5, $6::numeric)`,
      [
        orgId,
        orderId,
        lineNo,
        item.productId,
        item.quantity,
        product.catalog_price,
      ],
    );
    const lineCents = Math.round(
      Number(product.catalog_price) * 100,
    ) * item.quantity;
    createdItems.push({
      lineNo,
      productId: product.product_id,
      productName: product.name,
      quantity: item.quantity,
      unitPrice: product.catalog_price,
      lineTotal: (lineCents / 100).toFixed(2),
    });
  }

  const result: CreateOrderResult = {
    orgId,
    orderId,
    customerId: customer.rows[0].customer_id,
    customerName: customer.rows[0].name,
    orderDate: input.orderDate,
    status: input.status,
    items: createdItems,
    total: roundMoney(createdItems.map((item) => item.lineTotal)),
  };
  if (options.eventEnvelope) {
    const { recordOrderEvents } = await import("./events");
    await recordOrderEvents(db, options.eventEnvelope, result);
  }
  return result;
}

export async function runCompareDesigns(
  db: QueryExecutor,
  orgId: string,
  scenario: CompareScenario,
): Promise<CompareDesignsResult> {
  switch (scenario) {
    case "customer_cities": {
      const flat = await db.query(
        `SELECT customer_id, customer_name, customer_city, COUNT(*)::int AS row_count
         FROM staging.flat_sales
         GROUP BY customer_id, customer_name, customer_city
         ORDER BY customer_id, customer_city`,
      );
      const norm = await db.query(
        `SELECT customer_id, name AS customer_name, city AS customer_city
         FROM customers
         WHERE org_id = $1
         ORDER BY customer_id`,
        [orgId],
      );
      return {
        scenario,
        orgId,
        anomalyExplanation:
          "Update anomaly: in staging.flat_sales, Karachi Foods (cust_01) appears with both 'Karachi' and 'Lahore' because customer_city is repeated on every order line. In the 3NF customers table, each customer has one row and one canonical city.",
        flatSpreadsheetRows: flat.rows,
        normalized3nfRows: norm.rows,
      };
    }

    case "product_prices": {
      const flat = await db.query(
        `SELECT product_id, product_name, catalog_price, COUNT(*)::int AS row_count
         FROM staging.flat_sales
         WHERE product_id NOT LIKE '%,%'
         GROUP BY product_id, product_name, catalog_price
         ORDER BY product_id, catalog_price`,
      );
      const norm = await db.query(
        `SELECT p.product_id, p.name AS product_name, p.catalog_price::text AS catalog_price,
                MIN(oi.unit_price)::text AS min_sale_price, MAX(oi.unit_price)::text AS max_sale_price
         FROM products p
         LEFT JOIN order_items oi
           ON oi.org_id = p.org_id AND oi.product_id = p.product_id
         WHERE p.org_id = $1
         GROUP BY p.product_id, p.name, p.catalog_price
         ORDER BY p.product_id`,
        [orgId],
      );
      return {
        scenario,
        orgId,
        anomalyExplanation:
          "Update anomaly vs deliberate copy: staging.flat_sales repeats catalog_price on every row, so Thermal Receipt Printer shows both 180.00 and 195.00 as the catalog price. In 3NF, products.catalog_price stores one current price (195.00) while order_items.unit_price preserves each order's historical sale price.",
        flatSpreadsheetRows: flat.rows,
        normalized3nfRows: norm.rows,
      };
    }

    case "multi_product_cells": {
      const flat = await db.query(
        `SELECT order_id, product_id, product_name, quantity, unit_price
         FROM staging.flat_sales
         WHERE product_id LIKE '%,%'
         ORDER BY order_id`,
      );
      const norm = await db.query(
        `SELECT oi.order_id, oi.line_no, oi.product_id, p.name AS product_name,
                oi.quantity, oi.unit_price::text AS unit_price
         FROM order_items oi
         JOIN products p
           ON p.org_id = oi.org_id AND p.product_id = oi.product_id
         WHERE oi.org_id = $1 AND oi.order_id IN ('ord_1002', 'ord_1006')
         ORDER BY oi.order_id, oi.line_no`,
        [orgId],
      );
      return {
        scenario,
        orgId,
        anomalyExplanation:
          "1NF violation: ord_1002 and ord_1006 in staging.flat_sales pack multiple comma-separated products, quantities, and prices into single cells, preventing standard SQL joins and sums. Normalization splits them into atomic order_items rows.",
        flatSpreadsheetRows: flat.rows,
        normalized3nfRows: norm.rows,
      };
    }

    case "category_revenue": {
      const flat = await db.query(
        `SELECT category_name,
                COUNT(*)::int AS row_count,
                ROUND(SUM(quantity::numeric * unit_price::numeric), 2)::text AS revenue
         FROM staging.flat_sales
         WHERE status = 'paid' AND product_id NOT LIKE '%,%'
         GROUP BY category_name
         ORDER BY SUM(quantity::numeric * unit_price::numeric) DESC`,
      );
      const norm = await db.query(
        `SELECT c.name AS category_name,
                SUM(oi.quantity)::int AS units_sold,
                ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS revenue
         FROM categories c
         JOIN products p
           ON p.org_id = c.org_id AND p.category_id = c.category_id
         JOIN order_items oi
           ON oi.org_id = p.org_id AND oi.product_id = p.product_id
         JOIN orders o
           ON o.org_id = oi.org_id AND o.order_id = oi.order_id
         WHERE c.org_id = $1 AND o.status = 'paid'
         GROUP BY c.category_id, c.name
         ORDER BY SUM(oi.quantity * oi.unit_price) DESC`,
        [orgId],
      );
      return {
        scenario,
        orgId,
        anomalyExplanation:
          "Aggregation failure in flat design: naive SQL on staging.flat_sales must exclude multi-product comma-separated rows (or fail casting '2, 1' to integer), undercounting Hardware and Packaging revenue. The 3NF tables sum every atomic order line accurately.",
        flatSpreadsheetRows: flat.rows,
        normalized3nfRows: norm.rows,
      };
    }
  }
}
