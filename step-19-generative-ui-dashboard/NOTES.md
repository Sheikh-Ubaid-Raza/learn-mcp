Live MCP URL: https://learn-mcp-step-19.ubaid-stockroom.workers.dev/mcp (verified HTTP 401 on 2026-12-16). Staging: https://learn-mcp-step-19-staging.ubaid-stockroom.workers.dev/mcp (also verified).

# Step 19 notes: Generative UI: An intent-driven sales dashboard

Route: On my own (update with your class/route and actual hours)
Hours: (fill in your actual hours in class and at home)

Status: implementation, local validation, Windows provisioning, both deployments and HTTP/OAuth discovery verification are complete. The Free-plan cron limit was resolved with the learner's explicit authorization by removing only the Step 15 and Step 16 cron schedules; all databases and earlier Workers remain intact. Both Step 19 environments retain their one-minute cron. Client connections, seeding/embedding, manual evaluation, screenshots and reflection remain learner-owned and pending.

## What I built

- Refactored the four Step 18 widgets into a shared library and added the new composed dashboard widget (`widgets/shared/library.tsx`, `widgets/dashboard.tsx`). The library contains KPI cards, bar chart, table, report/status and order-form blocks with shared theming and typed props; all text from company data is rendered as React text, never raw HTML.
- Added server-validated dashboard composition in `src/dashboard.ts`:
  - `compose_dashboard` accepts a title and one to five approved blocks (`kpi`, `chart`, `table`, `report`, `form`) validated by strict Zod schemas. It accepts no rows, HTML, widget names, company IDs or user IDs.
  - `get_dashboard_kpis` returns one to five headline KPI cards, including `threshold_gap`.
  - The server loads every value inside the caller's tenant transaction (or from the caller's own Durable Object for drafts), so every intent is company-scoped. `top_customer_contact` is omitted unless the caller is an owner or admin. Invalid layouts return a text fallback instead of a widget.
- Mapped ten example intents to tools, skills and widgets in `DASHBOARD_INTENTS` and updated `src/skills/monthly-sales-review/SKILL.md` and its `references/review-template.md`.
- Added/reworked the 20-case evaluation set in `evals/prompts.json` (5 dashboard-widget cases, 15 read-only connector cases), updated `scripts/evals.ts`, `evals/README.md`, `evals/results-auto.md`, `evals/results-manual.md` and `evals/tool-overlap-review.md`.
- Added/updated tests (`test/dashboard.spec.ts`, `test/server.spec.ts`, `test/tenancy/isolation-worker.spec.ts`, `test/evals.spec.ts`, skills and widget checks).
- Fixed the Miniflare worker-exit crash in tests: each self-contained widget HTML was about 885-900 KB uncompressed and five copies made the Worker module 4.77 MB, causing worker isolates to exit during concurrent tests. `scripts/build-widgets.ts` now stores each widget gzip-compressed as base64 in `src/widgets/generated.ts` (about 1.48 MB total), and `src/widgets.ts` decompresses each widget lazily the first time its `ui://` resource is read.

## Tool and widget inventory

- 32 tools total; 31 model-visible (`get_order_form_options` is app-only).
- 5 `ui://` resources: `ui://stockroom/dashboard.html`, `ui://stockroom/orders-table.html`, `ui://stockroom/sales-chart.html`, `ui://stockroom/order-form.html`, `ui://stockroom/task-status.html`.

## Resources and deployment design

- `cloudflare.config.ts` has `development`, `staging` and `production` resource sets with separate Worker, auth D1, settings KV, queues, Workflow and Durable Objects per environment. Shared Hyperdrive `f8249994bfba4d7e846e3937fb5c921e` and the shared Step 17 Neon business database are reused on purpose; migrations stay additive and backward compatible.
- Staging Worker: `learn-mcp-step-19-staging`; live URL `https://learn-mcp-step-19-staging.ubaid-stockroom.workers.dev`.
- Production Worker: `learn-mcp-step-19`; live URL `https://learn-mcp-step-19.ubaid-stockroom.workers.dev`.
- `cloudflare.config.ts` now contains the real Step 19 resource IDs; no copied Step 18 D1/KV IDs remain in these environment blocks.

