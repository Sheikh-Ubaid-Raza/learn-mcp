import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { runInTenantTransaction, type QueryExecutor, type QueryResultRow } from "../src/db";
import { applyBillingEvent, createCheckout, readPlan, requireBackgroundPlan, verifyStripeSignature,
  checkoutResult, handleBillingWebhook, checkedCheckoutUrl, toolCost, getMyPlan, checkToolBilling, type BillingEvent, type BillingEnv } from "../src/billing";
import { withReportEntitlement } from "../src/sales-reports";
import type { TenantContext } from "../src/tenant";
import { isStripeTestKey, upgradeUrl } from "../src/billing";

let pg: PGlite; let db: QueryExecutor;
const caller = (orgId: string, role = "admin"): TenantContext => ({ orgId, role, userId: "user_test",
  tier: "shared", databaseBinding: "HYPERDRIVE", requestId: "request_test" });
const config: BillingEnv = { STRIPE_SECRET_KEY: "sk_" + "test_fixture", STRIPE_PRICE_PRO: "price_pro", STRIPE_PRICE_TEAM: "price_team", BETTER_AUTH_URL: "https://stockroom.example" };
const subscription = (id: string, plan = "pro", status = "active") => ({ id, livemode: false as const, status, items: { data: [{ price: { id: plan } }] } });
const event = (id: string, created: number, object: Record<string, unknown>, type = "checkout.session.completed"): BillingEvent =>
  ({ id, created, type, livemode: false, data: { object } });
