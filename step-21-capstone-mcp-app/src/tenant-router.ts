import {
  forTenant,
  runInTenantTransaction,
  type QueryExecutor,
} from "./db";
import type { TenantContext } from "./tenant";
import { withSpan } from "./observability";

interface HyperdriveLike {
  connectionString: string;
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
 * Shared-tier companies route through HYPERDRIVE with `set_config('app.tenant_id', ...)`
 * and Postgres row-level security. Tools never build their own database connections.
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
      `Missing Hyperdrive binding "${bindingName}" for tenant ${ctx.orgId}.`,
    );
  }

  return withSpan(
    "db.tenant_route",
    { "stockroom.database.route": bindingName },
    () => forTenant(binding.connectionString, ctx.orgId, fn),
  );
}
