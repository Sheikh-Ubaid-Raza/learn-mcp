import { z } from "zod";
import { inputRequired } from "@modelcontextprotocol/server";
import type { QueryExecutor } from "./db";
import { isAdminRole, tenantObjectName, type TenantContext } from "./tenant";
import { lookupBillingTenant, routeTenantDb } from "./tenant-router";
import type { OrgUsage } from "./org-usage";

export const PlanId = z.enum(["free", "pro", "team"]);
export const PaidPlan = z.enum(["pro", "team"]);
export const UpgradeInput = z.object({ plan: PaidPlan }).strict();
export const PlanView = z.object({ plan: PlanId.optional(), used: z.number().int(), limit: z.number().int(),
  remaining: z.number().int(), resetAt: z.string(), upgradeUrl: z.url().optional(),
  message: z.string(), listingMode: z.boolean() });
export type BillingEnv = Record<string, unknown> & {
  BETTER_AUTH_URL?: string; STRIPE_SECRET_KEY?: string; STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_PRO?: string; STRIPE_PRICE_TEAM?: string; CHATGPT_LISTING_MODE?: string;
  ORG_USAGE?: DurableObjectNamespace;
};
export type Plan = { plan: z.infer<typeof PlanId>; limit: number; background: boolean };
export const BACKGROUND_TOOLS = new Set(["bulk_import_orders", "start_sales_report", "generate_sales_report", "approve_report"]);
export function toolCost(tool: string, args: Record<string, unknown> = {}): number {
  if (["start_sales_report", "generate_sales_report"].includes(tool)) {
    const years = typeof args.year === "number" && typeof args.firstYear === "number"
      ? Math.max(1, args.year - args.firstYear + 1) : 1;
    return Math.min(250, years * 25);
  }
  if (tool === "bulk_import_orders") return 10;
  return 1;
}
export function listingMode(env: BillingEnv): boolean { return env.CHATGPT_LISTING_MODE === "true"; }
/** Standard, restricted and account-free sandbox credentials; never live keys.
 * Prefix checks select test mode only. Stripe still verifies permissions and
 * responses must independently say livemode:false before granting access.
 */
export function isStripeTestKey(key: string | undefined): boolean {
  return typeof key === "string" && key.trim() === key && /^(?:sk_test_|rk_test_|rkcs_test_)[A-Za-z0-9]+$/.test(key);
}
export function upgradeUrl(env: BillingEnv, caller: TenantContext): string | undefined {
  return !listingMode(env) && isAdminRole(caller.role) && isStripeTestKey(env.STRIPE_SECRET_KEY)
    && env.STRIPE_PRICE_PRO && env.STRIPE_PRICE_TEAM ? `${env.BETTER_AUTH_URL}/billing/upgrade` : undefined;
}
export async function readPlan(db: QueryExecutor, org: string): Promise<Plan> {
  const result = await db.query<{ plan_id: string; monthly_units: number; background_jobs: boolean }>(
    `SELECT p.plan_id, p.monthly_units, p.background_jobs FROM billing_plans p
     WHERE p.plan_id = COALESCE((SELECT plan_id FROM company_billing WHERE org_id = $1), 'free')`, [org]);
  const row = result.rows[0];
  if (!row) throw new Error("Billing plans unavailable.");
  return { plan: PlanId.parse(row.plan_id), limit: row.monthly_units, background: row.background_jobs };
}
/** Called on every tool dispatch, not from the model or widget. Never caches plans. */
export async function checkToolBilling(env: BillingEnv, caller: TenantContext, tool: string,
  args: Record<string, unknown> = {}, consume = true, overrideDb?: QueryExecutor) {
  const plan = await routeTenantDb(env, caller, (db) => readPlan(db, caller.orgId), overrideDb);
  if (!env.ORG_USAGE) throw new Error("Usage meter unavailable.");
  // tenantObjectName's company-only form is exactly org:<orgId>.
  const name = tenantObjectName(caller, "org");
  const namespace = env.ORG_USAGE as DurableObjectNamespace<OrgUsage>;
  const meter = namespace.get(namespace.idFromName(name));
  const entitled = !BACKGROUND_TOOLS.has(tool) || plan.background;
  const { allowed, used, limit, remaining, resetAt } = await meter.consume(plan.limit, entitled && consume ? toolCost(tool, args) : 0);
  // RPC return handles can carry a disposal symbol. Only scalar usage data
  // belongs in the JSON tool response or in the application-facing type.
  const usage = { allowed, used, limit, remaining, resetAt };
  const link = upgradeUrl(env, caller);
  return { ...usage, allowed: entitled && usage.allowed, plan: plan.plan,
    message: !entitled ? "This company does not have access to background reports or imports."
      : usage.allowed ? "Company usage is within its monthly limit."
        : `Monthly company usage limit reached (${usage.used}/${usage.limit} units). Resets ${usage.resetAt}.`,
    ...(link ? { upgradeUrl: link } : {}) };
}
export async function getMyPlan(env: BillingEnv, caller: TenantContext, overrideDb?: QueryExecutor) {
  const plan = await routeTenantDb(env, caller, (db) => readPlan(db, caller.orgId), overrideDb);
  if (!env.ORG_USAGE) throw new Error("Usage meter unavailable.");
  const namespace = env.ORG_USAGE as DurableObjectNamespace<OrgUsage>;
  const meter = namespace.get(namespace.idFromName(tenantObjectName(caller, "org")));
  const usage = await meter.consume(plan.limit, 0);
  const link = upgradeUrl(env, caller);
  return PlanView.parse({ ...usage, ...(listingMode(env) ? {} : { plan: plan.plan }),
    message: `Company usage: ${usage.used}/${usage.limit} monthly units. Resets ${usage.resetAt}.` +
      (!listingMode(env) && !link && plan.plan === "free" ? " A company admin must configure test billing before Checkout is available." : ""),
    listingMode: listingMode(env), ...(link ? { upgradeUrl: link } : {}) });
}
export async function requireBackgroundPlan(db: QueryExecutor, org: string) {
  if (!(await readPlan(db, org)).background) throw new BillingRefused();
}
export class BillingRefused extends Error {
  constructor() { super("Company subscription no longer permits this background job. Work stopped."); }
}

