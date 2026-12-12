# Step 07 — Multi-Tenant MCP Servers and Databases

Live server: **https://learn-mcp-step-07.ubaidkamal62.workers.dev/mcp**

## Purpose

Make Stockroom's sales MCP server multi-tenant by design: one Cloudflare Worker serves both shared-tier small distributors (shared Neon branch with row-level security) and enterprise-tier retailers (dedicated Neon database), resolving one verified tenant context per request and proving isolation with a cross-tenant test suite.

## What we built and how

- **`TENANCY.md`**: compares shared schema + RLS, schema per tenant, and database per tenant; documents the hybrid two-tier decision, every surface that touches company data, the no-outbound-email invitation limit, and the cross-tenant test results.
- **`src/tenant.ts`**: resolves `{ orgId, userId, role, tier, databaseBinding, requestId }` once per `/mcp` request from the verified OAuth token (`claims.org_id`, `claims.sub`) and re-checks D1 `member` and `tenants` on every request so removed members and demoted admins lose access on their next call. Exports `tenantKey()`, `tenantObjectName()`, `createTenantEnvelope()`, and `isAdminRole()`.
- **`src/tenant-router.ts`**: `routeTenantDb()` routes shared-tier companies to `HYPERDRIVE` and enterprise-tier companies to `HYPERDRIVE_ENTERPRISE` behind one transaction-scoped interface (`set_config('app.tenant_id', orgId, true)`), so tools never branch on tier.
- **`src/company-settings.ts` & `db/migrations/008_company_settings.sql`**: `company_settings` table in Neon with `ENABLE` + `FORCE ROW LEVEL SECURITY`, cached in `SETTINGS_KV` under `org:<orgId>:settings` and invalidated on update.
- **`migrations/0002_tenants.sql` & `scripts/migrate-all.ts`**: D1 `tenants` tier registry and `npm run db:migrate:all` / `db:migrate:all:prod` to apply numbered Neon migrations across both shared and enterprise databases in one run.
- **Company tools, resources, and prompts (`src/index.ts`, `src/pages.ts`)**:
  - `list_my_companies`, `get_company_settings`, `update_company_settings` (admin only), `invite_member` (admin only), `remove_member` (admin only)
  - Company picker directly inside `/consent` (`POST /api/company/select`) so multi-company users pick which company a token speaks for without redirect loops
  - `/invitations/accept` page requiring a signed-in session whose email matches the invitation
  - Resources `stockroom://company/profile`, `stockroom://company/settings`, and prompt `sales_briefing`
- **`test/tenancy/`**: cross-tenant unit, Worker-runtime (D1 + KV), and dual-PGlite (shared + dedicated) isolation tests.

## How it works

1. During OAuth authorization (`/consent`), a user with multiple companies picks the company for this connection (`POST /api/company/select` updates `session.activeOrganizationId`), and Better Auth embeds `org_id` in the JWT access token.
2. On every `/mcp` call, `resolveTenantContext` verifies membership and current role in D1, then loads the company's tier and Hyperdrive binding from `tenants`.
3. `routeTenantDb` opens a transaction on the company's Hyperdrive binding and sets `app.tenant_id` locally for that transaction only.

## Test results

- `npm run typecheck` (`cf workers types && tsc`): **passed** (0 errors).
- `npm test` (`vitest run`): **6 test files passed, 32/32 tests passed** (`test/rls.spec.ts` 5, `test/migrations.spec.ts` 11, `test/tenancy/tenant-helpers.spec.ts` 5, `test/tenancy/cross-tenant-db.spec.ts` 4, `test/server.spec.ts` 3, `test/tenancy/isolation-worker.spec.ts` 4).
- `npm run build` (`cf build`): verified Worker bundle builds cleanly.

## End-to-end status

- Local code, typecheck, build, and all 32 automated tests pass.
- D1 database `learn-mcp-step-07-auth` (`827b7e00-0c8b-4a4c-a4e7-ac5c51edc116`) and KV namespace `learn-mcp-step-07-settings` (`d16e1b3d354742fb81a5c0f889dec616`) are created and D1 migrations `0001`–`0002` are applied.
- Pending manual dashboard setup: creating the `step-07` Neon branch + dedicated enterprise Neon database, creating the two Hyperdrive configs (`query caching: disabled`), updating `cloudflare.config.ts` with their IDs, running `npm run db:migrate:all:prod`, seeding your company, and running `npx cf deploy --secrets-file .secrets`.

## Manual test prompts

- **Claude:** `List my companies, show my company settings, and list the latest orders for my company. Then try to create an order for customer "cust_other_company" to verify cross-company requests are refused.`
- **ChatGPT:** `Check my company profile and sales summary, try updating company currency to PKR (should succeed as admin or be refused with 403 as member), and then reconnect as my second company and list its orders.`

## Reflection

- **What I learned:** Moving tenancy into one request-scoped `resolveTenantContext` + `routeTenantDb` layer keeps every tool identical whether a company is on shared tables with RLS or a dedicated Neon database.
- **What was hard and how I got past it:** Updating D1 + Neon migrations together and configuring Vitest's Miniflare Hyperdrive bindings for local worker tests; adding `008_company_settings.sql` to the migration test list and `hyperdrives` to `vitest.config.ts` got all 32 tests passing.
- **What I will learn next on my own:** How to add per-company pgvector semantic search in Step 08 under the exact same `routeTenantDb` and RLS boundaries.
