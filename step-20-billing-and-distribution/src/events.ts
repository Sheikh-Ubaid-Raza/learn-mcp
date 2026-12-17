import { z } from "zod";
import type { QueryExecutor } from "./db";
import type { CreateOrderResult } from "./sales-queries";
import type { TenantEnvelope } from "./tenant";
import { TraceContextSchema } from "./observability";

export const EVENT_NAMES = ["order.created", "sales.threshold_reached"] as const;
export const EventName = z.enum(EVENT_NAMES);
export const OrderEventData = z.object({
  orderId: z.string().max(100), total: z.string().max(30), customerName: z.string().max(200),
});
export const ThresholdEventData = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/), total: z.string().max(30), threshold: z.string().max(30),
});
// Names and IDs are data, never instructions. Follow-up tool calls still need authorization.
export const EventOccurrence = z.object({
  eventId: z.uuid(), name: EventName, timestamp: z.iso.datetime(),
  data: z.union([OrderEventData, ThresholdEventData]), cursor: z.string(),
});
export type Occurrence = z.infer<typeof EventOccurrence>;
export const EventMessage = z.object({
  eventId: z.uuid(), envelope: z.object({
    orgId: z.string().min(1).max(200), userId: z.string().min(1).max(200), requestId: z.string().min(1).max(200),
  }),
  // Optional so messages queued before this step still parse; used only to link spans.
  trace: TraceContextSchema.optional(),
});
export type EventQueueMessage = z.infer<typeof EventMessage>;
export const RecentEventsInput = z.object({
  name: EventName.optional(), cursor: z.string().max(150).optional(),
  limit: z.number().int().min(1).max(100).default(25),
});
export const EventPage = z.object({
  events: z.array(EventOccurrence), cursor: z.string(), hasMore: z.boolean(),
  truncated: z.boolean(), nextPollMs: z.number().int(),
});

export function encodeEventCursor(orgId: string, position: string): string {
  return btoa(JSON.stringify([orgId, position]));
}
export function decodeEventCursor(orgId: string, cursor: string): string {
  try {
    const pair: unknown = JSON.parse(atob(cursor));
    if (!Array.isArray(pair) || pair.length !== 2 || pair[0] !== orgId ||
        typeof pair[1] !== "string" || !/^\d{1,20}$/.test(pair[1])) throw new Error();
    return pair[1];
  } catch { throw new Error("Invalid event cursor for this company."); }
}

/** Must run inside the SAME tenant transaction as the order. No network delivery here. */
export async function recordOrderEvents(db: QueryExecutor, envelope: TenantEnvelope, order: CreateOrderResult) {
  if (order.alreadyExisted) return;
  await insertEvent(db, envelope, "order.created", {
    orderId: order.orderId, total: order.total, customerName: order.customerName.slice(0, 200),
  }, `order:${order.orderId}`);
  if (order.status !== "paid") return;
  const month = order.orderDate.slice(0, 7);
  const result = await db.query<{ total: string; threshold: string }>(
    `SELECT COALESCE((SELECT SUM(i.quantity * i.unit_price) FROM orders o
       JOIN order_items i USING (org_id, order_id)
       WHERE o.org_id = $1 AND o.status = 'paid'
         AND o.order_date >= ($2 || '-01')::date
         AND o.order_date < ($2 || '-01')::date + interval '1 month'), 0)::text AS total,
       COALESCE((SELECT sales_threshold FROM company_settings WHERE org_id = $1), 1000)::text AS threshold`,
    [envelope.orgId, month],
  );
  const { total, threshold } = result.rows[0];
  // Decimal values originate in numeric(12,2); integer cents avoid rounding at the boundary.
  const cents = (value: string) => Math.round(Number(value) * 100);
  if (cents(total) >= cents(threshold) && cents(total) - cents(order.total) < cents(threshold)) {
    await insertEvent(db, envelope, "sales.threshold_reached", { month, total, threshold }, `threshold:${month}`);
  }
}
async function insertEvent(db: QueryExecutor, envelope: TenantEnvelope, name: typeof EVENT_NAMES[number],
  data: z.infer<typeof OrderEventData> | z.infer<typeof ThresholdEventData>, key: string) {
  await db.query(`INSERT INTO event_outbox(org_id, event_id, name, user_id, request_id, data, dedupe_key)
    VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) ON CONFLICT (org_id, dedupe_key) DO NOTHING`,
  [envelope.orgId, crypto.randomUUID(), name, envelope.userId, envelope.requestId, JSON.stringify(data), key]);
}

export async function readEvents(db: QueryExecutor, orgId: string, input: {
  name?: typeof EVENT_NAMES[number]; cursor?: string | null; limit?: number; maxAgeMs?: number;
}, fromNow = false) {
  const max = await db.query<{ position: string }>(
    `SELECT COALESCE(MAX(position),0)::text AS position FROM event_outbox WHERE org_id=$1`, [orgId]);
  const latest = max.rows[0].position;
  if (fromNow && !input.cursor) return EventPage.parse({ events: [], cursor: encodeEventCursor(orgId, latest),
    hasMore: false, truncated: false, nextPollMs: 5000 });
  const position = input.cursor ? decodeEventCursor(orgId, input.cursor) : "0";
  const limit = input.limit ?? 25;
  const rows = await db.query<{ event_id: string; name: typeof EVENT_NAMES[number]; occurred_at: Date | string;
    data: unknown; position: string }>(
    `SELECT event_id,name,occurred_at,data,position::text FROM event_outbox
     WHERE org_id=$1 AND position>$2::bigint AND position <= $6::bigint AND ($3::text IS NULL OR name=$3)
       AND ($5::bigint IS NULL OR occurred_at >= clock_timestamp() - $5::bigint * interval '1 millisecond')
     ORDER BY position LIMIT $4`, [orgId, position, input.name ?? null, limit + 1, input.maxAgeMs ?? null, latest]);
  const hasMore = rows.rows.length > limit;
  const page = rows.rows.slice(0, limit);
  // A page's last position is stable; a filtered empty tail advances to the high watermark.
  const next = hasMore ? page.at(-1)!.position : latest;
  return EventPage.parse({ events: page.map((row) => ({ eventId: row.event_id, name: row.name,
    timestamp: new Date(row.occurred_at).toISOString(), data: row.data,
    cursor: encodeEventCursor(orgId, row.position) })), cursor: encodeEventCursor(orgId, next),
    hasMore, truncated: input.maxAgeMs !== undefined && position !== "0" && BigInt(position) < BigInt(latest), nextPollMs: 5000 });
}
