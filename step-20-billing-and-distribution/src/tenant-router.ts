import {
  forTenant,
  runInTenantTransaction,
  withPgClient,
  type QueryExecutor,
} from "./db";
import type { TenantContext } from "./tenant";
import { withSpan } from "./observability";

interface HyperdriveLike {
  connectionString: string;
}

/** Unauthenticated Stripe routing can read only the result of this fixed lookup. */
export async function lookupBillingTenant(env: Record<string, unknown>, key: string): Promise<string | null> {
  const binding = env.HYPERDRIVE;
  if (!isHyperdriveLike(binding)) throw new Error("Billing database unavailable.");
  return withPgClient(binding.connectionString, async (db) => {
    const result = await db.query<{ org_id: string | null }>(
      "SELECT public.billing_lookup_org($1) AS org_id", [key]);
    return result.rows[0]?.org_id ?? null;
  });
}

function isHyperdriveLike(value: unknown): value is HyperdriveLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "connectionString" in value &&
    typeof (value as { connectionString?: unknown }).connectionString === "string"
  );
}

/**
 * The one place that turns a TenantContext into a scoped Postgres transaction.
 *
 * - Shared-tier companies route through HYPERDRIVE with `set_config('app.tenant_id', ...)`
 *   and Postgres row-level security.
 * - Enterprise companies route through their dedicated Hyperdrive binding
 *   (e.g. HYPERDRIVE_ENTERPRISE), with the same migrations and RLS applied.
 * - Tools never know which tier they are using.
 */
export async function routeTenantDb<T>(
  env: Record<string, unknown>,
  ctx: Pick<TenantContext, "orgId" | "databaseBinding">,
  fn: (db: QueryExecutor) => Promise<T>,
  overrideDb?: QueryExecutor,
): Promise<T> {
  if (overrideDb) {
    return withSpan(
      "db.tenant_route",
      { "stockroom.database.route": "override" },
      () => runInTenantTransaction(overrideDb, ctx.orgId, fn),
    );
  }

  const bindingName = ctx.databaseBinding || "HYPERDRIVE";
  const binding = env[bindingName];

  if (!isHyperdriveLike(binding) || !binding.connectionString.trim()) {
    throw new Error(
      `Missing or unconfigured Hyperdrive binding "${bindingName}" for tenant ${ctx.orgId}.`,
    );
  }

  return withSpan(
    "db.tenant_route",
    {
      "stockroom.database.route": bindingName === "HYPERDRIVE_ENTERPRISE" ? "enterprise" : "shared",
    },
    () => forTenant(binding.connectionString, ctx.orgId, fn),
  );
}
