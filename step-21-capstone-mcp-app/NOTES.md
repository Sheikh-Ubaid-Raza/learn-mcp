https://learn-mcp-step-21.ubaid-stockroom.workers.dev/mcp

> **Status:** Deployed and verified on **2026-12-17** (staging and production `/mcp` endpoints, OAuth discovery, D1 auth migrations, and Neon 3NF + pgvector RLS migrations). Hosted GitHub Actions CI run remains pending until pushed. Client testing, seeding/embedding, screenshots, demo/defence videos, and required reading remain learner-owned.

## 1. Product & Architecture Overview

**Stockroom Inventory** is a multi-tenant remote MCP server on Cloudflare Workers for small distributors and retailers (5–30 staff). Staff and managers run inventory checks, supplier term lookups, multi-turn PO drafts, approvals, stock receipts, and bounded CSV imports directly from **claude.ai**, **Claude Desktop**, and **ChatGPT**.

```mermaid
flowchart LR
  Clients["Claude / ChatGPT (OAuth 2.1 + PKCE)"] -->|/mcp| Worker["Cloudflare Worker (learn-mcp-step-21)"]
  Worker -->|Auth & Orgs| D1["Cloudflare D1 (Auth DB)"]
  Worker -->|PO Drafts & Rate Limits| DO["UserState Durable Object (SQLite)"]
  Worker -->|Bounded CSV Jobs| Q["Queues (INVENTORY_IMPORTS + DLQ)"]
  Worker -->|@cf/baai/bge-m3| AI["Workers AI"]
  Worker -->|Hyperdrive + RLS| Neon["Neon Postgres (3NF + pgvector)"]
  Q -->|Re-checks D1 Membership| Neon
```

### Core Requirements Implemented
- **Remote server & good tools**: 27 Zod-validated tools across products, stock movements, suppliers, purchase orders, semantic search, playbooks, PO drafts, and CSV imports, with `readOnlyHint`/`destructiveHint` annotations and recoverable `isError` responses.
- **Sign-in, many companies**: Better Auth + D1 (`organization` plugin) with `member` (staff) and `admin`/`owner` (manager) roles.
- **Tenant isolation everywhere**: `FORCE ROW LEVEL SECURITY` on all 10 Neon tables, `stockroom_connector` least-privilege role, `tenantObjectName` for DOs, `TenantEnvelope` on Queues, and `ARCH-5` (no `orgId`/`userId` in tool schemas).
- **3NF Business Data**: `suppliers`, `products`, `stock_movements`, `purchase_orders`, and `purchase_order_items` in Neon Postgres.
- **4 Intent-Selected Screens**: Stock Table (`list_stock`), Reorder Form (`open_reorder_form`), Purchase-Order Card (`list_purchase_orders`, `get_purchase_order`, `create_purchase_order`, `approve_purchase_order`, `receive_purchase_order`, `cancel_purchase_order`, `submit_po_draft`), and KPI Dashboard (`get_inventory_kpis`).
- **Security Hardening**: See [SECURITY.md](SECURITY.md) — token `iss`/`aud`/`exp` checks, scope & role checks, HMAC-sealed confirmations with single-use D1 nonces, untrusted-data framing on tool outputs, and per-user rate limits.
- **Tests & Evals**: Vitest suite in Workers runtime + PGlite RLS tests, 25 evaluation prompts in `evals/prompts.json`, and structured logs/traces.
- **Environments & CI/CD**: Separate `staging` (`learn-mcp-step-21-staging`) and `production` (`learn-mcp-step-21`) environments with `.github/workflows/step-21-ci.yml` (hosted CI run pending push).
- **Pricing**: **\$49/month per company** (or \$1,500 setup + \$49/month), backed by Cloudflare/Neon costs in [CLIENT.md](CLIENT.md).

## 2. Extra Requirements: Selected vs. Omitted

