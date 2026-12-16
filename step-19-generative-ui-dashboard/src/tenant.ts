export type TenantTier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: TenantTier;
  databaseBinding: string;
  requestId: string;
}

/**
 * Carried on every background message, Workflow run, task, and event from
 * Step 11 onward so handlers can re-check membership and role before acting.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export type TenantResolution =
  | { ok: true; context: TenantContext }
  | { ok: false; status: 403; message: string };

function assertNonEmptySegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Missing ${label} for tenant-scoped key.`);
  }
  if (/[\s:]/.test(trimmed)) {
    throw new Error(`Invalid ${label} "${trimmed}": whitespace and ':' are not allowed.`);
  }
  return trimmed;
}

/**
 * Builds a company-scoped KV or cache key: org:<orgId>:<part1>:<part2>...
 * Two companies can never share a key because every key starts with org:<orgId>.
 */
export function tenantKey(
  ctx: Pick<TenantContext, "orgId">,
  ...parts: string[]
): string {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  if (parts.length === 0) {
    throw new Error("tenantKey requires at least one key part.");
  }
  const cleanParts = parts.map((p, idx) =>
    assertNonEmptySegment(p, `key part[${idx}]`),
  );
  return `org:${orgId}:${cleanParts.join(":")}`;
}

/**
 * Builds a tenant-scoped Durable Object name from the verified company and user
 * IDs (never from tool input).
 */
export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  scope: "user" | "org" = "user",
): string {
  const orgId = assertNonEmptySegment(ctx.orgId, "orgId");
  if (scope === "org") {
    return `org:${orgId}`;
  }
  const userId = assertNonEmptySegment(ctx.userId, "userId");
  return `org:${orgId}:user:${userId}`;
}

export function createTenantEnvelope(
  ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">,
): TenantEnvelope {
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId: ctx.requestId,
  };
}

export function isAdminRole(role: string): boolean {
  return role === "admin" || role === "owner";
}

/**
 * Resolves { orgId, userId, role, tier, databaseBinding, requestId } once per
 * request from the verified token claims and D1 membership/tenant tables.
 *
 * - Company comes only from the verified token (`claims.org_id`).
 * - Membership and current role are re-checked in D1 on every request, so a
 *   removed member or demoted admin loses access on their very next call.
 */
export async function resolveTenantContext(
  db: D1Database,
  claims: Record<string, unknown>,
  requestId: string = crypto.randomUUID(),
): Promise<TenantResolution> {
  const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id.trim() : "";

  if (!userId || !orgId) {
    return {
      ok: false,
      status: 403,
      message: "Forbidden: token is missing user or organization identity.",
    };
  }

  const membership = await db
    .prepare(
      `SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`,
    )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership || !["owner", "admin", "member"].includes(membership.role)) {
    return {
      ok: false,
      status: 403,
      message: "Forbidden: caller is not a member of the token's organization.",
    };
  }

  const tenantRow = await db
    .prepare(
      `SELECT tier, database_binding FROM tenants WHERE org_id = ? LIMIT 1`,
    )
    .bind(orgId)
    .first<{ tier: string; database_binding: string }>();

  const tier: TenantTier =
    tenantRow?.tier === "enterprise" ? "enterprise" : "shared";
  const databaseBinding =
    tenantRow?.database_binding?.trim() ||
    (tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE");

  return {
    ok: true,
    context: {
      orgId,
      userId,
      role: membership.role,
      tier,
      databaseBinding,
      requestId,
    },
  };
}
