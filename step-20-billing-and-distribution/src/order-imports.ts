import { z } from "zod";
import { readPlan } from "./billing";
import type { QueryExecutor } from "./db";
import {
  TraceContextSchema,
  withQueueConsumeSpan,
  type TraceContext,
} from "./observability";
import {
  ORDER_STATUSES,
  OrderTargetNotFoundError,
  createOrder,
} from "./sales-queries";
import {
  resolveTenantContext,
  type TenantContext,
  type TenantEnvelope,
} from "./tenant";
import { routeTenantDb } from "./tenant-router";

/**
 * Step 13 keeps step 12's background order import.
 *
 * A CSV upload becomes one `imports` row plus one queued message per batch of
 * rows (50 rows per message). The consumer validates each row, writes an order
 * for the good ones, records a reason for the bad ones, and updates the import
 * status the model can poll with `get_import_status`.
 *
 * Two rules make the at-least-once queue safe:
 * - Each row's order id is derived from (importId, rowNo), so a redelivered
 *   message finds the same order instead of creating a second one.
 * - The counters are counted from `import_rows`, not incremented, so processing
 *   a message twice cannot double-count a row.
 */

export const ORDER_IMPORT_QUEUE = "learn-mcp-step-20-order-imports";
export const ORDER_IMPORT_DLQ = "learn-mcp-step-20-order-imports-dlq";

/** The queue names are environment bindings so staging never shares production queues. */
export function orderImportQueueName(env: unknown): string {
  const configured = (env as { ORDER_IMPORT_QUEUE_NAME?: unknown } | undefined)?.ORDER_IMPORT_QUEUE_NAME;
  return typeof configured === "string" && configured.trim() ? configured.trim() : ORDER_IMPORT_QUEUE;
}
export function orderImportDlqName(env: unknown): string {
  const configured = (env as { ORDER_IMPORT_DLQ_NAME?: unknown } | undefined)?.ORDER_IMPORT_DLQ_NAME;
  return typeof configured === "string" && configured.trim() ? configured.trim() : ORDER_IMPORT_DLQ;
}
export const ORDER_IMPORT_BATCH_ROWS = 50;
export const MAX_IMPORT_ROWS = 1_000;
export const MAX_CSV_CHARS = 200_000;

const REQUIRED_COLUMNS = [
  "customer_id",
  "order_date",
  "product_id",
  "quantity",
  "status",
] as const;

type RequiredColumn = (typeof REQUIRED_COLUMNS)[number];

export interface ParsedImportRow {
  rowNo: number;
  customerId?: string;
  orderDate?: string;
  productId?: string;
  quantity?: string;
  status?: string;
  /**
   * A structural problem found while reading the CSV (for example the wrong
   * number of cells). The consumer records this as a failed row.
   */
  problem?: string;
}

export type ParseImportCsvResult =
  | {
      ok: true;
      sourceName: string;
      totalRows: number;
      rows: ParsedImportRow[];
    }
  | { ok: false; message: string };

export const BulkImportOrdersInputSchema = z.object({
  csv: z
    .string()
    .min(1)
    .max(MAX_CSV_CHARS)
    .describe(
      "The whole CSV as text. The header must be customer_id,order_date,product_id,quantity,status. " +
        `Up to ${MAX_IMPORT_ROWS} order rows; each row becomes one order with one line.`,
    ),
  sourceName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe("Optional file name to show in the import status, for example january-orders.csv."),
});

export const GetImportStatusInputSchema = z.object({
  importId: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "The importId returned by bulk_import_orders. Omit it to list this company's five most recent imports.",
    ),
});

const ImportRowMessageSchema = z.object({
  rowNo: z.number().int().min(1),
  customerId: z.string().max(100).optional(),
  orderDate: z.string().max(20).optional(),
  productId: z.string().max(100).optional(),
  quantity: z.string().max(20).optional(),
  status: z.string().max(20).optional(),
  problem: z.string().max(300).optional(),
});