### Selected Extras (4)
| Extra | Client Need | Why Simpler Isn't Enough | Running Cost (Free / Paid) | Fallback |
| --- | --- | --- | --- | --- |
| **Search by meaning (`pgvector`)** | Staff need exact freight/return rules from supplier docs and natural-language SKU lookup. | SQL `ILIKE` misses synonyms ("waterproof labels", "restocking fee") and cannot cite exact passage lines or abstain by cosine similarity. | \$0 on Neon Free + Workers AI Free (10k neurons/day; SHA-256 `content_hash` reuses unchanged embeddings). | Plain `list_stock` / `list_suppliers` if embeddings are not yet populated. |
| **Know-how (`Skills over MCP`)** | Standardize `weekly-reorder-review` and per-company approval/buffer rules. | Hardcoding instructions in tool descriptions bloats every tool call and cannot vary per company. | \$0 (bundled markdown + 1 small RLS-protected `company_playbooks` row per org). | Plain tools `get_reorder_review_guide` and `get_company_playbook` for clients without Skills support. |
| **Consistent per-user state (`Durable Objects`)** | Staff build multi-turn PO drafts ("add 20 boxes... add 10 labels") and need strict per-user rate limits. | Stateless Workers lose in-memory drafts across isolates; KV is eventually consistent. | \$0 on Workers Free (SQLite-backed DO with 24h alarm cleanup). | Direct single-call `create_purchase_order` or `open_reorder_form`. |
| **Background work (`Queues`)** | Bulk CSV stock-count and supplier-price updates with per-row error reporting. | Synchronous tool calls risk timeouts and partial failure ambiguity on multi-row CSVs. | \$0 on Queues Free (bounded to 50 rows / 64 KB per import, `maxRetries: 2`, DLQ). | Single-item `record_stock_movement` tool. |

### Omitted Extras (1-Line Reasons)
- **Reference data & starter prompts (Resources & Prompts)**: Omitted because interactive widgets, `search_supplier_terms`, and `weekly-reorder-review` already cover data lookup and guided workflows.
- **Company sign-in (SSO)**: Omitted because small distributors (5–30 staff) use email/password OAuth and do not operate corporate OIDC/SAML IdPs.
- **Enterprise tier (Dedicated Neon DB)**: Omitted because target small-business clients are served cleanly and affordably by shared tables with forced RLS.
- **Fast, slightly stale data (Workers KV)**: Omitted to avoid cache-invalidation complexity when supplier/stock counts are fast enough in Hyperdrive + Neon.
- **Multi-step job with waiting (Workflows)**: Omitted because PO approvals are synchronous manager tool calls (`approve_purchase_order`) rather than multi-day automated reminder chains.
- **Long-running work, standard face (Tasks)**: Omitted because `get_inventory_kpis` runs synchronously in milliseconds without needing async Task polling.
- **Telling the client when something happens (Events)**: Omitted because target clients check stock interactively in chat rather than subscribing to push event streams.
- **Self-serve plans and billing (Stripe)**: Omitted because B2B small-distributor pilots are invoiced directly per [CLIENT.md](CLIENT.md) rather than self-serve Checkout.
- **Directory listing (`DISTRIBUTION.md`)**: Omitted because this is a private/client-deployed B2B tool rather than a public marketplace app.

## 3. Resource Decisions, D1 Capacity Plan & Rollback

Account: `b0426decb223714368d1564836ee0c76` | Profile: `second-account`.

- **D1 Capacity Plan**: Free-plan account is at **10/10 D1 databases**. Two older staging-only D1 databases were verified empty of user/org data (`0` users, `0` orgs, `0` members, `0` clients, `3` migrations) and backed up privately to `.cloudflare/d1-backups/`:
  - `learn-mcp-step-18-staging-auth` (`6ffeff58-2c4b-47bd-85fb-804c8b4b6e17`) -> `.cloudflare/d1-backups/step-18-staging-auth-6ffeff58.sql`
  - `learn-mcp-step-19-staging-auth` (`28ab7b5b-1f5a-47c6-9725-bdccb7f79838`) -> `.cloudflare/d1-backups/step-19-staging-auth-28ab7b5b.sql`
