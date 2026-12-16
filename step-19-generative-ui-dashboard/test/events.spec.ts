import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { seedOrgFromDemo } from "../scripts/seed";
import { runInTenantTransaction, type QueryExecutor, type QueryResultRow } from "../src/db";
import { createOrder } from "../src/sales-queries";
import { decodeEventCursor, encodeEventCursor, readEvents } from "../src/events";
import { decodeWebhookSecret, isPublicAddress, subscriptionId, validateWebhookUrl, webhookHeaders } from "../src/event-webhooks";
import { publishOutbox } from "../src/event-delivery";

let pg: PGlite;
let db: QueryExecutor;
const A = "org_events_a", B = "org_events_b";
const envelope = { orgId: A, userId: "events-owner", requestId: "events-request" };
const input = { customerId: "cust_01", orderDate: "2031-01-02", status: "paid" as const,
  items: [{ productId: "prod_printer", quantity: 1 }] };
async function asCompany<T>(orgId: string, work: (tx: QueryExecutor) => Promise<T>) {
  return runInTenantTransaction(db, orgId, async (tx) => {
    await tx.query("SET LOCAL ROLE stockroom_connector_step11"); return work(tx);
  });
}
beforeAll(async () => {
  pg = new PGlite({ extensions: { vector } });
  db = { async query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) {
    if (!params?.length) {
      const rows = await pg.exec(sql); const last = rows.at(-1);
      return { rows: (last?.rows ?? []) as T[], rowCount: last?.affectedRows ?? 0 };
    }
    const result = await pg.query<T>(sql, params);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  } };
  await runMigrations(db); await seedOrgFromDemo(db, A); await seedOrgFromDemo(db, B);
  await db.query(`INSERT INTO company_settings(org_id,currency,fiscal_year_start,sales_threshold)
    VALUES ($1,'USD',1,300) ON CONFLICT(org_id) DO UPDATE SET sales_threshold=300`, [A]);
});
afterAll(async () => { await pg.close(); });

describe("transactional Events outbox and company isolation", () => {
  it("commits the small order event with the order and does not include private customer fields", async () => {
    await asCompany(A, (tx) => createOrder(tx, A, input, { orderId: "event_order_1", eventEnvelope: envelope }));
    const page = await asCompany(A, (tx) => readEvents(tx, A, {}));
    expect(page.events).toHaveLength(1);
    expect(page.events[0].name).toBe("order.created");
    expect(Object.keys(page.events[0].data).sort()).toEqual(["customerName", "orderId", "total"]);
  });
  it("emits the monthly target once when paid sales cross it, including repeated retries", async () => {
    await asCompany(A, (tx) => createOrder(tx, A, input, { orderId: "event_order_2", eventEnvelope: envelope }));
    await asCompany(A, (tx) => createOrder(tx, A, input, { orderId: "event_order_2", eventEnvelope: envelope }));
    await asCompany(A, (tx) => createOrder(tx, A, input, { orderId: "event_order_3", eventEnvelope: envelope }));
    const page = await asCompany(A, (tx) => readEvents(tx, A, { name: "sales.threshold_reached" }));
    expect(page.events).toHaveLength(1);
    expect(page.events[0].data).toMatchObject({ month: "2031-01", threshold: "300.00" });
    const all = await asCompany(A, (tx) => readEvents(tx, A, { name: "order.created" }));
    expect(all.events).toHaveLength(3);
  });
  it("rolls the order and event back together after a later failure", async () => {
    await expect(asCompany(A, async (tx) => {
      await createOrder(tx, A, input, { orderId: "event_rolled_back", eventEnvelope: envelope });
      throw new Error("abort transaction");
    })).rejects.toThrow("abort transaction");
    const orders = await db.query(`SELECT order_id FROM orders WHERE order_id='event_rolled_back'`);
    const events = await db.query(`SELECT event_id FROM event_outbox WHERE data->>'orderId'='event_rolled_back'`);
    expect(orders.rows).toEqual([]); expect(events.rows).toEqual([]);
  });
  it("RLS hides another company's events even when SQL omits its company filter", async () => {
    expect((await asCompany(B, (tx) => readEvents(tx, B, {}))).events).toEqual([]);
    const leaked = await asCompany(B, (tx) => tx.query(`SELECT event_id FROM event_outbox`));
    expect(leaked.rows).toEqual([]);
    const page = await asCompany(A, (tx) => readEvents(tx, A, {}));
    await expect(asCompany(B, (tx) => readEvents(tx, B, { cursor: page.cursor }))).rejects.toThrow("company");
  });
  it("poll starts now and advances through bounded pages with stable event IDs", async () => {
    const first = await asCompany(A, (tx) => readEvents(tx, A, { cursor: null }, true));
    expect(first.events).toEqual([]);
    await asCompany(A, (tx) => createOrder(tx, A, input, { orderId: "event_after_cursor", eventEnvelope: envelope }));
    const next = await asCompany(A, (tx) => readEvents(tx, A, { cursor: first.cursor }, true));
    expect(next.events).toHaveLength(1);
    const retry = await asCompany(A, (tx) => readEvents(tx, A, { cursor: first.cursor }, true));
    expect(retry.events[0].eventId).toBe(next.events[0].eventId);
    expect((await asCompany(A, (tx) => readEvents(tx, A, { cursor: next.cursor }, true))).events).toEqual([]);
    const page = await asCompany(A, (tx) => readEvents(tx, A, { limit: 1 }));
    expect(page.hasMore).toBe(true);
    expect((await asCompany(A, (tx) => readEvents(tx, A, { cursor: page.cursor, limit: 1 }))).events[0].eventId)
      .not.toBe(page.events[0].eventId);
  });
  it("pending orders do not count toward the paid monthly target", async () => {
    await asCompany(A, (tx) => createOrder(tx, A, { ...input, orderDate: "2031-02-02", status: "pending" },
      { orderId: "pending_event", eventEnvelope: envelope }));
    const page = await asCompany(A, (tx) => readEvents(tx, A, { name: "sales.threshold_reached" }));
    expect(page.events.every((event) => (event.data as { month: string }).month !== "2031-02")).toBe(true);
  });
  it("rejects an envelope for another company before writing", async () => {
    await expect(asCompany(A, (tx) => createOrder(tx, A, input, { eventEnvelope: { ...envelope, orgId: B } })))
      .rejects.toThrow("mismatch");
  });
  it("keeps committed events pending after Queue failure, then retries the same stable IDs", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("Queue unavailable"));
    const bindings = { EVENTS: { send } } as unknown as Env;
    const tenant = { orgId: A, databaseBinding: "HYPERDRIVE" };
    await expect(publishOutbox(bindings, tenant, db)).rejects.toThrow("Queue unavailable");
    const failedId = (send.mock.calls[0][0] as { eventId: string }).eventId;
    const pending = await db.query<{ queued_at: Date | null }>(`SELECT queued_at FROM event_outbox WHERE event_id=$1`, [failedId]);
    expect(pending.rows[0].queued_at).toBeNull();
    send.mockResolvedValue(undefined);
    await publishOutbox(bindings, tenant, db);
    expect(send.mock.calls.slice(1).some(([message]) => message.eventId === failedId)).toBe(true);
    expect(send.mock.calls.every(([message]) => message.envelope.orgId === A)).toBe(true);
  });
});

