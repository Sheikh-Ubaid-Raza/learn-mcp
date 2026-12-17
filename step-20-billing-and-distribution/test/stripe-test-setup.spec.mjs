import { describe, expect, it, vi } from "vitest";
import { provisionTestResources } from "../scripts/prepare-stripe-test.mjs";

function state() {
  return { secretKey: "rkcs_test_synthetic", accountId: "acct_synthetic", expiresAt: "2030-01-01", prices: {}, webhooks: {} };
}
function fixtureApi() {
  const records = new Map(); let created = 0;
  const api = vi.fn(async (method, resource, data) => {
    if (resource === "/v1/prices?limit=1") return { object: "list", data: [] };
    if (method === "GET") return records.get(resource);
    created++;
    let record;
    if (resource === "/v1/prices") record = { id: `price_${created}`, livemode: false, unit_amount: Number(data.unit_amount), currency: data.currency, recurring: { interval: data["recurring[interval]"] } };
    else record = { id: `we_${created}`, livemode: false, url: data.url, status: "enabled", secret: "whsec_synthetic",
      enabled_events: [data["enabled_events[0]"], data["enabled_events[1]"], data["enabled_events[2]"]] };
    records.set(`${resource}/${record.id}`, record); return record;
  });
  return api;
}
describe("free Stripe setup guardrails", () => {
  it("creates only test prices and the two fixed webhook destinations, checkpointing each resource", async () => {
    const api = fixtureApi(); const save = vi.fn(); const config = state();
    await provisionTestResources(config, api, save);
    expect(save).toHaveBeenCalledTimes(4);
    const writes = api.mock.calls.filter(([method]) => method === "POST");
    expect(writes).toHaveLength(4);
    expect(writes.slice(0, 2).map(([, , body]) => body.unit_amount)).toEqual(["1900", "5900"]);
    expect(writes.slice(2).map(([, , body]) => body.url)).toEqual([
      "https://learn-mcp-step-20.ubaid-stockroom.workers.dev/billing/webhook",
      "https://learn-mcp-step-20-staging.ubaid-stockroom.workers.dev/billing/webhook",
    ]);
    expect(writes.every(([, , , idempotency]) => idempotency.startsWith("stockroom20-acct_synthetic-"))).toBe(true);
    expect(api.mock.calls.some(([, route]) => /checkout|payment_intent|subscriptions/.test(route))).toBe(false);
    expect(api.mock.calls.some(([, route]) => route === "/v1/balance")).toBe(false);
  });
  it("resumes saved resources without new writes or losing their signing secrets", async () => {
    const api = fixtureApi(); const config = state();
    await provisionTestResources(config, api, () => {}); api.mockClear();
    await provisionTestResources(config, api, () => {});
    expect(api.mock.calls.every(([method]) => method === "GET")).toBe(true);
    expect(config.webhooks.production.secret).toBe("whsec_synthetic");
  });
  it("rejects a live credential before any API call", async () => {
    const api = vi.fn();
    await expect(provisionTestResources({ ...state(), secretKey: "sk_live_synthetic" }, api, () => {})).rejects.toThrow();
    expect(api).not.toHaveBeenCalled();
  });
  it("requires the provider to confirm test mode before creating anything", async () => {
    const api = vi.fn(async () => ({ object: "list", data: [{ livemode: true }] }));
    await expect(provisionTestResources(state(), api, () => {})).rejects.toThrow("test mode");
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("does not save a wrong price or a missing webhook secret", async () => {
    const save = vi.fn();
    const invalidPrice = vi.fn(async (_method, route) => route === "/v1/prices?limit=1" ? { object: "list", data: [] } : { id: "price_wrong", livemode: false, unit_amount: 1, currency: "usd", recurring: { interval: "month" } });
    await expect(provisionTestResources(state(), invalidPrice, save)).rejects.toThrow("price");
    expect(save).not.toHaveBeenCalled();
    const real = fixtureApi();
    const missingSecret = (...args) => real(...args).then((result) => { if (args[1] === "/v1/webhook_endpoints") delete result.secret; return result; });
    await expect(provisionTestResources(state(), missingSecret, () => {})).rejects.toThrow("signing secret");
  });
});