export const OrderImportMessageSchema = z.object({
  kind: z.literal("order-import"),
  envelope: z.object({
    orgId: z.string().min(1).max(100),
    userId: z.string().min(1).max(100),
    requestId: z.string().min(1).max(100),
  }),
  importId: z.string().min(1).max(100),
  batchNo: z.number().int().min(1),
  rows: z.array(ImportRowMessageSchema).min(1).max(ORDER_IMPORT_BATCH_ROWS),
  // Optional so messages queued before this step still parse; used only to link spans.
  trace: TraceContextSchema.optional(),
});

export type OrderImportMessage = z.infer<typeof OrderImportMessageSchema>;

export interface OrderImportQueueEnv {
  DB: D1Database;
  HYPERDRIVE?: { connectionString: string };
  HYPERDRIVE_ENTERPRISE?: { connectionString: string };
}

export interface ImportFailure {
  rowNo: number;
  reason: string;
}

export interface ImportStatus {
  importId: string;
  sourceName: string;
  status: string;
  totalRows: number;
  rowsDone: number;
  rowsFailed: number;
  pendingRows: number;
  finished: boolean;
  createdAt: string;
  updatedAt: string;
  refusalReason: string | null;
  failures: ImportFailure[];
}

export interface ImportStatusResult {
  orgId: string;
  imports: ImportStatus[];
}