describe("webhook security and routing identities", () => {
  it("rejects private, credentialed, redirected-origin and unapproved callback URLs", () => {
    for (const url of ["http://chatgpt.com/hook", "https://127.0.0.1/hook", "https://[::1]/hook",
      "https://10.0.0.1/hook", "https://localhost/hook", "https://chatgpt.com.evil.test/hook",
      "https://evil.test/hook", "https://a:b@chatgpt.com/hook", "https://chatgpt.com:444/hook"]) {
      expect(() => validateWebhookUrl(url)).toThrow();
    }
    expect(validateWebhookUrl("https://hooks.chatgpt.com/events").protocol).toBe("https:");
  });
  it("classifies private IPv4, IPv6, mapped and metadata addresses as unsafe", () => {
    for (const ip of ["10.0.0.1", "169.254.169.254", "100.64.0.1", "127.0.0.1", "::1", "fc00::1", "fe80::1",
      "::ffff:127.0.0.1", "2001:db8::1"]) expect(isPublicAddress(ip), ip).toBe(false);
    expect(isPublicAddress("1.1.1.1")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });
  it("signs the exact Standard Webhooks bytes and refuses weak secrets", async () => {
    const secret = `whsec_${btoa("synthetic-test-key-32-bytes-123456")}`;
    const body = JSON.stringify({ eventId: "fixture", data: { total: "180.00" } });
    const headers = await webhookHeaders(secret, "fixture", body, "sub_fixture", "1234567890");
    const key = await crypto.subtle.importKey("raw", decodeWebhookSecret(secret) as BufferSource,
      { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const sig = Uint8Array.from(atob(headers["webhook-signature"].slice(3)), (c) => c.charCodeAt(0));
    expect(await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(`fixture.1234567890.${body}`))).toBe(true);
    expect(await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(`fixture.1234567890.${body} `))).toBe(false);
    expect(() => decodeWebhookSecret("whsec_YQ==")).toThrow();
  });
  it("stable subscription IDs are separated by company and principal", async () => {
    const id = await subscriptionId(A, "user_a", "order.created", "https://chatgpt.com/hooks");
    expect(await subscriptionId(A, "user_a", "order.created", "https://chatgpt.com/hooks")).toBe(id);
    expect(await subscriptionId(B, "user_a", "order.created", "https://chatgpt.com/hooks")).not.toBe(id);
    expect(await subscriptionId(A, "user_b", "order.created", "https://chatgpt.com/hooks")).not.toBe(id);
    expect(() => decodeEventCursor(B, encodeEventCursor(A, "1"))).toThrow();
  });
});
