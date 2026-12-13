-- 0002_tenants.sql
-- Tenant isolation tier registry in D1.
-- Every organization defaults to 'shared' (HYPERDRIVE with RLS).
-- Enterprise organizations can be routed to a dedicated Hyperdrive binding
-- (e.g. HYPERDRIVE_ENTERPRISE) pointing at their own Neon database.

CREATE TABLE IF NOT EXISTS "tenants" (
  "org_id" text NOT NULL PRIMARY KEY REFERENCES "organization" ("id") ON DELETE CASCADE,
  "tier" text NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'enterprise')),
  "database_binding" text NOT NULL DEFAULT 'HYPERDRIVE',
  "created_at" integer NOT NULL
);
