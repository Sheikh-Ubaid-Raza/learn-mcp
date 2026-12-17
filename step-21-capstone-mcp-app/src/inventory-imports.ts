import { z } from "zod";
import type { QueryExecutor } from "./db";
import { withQueueConsumeSpan } from "./observability";
import { resolveTenantContext, type TenantEnvelope } from "./tenant";
import { routeTenantDb } from "./tenant-router";

export const MAX_IMPORT_CSV_BYTES = 65_536;
export const MAX_IMPORT_ROWS = 50;
export const IMPORT_BATCH_SIZE = 10;

export const ImportTypeSchema = z.enum(["stock_counts", "supplier_prices"]);
export type ImportType = z.infer<typeof ImportTypeSchema>;

export const ImportInventoryCsvInputSchema = z.object({
  importType: ImportTypeSchema.describe(
    "Type of CSV import: 'stock_counts' (columns: sku,on_hand,notes) or 'supplier_prices' (columns: sku,unit_cost_cents).",
  ),
  csv: z
    .string()
    .min(5)
    .max(MAX_IMPORT_CSV_BYTES, `CSV exceeds ${MAX_IMPORT_CSV_BYTES}-byte limit.`),
});

export const GetImportStatusInputSchema = z.object({
  importId: z.string().trim().min(1).max(80),
});

export interface ParsedImportRow {
  rowNumber: number;
  sku: string;
  value: number;
  notes: string;
}

export interface FailedImportRow {
  rowNumber: number;
  raw: string;
  reason: string;
}

export interface InventoryImportQueueMessage {
  importId: string;
  importType: ImportType;
  tenant: TenantEnvelope;
  rows: ParsedImportRow[];
}

export interface ImportStatusView {
  id: string;
  importType: ImportType;
  status: string;
  totalRows: number;
  processedRows: number;
  succeededRows: number;
  failedRows: number;
  errors: FailedImportRow[];
  createdAt: string;
  updatedAt: string;
}

