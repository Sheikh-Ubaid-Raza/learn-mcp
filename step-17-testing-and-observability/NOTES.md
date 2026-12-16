Live MCP URL: https://learn-mcp-step-17.ubaid-stockroom.workers.dev/mcp

# Step 17 notes: Testing, evals and observability

Route: On my own
Hours: in class 0 · at home 6 · total 6 (draft estimate from this build session; update with your actual route and hours)

Deployment: completed; live MCP 401, login 200, OAuth resource discovery 200 and issuer metadata 200 verified.

Resource IDs: D1 dcd8126f-652c-4c30-a58b-d43708dbee2f; KV 752f01ad763c4249aabfaf20a96884b7.

Validation: npm run typecheck passed; npm test passed 143/143 tests in 16 files; npm run build passed. These checks ran in this session immediately before `npm run setup:prod -- --skip-checks`, which deployed and verified the live endpoints.

## What I built and how to run it

This step copies the Step 16 hardened Stockroom MCP server into a self-contained
Step 17 folder and adds the checks that keep it working as the server grows:

- Existing unit, integration, isolation, security, queue, workflow, task and
  event tests kept running in the Workers runtime through Cloudflare's Vitest
  plugin, plus new observability tests (`test/observability.spec.ts`) and eval
  prompt/tooling tests (`test/evals.spec.ts`).
- Structured JSON audit log line per authenticated MCP request in
  `src/security.ts` (`event`, `company`, `user`, `requestId`, `tool`, `time`,
  `durationMs`, `result`, `errorType`, optional `traceId`). Fixed labels only;
  no arguments, prompts, tokens, secrets or raw exception messages.
- Tracing adapter in `src/observability.ts` and Workers wiring in
  `src/worker-observability.ts` (`cloudflare:workers` `tracing`). Custom spans
  cover database client/transaction/route, queue publish/consume and Workflow
  execution/task calls; queue messages and Workflow payloads carry a validated
  trace context so background work links back to the originating tool call.
- Workers observability enabled in `cloudflare.config.ts` (logs with invocation
  logs and persistence, persistent traces, head sampling 1, issues enabled,
  query strings redacted).
- `evals/prompts.json` with 30 realistic sales-manager and staff prompts
  covering all 29 model-visible tools with expected tool, arguments and widget.
  `npm run evals` reads the deployed `tools/list`, runs a choice-only Claude API
  eval, then a read-only MCP connector run for prompts marked `connector: true`.
  `npm run evals -- --validate` validates the set without network or API calls.
  `evals/` also holds manual-pass and automated-result tables, an inheritance
  from Step 8 retrieval eval, and a whole-toolset overlap review.
- `ARCHITECTURE.md` records the server's boundaries and `OBSERVABILITY.md` says
  where to look when something breaks.
- `.github/workflows/ci.yml` at the repository root runs install, typecheck,
  all tests (including the cross-tenant suite), the architecture check, eval
  prompt validation and build on every push and pull request.

Routine commands from `step-17-testing-and-observability/`:

```powershell
npm install
npm run typecheck
npm test
npm run build
bash scripts/check-architecture.sh
npm run evals -- --validate
npm run audit:git
npm run verify:live
```

## Implementation and resource decisions

- Account: `b0426decb223714368d1564836ee0c76`, CLI profile `second-account`,
  subdomain `ubaid-stockroom.workers.dev`, Worker `learn-mcp-step-17`.
- Both Hyperdrive bindings (`HYPERDRIVE`, `HYPERDRIVE_ENTERPRISE`) reuse the
  existing shared Hyperdrive `f8249994bfba4d7e846e3937fb5c921e` and shared Neon
  database. No new Neon branch or business-schema migration was needed; Step 17
  is additive on the same database.
- Step 17 gets its own auth D1 (`learn-mcp-step-17-auth`, migrations 0001-0003),
  settings KV (`learn-mcp-step-17-settings`), queues
  (`learn-mcp-step-17-order-imports`, `learn-mcp-step-17-order-imports-dlq`,
  `learn-mcp-step-17-events`), Workflow (`learn-mcp-step-17-sales-report`) and
  Durable Objects (`UserState`, `CompanyEvents`) scoped to the Step 17 Worker.