/**
 * Reads one CSV into rows. Quoted fields may contain commas and newlines; a
 * doubled quote means one literal quote. Blank lines are ignored.
 */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (inQuotes) {
    throw new Error("The CSV has an unclosed quoted field.");
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

export function parseImportCsv(
  csv: string,
  sourceName: string,
): ParseImportCsvResult {
  const text = csv.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (text.length > MAX_CSV_CHARS) {
    return {
      ok: false,
      message: `The CSV is larger than the ${MAX_CSV_CHARS.toLocaleString()} character limit. Split it into smaller files.`,
    };
  }

  let table: string[][];
  try {
    table = parseCsvRows(text);
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }

  if (table.length === 0) {
    return { ok: false, message: "The CSV is empty." };
  }

  const header = table[0].map((cell) => cell.trim().toLowerCase());
  const duplicate = header.find(
    (name, index) => name !== "" && header.indexOf(name) !== index,
  );
  if (duplicate) {
    return {
      ok: false,
      message: `The CSV header repeats the column "${duplicate}". Check the header row.`,
    };
  }

  const missing = REQUIRED_COLUMNS.filter((name) => !header.includes(name));
  const unexpected = header.filter(
    (name) => !(REQUIRED_COLUMNS as readonly string[]).includes(name),
  );
  if (missing.length > 0 || unexpected.length > 0) {
    const parts: string[] = [];
    if (missing.length > 0) {
      parts.push(`missing ${missing.join(", ")}`);
    }
    if (unexpected.length > 0) {
      parts.push(`unexpected ${unexpected.join(", ")}`);
    }
    return {
      ok: false,
      message:
        `The CSV header must be exactly ${REQUIRED_COLUMNS.join(",")}. ` +
        `It has ${parts.join(" and ")}.`,
    };
  }

  const dataRows = table.slice(1);
  if (dataRows.length === 0) {
    return { ok: false, message: "The CSV has a header but no order rows." };
  }
  if (dataRows.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      message: `The CSV has ${dataRows.length} order rows; the limit is ${MAX_IMPORT_ROWS}. Split it into smaller files.`,
    };
  }

  const columnIndex = new Map<RequiredColumn, number>();
  for (const name of REQUIRED_COLUMNS) {
    columnIndex.set(name, header.indexOf(name));
  }

  const rows = dataRows.map<ParsedImportRow>((cells, index) => {
    const rowNo = index + 1;
    if (cells.length !== header.length) {
      return {
        rowNo,
        problem: `Row ${rowNo} has ${cells.length} column(s); the header has ${header.length}.`,
      };
    }

    const value = (name: RequiredColumn): string => {
      const position = columnIndex.get(name);
      return position === undefined ? "" : (cells[position] ?? "").trim();
    };

    return {
      rowNo,
      customerId: value("customer_id"),
      orderDate: value("order_date"),
      productId: value("product_id"),
      quantity: value("quantity"),
      status: value("status"),
    };
  });

  return {
    ok: true,
    sourceName,
    totalRows: rows.length,
    rows,
  };
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isOrderStatus(value: string): value is (typeof ORDER_STATUSES)[number] {
  return (ORDER_STATUSES as readonly string[]).includes(value);
}

export interface ValidImportRow {
  customerId: string;
  orderDate: string;
  productId: string;
  quantity: number;
  status: (typeof ORDER_STATUSES)[number];
}

export type ImportRowValidation =
  | { ok: true; value: ValidImportRow }
  | { ok: false; reason: string };

/**
 * Validates one parsed row. The reason is written to `import_rows.reason` and
 * shown to the model, so it names the field and the expected value.
 */
export function validateImportRow(row: ParsedImportRow): ImportRowValidation {
  if (row.problem) {
    return { ok: false, reason: row.problem };
  }

  const customerId = (row.customerId ?? "").trim();
  if (!customerId) {
    return { ok: false, reason: `Row ${row.rowNo}: customer_id is required.` };
  }
  if (customerId.length > 100) {
    return {
      ok: false,
      reason: `Row ${row.rowNo}: customer_id is longer than 100 characters.`,
    };
  }

  const orderDate = (row.orderDate ?? "").trim();
  if (!isIsoDate(orderDate)) {
    return {
      ok: false,
      reason: `Row ${row.rowNo}: order_date "${orderDate}" is not a real date in YYYY-MM-DD form.`,
    };
  }

  const productId = (row.productId ?? "").trim();
  if (!productId) {
    return { ok: false, reason: `Row ${row.rowNo}: product_id is required.` };
  }
  if (productId.length > 100) {
    return {
      ok: false,
      reason: `Row ${row.rowNo}: product_id is longer than 100 characters.`,
    };
  }

  const quantityText = (row.quantity ?? "").trim();
  if (!/^\d+$/.test(quantityText)) {
    return {
      ok: false,
      reason: `Row ${row.rowNo}: quantity "${quantityText}" must be a whole number from 1 to 1,000.`,
    };
  }
  const quantity = Number(quantityText);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1_000) {
    return {
      ok: false,
      reason: `Row ${row.rowNo}: quantity "${quantityText}" must be a whole number from 1 to 1,000.`,
    };
  }

  const statusText = (row.status ?? "").trim().toLowerCase();
  const status = statusText === "" ? "pending" : statusText;
  if (!isOrderStatus(status)) {
    return {
      ok: false,
      reason: `Row ${row.rowNo}: status "${statusText}" must be pending, paid or refunded (or empty for pending).`,
    };
  }

  return {
    ok: true,
    value: { customerId, orderDate, productId, quantity, status },
  };
}

