# Tenancy Architecture Decision Record — Stockroom MCP Server (Step 07)

## Context

Stockroom serves many small distributors on a shared plan and at least one large retailer on an enterprise plan that insists on its own database and its own sign-in. One Cloudflare Worker deployment (`learn-mcp-step-07`) must serve all of them without cross-tenant leaks.

## Isolation Models Compared

| Dimension | Shared Schema + Row-Level Security (Pool) | Schema per Tenant (Bridge) | Database / Neon Project per Tenant (Silo) |
| --- | --- | --- | --- |
| **Isolation** | Logical isolation enforced by Postgres `ENABLE` + `FORCE ROW LEVEL SECURITY` (`USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`), set per transaction (`set_config(..., true)`), plus a non-`BYPASSRLS` connector role. | Logical isolation via separate Postgres schemas (`tenant_<id>.*`) and `search_path` set per transaction. | Physical database-level (or Neon project-level) separation. Each enterprise tenant has its own Hyperdrive config pointing to its own Neon database. |
| **Cost** | Lowest cost: all shared-tier companies share one Neon database and one Hyperdrive config. | Low-to-moderate cost, but Postgres catalog metadata (`pg_class`, `pg_attribute`) grows linearly with tenant count. | Highest cost per tenant: dedicated Neon database (and dedicated Hyperdrive config). Justified only for enterprise customers who pay for or require physical separation. |
| **Migrations** | Single migration run applies to all shared-tier companies at once. | Every migration must be applied N times across N schemas; partial failures leave schemas out of sync. | Migrations must run across every tenant database (`db:migrate:all` loops over all configured tenant databases). Manageable when dedicated databases are few (enterprise tier only). |
| **Noisy neighbours** | Shared compute and I/O; mitigated with per-company limits and moving heavy/demanding tenants to the dedicated tier. | Still shares the same Postgres instance and I/O pool. | Dedicated Neon database/project isolates storage and can isolate compute/branching from shared tenants. |
| **Backups & restore** | Point-in-time restore applies to the whole shared database; restoring a single company requires selective extraction. | Schema-level dump/restore is possible, though still shares WAL/PITR with other schemas. | Per-database backup, restore, and retention policies without affecting other customers. |
| **Compliance** | Strong logical isolation, sufficient for most SMBs, but co-mingled in shared tables. | Still co-mingled in one database instance. | Satisfies strict contractual, residency, or regulatory requirements for physical database separation. |

## Decision

We adopt a **hybrid two-tier model** behind a single **tenant router** (`src/tenant-router.ts`):

1. **Shared tier (`tier = "shared"`, default):** All standard distributor companies share one Neon database (via `HYPERDRIVE`) with `org_id` on every business row, `ENABLE` + `FORCE ROW LEVEL SECURITY`, a `NOBYPASSRLS` connector role (`stockroom_connector`), and transaction-local `set_config('app.tenant_id', $1, true)`.
2. **Enterprise tier (`tier = "enterprise"`):** Enterprise retailers get their own dedicated Neon database (via a dedicated Hyperdrive config such as `HYPERDRIVE_ENTERPRISE`), registered in the `tenants` table (`org_id`, `tier`, `database_binding`). Both tiers run the exact same numbered migrations (`db/migrations/*.sql`) and the same RLS policies, so tool code never branches on tier.

## Where Company Data Is Touched and How It Gets Tenant Context

Every `/mcp` request passes through `resolveTenantContext(request, env, claims)` in `src/tenant.ts` once per request:
- `orgId` comes **only** from the verified OAuth access token claim (`claims.org_id`), never from tool arguments.
- `userId` comes from `claims.sub`.
- `role` is re-read from D1's `member` table on every request, so a removed member or demoted admin loses access on their very next call.
- `tier` and `databaseBinding` are resolved from the `tenants` registry (defaulting to `shared` / `HYPERDRIVE`).

