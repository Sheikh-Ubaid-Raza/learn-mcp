Live MCP URL: https://learn-mcp-step-18.ubaid-stockroom.workers.dev/mcp

# Step 18 notes: Deploy and test

Route: On my own (update with your class/route and actual hours)
Hours: (fill in your actual hours in class and at home)

Deployment: completed for both staging and production from one typed `cloudflare.config.ts` (modes `development`, `staging`, `production`). Both live Workers answered the read-only route checks: `/mcp` HTTP 401 with OAuth metadata, `/login` HTTP 200, `/.well-known/oauth-protected-resource` HTTP 200 with the environment's resource URL and all three Stockroom scopes, and `/.well-known/oauth-authorization-server/api/auth` HTTP 200 with the matching issuer.

## Environments and resources

| | Staging | Production |
| --- | --- | --- |
| Worker | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Live `/mcp` URL | `https://learn-mcp-step-18-staging.ubaid-stockroom.workers.dev/mcp` | `https://learn-mcp-step-18.ubaid-stockroom.workers.dev/mcp` |
| Auth D1 | `learn-mcp-step-18-staging-auth` — `6ffeff58-2c4b-47bd-85fb-804c8b4b6e17` | `learn-mcp-step-18-auth` — `e9ecc0bb-2f74-4dbb-8d3d-a3ec46e53735` |
| Settings KV | `learn-mcp-step-18-staging-settings` — `3854e61aca514a4d8ff2983710290a99` | `learn-mcp-step-18-settings` — `53c7532d56814a5c9ee98373cc12d0a4` |
| Queues | `learn-mcp-step-18-staging-events`, `learn-mcp-step-18-staging-order-imports`, `learn-mcp-step-18-staging-order-imports-dlq` | `learn-mcp-step-18-events`, `learn-mcp-step-18-order-imports`, `learn-mcp-step-18-order-imports-dlq` |
| Workflow | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Durable Objects | `UserState`, `CompanyEvents` scoped to the staging Worker | `UserState`, `CompanyEvents` scoped to the production Worker |
| Secrets | git-ignored `.secrets.staging` (fresh values generated locally) | git-ignored `.secrets.production` (fresh values generated locally) |
| Final deployed version | `3630bc80-e630-441c-be17-1fdef261567b` | `94cd1dc0-77bb-4a32-8b20-04c1f60b1e77` |

Shared on purpose for this build: Hyperdrive `f8249994bfba4d7e846e3937fb5c921e` (both `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE`) and the Step 17 Neon business database. No new Neon branch or project was created, so migrations stayed additive and backward compatible. **Limitation:** staging and production do not share auth D1, settings KV, queues, Workflow or Durable Objects, but they do physically share business rows in the Neon database; the "no tenant data or settings are shared between environments" checklist item is therefore only partly met until a separate Neon branch/database is provisioned for staging. Do not run risky writes against staging while it points at the shared business database.

D1 migrations `0001_better_auth.sql`, `0002_tenants.sql` and `0003_security.sql` were applied to both auth databases (verified with `cf d1 query <database-id> --sql "SELECT name FROM d1_migrations ORDER BY name;" --profile second-account`).

Custom domain: no custom domain/zone is owned for this build, so both environments keep their `workers.dev` URLs and `BETTER_AUTH_URL` uses those URLs. `cloudflare.config.ts` supports optional `STOCKROOM_STAGING_DOMAIN` / `STOCKROOM_PRODUCTION_DOMAIN` environment variables that attach `worker.domains` and update `BETTER_AUTH_URL` when a domain is available.

## What I built and how to run it