| Resource | Staging | Production |
| --- | --- | --- |
| D1 auth database | `28ab7b5b-1f5a-47c6-9725-bdccb7f79838` | `7d2a9854-fc83-4b1d-9a74-71b15db98b29` |
| Settings KV | `8f64daba116448f5979534df60bf51ca` | `4588f68218b84466bf57b32541e41623` |
| Order imports queue | `learn-mcp-step-19-staging-order-imports` | `learn-mcp-step-19-order-imports` |
| Dead-letter queue | `learn-mcp-step-19-staging-order-imports-dlq` | `learn-mcp-step-19-order-imports-dlq` |
| Events queue | `learn-mcp-step-19-staging-events` | `learn-mcp-step-19-events` |
| Workflow | `learn-mcp-step-19-staging-sales-report` (deployed) | `learn-mcp-step-19-sales-report` (deployed) |
| Deployed Worker version | `73b590b2-2c27-453f-8a64-51867a3b890c` | `81b73362-7735-4d55-9951-c82524ca2aae` |
| Upload timestamp (UTC) | `2026-12-16T16:59:34.229768Z` | `2026-12-16T17:00:11.484698Z` |
| Worker startup time | 110 ms | 187 ms |

- Earlier staging uploads stopped at cron configuration (Cloudflare error 10072); the versions above supersede those partial deployments. Both final deployments completed successfully, including triggers.
- Staging Workflow ID: `9c8e5885-fdc1-4f24-a86e-62cbd9e3185e`. Durable Object namespace IDs: UserState `9f10b3bc563248eb91d58686a90e96e5`, CompanyEvents `564eac065ebc4e77af1813084f2583bf`.
- All three D1 migrations (`0001_better_auth.sql`, `0002_tenants.sql`, `0003_security.sql`) applied in the learner's manual setup; the assistant's rerun and subsequent remote migration-list checks showed no unapplied migrations for either database. No Neon seed/embed commands were run.
- Both environments' queue producers/consumers, Workflows, Durable Objects and `* * * * *` cron schedules deployed successfully. The scheduled expired-confirmation cleanup and event-outbox sweep are enabled in both Step 19 environments; authenticated event delivery still requires the learner's manual testing.
- The dashboard shows 8/10 D1 databases used. Separate auth databases preserve earlier steps and isolate staging/production. See `../docs/costs-and-cleanup.md`: export and retire only graded resources by hand, use another account, or choose a paid plan. No resources were deleted and no plan was changed.

Known limitation (inherited and documented): staging and production share the same Neon business database; only auth D1, KV, queues, Workflow and Durable Objects are separate per environment. Until a separate Neon branch/database is provisioned for staging, the "no tenant data shared between environments" item is only partly met. Do not run risky writes against staging while it points at the shared business database.

## Actual validation (WSL, this session)

- `npm run typecheck`: passed (`cf workers types && tsc`, after widget build).
- `npm test`: passed **150/150 tests in 17 files**, with no unhandled worker errors, after the gzip/lazy-decompress widget fix.
- `bash scripts/check-architecture.sh`: passed (ARCH-1 to ARCH-5).
- `npm run evals -- --validate`: passed — 20 eval cases, 31 model-visible tools, 15 read-only connector cases; no network or API calls.
- `npm run build`: passed (870 modules; main bundle 4,077.23 kB / 1,738.78 kB gzip; inherited `INEFFECTIVE_DYNAMIC_IMPORT` warning for `src/events.ts` only). The uncompressed widget bundle grew by adding the fifth widget, but the Worker module now stores compressed HTML.
- `npm run audit:git`: 0 credential/private-file violations across 1,334 Git-visible files; `.dev.vars`, `.env.neon`, `.secrets`, `.secrets.staging`, `.secrets.production`, `node_modules/`, `src/widgets/generated.ts` and `dist/` are ignored.
- No commit, tag or push was made by the assistant.

## Windows deployment results (2026-12-16)