- **Rollback**: Redeploy previous Worker version via Cloudflare dashboard or `cf deploy --prebuilt`, and restore D1/Neon from backups/snapshots if needed.
- **Provisioned Step 21 Resources (Deployed 2026-12-17)**:
  - **Neon Branch**: `ep-dawn-paper-bijtad2t.c-5.ap-southeast-1.aws.neon.tech` / `neondb` (least-privilege `stockroom_connector` role with `LOGIN NOBYPASSRLS`; migrations `001`–`005` applied).
  - **Staging (`learn-mcp-step-21-staging`)**:
    - URL: `https://learn-mcp-step-21-staging.ubaid-stockroom.workers.dev/mcp`
    - Auth D1 (`learn-mcp-step-21-staging-auth`): `27383056-471f-4aad-afc9-5baf08a70b0b`
    - Hyperdrive (`learn-mcp-step-21-staging-inventory`): `dd06a948bb934e72a1010ca17a96852b`
    - Queues: `learn-mcp-step-21-staging-inventory-imports`, `learn-mcp-step-21-staging-inventory-imports-dlq`
    - Durable Object: `UserState`
    - Worker Version ID: `bf02c719-3bac-48d1-94be-0f652e36ce0c` (108 ms startup)
  - **Production (`learn-mcp-step-21`)**:
    - URL: `https://learn-mcp-step-21.ubaid-stockroom.workers.dev/mcp`
    - Auth D1 (`learn-mcp-step-21-auth`): `9181ec54-f454-49fe-91b0-89fd639f510a`
    - Hyperdrive (`learn-mcp-step-21-inventory`): `96e18a11a5ba4e419a20ca1adefe8c0f`
    - Queues: `learn-mcp-step-21-inventory-imports`, `learn-mcp-step-21-inventory-imports-dlq`
    - Durable Object: `UserState`
    - Worker Version ID: `0d677065-0df6-4857-84ff-d38e1e3e1156` (110 ms startup)
- **Verification Results (2026-12-17)**:
  - `npm run verify:staging` and `npm run verify:live`: both passed (`/health` 200, `/mcp` 401, `/login` 200, `/.well-known/oauth-protected-resource` 200, `/.well-known/oauth-authorization-server/api/auth` 200).
  - Local checks: `npm run typecheck`, `npm test` (12 files, 33/33 tests), `npm run build` (860 modules, 4 widgets), `bash scripts/check-architecture.sh` (ARCH-1–ARCH-5), `npm run evals -- --validate` (25 prompts, 27 tools, 15 read-only cases, 0 API calls), `npm run eval:retrieval` (3 cases, 0 API calls), and `npm run audit:git` (0 violations).

## 4. Setup, Demo Script, Defence Outline & Evidence Status

- **3-Minute Demo Script**:
  1. Show `list_stock` (`lowStockOnly: true`) -> Stock Table widget highlights low/out-of-stock SKUs.
  2. Ask `search_supplier_terms` for Apex Packaging freight minimum -> cites exact document + line numbers; ask an out-of-scope HR question -> server abstains.
  3. Open `open_reorder_form` / `add_to_po_draft` -> stage PO in `UserState` DO -> `submit_po_draft` (confirm) -> `approve_purchase_order` (manager) -> `receive_purchase_order` -> KPI Dashboard (`get_inventory_kpis`) updates.
  4. Queue a small CSV via `import_inventory_csv` with one bad SKU -> `get_import_status` reports succeeded vs. failed row.
- **10-Minute Defence Outline**: (1) Live `/mcp` demo across Claude & ChatGPT, (2) trace `create_purchase_order` / `receive_purchase_order` end-to-end through `secureMcp` -> `routeTenantDb` -> RLS, (3) explain tenant-isolation decisions (`FORCE ROW LEVEL SECURITY`, `ARCH-5`, `tenantObjectName`), (4) explain why these 4 extras were chosen and 9 omitted.
- **Required Reading (`Sell the work, not the software`)**: *Pending learner reading & own-words summary.*
- **Demo Video Link**: *Pending*
- **Defence Video Link**: *Pending*
- **Client Evaluation (`evals/results-manual.md`)**: *Pending claude.ai, Claude Desktop, and ChatGPT testing.*

## 5. Reflection (Draft — Replace/Confirm in Your Own Words)

- **Learned (Draft):** Designing Stockroom Inventory from a brief showed how Core multi-tenancy, 3NF data, and intent-driven widgets stay simple when only justified Extras are added.
- **Hard (Draft):** Aligning all 27 tools, 4 widgets, and 4 Extras with strict tenant isolation, bounded free-tier quotas, and clean TypeScript/Vitest checks required careful boundary separation.
- **Next on my own (Draft):** Complete live client testing, record the demo and defence, and move on to Step 22 exam preparation.