export function createImportId(): string {
  return `imp_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
}

/** The id is stable for a row, so a redelivered message updates, not duplicates. */
export function orderIdForImportRow(importId: string, rowNo: number): string {
  const suffix = importId.replace(/[^a-zA-Z0-9]/g, "").slice(-16);
  return `ord_${suffix}_${rowNo}`;
}

export async function insertImport(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  importId: string,
  sourceName: string,
  totalRows: number,
): Promise<void> {
  await db.query(
    `INSERT INTO imports (org_id, import_id, created_by, source_name, total_rows, status)
     VALUES ($1, $2, $3, $4, $5, 'queued')`,
    [orgId, importId, userId, sourceName, totalRows],
  );
}

export function buildOrderImportBatches(
  importId: string,
  envelope: TenantEnvelope,
  rows: ParsedImportRow[],
  trace?: TraceContext,
): OrderImportMessage[] {
  const messages: OrderImportMessage[] = [];
  for (let start = 0; start < rows.length; start += ORDER_IMPORT_BATCH_ROWS) {
    messages.push({
      kind: "order-import",
      envelope,
      importId,
      batchNo: messages.length + 1,
      rows: rows.slice(start, start + ORDER_IMPORT_BATCH_ROWS),
      ...(trace ? { trace } : {}),
    });
  }
  return messages;
}

async function recordRowDone(
  db: QueryExecutor,
  orgId: string,
  importId: string,
  rowNo: number,
  orderId: string,
): Promise<void> {
  await db.query(
    `INSERT INTO import_rows (org_id, import_id, row_no, status, reason, order_id)
     VALUES ($1, $2, $3, 'done', NULL, $4)
     ON CONFLICT (org_id, import_id, row_no)
     DO UPDATE SET
       status = 'done',
       reason = NULL,
       order_id = EXCLUDED.order_id,
       updated_at = now()`,
    [orgId, importId, rowNo, orderId],
  );
}

async function recordRowFailed(
  db: QueryExecutor,
  orgId: string,
  importId: string,
  rowNo: number,
  reason: string,
): Promise<void> {
  await db.query(
    `INSERT INTO import_rows (org_id, import_id, row_no, status, reason)
     VALUES ($1, $2, $3, 'failed', $4)
     ON CONFLICT (org_id, import_id, row_no)
     DO UPDATE SET
       reason = EXCLUDED.reason,
       updated_at = now()
     WHERE import_rows.status <> 'done'`,
    [orgId, importId, rowNo, reason],
  );
}

interface OutcomeCounts {
  rowsDone: number;
  rowsFailed: number;
}

async function countOutcomes(
  db: QueryExecutor,
  orgId: string,
  importId: string,
): Promise<OutcomeCounts> {
  const result = await db.query<{ rows_done: number; rows_failed: number }>(
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0)::int AS rows_done,
       COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0)::int AS rows_failed
     FROM import_rows
     WHERE org_id = $1 AND import_id = $2`,
    [orgId, importId],
  );
  return {
    rowsDone: result.rows[0]?.rows_done ?? 0,
    rowsFailed: result.rows[0]?.rows_failed ?? 0,
  };
}

async function refreshImportStatus(
  db: QueryExecutor,
  orgId: string,
  importId: string,
): Promise<OutcomeCounts> {
  await db.query(
    `UPDATE imports i
     SET status = CASE
           WHEN COALESCE(
             (SELECT COUNT(*) FROM import_rows r
              WHERE r.org_id = i.org_id AND r.import_id = i.import_id), 0) >= i.total_rows
           THEN 'completed'
           ELSE 'processing'
         END,
         updated_at = now()
     WHERE i.org_id = $1 AND i.import_id = $2
       AND i.status IN ('queued', 'processing')`,
    [orgId, importId],
  );
  return countOutcomes(db, orgId, importId);
}

export async function refuseImport(
  db: QueryExecutor,
  orgId: string,
  importId: string,
  reason: string,
): Promise<void> {
  await db.query(
    `UPDATE imports
     SET status = 'refused', refusal_reason = $3, updated_at = now()
     WHERE org_id = $1 AND import_id = $2
       AND status IN ('queued', 'processing')`,
    [orgId, importId, reason],
  );
}

export interface ProcessImportResult {
  outcome: "processed" | "completed" | "refused" | "missing";
  rowsDone: number;
  rowsFailed: number;
}

/**
 * Runs one queued batch inside the caller's tenant transaction.
 *
 * A transient database error is thrown so the message is retried; a bad row is
 * recorded and the rest of the batch continues.
 */