| Surface | What it touches | How it gets tenant context |
| --- | --- | --- |
| **Business tools** (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary`, `create_order`) | Neon Postgres (`customers`, `categories`, `products`, `orders`, `order_items`) | `routeTenantDb(env, ctx, fn)` selects the Hyperdrive binding for `ctx.tier` and opens a transaction with `set_config('app.tenant_id', ctx.orgId, true)`. |
| **Company tools** (`list_my_companies`, `list_company_members`, `invite_member`, `remove_member`) | D1 auth database (`organization`, `member`, `invitation`, `user`) | Scoped to `ctx.orgId` and `ctx.userId`; admin tools enforce `ctx.role === "admin" \|\| ctx.role === "owner"`. No tool accepts `org_id` or `user_id` as input (except `remove_member` targeting a member within `ctx.orgId` by email/memberId). |
| **Company settings tools** (`get_company_settings`, `update_company_settings`) | Neon `company_settings` table (with RLS) + Workers KV (`SETTINGS_KV`) | Neon via `routeTenantDb(env, ctx, fn)`; KV cached under `tenantKey(ctx, "settings")` (`org:<orgId>:settings`). Cache is invalidated on update. |
| **Resources** (`stockroom://company/profile`, `stockroom://company/settings`) | Company metadata and settings | Reads `ctx.orgId`, `ctx.tier`, and KV/Neon scoped to `ctx`. |
| **Prompts** (`sales_briefing`) | Guided prompt referencing the caller's company | Uses `ctx.orgId` from the verified context; never accepts `org_id` as an argument. |
| **Logs** | Structured request/tool logs | Tagged with `orgId` and `requestId` (`TenantEnvelope`), never logging secrets or connection strings. |
| **Future background work** (Steps 11–15) | Durable Objects, Queues, Workflows, Tasks, Events | Uses `tenantObjectName(ctx)` (`org:<orgId>:user:<userId>` or `org:<orgId>`) and `TenantEnvelope` (`{ orgId, userId, requestId }`). |

## Invitation Acceptance Limit (No Outbound Email)

This server does not send outbound email. When an admin calls `invite_member`, the invitation record is created in D1 via Better Auth's database adapter (`invitation` table) and an invitation link (`/invitations/accept?id=...`) is returned for the admin to share. The `/invitations/accept` page requires an active signed-in browser session and **accepts the invitation only if the signed-in user's verified email matches the invitation's `email`**. (If `emailVerified` is tracked, we require `user.email.toLowerCase() === invitation.email.toLowerCase()` and `user.emailVerified === true`, or in local/dev email-password sign-up where email verification is not yet wired to an email provider, we document that verified-email matching is enforced when email verification is enabled and exact email match is always enforced.)

## Cross-Tenant Test Results

`npm run typecheck` (`cf workers types && tsc`) and `npm test` (`vitest run`) passed: **6 test files, 32/32 tests passing** (2026-12-12):

- `test/tenancy/tenant-helpers.spec.ts` (5 tests): verifies `tenantKey`, `tenantObjectName`, `createTenantEnvelope`, `isAdminRole`, and `routeTenantDb` missing-binding errors.
- `test/tenancy/isolation-worker.spec.ts` (4 tests): verifies in the Workers runtime (D1 + KV + Better Auth) that no tool schema accepts `org_id`/`orgId`/`user_id`/`userId`, switching to a non-member company returns 403, invitation acceptance enforces matching email, removed members lose access on their very next call (403), demoted admins are refused admin tools (403), and resources/prompts stay scoped to the verified company.
- `test/tenancy/cross-tenant-db.spec.ts` (4 tests): runs two isolated PGlite databases (shared tier with Company A + Company C, and dedicated enterprise tier with Company B) with migrations `001`–`008` applied to both; proves Company A cannot see Company C or B via `listOrders`, `getSalesSummary`, `runBusinessQuestion`, or `createOrder`, proves RLS blocks Company C even when a query omits its `WHERE` clause, and proves KV settings keys (`org:<orgId>:settings`) stay isolated.
- `test/rls.spec.ts` (5 tests), `test/migrations.spec.ts` (11 tests), and `test/server.spec.ts` (3 tests): all pass with migration `008_company_settings.sql` and all 12 registered tools.