- `npm install`: passed; `core-js-pure@3.51.0` optional postinstall remained blocked by npm's install-script policy.
- `npm run setup:prod -- --env all --skip-checks`: **passed on the final run**, reporting `Provisioned and deployed: staging, production.` The initial error 10072 was resolved by pausing Step 15/16 schedules as authorized below. No D1 capacity failure occurred.
- `npm run verify:staging`: passed on attempt 1. `/mcp` HTTP 401; `/login` HTTP 200; OAuth protected-resource metadata HTTP 200 with matching resource/issuer and all three Stockroom scopes; authorization-server metadata HTTP 200 with matching issuer.
- `npm run verify:live`: **passed on attempt 1 after deployment**, with `/mcp` HTTP 401 and login/both OAuth metadata endpoints HTTP 200; matching resource, issuer and all three Stockroom scopes. The initial pre-deployment HTTP 404 results are superseded.
- Both `npm run verify:staging` and `npm run verify:live` were rerun separately after setup and passed on attempt 1.
- `npm run audit:git`: passed, **1,335 Git-visible files; 0 credential/private-file violations**. All listed private files and build outputs are ignored.
- Credential-presence check (values withheld): `ANTHROPIC_API_KEY` exists; `EVAL_MCP_TOKEN` is absent. Credits were not checked and automated evals were not run. `evals/results-auto.md` remains pending.
- No implementation code changed in this takeover; prior local validation above remains the recorded test evidence. Setup updated only Step 19 environment resource IDs. Notes/TODO record the partial deployment honestly.

## Free-plan cron allocation and restoration

The learner explicitly requested staying on the Free plan and removing older cron triggers without deleting databases. The assistant inventoried the five existing schedules, backed up the two oldest, and removed only `* * * * *` from `learn-mcp-step-15` and `learn-mcp-step-16`. A read-only API check confirmed both now have no schedules. Their grading status was not established; do not treat their scheduled behavior as verified while paused.

- Step 15: scheduled event-outbox recovery is paused.
- Step 16: scheduled event-outbox recovery and expired-confirmation row cleanup are paused. Expiry checks remain in the existing request/security code; this change did not change authorization logic.
- Their Workers, D1 databases, KV, queues, Workflows, secrets and source/config files were not changed. Earlier `/mcp` endpoints remain deployed. Immediate queue sends and queue consumers were not disabled.
- The five active schedules are now Step 17, Step 18 production, Step 18 staging, Step 19 production and Step 19 staging, each `* * * * *`. Account remains Free, with **8 D1 databases**. No database was deleted or new one added by this retry.
- Non-secret schedule backup: `.cloudflare/paused-step-15-16-cron.json` (ignored). Local restoration helper: `node .cloudflare/pause-old-cron.mjs --restore`, run from this step folder only after two slots are available. Alternatively restore `* * * * *` on each old Worker in the dashboard. Restoration cannot exceed the account's five-trigger limit.
- Redeploying an older step from its unchanged config can attempt to reinstall its cron. Before a later step needs cron capacity, deliberately choose which older schedules to pause; setup does not remove them automatically.

## Learner-owned manual work

Windows installation, resource provisioning, auth migrations, deployments and HTTP/OAuth discovery verification are already complete. The remaining work is client sign-in/connections, obtaining the new organization ID, seeding/embedding, manual evaluation/screenshots, reflection and GitHub Desktop submission. The setup commands below are retained only for a future retry; there is no deployment blocker remaining.

1. Open PowerShell, go to the step folder, install Windows dependencies (the existing `node_modules` was installed under WSL), and check the Cloudflare CLI profile:

   ```powershell
   cd C:\mcp-apps\learn-mcp\step-19-generative-ui-dashboard
   npm install
   npx cf auth list
   npx cf whoami --profile second-account
   ```

   If `second-account` is not shown or not logged in, run `npx cf auth create second-account` and finish browser authorization for the bootcamp-only Cloudflare account used by `cloudflare.config.ts`.

2. Provision the separate Step 19 D1/KV/queues, apply migrations, deploy staging and production, and run the read-only live checks:

   ```powershell
   npm run setup:prod -- --env all --skip-checks
   ```

   (Drop `--skip-checks` if you also want it to rerun typecheck/tests/build on Windows.) If the D1 free-plan limit of 10 databases is reached, the script stops without deleting anything; follow `docs/costs-and-cleanup.md` to remove only old/unused resources, never earlier graded steps.