export async function processImportMessage(
  db: QueryExecutor,
  caller: TenantContext,
  message: OrderImportMessage,
  authorize: () => Promise<boolean> = async () => true,
): Promise<ProcessImportResult> {
  const importRows = await db.query<{
    status: string;
    total_rows: number;
    created_by: string;
  }>(
    `SELECT status, total_rows, created_by
     FROM imports
     WHERE org_id = $1 AND import_id = $2`,
    [caller.orgId, message.importId],
  );

  if (importRows.rows.length === 0) {
    return { outcome: "missing", rowsDone: 0, rowsFailed: 0 };
  }

  const status = importRows.rows[0].status;
  if (status === "refused") {
    const counts = await countOutcomes(db, caller.orgId, message.importId);
    return { outcome: "refused", ...counts };
  }
  if (status === "completed") {
    const counts = await countOutcomes(db, caller.orgId, message.importId);
    return { outcome: "completed", ...counts };
  }

  /**
   * The envelope user and the import's creator must agree. A message that names
   * another member of the company must not run their import.
   */
  if (importRows.rows[0].created_by !== caller.userId) {
    await refuseImport(
      db,
      caller.orgId,
      message.importId,
      "The import was refused because the queued message does not match the user who started it.",
    );
    const counts = await countOutcomes(db, caller.orgId, message.importId);
    return { outcome: "refused", ...counts };
  }

  await db.query(
    `UPDATE imports
     SET status = 'processing', updated_at = now()
     WHERE org_id = $1 AND import_id = $2 AND status = 'queued'`,
    [caller.orgId, message.importId],
  );

  for (const row of message.rows) {
    if (!(await authorize())) {
      await refuseImport(db, caller.orgId, message.importId, "Import authority revoked mid-run; remaining rows were not written.");
      return { outcome: "refused", ...await countOutcomes(db, caller.orgId, message.importId) };
    }
    const validation = validateImportRow(row);
    if (!validation.ok) {
      await recordRowFailed(
        db,
        caller.orgId,
        message.importId,
        row.rowNo,
        validation.reason,
      );
      continue;
    }

    const orderId = orderIdForImportRow(message.importId, row.rowNo);
    try {
      await createOrder(
        db,
        caller.orgId,
        {
          customerId: validation.value.customerId,
          orderDate: validation.value.orderDate,
          status: validation.value.status,
          items: [
            {
              productId: validation.value.productId,
              quantity: validation.value.quantity,
            },
          ],
        },
        { orderId, eventEnvelope: { orgId: caller.orgId, userId: caller.userId, requestId: caller.requestId } },
      );
      await recordRowDone(
        db,
        caller.orgId,
        message.importId,
        row.rowNo,
        orderId,
      );
    } catch (err) {
      if (err instanceof OrderTargetNotFoundError) {
        await recordRowFailed(
          db,
          caller.orgId,
          message.importId,
          row.rowNo,
          err.message,
        );
        continue;
      }
      throw err;
    }
  }

  const counts = await refreshImportStatus(
    db,
    caller.orgId,
    message.importId,
  );
  return { outcome: "processed", ...counts };
}

