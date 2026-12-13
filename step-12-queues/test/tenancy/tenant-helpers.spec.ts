import { describe, expect, it } from "vitest";
import {
  createTenantEnvelope,
  isAdminRole,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../../src/tenant";
import { routeTenantDb } from "../../src/tenant-router";

const SHARED_CTX: TenantContext = {
  orgId: "org_alpha",
  userId: "user_1",
  role: "admin",
  tier: "shared",
  databaseBinding: "HYPERDRIVE",
  requestId: "req_123",
};

const ENTERPRISE_CTX: TenantContext = {
  orgId: "org_enterprise",
  userId: "user_2",
  role: "member",
  tier: "enterprise",
  databaseBinding: "HYPERDRIVE_ENTERPRISE",
  requestId: "req_456",
};

describe("Tenant-scoped helpers", () => {
  it("builds company-prefixed KV keys", () => {
    expect(tenantKey(SHARED_CTX, "settings")).toBe("org:org_alpha:settings");
    expect(tenantKey(SHARED_CTX, "rate", "daily")).toBe(
      "org:org_alpha:rate:daily",
    );
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
    expect(() => tenantKey(SHARED_CTX, "bad:part")).toThrow();
  });

  it("builds tenant-scoped Durable Object names", () => {
    expect(tenantObjectName(SHARED_CTX)).toBe("org:org_alpha:user:user_1");
    expect(tenantObjectName(SHARED_CTX, "org")).toBe("org:org_alpha");
    expect(() =>
      tenantObjectName({ orgId: "org_alpha", userId: "" }, "user"),
    ).toThrow();
  });

  it("never shares a user object across companies with the same user id", () => {
    const alpha = tenantObjectName({ orgId: "org_alpha", userId: "user_1" });
    const beta = tenantObjectName({ orgId: "org_beta", userId: "user_1" });

    expect(alpha).toBe("org:org_alpha:user:user_1");
    expect(beta).toBe("org:org_beta:user:user_1");
    expect(alpha).not.toBe(beta);
  });

  it("creates a TenantEnvelope carrying orgId, userId, and requestId", () => {
    expect(createTenantEnvelope(SHARED_CTX)).toEqual({
      orgId: "org_alpha",
      userId: "user_1",
      requestId: "req_123",
    });
  });

  it("checks admin/owner roles", () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("owner")).toBe(true);
    expect(isAdminRole("member")).toBe(false);
    expect(isAdminRole("")).toBe(false);
  });

  it("fails clearly when the configured Hyperdrive binding is missing", async () => {
    await expect(
      routeTenantDb({}, ENTERPRISE_CTX, async () => "ok"),
    ).rejects.toThrow(/HYPERDRIVE_ENTERPRISE/);

    await expect(
      routeTenantDb({}, SHARED_CTX, async () => "ok"),
    ).rejects.toThrow(/HYPERDRIVE/);
  });
});
