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
