import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { OrgUsage } from "../src/org-usage";
import { tenantObjectName } from "../src/tenant";

const namespace = () => env.ORG_USAGE as DurableObjectNamespace<OrgUsage>;
function meter(orgId: string, userId = "one") {
  const ns = namespace(); return ns.get(ns.idFromName(tenantObjectName({ orgId, userId }, "org")));
}
describe("company usage Durable Object", () => {
  it("attack 5: twenty simultaneous calls cannot overspend the remaining three units", async () => {
    const object = meter("org_race");
    const decisions = await Promise.all(Array.from({ length: 20 }, () => object.consume(3, 1)));
    expect(decisions.filter((item) => item.allowed)).toHaveLength(3);
    expect(await object.consume(3, 0)).toMatchObject({ used: 3, remaining: 0 });
  });
  it("shares company usage across users while isolating other companies", async () => {
    await meter("org_shared", "alice").consume(20, 7);
    expect(await meter("org_shared", "bob").consume(20, 0)).toMatchObject({ used: 7 });
    expect(await meter("org_other", "alice").consume(20, 0)).toMatchObject({ used: 0 });
  });
  it("resets at a UTC month boundary and preserves usage through plan changes", async () => {
    const object = meter("org_reset");
    const december = Date.UTC(2026, 11, 31, 23, 59);
    expect(await object.consume(20, 20, december)).toMatchObject({ allowed: true, resetAt: "2027-01-01T00:00:00.000Z" });
    expect(await object.consume(2000, 1, december)).toMatchObject({ allowed: true, used: 21 });
    expect(await object.consume(20, 1, december)).toMatchObject({ allowed: false, used: 21 });
    expect(await object.consume(20, 1, Date.UTC(2027, 0, 1))).toMatchObject({ allowed: true, used: 1 });
  });
});