export async function getImportStatus(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  importId?: string,
): Promise<ImportStatusResult> {
  const imports = await db.query<{
    import_id: string;
    source_name: string;
    status: string;
    total_rows: number;
    rows_done: number;
    rows_failed: number;
    created_at: string;
    updated_at: string;
    refusal_reason: string | null;
  }>(
    `SELECT
       i.import_id,
       i.source_name,
       i.status,
       i.total_rows,
       COALESCE(SUM(CASE WHEN r.status = 'done' THEN 1 ELSE 0 END), 0)::int AS rows_done,
       COALESCE(SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END), 0)::int AS rows_failed,
       i.created_at::text AS created_at,
       i.updated_at::text AS updated_at,
       i.refusal_reason
     FROM imports i
     LEFT JOIN import_rows r
       ON r.org_id = i.org_id AND r.import_id = i.import_id
     WHERE i.org_id = $1
       AND i.created_by = $2
       AND ($3::text IS NULL OR i.import_id = $3)
     GROUP BY i.org_id, i.import_id, i.source_name, i.status, i.total_rows,
              i.created_at, i.updated_at, i.refusal_reason
     ORDER BY i.created_at DESC
     LIMIT 5`,
    [orgId, userId, importId ?? null],
  );

  if (imports.rows.length === 0) {
    return { orgId, imports: [] };
  }

  const ids = imports.rows.map((row) => row.import_id);
  const failures = await db.query<{
    import_id: string;
    row_no: number;
    reason: string;
  }>(
    `SELECT import_id, row_no, reason
     FROM import_rows
     WHERE org_id = $1
       AND status = 'failed'
       AND reason IS NOT NULL
       AND import_id = ANY($2::text[])
     ORDER BY import_id ASC, row_no ASC
     LIMIT 50`,
    [orgId, ids],
  );

  const failuresByImport = new Map<string, ImportFailure[]>();
  for (const failure of failures.rows) {
    const list = failuresByImport.get(failure.import_id) ?? [];
    list.push({ rowNo: failure.row_no, reason: failure.reason });
    failuresByImport.set(failure.import_id, list);
  }

  return {
    orgId,
    imports: imports.rows.map((row) => {
      const rowsDone = row.rows_done;
      const rowsFailed = row.rows_failed;
      return {
        importId: row.import_id,
        sourceName: row.source_name,
        status: row.status,
        totalRows: row.total_rows,
        rowsDone,
        rowsFailed,
        pendingRows: Math.max(0, row.total_rows - rowsDone - rowsFailed),
        finished: row.status === "completed" || row.status === "refused",
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        refusalReason: row.refusal_reason,
        failures: (failuresByImport.get(row.import_id) ?? []).slice(0, 5),
      };
    }),
  };
}

export function formatImportStatusText(result: ImportStatusResult): string {
  const lines: string[] = [];
  for (const item of result.imports) {
    lines.push(
      `Import ${item.importId} (${item.sourceName}): ${item.rowsDone}/${item.totalRows} row(s) done, ` +
        `${item.rowsFailed} failed, ${item.pendingRows} pending; status ${item.status}.`,
    );
    if (item.status === "refused" && item.refusalReason) {
      lines.push(`  Refused: ${item.refusalReason}`);
    }
    for (const failure of item.failures) {
      lines.push(`  Row ${failure.rowNo}: ${failure.reason}`);
    }
    if (item.rowsFailed > item.failures.length) {
      lines.push(
        `  Showing ${item.failures.length} of ${item.rowsFailed} failures.`,
      );
    }
  }
  return lines.join("\n");
}

async function resolveOrgDatabaseBinding(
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

function canImportOrders(role: string): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

async function refuseImportWithoutMembership(
  env: OrderImportQueueEnv,
  orgId: string,
  importId: string,
  reason: string,
  overrideDb?: QueryExecutor,
): Promise<void> {
  const databaseBinding = await resolveOrgDatabaseBinding(env.DB, orgId);
  await routeTenantDb(
    env as unknown as Record<string, unknown>,
    { orgId, databaseBinding },
    (db) => refuseImport(db, orgId, importId, reason),
    overrideDb,
  );
}

export interface OrderImportHandlerOptions {
  /**
   * Tests pass a PGlite-backed executor so the queue handler runs without a
   * live Hyperdrive. Production never sets it.
   */
  overrideDb?: QueryExecutor;
}

/**
 * Main queue consumer. Each message is acked alone: one bad message retries
 * without re-running its neighbours. After `maxRetries` Cloudflare moves it to
 * the dead-letter queue.
 */
export async function handleOrderImportBatch(
  batch: MessageBatch<unknown>,
  env: OrderImportQueueEnv,
  options: OrderImportHandlerOptions = {},
): Promise<void> {
  for (const message of batch.messages) {
    const parsed = OrderImportMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error("Discarding an invalid order-import message.");
      message.ack();
      continue;
    }

    const payload = parsed.data;
    try {
      await withQueueConsumeSpan(
        orderImportQueueName(env),
        "process",
        { "stockroom.queue.kind": "order-import" },
        payload.trace,
        async () => {
      const resolution = await resolveTenantContext(
        env.DB,
        {
          sub: payload.envelope.userId,
          org_id: payload.envelope.orgId,
        },
        payload.envelope.requestId,
      );

      if (!resolution.ok || !canImportOrders(resolution.context.role)) {
        await refuseImportWithoutMembership(
          env,
          payload.envelope.orgId,
          payload.importId,
          "The import was refused because the user who started it is no longer a member with permission to import orders.",
          options.overrideDb,
        );
        message.ack();
        return;
      }

      await routeTenantDb(
        env as unknown as Record<string, unknown>,
        resolution.context,
        (db) => processImportMessage(db, resolution.context, payload, async () => {
          const current = await resolveTenantContext(env.DB, { sub: payload.envelope.userId, org_id: payload.envelope.orgId }, payload.envelope.requestId);
          return current.ok && canImportOrders(current.context.role) && (await readPlan(db, current.context.orgId)).background;
        }),
        options.overrideDb,
      );
      message.ack();
        },
      );
    } catch (err) {
      console.error(
        `Order import ${payload.importId} batch ${payload.batchNo} failed: Request failed; retry scheduled.`,
      );
      message.retry({ delaySeconds: 10 });
    }
  }
}