export function createImportId(): string {
  return `imp_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

export function inventoryImportQueueName(env: Record<string, unknown>): string {
  return typeof env.IMPORT_QUEUE_NAME === "string" && env.IMPORT_QUEUE_NAME
    ? env.IMPORT_QUEUE_NAME
    : "learn-mcp-step-21-inventory-imports";
}

export function parseInventoryCsv(
  importType: ImportType,
  csv: string,
): { valid: ParsedImportRow[]; invalid: FailedImportRow[]; totalRows: number } {
  const bytes = new TextEncoder().encode(csv).byteLength;
  if (bytes > MAX_IMPORT_CSV_BYTES) {
    throw new Error(`CSV is ${bytes} bytes, exceeding the ${MAX_IMPORT_CSV_BYTES}-byte limit.`);
  }

  const lines = csv
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    throw new Error("CSV must include a header row and at least one data row.");
  }

  const header = lines[0]!.toLowerCase().split(",").map((c) => c.trim());
  const expectedCol = importType === "stock_counts" ? "on_hand" : "unit_cost_cents";
  if (header[0] !== "sku" || header[1] !== expectedCol) {
    throw new Error(
      `Invalid header for ${importType}. Expected "sku,${expectedCol}" as the first two columns.`,
    );
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_IMPORT_ROWS) {
    throw new Error(
      `CSV has ${dataLines.length} rows, exceeding the free-tier bound of ${MAX_IMPORT_ROWS} rows per import.`,
    );
  }

  const valid: ParsedImportRow[] = [];
  const invalid: FailedImportRow[] = [];

  for (let i = 0; i < dataLines.length; i++) {
    const rowNumber = i + 2;
    const raw = dataLines[i]!;
    const parts = raw.split(",").map((p) => p.trim());
    const sku = parts[0] ?? "";
    const numRaw = parts[1] ?? "";
    const notes = (parts[2] ?? "").slice(0, 200);

    if (!sku || sku.length > 64) {
      invalid.push({ rowNumber, raw, reason: "Missing or overly long SKU." });
      continue;
    }

    const parsed = Number(numRaw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000) {
      invalid.push({
        rowNumber,
        raw,
        reason: `Invalid ${expectedCol} "${numRaw}" (must be an integer between 0 and 1,000,000).`,
      });
      continue;
    }

    valid.push({ rowNumber, sku, value: parsed, notes });
  }

  return { valid, invalid, totalRows: dataLines.length };
}

export function buildImportBatches(
  importId: string,
  importType: ImportType,
  tenant: TenantEnvelope,
  rows: ParsedImportRow[],
): InventoryImportQueueMessage[] {
  const batches: InventoryImportQueueMessage[] = [];
  for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
    batches.push({
      importId,
      importType,
      tenant,
      rows: rows.slice(i, i + IMPORT_BATCH_SIZE),
    });
  }
  return batches;
}

export async function insertImportRecord(
  db: QueryExecutor,
  orgId: string,
  userId: string,
  importId: string,
  importType: ImportType,
  totalRows: number,
  preFailed: FailedImportRow[],
  queuedCount: number,
): Promise<void> {
  const status =
    queuedCount === 0
      ? preFailed.length > 0
        ? "completed_with_errors"
        : "completed"
      : "queued";

  await db.query(
    `INSERT INTO inventory_imports
       (id, org_id, created_by, import_type, status, total_rows, processed_rows, succeeded_rows, failed_rows, error_summary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9::jsonb)`,
    [
      importId,
      orgId,
      userId,
      importType,
      status,
      totalRows,
      preFailed.length,
      preFailed.length,
      JSON.stringify(preFailed.slice(0, 25)),
    ],
  );
}

export async function getImportStatus(
  db: QueryExecutor,
  importId: string,
): Promise<ImportStatusView | null> {
  const res = await db.query<{
    id: string;
    import_type: ImportType;
    status: string;
    total_rows: number;
    processed_rows: number;
    succeeded_rows: number;
    failed_rows: number;
    error_summary: FailedImportRow[];
    created_at: string;
    updated_at: string;
  }>(
    `SELECT
       id, import_type, status, total_rows, processed_rows,
       succeeded_rows, failed_rows, error_summary,
       created_at::text, updated_at::text
     FROM inventory_imports
     WHERE id = $1
     LIMIT 1`,
    [importId],
  );

  const row = res.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    importType: row.import_type,
    status: row.status,
    totalRows: row.total_rows,
    processedRows: row.processed_rows,
    succeededRows: row.succeeded_rows,
    failedRows: row.failed_rows,
    errors: Array.isArray(row.error_summary) ? row.error_summary : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function processImportBatchMessage(
  env: Env,
  msg: InventoryImportQueueMessage,
): Promise<void> {
  const resolved = await resolveTenantContext(
    env.DB,
    { sub: msg.tenant.userId, org_id: msg.tenant.orgId },
    msg.tenant.requestId,
  );

  if (!resolved.ok) {
    // Caller is no longer a member of the organization: drop cleanly without retrying forever.
    return;
  }

  await routeTenantDb(env as unknown as Record<string, unknown>, resolved.context, async (db) => {
    let succeeded = 0;
    const failed: FailedImportRow[] = [];

    for (const row of msg.rows) {
      const prodRes = await db.query<{ id: string; on_hand: number }>(
        `SELECT id, on_hand FROM products WHERE sku = $1 FOR UPDATE`,
        [row.sku],
      );
      const product = prodRes.rows[0];
      if (!product) {
        failed.push({
          rowNumber: row.rowNumber,
          raw: row.sku,
          reason: `SKU "${row.sku}" not found in this company.`,
        });
        continue;
      }

      if (msg.importType === "stock_counts") {
        const delta = row.value - product.on_hand;
        await db.query(
          `UPDATE products SET on_hand = $1, updated_at = now() WHERE id = $2`,
          [row.value, product.id],
        );
        if (delta !== 0) {
          await db.query(
            `INSERT INTO stock_movements (id, org_id, product_id, movement_type, quantity_delta, reference_id, notes, created_by)
             VALUES ($1, $2, $3, 'adjustment', $4, $5, $6, $7)`,
            [
              `mov_${crypto.randomUUID().slice(0, 12)}`,
              resolved.context.orgId,
              product.id,
              delta,
              msg.importId,
              row.notes || `CSV stock count (${msg.importId})`,
              resolved.context.userId,
            ],
          );
        }
      } else {
        await db.query(
          `UPDATE products SET unit_cost_cents = $1, updated_at = now() WHERE id = $2`,
          [row.value, product.id],
        );
      }

      succeeded++;
    }

    const cur = await db.query<{
      total_rows: number;
      processed_rows: number;
      succeeded_rows: number;
      failed_rows: number;
      error_summary: FailedImportRow[];
    }>(
      `SELECT total_rows, processed_rows, succeeded_rows, failed_rows, error_summary
       FROM inventory_imports WHERE id = $1 FOR UPDATE`,
      [msg.importId],
    );
    const state = cur.rows[0];
    if (!state) return;

    const nextProcessed = state.processed_rows + succeeded + failed.length;
    const nextSucceeded = state.succeeded_rows + succeeded;
    const nextFailed = state.failed_rows + failed.length;
    const mergedErrors = [
      ...(Array.isArray(state.error_summary) ? state.error_summary : []),
      ...failed,
    ].slice(0, 25);

    const nextStatus =
      nextProcessed >= state.total_rows
        ? nextFailed > 0
          ? "completed_with_errors"
          : "completed"
        : "processing";

    await db.query(
      `UPDATE inventory_imports
       SET processed_rows = $1,
           succeeded_rows = $2,
           failed_rows = $3,
           error_summary = $4::jsonb,
           status = $5,
           updated_at = now()
       WHERE id = $6`,
      [
        nextProcessed,
        nextSucceeded,
        nextFailed,
        JSON.stringify(mergedErrors),
        nextStatus,
        msg.importId,
      ],
    );
  });
}

export async function handleInventoryImportBatch(
  batch: MessageBatch<InventoryImportQueueMessage>,
  env: Env,
): Promise<void> {
  await withQueueConsumeSpan(
    batch.queue,
    "process",
    { messageCount: batch.messages.length },
    undefined,
    async () => {
      for (const message of batch.messages) {
        try {
          await processImportBatchMessage(env, message.body);
          message.ack();
        } catch (err) {
          console.error(
            `Inventory import batch failed for ${message.body?.importId ?? "unknown"}: ${
              err instanceof Error ? err.message : "unknown error"
            }`,
          );
          message.retry();
        }
      }
    },
  );
}

export async function handleInventoryImportDlqBatch(
  batch: MessageBatch<InventoryImportQueueMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    const body = message.body;
    if (!body?.tenant?.orgId || !body?.importId) {
      message.ack();
      continue;
    }
    const resolved = await resolveTenantContext(
      env.DB,
      { sub: body.tenant.userId, org_id: body.tenant.orgId },
      body.tenant.requestId,
    );
    if (resolved.ok) {
      await routeTenantDb(env as unknown as Record<string, unknown>, resolved.context, async (db) => {
        await db.query(
          `UPDATE inventory_imports
           SET status = 'failed', updated_at = now()
           WHERE id = $1 AND status IN ('queued', 'processing')`,
          [body.importId],
        );
      });
    }
    message.ack();
  }
}