3. Verify both environments again read-only if needed:

   ```powershell
   npm run verify:staging
   npm run verify:live
   ```

   Expected: `/mcp` HTTP 401, `/login` HTTP 200, OAuth protected-resource metadata HTTP 200 with the matching resource/issuer and all three scopes, and authorization-server metadata HTTP 200 with matching issuer.

4. Connect and test in clients:
   - Production URL: `https://learn-mcp-step-19.ubaid-stockroom.workers.dev/mcp`; staging URL: `https://learn-mcp-step-19-staging.ubaid-stockroom.workers.dev/mcp`.
   - Add the production server as a custom MCP connector in claude.ai / Claude Desktop and in ChatGPT (ChatGPT Plugins / custom MCP server).
   - Sign up/sign in with a bootcamp-only account, approve the Stockroom scopes, and select the test company.
   - Get the new Production or Staging company `org_id` from the Step 19 auth D1 database (use the D1 UUID printed by `setup:prod`):

     ```powershell
     npx cf d1 query <step-19-auth-database-id> --sql "SELECT id, name, slug FROM organization;" --profile second-account
     ```

5. Seed and embed that new company in the shared Neon business database (only after you have its `org_id` from step 4):

   ```powershell
   npm run db:migrate:all:prod
   npm run db:seed:prod -- --org <your_org_id>
   npm run embed:prod -- --org <your_org_id>
   ```

   If `embed:prod` reports a missing Workers AI token, either ensure the `second-account` profile login file is readable on Windows or add `WORKERS_AI_API_TOKEN=...` to the git-ignored `.env.neon` (never share or commit it).

6. Run the 20-prompt manual evaluation in both Claude and ChatGPT, recording first-pass and final results in `evals/results-manual.md` (do not paste expected tool/widget names into the chats). Suggested prompts for two different dashboard widgets/screenshots:
   - Claude: `How did we do last quarter? Show me the quarter at a glance with headline figures, revenue by month and the paid orders behind it.` → composed dashboard (`compose_dashboard`).
   - ChatGPT: `Which products made the most paid revenue? Show me the chart.` → sales chart (`get_sales_summary`).
   - Save screenshots in this folder as `claude.png` and `chatgpt.png` (crop out private data).
   - If you have an Anthropic API key and a staging OAuth token, add `ANTHROPIC_API_KEY` and `EVAL_MCP_TOKEN` to the git-ignored `.dev.vars` and run `npm run evals`; otherwise state in this file that the manual pass replaces the automated run for lack of credits and leave `evals/results-auto.md` pending.

7. Before committing in GitHub Desktop:
   - Confirm `cloudflare.config.ts` now has the real Step 19 D1/KV IDs from `setup:prod`.
   - Commit only `step-19-generative-ui-dashboard/` changes (leave pre-existing root edits and ignored files alone; never commit `.dev.vars`, `.env.neon`, `.secrets.*`, `node_modules/`, `.cloudflare/` or `src/widgets/generated.ts`).
   - Suggested commit message: `step-19: add intent-driven generative UI sales dashboard`.
   - Create tag `step-19-done` in GitHub Desktop (**History** → right-click commit → **Create Tag…**), push to your fork, and update the submission form with your fork URL, last step completed and live `/mcp` URL.
   - Replace the reflection placeholders below with your own three lines and update the live URL/Resource IDs above after deployment.

## Untested areas and limitations

- Staging and production deployment/HTTP/OAuth discovery passed and both cron schedules are installed. OAuth sign-in, scheduled handler execution with real company data, and actual client rendering remain untested.
- Seeding/embedding a new Step 19 company and the manual 20-prompt pass in Claude and ChatGPT are pending.
- Automated `npm run evals` was not run: `EVAL_MCP_TOKEN` is absent. An Anthropic API key exists, but available credits were not checked; `evals/results-auto.md` remains pending.
- Staging and production share the Neon business database (documented limitation above).
- Widget gzip decompression is covered by the widget resource tests (`test/server.spec.ts` reads all five resources) and is used in the built bundle; it should still be confirmed in a real client render after deployment.

## Reflection (learner-owned: replace these three lines in your own words)

- What I learned: (write your own summary of how intent-driven composition and approved widgets work together).
- What was hard and how I got past it: (write your own, for example the widget module size/Miniflare crash or client differences).
- What I will learn next on my own: (write your own next learning goal).