- `cloudflare.config.ts` uses `defineConfig(({ mode }) => ...)` with separate staging and production resource sets (Worker, D1, KV, queues, Workflow, Durable Objects, auth URL) and shared Hyperdrive bindings, plus Workers observability settings.
- Queue and Workflow names are passed to the Worker as bindings (`EVENTS_QUEUE_NAME`, `ORDER_IMPORT_QUEUE_NAME`, `ORDER_IMPORT_DLQ_NAME`, `WORKFLOW_NAME`, plus `ENVIRONMENT`) so routing and trace attributes follow the environment; source constants remain production-name defaults for tests and old messages.
- `package.json` scripts: `build:staging`, `build:production`, `deploy:staging`, `deploy:production`, `deploy:staging:prebuilt`, `deploy:production:prebuilt`, `verify:staging`, `verify:live`, `setup:prod` (accepts `--env staging|production|all`), `prepare:local`, `audit:git`, `evals`.
- `.github/workflows/ci.yml`: `verify` runs typecheck, tests (including cross-tenant), architecture check, eval validation and build on every push/PR; on pushes to `main`/`master`, `deploy-staging` applies staging D1 migrations, builds once with `npm run build:staging`, deploys prebuilt with `cf deploy --prebuilt --mode staging`, and verifies the four routes; `eval-staging` runs `npm run evals` against staging with `ANTHROPIC_API_KEY` and `EVAL_MCP_TOKEN` and blocks if the pass rate drops; `deploy-production` waits for manual approval on the `production` GitHub environment, then applies production D1 migrations, builds once with `npm run build:production`, deploys prebuilt and verifies routes.
- `.github/workflows/ci.yml` is configured but **has not run on GitHub yet**: the learner must commit/push, create the GitHub `staging` and `production` environments, add secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ANTHROPIC_API_KEY`, `EVAL_MCP_TOKEN`, `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`) and add required reviewers to `production`. No secret values are in the repo.
- `CROSS_CLIENT_TEST_PLAN.md`: markdown checklist for all 29 tools and 4 widgets in claude.ai, Claude Desktop and ChatGPT, plus tenant-isolation spot-checks.
- `RELEASE_CHECKLIST.md` and `CHANGELOG.md`: versioning, changelog, gradual rollout, rollback, and logs/traces/metrics to watch after each release.
- `evals/results-auto.md` and `evals/results-manual.md` remain marked **pending**; `evals/tool-overlap-review.md` is the static review inherited from Step 17.

Routine commands from `step-18-deploy-and-test/`:

```powershell
npm install
npm run typecheck
npm test
bash scripts/check-architecture.sh
npm run evals -- --validate
npm run build
npm run audit:git
npm run verify:staging
npm run verify:live
```

Deploy flow (same shape as CI):

```powershell
npm run build:staging
npx cf deploy --prebuilt --mode staging --secrets-file .secrets.staging
npm run build:production
npx cf deploy --prebuilt --mode production --secrets-file .secrets.production
```

`npm run prepare:local` created fresh git-ignored `.dev.vars`, `.secrets.staging`, `.secrets.production` and `.env.neon` using the reusable owner database credential from Step 17; no secret values were printed or committed. No temporary credential files remain.

## Actual validation (this build session)

- `npm run typecheck`: passed (`cf workers types && tsc`, after widget build).
- `npm test`: passed **143/143 tests in 16 files** (123.57 s in the final run), including cross-tenant, RLS, security, observability and eval tooling suites.
- `bash scripts/check-architecture.sh`: passed (ARCH-1 to ARCH-5). (First run exposed a UTF-8 BOM on the shebang; BOMs were stripped from all text files.)
- `npm run evals -- --validate`: passed — 30 eval cases, 29 model-visible tools, 7 read-only connector cases; no network or API calls.
- `npm run build`: passed (869 modules; main bundle 6,360.95 kB, 1,514.84 kB gzip; inherited `INEFFECTIVE_DYNAMIC_IMPORT` warning for `src/events.ts` only). The `package.json` BOM issue that produced JSON parse warnings in an earlier build was fixed and the final production build completed cleanly.
- Staging and production were provisioned via `npm run setup:prod -- --skip-checks`, applying migrations locally and remotely, creating queues, KV and D1 resources, uploading secrets from ignored files, and verifying live routes. Final production prebuilt deploy uploaded in 16.98 s / deployed triggers in 8.79 s; final staging prebuilt deploy uploaded in 16.76 s / deployed triggers in 7.41 s.
- Live route checks passed for both environments (`npm run verify:staging`, `npm run verify:live`): `/mcp` 401, `/login` 200, OAuth protected-resource metadata 200 with matching resource/issuer/scopes, OAuth authorization-server metadata 200 with matching issuer.
- `npm run audit:git`: 0 credential/private-file violations across 1,223 Git-visible files; `.dev.vars`, `.env.neon`, `.secrets`, `.secrets.staging`, `.secrets.production`, `node_modules/`, `src/widgets/generated.ts` and `dist/` confirmed ignored. No commit, tag or push was made by the agent.

## Practice rollback record (staging)

Practiced safely on staging after the initial deploy, then restored the latest code:

1. Initial staging version `8be5fa22-2eff-4ec2-b1fc-f92bb4598e5f` (deployment `02c14726-5b1c-42ce-85f7-c0743ec5b74f`).
2. Prebuilt baseline v2 `9da3abbc-02d9-4f6b-be3a-2beb7bdb3493` (deployment `56e5cd92-d2e1-4644-81e3-db584d67c2b4`), verified.
3. Gradual rollout: deployment `c4bde4e5-ddb6-445b-94ec-d036a41a03f7` with v2 at 10% and v1 at 90% (`cf workers deployments create --worker learn-mcp-step-18-staging --strategy percentage --versions ...`), verified routes.
4. Rollback: deployment `a0fe1725-1f3a-428b-a9a6-3d3b335a528a` with v1 at 100%, verified routes.
5. Forward restore: deployment `e883571f-10c3-4dac-8859-479bde460334` with v2 at 100%, verified routes.
6. After final source fixes (encoding cleanup), built and deployed staging version `3630bc80-e630-441c-be17-1fdef261567b` and production version `94cd1dc0-77bb-4a32-8b20-04c1f60b1e77`; both verified.

No database rollback was needed because no destructive migration was applied. The full procedure and signals to watch are in `RELEASE_CHECKLIST.md`.

## Untested areas and learner-owned steps

Pending learner actions (not claimed here):

- Client connections, OAuth sign-up/sign-in, selecting a company, and getting the company ID from the D1 dashboard.
- Seeding/embedding a Step 18 company (the shared database may already have older seeded orgs; a new org ID from Step 18 D1 needs rows).
- Running the automated evals: no `EVAL_MCP_TOKEN` from a staging client connection and no Anthropic API credits were available, so `evals/results-auto.md` stays pending. **No-API-credits route:** complete the manual 30-prompt pass in claude.ai/Claude Desktop and ChatGPT (`evals/results-manual.md` + `CROSS_CLIENT_TEST_PLAN.md`), state that manual pass replaces automated evals for that reason in this file, and leave CI's eval job configured for when credits/secrets exist. Do not fabricate an automated result.
- Completing `CROSS_CLIENT_TEST_PLAN.md` for all 29 tools and 4 widgets in claude.ai, Claude Desktop and ChatGPT, including widget interactions, confirmation declines, and the second-company isolation check.
- Capturing screenshots `claude.png` and `chatgpt.png` (not copied from Step 17; they must show this production server passing the test plan in Claude and ChatGPT, with private data cropped out).
- Recording the project defence video (up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change made) and adding its link to this file; replacing the reflection placeholders below with your own three lines.
- Running the GitHub Actions workflow after the first push and approving the production deploy; capturing real Workers Logs/traces/metrics from a signed-in tool call (see `OBSERVABILITY.md`).
- Provisioning a separate Neon branch if you want strict data separation between staging and production; the shared business database is the known Step 18 limitation above.

## Manual commands and client prompts (learner-owned)

1. Connect the production URL `https://learn-mcp-step-18.ubaid-stockroom.workers.dev/mcp` in claude.ai or Claude Desktop and in ChatGPT (custom MCP / Plugins connector). Sign up/sign in with a bootcamp-only account, approve the Stockroom scopes, and select your test company. Connect the staging URL too when you want to test before a production release.
2. Get the Step 18 company ID from the D1 dashboard (or CLI) for the environment you are testing:
   - Production D1: `learn-mcp-step-18-auth` (`e9ecc0bb-2f74-4dbb-8d3d-a3ec46e53735`); staging D1: `learn-mcp-step-18-staging-auth` (`6ffeff58-2c4b-47bd-85fb-804c8b4b6e17`).
   - SQL:

     ```sql
     SELECT id AS org_id, name, slug FROM organization ORDER BY name;
     ```

   - CLI form (replace the ID accordingly):

     ```powershell
     node node_modules\cf\bin\cf d1 query e9ecc0bb-2f74-4dbb-8d3d-a3ec46e53735 --sql "SELECT id AS org_id, name, slug FROM organization ORDER BY name;" --profile second-account
     ```