const StripeSession = z.object({ id: z.string().startsWith("cs_test_"), url: z.url(), livemode: z.literal(false) });
const Subscription = z.object({ id: z.string().startsWith("sub_"), livemode: z.literal(false), status: z.string(),
  items: z.object({ data: z.array(z.object({ price: z.object({ id: z.string() }) })).min(1).max(1) }) });
async function stripe(env: BillingEnv, resource: string, body?: URLSearchParams) {
  if (!isStripeTestKey(env.STRIPE_SECRET_KEY)) throw new Error("Stripe test billing is not configured.");
  const response = await fetch(`https://api.stripe.com/v1/${resource}`, {
    method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      "Stripe-Version": "2026-11-18.endive", ...(body ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
    ...(body ? { body } : {}), signal: AbortSignal.timeout(15_000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error("Stripe test request failed. Retry later."); }
  return response.json();
}
/** Caller and recorded session decide the company. There is no metadata routing. */
export async function createCheckout(db: QueryExecutor, env: BillingEnv, caller: TenantContext, target: z.infer<typeof PaidPlan>) {
  if (!isAdminRole(caller.role)) throw new Error("Only a company owner or admin can change billing.");
  if (listingMode(env)) throw new Error("Billing changes are unavailable on this endpoint.");
  const price = target === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
  if (!price?.startsWith("price_")) throw new Error("Stripe test prices are not configured.");
  await db.query("INSERT INTO company_billing(org_id) VALUES ($1) ON CONFLICT DO NOTHING", [caller.orgId]);
  const current = await db.query<{ plan_id: string }>("SELECT plan_id FROM company_billing WHERE org_id = $1 FOR UPDATE", [caller.orgId]);
  if (current.rows[0]?.plan_id !== "free") throw new Error("This company already has a subscription. Manage it in the Stripe test dashboard before starting another.");
  // Reuse an open recorded Checkout to avoid simultaneous purchases/subscriptions.
  const pending = await db.query<{ session_id: string; plan_id: string }>(
    "SELECT session_id, plan_id FROM billing_checkout_sessions WHERE org_id=$1 AND subscription_id IS NULL AND created_at > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 1", [caller.orgId]);
  if (pending.rows[0]) {
    const existing = z.object({ status: z.string(), url: z.string().nullable(), livemode: z.literal(false) })
      .parse(await stripe(env, `checkout/sessions/${encodeURIComponent(pending.rows[0].session_id)}`));
    if (existing.status === "open" && existing.url) {
      if (pending.rows[0].plan_id !== target) throw new Error("Finish or expire the existing test Checkout before selecting a different plan.");
      return { url: checkedCheckoutUrl(existing.url), sessionId: pending.rows[0].session_id };
    }
    if (existing.status === "complete") throw new Error("Payment is awaiting webhook confirmation. Retry get_my_plan shortly.");
  }
  const body = new URLSearchParams({ mode: "subscription", "allowed_payment_method_types[0]": "card", "line_items[0][price]": price, "line_items[0][quantity]": "1",
    success_url: `${env.BETTER_AUTH_URL}/billing/return`, cancel_url: `${env.BETTER_AUTH_URL}/billing/return` });
  const session = StripeSession.parse(await stripe(env, "checkout/sessions", body));
  const url = checkedCheckoutUrl(session.url);
  await db.query("INSERT INTO billing_checkout_sessions(org_id,session_id,plan_id) VALUES ($1,$2,$3)", [caller.orgId, session.id, target]);
  await db.query("SELECT public.billing_record_lookup($1)", [`session:${session.id}`]);
  return { url, sessionId: session.id };
}
export function checkedCheckoutUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com" || url.username || url.password)
    throw new Error("Unexpected Checkout origin.");
  return url.href;
}

export function checkoutResult(url: string, supportsUrl: boolean) {
  checkedCheckoutUrl(url);
  return supportsUrl ? inputRequired({ inputRequests: { checkout: inputRequired.elicitUrl({
    url, message: "Open Stripe's test Checkout outside the chat to review and approve this subscription. Never enter card details in chat." }) } })
    : { content: [{ type: "text" as const, text: `Review and approve the subscription on Stripe's test page outside the chat: ${url}. Then call get_my_plan. Never enter card details in chat.` }],
      structuredContent: { checkoutUrl: url } };
}

export const StripeEvent = z.object({ id: z.string().regex(/^evt_[a-zA-Z0-9_]+$/), type: z.string(),
  created: z.number().int().nonnegative(), livemode: z.literal(false),
  data: z.object({ object: z.record(z.string(), z.unknown()) }) });
export type BillingEvent = z.infer<typeof StripeEvent>;
export async function verifyStripeSignature(raw: string, header: string, secret: string, now = Date.now()): Promise<boolean> {
  const parts = header.split(",").map((part) => part.split("="));
  const timestamp = parts.find(([key]) => key === "t")?.[1];
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const [name, value] of parts) {
    if (name !== "v1" || !/^[a-f\d]{64}$/i.test(value ?? "")) continue;
    const bytes = Uint8Array.from(value!.match(/../g)!, (hex) => parseInt(hex, 16));
    if (await crypto.subtle.verify("HMAC", key, bytes, new TextEncoder().encode(`${timestamp}.${raw}`))) return true;
  }
  return false;
}

/** Inside a tenant transaction; lock, event receipt and state change commit together. */
export async function applyBillingEvent(db: QueryExecutor, org: string, event: BillingEvent,
  subscription?: z.infer<typeof Subscription>): Promise<string> {
  const object = event.data.object;
  await db.query("INSERT INTO company_billing(org_id) VALUES ($1) ON CONFLICT DO NOTHING", [org]);
  const locked = await db.query<{ last_event_created: string | number; subscription_id: string | null; plan_id: string }>(
    "SELECT last_event_created, subscription_id, plan_id FROM company_billing WHERE org_id = $1 FOR UPDATE", [org]);
  const current = locked.rows[0]!;
  const receipt = await db.query("INSERT INTO billing_processed_events(org_id,event_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING event_id", [org, event.id]);
  if (!receipt.rowCount) return "duplicate";
  if (event.created < Number(current.last_event_created)) return "older";
  let plan: z.infer<typeof PlanId> = "free";
  let subId = typeof object.id === "string" ? object.id : "";
  if (event.type === "checkout.session.completed") {
    const row = await db.query<{ plan_id: string }>("SELECT plan_id FROM billing_checkout_sessions WHERE org_id=$1 AND session_id=$2", [org, object.id]);
    if (!row.rows[0]) throw new Error("Checkout is not recorded for this company.");
    if (object.mode !== "subscription" || object.payment_status !== "paid" || typeof object.subscription !== "string") return "unpaid";
    subId = object.subscription;
    await db.query("UPDATE billing_checkout_sessions SET subscription_id=$3 WHERE org_id=$1 AND session_id=$2", [org, object.id, subId]);
    await db.query("SELECT public.billing_record_lookup($1)", [`subscription:${subId}`]);
    // A cancelled subscription cannot be revived by a late Checkout in the same second.
    if (current.subscription_id === subId && current.plan_id === "free" && Number(current.last_event_created) >= event.created) return "older";
    plan = PaidPlan.parse(row.rows[0].plan_id);
  } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    if (current.subscription_id !== subId) return "unrelated";
  } else return "ignored";
  if (event.type !== "customer.subscription.deleted") {
    if (!subscription || subscription.id !== subId) throw new Error("Subscription could not be verified.");
    plan = ["active", "trialing"].includes(subscription.status) ? planForPrice(subscription.items.data[0]?.price.id) : "free";
  }
  await db.query(`UPDATE company_billing SET plan_id=$2,subscription_id=$3,last_event_created=$4,last_event_id=$5,updated_at=now() WHERE org_id=$1`,
    [org, plan, subId, event.created, event.id]);
  return "applied";
}
// Price IDs are server configuration; the event cannot supply an arbitrary plan.
function planForPrice(_price: string | undefined): z.infer<typeof PlanId> {
  // Replaced at the boundary with the server-validated plan (below).
  if (_price === "pro" || _price === "team") return _price;
  return "free";
}
export async function handleBillingWebhook(request: Request, env: BillingEnv): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405, headers: { Allow: "POST" } });
  if (!env.STRIPE_WEBHOOK_SECRET || !isStripeTestKey(env.STRIPE_SECRET_KEY))
    return Response.json({ error: "Test billing is not configured." }, { status: 503 });
  const reader = request.body?.getReader();
  if (!reader) return Response.json({ error: "Invalid webhook." }, { status: 400 });
  const chunks: Uint8Array[] = []; let size = 0;
  for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length;
    if (size > 262144) { await reader.cancel(); return new Response(null, { status: 413 }); } chunks.push(part.value); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const raw = new TextDecoder().decode(bytes);
  if (!(await verifyStripeSignature(raw, request.headers.get("stripe-signature") ?? "", env.STRIPE_WEBHOOK_SECRET)))
    return Response.json({ error: "Invalid webhook signature." }, { status: 400 });
  let event: BillingEvent;
  try { event = StripeEvent.parse(JSON.parse(raw)); } catch { return Response.json({ error: "Invalid test event." }, { status: 400 }); }
  if (!["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"].includes(event.type))
    return Response.json({ received: true });
  const object = event.data.object;
  const checkout = event.type === "checkout.session.completed";
  if (typeof object.id !== "string" || !(checkout ? /^cs_test_[a-zA-Z0-9]+$/ : /^sub_[a-zA-Z0-9]+$/).test(object.id))
    return Response.json({ error: "Invalid billing object." }, { status: 400 });
  try {
    const org = await lookupBillingTenant(env, `${checkout ? "session" : "subscription"}:${object.id}`);
    // Subscriptions may arrive before Checkout: Stripe retries this until routing exists.
    if (!org) return Response.json({ error: "Billing routing is not ready. Retry delivery." }, { status: 503 });
    const subId = checkout ? object.subscription : object.id;
    let subscription: z.infer<typeof Subscription> | undefined;
    if (event.type !== "customer.subscription.deleted" && typeof subId === "string") {
      subscription = Subscription.parse(await stripe(env, `subscriptions/${encodeURIComponent(subId)}`));
      const price = subscription.items.data[0]?.price.id;
      subscription.items.data = [{ price: { id: price && price === env.STRIPE_PRICE_PRO ? "pro" : price && price === env.STRIPE_PRICE_TEAM ? "team" : "free" } }];
    }
    const result = await routeTenantDb(env, { orgId: org, databaseBinding: "HYPERDRIVE" },
      (db) => applyBillingEvent(db, org, event, subscription));
    return Response.json({ received: true, result });
  } catch { return Response.json({ error: "Billing update unavailable. Retry delivery." }, { status: 503 }); }
}