- Fresh local `.dev.vars` and `.secrets` were generated for this session and are
  git-ignored; no secret values are written here. No temporary credential files
  remain. No commit, tag or push was made by the agent.
- No bootcamp-owned files were edited. No starter/solution code was added to
  another step; learner-owned client evidence is still pending as listed below.

## Actual validation

- `npm run typecheck`: passed (`cf workers types && tsc`, after widget build).
- `npm test`: passed 143 tests in 16 files (98.50 s), including the
  cross-tenant, RLS, observability and eval prompt/tooling suites.
- `npm run build`: passed (869 modules transformed; main bundle 6,359.87 kB,
  1,514.44 kB gzip); inherited `INEFFECTIVE_DYNAMIC_IMPORT` warning for
  `src/events.ts` only, no failure.
- Deployment via `npm run setup:prod -- --skip-checks` after the three clean
  checks above: D1 migrations 0001-0003 applied locally and remotely on the new
  Step 17 D1; Worker version `f7ee8a8f-f3e6-40c7-ac72-abeea00238a4`; upload
  7,034.62 KiB (1,629.50 KiB gzip); startup 159 ms; `UserState` and
  `CompanyEvents` Durable Objects created; three queue consumers and the
  one-minute schedule registered. Initial propagation attempts returned 404;
  attempt 3 of 7 verified all four routes. A repeated `npm run verify:live`
  passed on attempt 1.
- `npm run audit:git` after deployment: audited 1,111 Git-visible files with
  0 credential/private-file violations; `.dev.vars`, `.env.neon`, `.secrets`,
  `node_modules/`, `src/widgets/generated.ts` and `dist/` confirmed ignored.
- `npm run evals -- --validate`: validated 30 eval cases covering 29
  model-visible tools, with 7 read-only connector cases; no network or API
  credits used.
- Architecture check: passed on the clean tree (ARCH-1 to ARCH-5). Deliberate
  violation test: added `import { Client } from "pg";` to `src/sales-queries.ts`
  and ran `bash scripts/check-architecture.sh`; it exited 1 and printed:

  ```text
  FAIL ARCH-1 (database driver boundary): src/sales-queries.ts:2:import { Client } from "pg";
  Architecture check FAILED: 1 violation(s).
  ```

  The edit was undone immediately; the clean check passes again.
- Live verification after deployment (`npm run verify:live`): documented by
  `setup:prod` output and repeated read-only check; expected routes are `/mcp`
  401, `/login` 200, `/.well-known/oauth-protected-resource` 200 with this
  Worker's resource, issuer and all three Stockroom scopes, and
  `/.well-known/oauth-authorization-server/api/auth` 200 with matching issuer.
- Git audit: recorded after deployment in the final audit; no known local
  credentials or secret patterns in Git-visible files, and ignored private
  files/generated outputs are not tracked.

## Untested areas and limits

- Automated eval run against staging is **pending**: it needs a deployed server
  and `EVAL_MCP_TOKEN` (a staging OAuth access token obtained by the learner
  connecting in a client) plus an Anthropic API key. `ANTHROPIC_API_KEY` was
  present in the session environment but no staging token existed before
  deployment; no test sign-in or user was created and no API credits were spent.
  `evals/results-auto.md` and `evals/results-manual.md` are clearly marked
  pending tables until those runs happen.
- Live authenticated tool calls, widget rendering, OAuth sign-up/sign-in,
  cross-client behaviour, the manual 30-prompt pass in claude.ai/Claude Desktop
  and ChatGPT, and screenshots `claude.png` and `chatgpt.png` are learner-owned
  and not claimed here.
- Live Workers Logs, trace inspection and telemetry query results from a real
  authenticated Claude/ChatGPT call are not yet captured; `OBSERVABILITY.md`
  gives the commands and fields to capture them.