beforeAll(async () => {
  pg = new PGlite({ extensions: { vector } });
  db = { query: async <T extends QueryResultRow>(sql: string, params?: unknown[]) => {
    if (!params?.length) { const results = await pg.exec(sql); const last = results.at(-1);
      return { rows: (last?.rows ?? []) as T[], rowCount: last?.affectedRows ?? last?.rows.length ?? 0 }; }
    const result = await pg.query<T>(sql, params); return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  } };
  await runMigrations(db);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => { await pg.close(); });
const tenant = <T>(org: string, fn: () => Promise<T>) => runInTenantTransaction(db, org, fn);
async function recorded(org: string, session: string) {
  await tenant(org, async () => {
    await db.query("INSERT INTO billing_checkout_sessions(org_id,session_id,plan_id) VALUES ($1,$2,'pro')", [org, session]);
    await db.query("SELECT public.billing_record_lookup($1)", [`session:${session}`]);
  });
}

describe("billing attack suite", () => {
  it("1 refuses a non-admin upgrade before contacting Stripe", async () => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await expect(createCheckout(db, config, caller("org_no_admin", "member"), "pro")).rejects.toThrow("owner or admin");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("2 uses the recorded Checkout's company even when metadata names another", async () => {
    await recorded("org_checkout_a", "cs_test_companyA");
    const lookup = await db.query<{ org: string }>("SELECT public.billing_lookup_org($1) AS org", ["session:cs_test_companyA"]);
    expect(lookup.rows[0].org).toBe("org_checkout_a");
    const input = event("evt_company_a", 100, { id: "cs_test_companyA", mode: "subscription", payment_status: "paid", subscription: "sub_A", metadata: { org_id: "org_checkout_b" } });
    await tenant(lookup.rows[0].org, () => applyBillingEvent(db, lookup.rows[0].org, input, subscription("sub_A")));
    expect((await tenant("org_checkout_a", () => readPlan(db, "org_checkout_a"))).plan).toBe("pro");
    expect((await tenant("org_checkout_b", () => readPlan(db, "org_checkout_b"))).plan).toBe("free");
    await expect(tenant("org_checkout_b", () => applyBillingEvent(db, "org_checkout_b", { ...input, id: "evt_forged_route" }, subscription("sub_A")))).rejects.toThrow("not recorded");
  });
  it("3 duplicate delivery applies the state change once", async () => {
    await recorded("org_duplicate", "cs_test_duplicate");
    const input = event("evt_duplicate", 200, { id: "cs_test_duplicate", mode: "subscription", payment_status: "paid", subscription: "sub_duplicate" });
    expect(await tenant("org_duplicate", () => applyBillingEvent(db, "org_duplicate", input, subscription("sub_duplicate")))).toBe("applied");
    expect(await tenant("org_duplicate", () => applyBillingEvent(db, "org_duplicate", input, subscription("sub_duplicate")))).toBe("duplicate");
    const count = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM billing_processed_events WHERE event_id=$1", [input.id]);
    expect(count.rows[0].n).toBe(1);
  });
  it("4 older events and same-second late Checkout cannot undo cancellation", async () => {
    const org = "org_ordering"; await recorded(org, "cs_test_ordering");
    const checkout = event("evt_first", 300, { id: "cs_test_ordering", mode: "subscription", payment_status: "paid", subscription: "sub_ordering" });
    await tenant(org, () => applyBillingEvent(db, org, checkout, subscription("sub_ordering")));
    await tenant(org, () => applyBillingEvent(db, org, event("evt_cancelled", 400, { id: "sub_ordering" }, "customer.subscription.deleted")));
    expect(await tenant(org, () => applyBillingEvent(db, org, { ...checkout, id: "evt_late" }, subscription("sub_ordering")))).toBe("older");
    expect(await tenant(org, () => applyBillingEvent(db, org, { ...checkout, id: "evt_same_second", created: 400 }, subscription("sub_ordering")))).toBe("older");
    expect((await tenant(org, () => readPlan(db, org))).plan).toBe("free");
  });
  it("6 cancellation before a report's next durable step stops its work", async () => {
    const org = "org_report_cancel"; await recorded(org, "cs_test_report");
    await tenant(org, () => applyBillingEvent(db, org,
      event("evt_report_paid", 500, { id: "cs_test_report", mode: "subscription", payment_status: "paid", subscription: "sub_report" }), subscription("sub_report")));
    const queuedWork = vi.fn(async () => "published");
    await tenant(org, () => applyBillingEvent(db, org, event("evt_report_cancel", 501, { id: "sub_report" }, "customer.subscription.deleted")));
    await expect(tenant(org, () => withReportEntitlement(db, org, queuedWork))).rejects.toThrow("Work stopped");
    expect(queuedWork).not.toHaveBeenCalled();
  });
});

describe("Stripe boundaries and plans", () => {
  it("accepts documented test key families consistently and rejects live, public and malformed keys", async () => {
    for (const prefix of ["sk_test_", "rk_test_", "rkcs_test_"]) {
      const settings = { ...config, STRIPE_SECRET_KEY: prefix + "synthetic", STRIPE_WEBHOOK_SECRET: "synthetic" };
      expect(isStripeTestKey(settings.STRIPE_SECRET_KEY)).toBe(true);
      expect(upgradeUrl(settings, caller("org_key_modes"))).toBe("https://stockroom.example/billing/upgrade");
      // Configured sandbox still demands a valid raw-body signature.
      expect((await handleBillingWebhook(new Request("https://stockroom.example/billing/webhook", { method: "POST", body: "{}" }), settings)).status).toBe(400);
    }
    for (const key of [undefined, "", "sk_test_", "sk_live_synthetic", "rk_live_synthetic", "pk_test_synthetic", "sk_org_live_synthetic", " sk_test_synthetic", "sk_test_synthetic\n"]) {
      expect(isStripeTestKey(key)).toBe(false);
      expect(upgradeUrl({ ...config, STRIPE_SECRET_KEY: key }, caller("org_key_modes"))).toBeUndefined();
    }
  });
  it("creates a recorded Checkout with an account-free sandbox credential and rejects live Stripe responses", async () => {
    const settings = { ...config, STRIPE_SECRET_KEY: "rkcs_test_synthetic" };
    const fetcher = vi.fn(async () => Response.json({ id: "cs_test_anonymous", url: "https://checkout.stripe.com/c/pay/cs_test_anonymous", livemode: false }));
    vi.stubGlobal("fetch", fetcher);
    expect(await tenant("org_anonymous", () => createCheckout(db, settings, caller("org_anonymous"), "pro")))
      .toMatchObject({ sessionId: "cs_test_anonymous" });
    fetcher.mockResolvedValueOnce(Response.json({ id: "cs_test_badmode", url: "https://checkout.stripe.com/c/pay/cs_test_badmode", livemode: true }));
    await expect(tenant("org_badmode", () => createCheckout(db, settings, caller("org_badmode"), "pro"))).rejects.toThrow();
    expect((await db.query("SELECT session_id FROM billing_checkout_sessions WHERE org_id=$1", ["org_badmode"])).rows).toHaveLength(0);
  });
  it("verifies the raw body, rotated v1 signatures and the five-minute tolerance", async () => {
    const secret = "synthetic-webhook-key"; const time = 2000000000; const raw = '{ "event": 1 }';
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${time}.${raw}`));
    const signature = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    const header = `t=${time},v1=${"0".repeat(64)},v1=${signature}`;
    expect(await verifyStripeSignature(raw, header, secret, time * 1000)).toBe(true);
    expect(await verifyStripeSignature(JSON.stringify(JSON.parse(raw)), header, secret, time * 1000)).toBe(false);
    expect(await verifyStripeSignature(raw, header, secret, (time + 301) * 1000)).toBe(false);
    expect(await verifyStripeSignature(raw, "t=NaN,v1=x", secret)).toBe(false);
  });
  it("uses only test configuration and persists the server-created Checkout", async () => {
    const fetcher = vi.fn(async () => Response.json({ id: "cs_test_created", url: "https://checkout.stripe.com/c/pay/cs_test_created", livemode: false }));
    vi.stubGlobal("fetch", fetcher);
    const result = await tenant("org_create_checkout", () => createCheckout(db, config, caller("org_create_checkout"), "pro"));
    expect(result.sessionId).toBe("cs_test_created");
    const init = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const checkoutParams = new URLSearchParams(String(init[1].body));
    // Endive rejects the old payment_method_types request parameter.
    expect(checkoutParams.get("allowed_payment_method_types[0]")).toBe("card");
    expect(checkoutParams.has("payment_method_types[0]")).toBe(false);
    expect((init[1].headers as Record<string, string>)["Stripe-Version"]).toBe("2026-11-18.endive");
    expect(String(init[1].body)).toContain("price_pro");
    expect(String(init[1].body)).not.toContain("org_create_checkout");
    const lookup = await db.query<{ org: string }>("SELECT public.billing_lookup_org($1) AS org", ["session:cs_test_created"]);
    expect(lookup.rows[0].org).toBe("org_create_checkout");
    await expect(tenant("org_live_rejected", () => createCheckout(db, { ...config, STRIPE_SECRET_KEY: "sk_" + "live_fixture" }, caller("org_live_rejected"), "pro"))).rejects.toThrow("test billing");
  });
  it("missing Stripe configuration fails gracefully; no signature is ever bypassed", async () => {
    const post = () => new Request("https://stockroom.example/billing/webhook", { method: "POST", body: "{}" });
    expect((await handleBillingWebhook(post(), {})).status).toBe(503);
    expect((await handleBillingWebhook(post(), { ...config, STRIPE_WEBHOOK_SECRET: "synthetic" })).status).toBe(400);
    expect((await handleBillingWebhook(new Request("https://stockroom.example/billing/webhook"), {})).status).toBe(405);
  });
  it("returns URL elicitation with a plain-link fallback, never a payment form", () => {
    const url = "https://checkout.stripe.com/c/pay/cs_test_elicit";
    expect(checkoutResult(url, true)).toMatchObject({ resultType: "input_required", inputRequests: { checkout: { params: { mode: "url", url } } } });
    expect(checkoutResult(url, false)).toMatchObject({ structuredContent: { checkoutUrl: url } });
    expect(() => checkedCheckoutUrl("https://checkout.stripe.com.attacker.test/")).toThrow();
  });
  it("defaults to Free and blocks unentitled background work", async () => {
    expect(await tenant("org_new", () => readPlan(db, "org_new"))).toEqual({ plan: "free", limit: 20, background: false });
    await expect(tenant("org_new", () => requireBackgroundPlan(db, "org_new"))).rejects.toThrow("Work stopped");
    expect(toolCost("generate_sales_report", { year: 2026, firstYear: 2025 })).toBe(50);
    expect(toolCost("bulk_import_orders")).toBe(10);
  });
  it("rechecks the plan on consecutive tool calls, consumes only accepted work and returns a reset date", async () => {
    let used = 0;
    const consume = vi.fn(async (limit: number, units: number) => {
      const allowed = used + units <= limit; if (allowed) used += units;
      return { allowed, used, limit, remaining: Math.max(0, limit - used), resetAt: "2027-01-01T00:00:00.000Z" };
    });
    const namespace = { idFromName: (name: string) => name, get: () => ({ consume }) } as unknown as DurableObjectNamespace;
    const settings = { ...config, ORG_USAGE: namespace };
    expect(await checkToolBilling(settings, caller("org_gate"), "list_orders", {}, true, db)).toMatchObject({ allowed: true, used: 1 });
    expect(await checkToolBilling(settings, caller("org_gate"), "start_sales_report", {}, true, db)).toMatchObject({ allowed: false, used: 1 });
    await tenant("org_gate", () => db.query("INSERT INTO company_billing(org_id,plan_id) VALUES ($1,'pro')", ["org_gate"]));
    expect(await checkToolBilling(settings, caller("org_gate"), "start_sales_report", {}, true, db)).toMatchObject({ allowed: true, used: 26 });
    await tenant("org_gate", () => db.query("UPDATE company_billing SET plan_id='free' WHERE org_id=$1", ["org_gate"]));
    expect(await checkToolBilling(settings, caller("org_gate"), "list_orders", {}, true, db)).toMatchObject({ allowed: false, remaining: 0 });
    expect(await getMyPlan(settings, caller("org_gate"), db)).toMatchObject({ used: 26, remaining: 0 });
  });
  it("listing mode removes plan names and upgrade URLs from results and blocks Checkout", async () => {
    const namespace = { idFromName: (name: string) => name, get: () => ({ consume: async () => ({ used: 20, remaining: 0, limit: 20, resetAt: "2027-01-01T00:00:00.000Z" }) }) };
    const view = await getMyPlan({ ...config, CHATGPT_LISTING_MODE: "true", ORG_USAGE: namespace as unknown as DurableObjectNamespace }, caller("org_listing"), db);
    expect(view.plan).toBeUndefined(); expect(view.upgradeUrl).toBeUndefined();
    expect(JSON.stringify(view)).not.toMatch(/checkout|upgrade|subscription/i);
    await expect(createCheckout(db, { ...config, CHATGPT_LISTING_MODE: "true" }, caller("org_listing"), "pro")).rejects.toThrow("unavailable");
  });
});
