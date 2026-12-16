import { env, runInDurableObject } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CompanyEvents } from "../src/company-events";
import { encodeEventCursor, type Occurrence } from "../src/events";

const secret = `whsec_${btoa("synthetic-test-key-32-bytes-123456")}`;
let webhookPosts = 0;
let webhookStatus = 200;
const namespace = () => env.COMPANY_EVENTS as DurableObjectNamespace<CompanyEvents>;
const object = (orgId: string) => namespace().get(namespace().idFromName(`org:${orgId}`));
const message = (orgId: string, eventId: string) => ({ eventId, envelope: { orgId, userId: "actor", requestId: "request" } });
const occurrence = (orgId: string, eventId: string): Occurrence => ({
  eventId, name: "order.created", timestamp: new Date().toISOString(), cursor: encodeEventCursor(orgId, "1"),
  data: { orderId: "ord_fixture", total: "180.00", customerName: "Untrusted customer name" },
});
async function subscribe(orgId: string, id: string, userId = "subscriber") {
  await object(orgId).subscribe({ id, orgId, userId, name: "order.created", url: "https://hooks.chatgpt.com/events",
    secret, expiresAt: Date.now() + 3600_000, afterPosition: "0" });
}
beforeAll(async () => {
  await env.DB.exec(`CREATE TABLE member(organizationId TEXT,userId TEXT,role TEXT);
    CREATE TABLE tenants(org_id TEXT,tier TEXT,database_binding TEXT);`);
  for (const org of ["event_a", "event_b", "event_removed", "event_retry"]) {
    await env.DB.prepare("INSERT INTO member VALUES (?, 'subscriber', 'member')").bind(org).run();
    await env.DB.prepare("INSERT INTO member VALUES (?, 'actor', 'member')").bind(org).run();
  }
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === "https://cloudflare-dns.com") return Response.json({ Status: 0, Answer: [{ type: 1, data: "1.1.1.1" }] });
    if (url.origin === "https://hooks.chatgpt.com" && url.pathname === "/events") {
      webhookPosts++;
      return new Response("fixture", { status: webhookStatus });
    }
    throw new Error("Unexpected outbound request in test.");
  });
});
afterAll(() => { vi.restoreAllMocks(); });

describe("durable company subscriptions and delivery", () => {
  it("ignores duplicate queue deliveries after one successful webhook", async () => {
    await subscribe("event_a", "sub_a");
    const before = webhookPosts;
    const id = crypto.randomUUID();
    await object("event_a").deliver(message("event_a", id), occurrence("event_a", id), "1");
    expect(webhookPosts - before).toBe(1);
    await object("event_a").deliver(message("event_a", id), occurrence("event_a", id), "1");
    await runInDurableObject(object("event_a"), async (_instance, state) => {
      expect(await state.storage.get(`sent:sub_a:${id}`)).toBeTypeOf("number");
    });
    expect(webhookPosts - before).toBe(1);
  });
  it("refuses another company's envelope and does not expose its subscriptions", async () => {
    await subscribe("event_b", "sub_b");
    const id = crypto.randomUUID();
    await runInDurableObject(object("event_a"), async (instance) => {
      await expect(instance.deliver(message("event_b", id), occurrence("event_b", id), "1")).rejects.toThrow("Company mismatch");
    });
    await object("event_b").unsubscribe("event_b", "another-user", "sub_b");
    await runInDurableObject(object("event_b"), async (_instance, state) => {
      expect(await state.storage.get("sub:sub_b")).toBeDefined();
    });
  });
  it("removes a revoked member's subscription before sending any business data", async () => {
    await subscribe("event_removed", "sub_removed");
    await env.DB.prepare("DELETE FROM member WHERE organizationId='event_removed'").run();
    const id = crypto.randomUUID();
    await object("event_removed").deliver(message("event_removed", id), occurrence("event_removed", id), "1");
    await runInDurableObject(object("event_removed"), async (_instance, state) => {
      expect(await state.storage.get("sub:sub_removed")).toBeUndefined();
      expect(await state.storage.get(`sent:sub_removed:${id}`)).toBeUndefined();
    });
  });
  it("keeps failed deliveries retryable with the original event ID", async () => {
    await subscribe("event_retry", "sub_retry");
    const id = crypto.randomUUID();
    webhookStatus = 503;
    await runInDurableObject(object("event_retry"), async (instance) => {
      await expect(instance.deliver(message("event_retry", id), occurrence("event_retry", id), "1")).rejects.toThrow("retry queued");
    });
    await runInDurableObject(object("event_retry"), async (_instance, state) => {
      expect(await state.storage.get(`sent:sub_retry:${id}`)).toBeUndefined();
    });
    webhookStatus = 200;
    await object("event_retry").deliver(message("event_retry", id), occurrence("event_retry", id), "1");
  });
});
