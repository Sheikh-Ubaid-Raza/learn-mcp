# Security Hardening & Threat Model — Stockroom Inventory

## 1. Architecture & Trust Boundaries

- **Identity & Auth**: Better Auth with OAuth 2.1 + PKCE on Cloudflare D1 (`DB`). Every `/mcp` request requires a valid Bearer JWT whose `iss` (`<BETTER_AUTH_URL>/api/auth`), `aud` (`<BETTER_AUTH_URL>/mcp`), and `exp` are verified before any tenant lookup.
- **Tenant Resolution**: `resolveTenantContext` reads `org_id` exclusively from verified token claims (`claims.org_id`), never from tool arguments or client metadata, and re-checks `member` in D1 on every request.
- **Business Data Isolation**: Neon Postgres via Hyperdrive (`HYPERDRIVE`), using a least-privilege role (`stockroom_connector`) and `FORCE ROW LEVEL SECURITY` on all 10 business/extra tables (`org_id = NULLIF(current_setting('app.tenant_id', true), '')`) inside transaction-local `set_config('app.tenant_id', ..., true)`.
- **Per-User State**: `UserState` SQLite Durable Object instances are named `org:<orgId>:user:<userId>` via `tenantObjectName` in `src/tenant.ts`.
- **Background Queues**: Queue messages carry a `TenantEnvelope` (`orgId`, `userId`, `requestId`); the consumer re-verifies D1 membership before opening a tenant transaction.

## 2. Threat Model & Mitigations

| Risk | Attack Vector | Mitigation | Test Coverage |
| --- | --- | --- | --- |
| Cross-tenant data leak | Attacker passes foreign `supplierId`, `productId`, `poId`, or `importId` | RLS (`FORCE ROW LEVEL SECURITY`) + explicit `NOT FOUND` errors + no `orgId`/`userId` in Zod schemas (`ARCH-5`) | `test/tenancy/cross-tenant-db.spec.ts`, `test/tenancy/isolation-worker.spec.ts` |
| Token audience confusion | Token minted for another MCP server replayed at `/mcp` | `validTokenClaims` enforces exact `iss`, `aud === <base>/mcp`, and unexpired `exp` | `test/security.spec.ts` |
| Privilege escalation / revoked member | Staff calls manager tool (`approve_purchase_order`, `update_company_playbook`) or removed user replays token | `ADMIN_TOOLS` role check (`owner`/`admin`) + per-request D1 membership re-check + post-confirmation re-check | `test/tenancy/isolation-worker.spec.ts`, `test/security.spec.ts` |
| Unconfirmed destructive/write actions | Model calls `create_purchase_order`, `receive_purchase_order`, `cancel_purchase_order`, or `import_inventory_csv` without user approval | `confirmationCodec` binds `{ orgId, userId, tool, args }` with HMAC + SHA-256 fingerprint + D1 `security_confirmations` single-use nonce | `test/security.spec.ts` |
| Prompt injection via supplier/PO notes | Malicious text in `supplier_documents`, `suppliers.notes`, or `purchase_orders.notes` attempts to override instructions | `markToolOutput` prepends untrusted-data framing on all tool responses; `company-playbook` renders fields inside JSON data blocks | `test/security.spec.ts`, `test/skills.spec.ts` |
| Resource exhaustion / runaway cost | Oversized CSVs, huge documents, or rapid write loops | `UserState` rate limits (`120` req/min, `20` writes/min); CSV capped at `50` rows / `64 KB`; docs capped at `16 KB` / `40` passages; `maxRetries: 2` on queues | `test/user-state.spec.ts`, `test/inventory-imports.spec.ts`, `test/policy-search.spec.ts` |
| Secret leakage | Secrets committed to Git or logged in traces/errors | `.gitignore` + `npm run audit:git`; `ARCH-4` forbids `DATABASE_URL` in `src/`; `audit()` logs fixed labels only | `scripts/audit-git.mjs`, `scripts/check-architecture.sh` |