3. Seed and embed the shared Neon business database for each new Step 18 company ID (from `step-18-deploy-and-test/`; `.env.neon` was prepared with the reusable owner credentials and stays git-ignored):

   ```powershell
   $orgId = 'paste-your-step-18-org-id'
   npm run db:migrate:all:prod
   npm run db:seed:prod -- --org $orgId
   npm run embed:prod -- --org $orgId
   ```

   For a second company use a different sign-in/company ID and (if you want the contrasting policy set) `npm run embed:prod -- --org $secondOrgId --policy beta`.
4. In Claude, try short prompts that show the production server working (the full list is in `CROSS_CLIENT_TEST_PLAN.md`):
   - "How did our paid revenue trend across 2026, month by month? Show me the chart." (expects `get_sales_summary` + `sales-chart` widget)
   - "Start a year-end sales report for 2026." (expects `start_sales_report` + `task-status` widget)
   - "Create a pending order for customer cust_01 dated 2026-12-10 with 2 units of prod_boxes." (expects confirmation before writing)
5. In ChatGPT, ask different prompts so both clients are exercised:
   - "Show me every pending order from November 2026 so I can chase what's still open." (expects `list_orders` + `orders-table` widget)
   - "Open the order form so I can enter a new order myself." (expects `open_order_form` + `order-form` widget; complete or cancel without leaving junk data)
   - "What is our policy on returns for opened items?" (expects `search_sales_policy` with a citation, or an abstention)
