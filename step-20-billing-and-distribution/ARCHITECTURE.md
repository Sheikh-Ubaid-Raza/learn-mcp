# Step 20 architecture and boundaries

This file records the shape of the Stockroom MCP server and the few boundaries every change must stay inside. It is a rulebook for people and coding agents, and `scripts/check-architecture.sh` enforces the parts a source search can check in CI.

When a change needs a different boundary, change the rule in its own reviewable change and update the check at the same time. Never change a rule and the code it governs in the same commit, so a new rule cannot be bent to let one change pass.

## The server in one paragraph

`src/index.ts` is the Worker entry point and MCP surface. It resolves the caller's company, user, role and tier once per request through `src/tenant.ts` (using the verified token and the D1 auth database), then runs every business read or write inside one tenant transaction on Neon through `src/db.ts` and `src/tenant-router.ts`. D1 holds auth data only. Workers KV caches per-company settings. Durable Objects hold small per-user state and company-wide live event state. Queues carry background imports and events, Workflows run durable sales reports, and Tasks expose long-running report work. React widgets are bundled into `ui://` resources and talk back to the same MCP tools.

## Decisions and rules

### 1. Database driver imports (ARCH-1)

- **Decision:** Only `src/db.ts` may import a PostgreSQL driver (`pg`, `postgres` or `@neondatabase/serverless`).
- **Why:** Every query has to go through one transaction path so row-level security and tracing apply consistently. A tool that imports a driver can bypass both.
- **What the check looks for:** `from "pg"`, `from "postgres"`, `from "@neondatabase/serverless"` (or `require(...)`) anywhere in `src/`, `scripts/` or `widgets/` except `src/db.ts`.
- **Allowed exception:** `scripts/` may import `src/db.ts` helpers (`withPgClient`, `runInTenantTransaction`) with the owner connection string; they still must not import a driver directly.

### 2. Tenant transaction path (ARCH-2)

- **Decision:** Only `src/db.ts` opens or closes a transaction and calls `set_config('app.tenant_id', ...)`. Only `src/tenant-router.ts` calls `forTenant`, `runInTenantTransaction` or `withPgClient` inside `src/`.
- **Why:** The company must come from the verified token, set transaction-locally on every connection, with no tool or background handler able to skip it or keep a connection across tenants.
- **What the check looks for:** transaction SQL (`BEGIN`, `COMMIT`, `ROLLBACK`) issued through `.query(...)`, `SELECT set_config(...)`, or references to `runInTenantTransaction`, `forTenant` or `withPgClient` anywhere in `src/` except `src/db.ts` and `src/tenant-router.ts`.

### 3. Tenant names and KV keys (ARCH-3)

- **Decision:** `src/tenant.ts` is the only place that defines `tenantKey` and `tenantObjectName`. Every KV read/write/delete in `src/` is in `src/company-settings.ts` and uses `tenantKey(...)` for its key. Every `.idFromName(...)` call in `src/` is in a file that builds the name with `tenantObjectName(...)`.
- **Why:** KV keys, cache entries and Durable Object names start with `org:<orgId>` so one company can never read another company's cached settings or state.
- **What the check looks for:** definitions of `tenantKey`/`tenantObjectName` outside `src/tenant.ts`; `SETTINGS_KV` or `kv` reads/writes/deletes outside `src/company-settings.ts`; `src/company-settings.ts` missing `tenantKey(`; and `.idFromName(` in a file that does not mention `tenantObjectName(`.

### 4. Secrets and environment reads (ARCH-4)

- **Decision:** Only `src/auth.ts` may reference `BETTER_AUTH_SECRET`, only `src/security.ts` may reference `CONFIRMATION_SECRET`, and no Worker source file reads `DATABASE_URL`, `ENTERPRISE_DATABASE_URL` or `TENANT_DATABASE_URLS` from the environment. Secret-like names must never appear in console logging calls.
- **Why:** Worker code reaches Neon only through the Hyperdrive binding, and secrets stay out of logs, tool output and `NOTES.md`.
- **What the check looks for:** secret or database credential names in `src/` outside their allowed module, `env.DATABASE_URL`/`process.env.DATABASE_URL` in `src/`, and `console.log`/`console.error`/`console.warn` lines mentioning a secret environment name anywhere in `src/`, `scripts/` or `widgets/`.

