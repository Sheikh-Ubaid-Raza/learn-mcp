import { EventMessage, EventOccurrence, type EventQueueMessage } from "./events";
import { resolveTenantContext, tenantObjectName, type TenantContext } from "./tenant";
import { routeTenantDb } from "./tenant-router";
import type { QueryExecutor } from "./db";
import type { CompanyEvents } from "./company-events";
import {
  withQueueConsumeSpan,
  withQueuePublishSpan,
} from "./observability";

export const EVENTS_QUEUE = "learn-mcp-step-19-events";

/** Each deployed environment receives its own queue name from config. */
export function eventsQueueName(env: unknown): string {
  const configured = (env as { EVENTS_QUEUE_NAME?: unknown } | undefined)?.EVENTS_QUEUE_NAME;
  return typeof configured === "string" && configured.trim() ? configured.trim() : EVENTS_QUEUE;
}

/** Queue send follows commit; unacknowledged rows are retried by the scheduled service. */
export async function publishOutbox(env: Env, tenant: Pick<TenantContext, "orgId" | "databaseBinding">,
  overrideDb?: QueryExecutor) {
  // Release the read transaction before calling Queue; only short DB transactions hold locks.
  const rows = await routeTenantDb(env as unknown as Record<string, unknown>, tenant,
    (db) => db.query<{ event_id: string; user_id: string; request_id: string }>(
      `SELECT event_id,user_id,request_id FROM event_outbox WHERE org_id=$1 AND delivered_at IS NULL
         AND (queued_at IS NULL OR queued_at < now() - interval '2 minutes') ORDER BY position LIMIT 100`, [tenant.orgId]), overrideDb);
  for (const row of rows.rows) {
    await withQueuePublishSpan(
      eventsQueueName(env),
      { "messaging.operation": "send", "stockroom.queue.kind": "events" },
      async (trace) => {
        await env.EVENTS.send({
          eventId: row.event_id,
          envelope: {
            orgId: tenant.orgId,
            userId: row.user_id,
            requestId: row.request_id,
          },
          ...(trace ? { trace } : {}),
        } satisfies EventQueueMessage);
      },
    );
    await routeTenantDb(env as unknown as Record<string, unknown>, tenant, (db) => db.query(
      `UPDATE event_outbox SET queued_at=now() WHERE org_id=$1 AND event_id=$2`, [tenant.orgId, row.event_id]), overrideDb);
  }
}

export async function deliverEvent(env: Env, raw: unknown, overrideDb?: QueryExecutor) {
  const message = EventMessage.parse(raw);
  const { envelope } = message;
  const actor = await resolveTenantContext(env.DB, { sub: envelope.userId, org_id: envelope.orgId }, envelope.requestId);
  // A removed actor cannot keep initiating deliveries. Historical events remain available through authorized tools.
  if (!actor.ok) {
    // Revocation is terminal, not an endlessly retried delivery. A least-scope
    // service operation records suppression without acting on behalf of this user.
    const tenant = await env.DB.prepare("SELECT database_binding FROM tenants WHERE org_id=?")
      .bind(envelope.orgId).first<{ database_binding: string }>();
    if (tenant) await routeTenantDb(env as unknown as Record<string, unknown>, {
      orgId: envelope.orgId, databaseBinding: tenant.database_binding || "HYPERDRIVE",
    }, (db) => db.query(`UPDATE event_outbox SET delivered_at=now() WHERE org_id=$1 AND event_id=$2
      AND user_id=$3 AND request_id=$4`, [envelope.orgId, message.eventId, envelope.userId, envelope.requestId]), overrideDb);
    return;
  }
  const rows = await routeTenantDb(env as unknown as Record<string, unknown>, actor.context, (db) => db.query<{
    event_id: string; name: string; occurred_at: string | Date; data: unknown; position: string; user_id: string; request_id: string;
  }>(`SELECT event_id,name,occurred_at,data,position::text,user_id,request_id FROM event_outbox
      WHERE org_id=$1 AND event_id=$2`, [envelope.orgId, message.eventId]), overrideDb);
  const row = rows.rows[0];
  if (!row || row.user_id !== envelope.userId || row.request_id !== envelope.requestId) return;
  const { encodeEventCursor } = await import("./events");
  const occurrence = EventOccurrence.parse({ eventId: row.event_id, name: row.name,
    timestamp: new Date(row.occurred_at).toISOString(), data: row.data,
    cursor: encodeEventCursor(envelope.orgId, row.position) });
  const name = tenantObjectName(actor.context, "org");
  const namespace = env.COMPANY_EVENTS as DurableObjectNamespace<CompanyEvents>;
  await namespace.get(namespace.idFromName(name)).deliver(message, occurrence, row.position);
  await routeTenantDb(env as unknown as Record<string, unknown>, actor.context, (db) => db.query(
    `UPDATE event_outbox SET delivered_at=now() WHERE org_id=$1 AND event_id=$2`, [envelope.orgId, row.event_id]), overrideDb);
}

export async function handleEventBatch(batch: MessageBatch<unknown>, env: Env) {
  for (const message of batch.messages) {
    const parsed = EventMessage.safeParse(message.body);
    if (!parsed.success) { message.ack(); continue; }
    try {
      await withQueueConsumeSpan(
        eventsQueueName(env),
        "process",
        { "stockroom.queue.kind": "events" },
        parsed.data.trace,
        () => deliverEvent(env, parsed.data),
      );
      message.ack();
    }
    catch { message.retry({ delaySeconds: 30 }); }
  }
}

export async function sweepOutbox(env: Env) {
  // Scheduled service identity: outbox read/update + enqueue only. It cannot create or approve orders/reports.
  const rows = await env.DB.prepare(`SELECT org_id,database_binding FROM tenants ORDER BY org_id`).all<{
    org_id: string; database_binding: string;
  }>();
  for (const row of rows.results) {
    try { await publishOutbox(env, { orgId: row.org_id, databaseBinding: row.database_binding || "HYPERDRIVE" }); }
    catch { console.error(`org:${row.org_id}:events outbox sweep failed; pending rows retained for the next sweep.`); }
  }
}