6. Run the automated eval once connected (optional if no credits): get a staging OAuth access token from your client/Inspector session, add `EVAL_MCP_TOKEN=...` and `ANTHROPIC_API_KEY=...` to the git-ignored `.dev.vars` (or environment), then run `npm run evals` and review `evals/results-auto.md`. Record the manual first-pass and final results for all 30 prompts in `evals/results-manual.md` and update `evals/tool-overlap-review.md`. If you have no Claude API credits, complete the manual pass in both clients instead, state that reason here, and leave the automated file pending.
7. Save cropped screenshots as `claude.png` and `chatgpt.png` in this folder showing the production server passing the cross-client test plan in Claude and ChatGPT. Add the project defence link and any failure notes here. In GitHub Desktop, review the diff, commit, tag `step-18-done` (History → right-click the commit → Create Tag…), push origin, and update the submission form.

Pending learner evidence: client connections/sign-up, D1 company ID lookup, seeding/embedding, live authenticated tool calls and widget checks, automated eval results or the complete manual replacement, manual pass in both clients, screenshots `claude.png`/`chatgpt.png`, project defence link, live logs/trace/metrics capture, reflection in your own words, and the CI run/approval after the first push.

## Reflection

- What I learned: (replace with your own words)
- What was hard, and how I got past it: (replace with your own words)
- What I will learn next on my own: (replace with your own words)