### 5. Tool inputs never choose a tenant (ARCH-5)

- **Decision:** No tool input schema has an `orgId`, `userId`, `org_id`, `user_id`, `organizationId` or `companyId` field. The company and user always come from the verified token.
- **Why:** A tenant identifier in tool input lets the model pick a different company or user, which is the core cross-tenant attack.
- **What the check looks for:** a Zod schema field named `orgId`, `userId`, `org_id`, `user_id`, `organizationId` or `companyId` on one line in `src/`. Internal queue/event envelope schemas in `src/events.ts` and `src/order-imports.ts` are allowed exceptions; they validate messages produced by the server, never tool input.

### Module ownership summary

| Module | Owns |
| --- | --- |
| `src/index.ts` | Worker fetch entry, auth wiring, MCP tool/resource/prompt/event/task registration, queue and Workflow entry points |
| `src/tenant.ts` | Resolving tenant context from verified token + D1; `tenantKey` and `tenantObjectName` |
| `src/db.ts` | The only Postgres driver import, connection helper and transaction + `set_config` path |
| `src/tenant-router.ts` | Choosing shared vs enterprise Hyperdrive binding and starting one tenant transaction |
| `src/security.ts` | OAuth scope checks, request limits, audit log line, sealed confirmation validation |
| `src/auth.ts` | Better Auth on D1, organization/membership schema, OAuth metadata |
| `src/company-settings.ts` | Per-company settings and the only direct KV cache reads/writes (keys from `tenantKey`) |
| `src/observability.ts` / `src/worker-observability.ts` | Trace adapter, safe span helpers, Workers tracing wiring |
| `src/order-imports.ts`, `src/event-delivery.ts`, `src/report-workflow.ts` | Background queue/workflow handlers that re-check authority and carry the tenant envelope |
| `widgets/` | Browser widget bundles; no database, secret or Node/server imports |
| `scripts/` | Migrations, seed, embeddings, evals, provisioning and verification helpers; owner credentials only |

## Deployment and environment names

`cloudflare.config.ts` owns the resource names for each mode (`development`, `staging`, `production`). Staging and production each have their own Worker, auth D1, settings KV, queues, dead-letter queue, Workflow and Durable Object namespace; both currently reuse the shared Hyperdrive and Neon business database, so keep staging writes small and additive. Every business row still carries `org_id` and stays under row-level security.

Queue and Workflow names are injected as plain-text env bindings (`EVENTS_QUEUE_NAME`, `ORDER_IMPORT_QUEUE_NAME`, `ORDER_IMPORT_DLQ_NAME`, `WORKFLOW_NAME`) so routing and trace attributes match the deployed environment. The source constants remain the production names used by unit tests and as fallbacks when a binding is absent (for example an old queued message). This does not change any boundary above.

## Running the check

From `step-20-billing-and-distribution/`:

```bash
bash scripts/check-architecture.sh
```

It prints one line per rule that failed, naming the rule, file and line, and exits non-zero. A missing source folder or a failed search is also a failure, not a pass. CI runs it on every push.

## What the check cannot catch

The check is a set of fast source searches, not a proof of security. It cannot catch:

- a driver imported through a wrapper or a dynamic `import()`/alias not matching the searched patterns;
- a tenant identifier added through a computed schema, spread object or multi-line field layout that the line-based search does not match;
- direct SQL that forgets a tenant filter while still running inside the allowed transaction helper (the row-level security policies and cross-tenant tests cover that);
- a KV key or Durable Object name built correctly-looking by hand instead of with the tenant helper if the file also mentions the helper somewhere;
- missing OAuth scopes, unsafe confirmation handling, injection or secret leaks not mentioned in the rules above;
- runtime behavior, tenant isolation in a real deployment, queue redelivery or workflow failures.

Use the tests, evals and the manual pass alongside this check; passing the check is evidence that the written boundaries were not crossed in an obvious way, not a guarantee.