/**
 * Dead-letter consumer. A message here has already failed its retries, so it is
 * recorded as failed rows (never overwriting a row that succeeded) and acked.
 */
export async function handleOrderImportDlqBatch(
  batch: MessageBatch<unknown>,
  env: OrderImportQueueEnv,
  options: OrderImportHandlerOptions = {},
): Promise<void> {
  for (const message of batch.messages) {
    const parsed = OrderImportMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error("Discarding an invalid dead-letter order-import message.");
      message.ack();
      continue;
    }

    const payload = parsed.data;
    try {
      await withQueueConsumeSpan(
        orderImportDlqName(env),
        "process",
        { "stockroom.queue.kind": "order-import-dlq" },
        payload.trace,
        async () => {
      const resolution = await resolveTenantContext(
        env.DB,
        {
          sub: payload.envelope.userId,
          org_id: payload.envelope.orgId,
        },
        payload.envelope.requestId,
      );

      if (!resolution.ok || !canImportOrders(resolution.context.role)) {
        await refuseImportWithoutMembership(
          env,
          payload.envelope.orgId,
          payload.importId,
          "The import was refused because the user who started it is no longer a member with permission to import orders.",
          options.overrideDb,
        );
        message.ack();
        return;
      }

      await routeTenantDb(
        env as unknown as Record<string, unknown>,
        resolution.context,
        async (db) => {
          const importRows = await db.query<{
            status: string;
            created_by: string;
          }>(
            `SELECT status, created_by
             FROM imports
             WHERE org_id = $1 AND import_id = $2`,
            [payload.envelope.orgId, payload.importId],
          );
          const status = importRows.rows[0]?.status;
          if (!status || status === "refused" || status === "completed") {
            return;
          }
          if (importRows.rows[0].created_by !== payload.envelope.userId) {
            await refuseImport(
              db,
              payload.envelope.orgId,
              payload.importId,
              "The import was refused because the queued message does not match the user who started it.",
            );
            return;
          }

          const reason =
            "This row's import message failed after several retries, so no order was saved for it. Check the row and import it again.";
          for (const row of payload.rows) {
            await recordRowFailed(
              db,
              payload.envelope.orgId,
              payload.importId,
              row.rowNo,
              reason,
            );
          }
          await refreshImportStatus(db, payload.envelope.orgId, payload.importId);
        },
        options.overrideDb,
      );
      message.ack();
        },
      );
    } catch (err) {
      console.error(
        `Dead-letter order import ${payload.importId} batch ${payload.batchNo} could not be recorded: Request failed; retry scheduled.`,
      );
      message.retry({ delaySeconds: 30 });
    }
  }
}
