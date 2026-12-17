# Step 21 TODO — Stockroom Inventory (Capstone MCP App)

## Phase 1: Skeleton, D1 Capacity Plan & Discovery
- [x] Read `AGENTS.md`, `step-21-capstone-mcp-app/README.md`, and Step 20 `NOTES.md` / config
- [x] Copy Step 20 skeleton (source/config only, excluding private/generated/Step 20 docs & screenshots)
- [x] Rename Worker to `learn-mcp-step-21` / `learn-mcp-step-21-staging` and verify `npm install`, `typecheck`, `build`
- [x] Verify Step 18 staging (`6ffeff58-2c4b-47bd-85fb-804c8b4b6e17`) and Step 19 staging (`28ab7b5b-1f5a-47c6-9725-bdccb7f79838`) D1 live names, bindings, and row counts
- [x] Export and verify private SQL backups for both staging D1 databases
- [x] Complete short discovery interview (4 extras selected: pgvector Search by Meaning, Skills over MCP, Durable Objects PO Drafts/Rate Limits, Queues Bulk CSV Imports)
- [x] User deleted Step 18/19 staging D1s and created isolated Neon branch in `.env.neon`

## Phase 2: Clean Base & Core Architecture
- [x] Remove sales-specific tools, queries, widgets, migrations, and tests while keeping auth, Workers, widget build, and test harness
- [x] Design Stockroom Inventory 3NF Neon schema (products, stock_movements, suppliers, purchase_orders, purchase_order_items) + RLS + connector role
- [x] Implement Core tools with annotations, Zod 4 schemas, and recoverable errors
- [x] Implement 4 intent-selected React MCP Apps widgets (Stock Table, Reorder Form, Purchase-Order Card, KPI Dashboard)
- [x] Implement Core security hardening (threat model, token audience, least privilege, elicitation confirmations, injection tests)
- [x] Implement Core unit, integration, and cross-tenant isolation tests

## Phase 3: Selected Extras & Fallbacks
- [x] Record selected Extra rows (need, why simpler isn't enough, running cost, fallback) and 1-line omission reasons for all unselected Extra rows in `NOTES.md`
- [x] Implement selected Extra rows scoped to caller's company with tests and fallbacks

## Phase 4: Provisioning, Migration, Deploy & CI/CD
- [x] Create separate Step 21 production/staging D1 auth databases (`27383056-471f-4aad-afc9-5baf08a70b0b`, `9181ec54-f454-49fe-91b0-89fd639f510a`)
- [x] Set up fresh, isolated Neon business branch + Step 21 Hyperdrive configurations (`dd06a948bb934e72a1010ca17a96852b`, `96e18a11a5ba4e419a20ca1adefe8c0f`)
- [x] Provision only needed Cloudflare resources with separate environment names and fresh secrets
- [x] Add narrowly scoped Step 21 GitHub Actions CI/CD workflow (`.github/workflows/step-21-ci.yml`) — hosted CI run pending push
- [x] Run `npm run typecheck`, `npm test`, `npm run build`, `check-architecture.sh`, `audit:git`
- [x] Deploy staging, verify staging, deploy production, verify production

## Phase 5: Handover, Evals & Audit
- [x] Write `SECURITY.md`, `CLIENT.md` (with discovery/acceptance templates), `NOTES.md` (starting with live `/mcp` URL, architecture diagram, resources, checks, limitations, setup, rollback, pricing, demo/defence outlines, reflection draft)
- [x] Prepare 25 evaluation prompts with expected tools/screens and pending client columns (`evals/`)
- [x] Audit `git status`, diffs, tracked/untracked files for secrets or accidental generated/private content
- [x] Provide final manual checklist and GitHub Desktop instructions