- Architecture check limits (what searches cannot catch) are listed in
  `ARCHITECTURE.md`: dynamic/aliased imports, multi-line or computed schema
  fields, missing tenant filters inside the allowed transaction helper,
  hand-built names in files that also mention the helper, missing scopes,
  confirmation flaws and runtime isolation failures. Tests, evals and the manual
  pass remain necessary.
- Inherited limits from earlier steps (webhook egress DNS pinning, CIMD
  restrictions, shared-role grants, confirmation race windows) still apply as
  documented in `SECURITY.md`.
- CI workflow was written but has not run on GitHub until the learner commits
  and pushes the fork.

## Manual commands and client prompts (learner-owned)

1. Connect the live `/mcp` URL in claude.ai or Claude Desktop and in ChatGPT
   Plugins (custom MCP server). Sign up/sign in with a bootcamp-only account and
   approve the requested Stockroom scopes. For a second company use a different
   email and incognito/separate session.
2. Get the Step 17 company ID from the **third account's** D1 dashboard:
   open `learn-mcp-step-17-auth` and run:

   ```sql
   SELECT id AS org_id, name, slug FROM organization ORDER BY name;
   ```

3. Seed and embed the shared Neon database for each new Step 17 company (the
   schema is shared, but new auth company IDs have no rows until seeded):

   ```powershell
   cd C:\mcp-apps\learn-mcp\step-17-testing-and-observability
   $orgId = 'paste-your-step-17-org-id'
   npm run db:seed:prod -- --org $orgId
   npm run embed:prod -- --org $orgId
   ```

4. In Claude, try a read prompt such as: "How did our paid revenue trend across
   2026, month by month? Show me the chart." Then try a write prompt that needs
   confirmation, such as: "Create a pending order for customer cust_01 dated
   2026-12-10 with 2 units of prod_boxes." Confirm only after reading the form.
5. In ChatGPT, ask for a different tool and widget, for example: "Show me every
   pending order from November 2026 so I can chase what's still open." Then ask
   for a policy answer with a citation: "What is our policy on returns for
   opened items?" and check the tool called and widget rendered.
6. Run the automated eval once connected: get a staging OAuth access token from
   your client/Inspector session, put `EVAL_MCP_TOKEN=...` (and
   `ANTHROPIC_API_KEY=...` if not in the environment) in the git-ignored
   `.dev.vars`, then run `npm run evals`. Review `evals/results-auto.md`.
   Record the manual pass for all 30 prompts from `evals/prompts.json` in
   `evals/results-manual.md` and update `evals/tool-overlap-review.md`.
   If you have no Claude API credits, a complete manual pass in both clients
   replaces the automated run; state that here.
7. Save cropped screenshots in this folder as `claude.png` and `chatgpt.png`
   showing passing CI, eval results (manual or automated), and a trace of a
   tool call from Claude or ChatGPT (filter by `mcp.audit` / `traceId` in
   Workers Logs and open the trace). Crop out private data.

Pending learner evidence: client connections/sign-up, D1 company ID lookup,
seeding/embedding, live authenticated tool calls and widget checks, automated
eval results or complete manual replacement, manual pass in both clients,
screenshots `claude.png`/`chatgpt.png`, live logs/trace/metrics capture, and
CI run after the first push. Practice answers below are session draft answers
and should be replaced with the learner's own before Step 22.

## Practice

Practice: 1 B, 2 C, 3 B, 4 D, 5 A, 6 D, 7 C, 8 A, 9 B, 10 D, 11 C, 12 A, 13 D, 14 B, 15 C

## Reflection

- What I learned: Structured logs and linked spans turn a vague "the tool failed" report into a traceable request, and source-search architecture checks can block obvious boundary crossings before they reach a client.
- What was hard, and how I got past it: Keeping tracing usable in both the Workers runtime and plain Node/PGlite tests meant isolating `cloudflare:workers` behind an adapter, and keeping eval runs honest required separating offline validation from calls that need a real staging token.
- What I will learn next on my own: How to record and compare eval results across clients, and how to read Workers traces and metrics for a real production incident.
