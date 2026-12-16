# Release checklist

Use this checklist for every staging and production release of Stockroom's MCP server. Change it through review like code. Record the release version, commit and Worker version IDs in `NOTES.md` (never secrets).

## 1. Version and changelog

- [ ] Update `package.json` version following semantic versioning for the MCP surface: major for breaking tool/resource removal or renamed inputs, minor for new tools/resources/widgets, patch for fixes and internal changes. Keep `package.json` and the MCP server `version` in `src/index.ts` in step.
- [ ] Add the release to `CHANGELOG.md` under today's UTC date, with **Added**, **Changed**, **Fixed** and **Security** entries. Call out tool schema changes, new scopes, and any client-visible widget change.
- [ ] Check deprecations have an overlap period: keep old fields/tools working through at least one release, mark them deprecated in the description, and remove them only in a major version. Remember old tokens carry the resource URL in their audience, so a new server URL needs fresh tokens.
- [ ] Write a forward-only, backward-compatible migration if a table changes (expand, deploy, contract later). Never run destructive SQL against a shared or production database. Auth D1 migrations are additive files in `migrations/` and are applied with `--local` first.

## 2. Pre-release gates (CI on every push)

- [ ] `npm run typecheck` passes.
- [ ] `npm test` passes, including the cross-tenant, RLS, security, observability and eval prompt/tooling suites.
- [ ] `bash scripts/check-architecture.sh` passes (ARCH-1 to ARCH-5).
- [ ] `npm run evals -- --validate` passes.
- [ ] `npm run build` passes.
- [ ] `npm run audit:git` reports zero credential/private-file violations; `.dev.vars`, `.env.neon`, `.secrets*`, `node_modules/`, `src/widgets/generated.ts` and `dist/` stay git-ignored.
- [ ] On a push to `main`, the **Deploy staging** job runs, applies additive staging D1 migrations, builds once with `npm run build:staging`, deploys with `cf deploy --prebuilt --mode staging`, and verifies all four live routes.
- [ ] The **Automated evals against staging** job runs `npm run evals` with `ANTHROPIC_API_KEY` and a staging `EVAL_MCP_TOKEN`. It must pass its minimum pass rate (`EVAL_MIN_PASS_RATE`, default 1.0); any drop blocks the production approval.
- [ ] Run the cross-tenant test suite against staging before each production release (CI runs the suite before staging; re-run it for any staging-only change).
- [ ] Complete `CROSS_CLIENT_TEST_PLAN.md` against staging (at minimum the changed tools/widgets) in claude.ai, Claude Desktop and ChatGPT.

## 3. Production deployment (manual approval)

- [ ] The GitHub `production` environment has required reviewers; the **Deploy production** job waits for their approval after the staging deploy, route verification and automated evals pass.
- [ ] Approve the workflow only after reviewing the staging eval artifact (`evals/results-auto.md`), the CI logs, and the cross-client checklist.
- [ ] The production job applies additive production D1 migrations with `--dir migrations`, builds once with `npm run build:production`, deploys with `cf deploy --prebuilt --mode production`, and verifies `/mcp` (401), `/login` (200), `/.well-known/oauth-protected-resource` (200) and `/.well-known/oauth-authorization-server/api/auth` (200).
- [ ] Confirm staging and production use separate D1, KV, queues, Workflow and Durable Objects; the shared Hyperdrive/Neon business database is an explicit Step 18 choice, so do not run staging writes against it that you would not want in production (or provision a separate Neon branch first).
- [ ] Record the production Worker version ID, deployment ID, date and approver in `NOTES.md`. Do not deploy from a laptop or commit secrets for a release.

## 4. Gradual rollout

- [ ] For a risky change, deploy the new version at 100% only briefly, or start with a percentage split: list versions (`cf workers versions list --worker learn-mcp-step-18 --profile <profile>`), then create a deployment with `--strategy percentage` and the old/new `--versions` JSON (for example 10/90, then 25/75, then 50/50, then 100% new). Keep the old version available until the release is confirmed.
- [ ] Verify the four routes and a read-only smoke call at each step; for staged increases watch the metrics in section 6 for 15-30 minutes before raising the percentage.
- [ ] If the old and new versions change Durable Object code, choose `immediate` or `deferred` deliberately (`--durable-objects-code-update-mode`); a schema change that is not backward compatible must not be rolled out gradually.

## 5. Rollback

- [ ] **Quick rollback:** create a new deployment that sends 100% of traffic to the last known-good version:
  `cf workers deployments create --worker <worker> --strategy percentage --versions '[{"version_id":"<good-version-id>","percentage":100}]' --profile <profile>`.
  This restores the old code in seconds without reverting the database.
- [ ] **Roll forward:** once fixed, redeploy with `--prebuilt` or create a deployment with the fixed version at 100%, verify the four routes plus a read-only smoke call, then delete nothing until the 24-hour watch is clean.
- [ ] **Database:** code rollback does not undo migrations. Keep migrations additive and backward compatible so the old version still runs. If an auth migration truly must be reversed, take a D1 backup/export first (`cf d1 export`) and restore it as a reviewed incident step; never run destructive SQL on a shared Neon database as a "rollback" - revert code first and roll forward a corrective migration.
- [ ] **Secrets:** rotating a Worker secret creates a new version; update the secret in both staging and production through the approved secret path (never in Git), then verify clients can still sign in and call tools.
- [ ] **Practice:** record the practice rollback result in `NOTES.md`. (This build practiced on staging: gradual 10/90 split, rollback to the previous version at 100%, verification, then restored the latest version at 100%. See `NOTES.md` for version and deployment IDs.)

## 6. What to watch after each release

| Signal | Where | Look for | Action |
| --- | --- | --- | --- |
| Structured audit log | Workers Logs for the Worker, `event = "mcp.audit"` | `result` not `completed`; `errorType` in `insufficient_scope`, `confirmation_invalid`, `rate_limited`, `rpc_error`; sudden `durationMs` increase; `tool = unknown_method` spikes | Roll back if errors affect most calls; investigate a single company via `company`/`requestId`/`traceId` first |
| Traces | Workers Observability / Traces, filter by `traceId` or `ENVIRONMENT` | Slow `db.tenant_transaction`, `db.client` waits (pool or sleeping Neon), `queue.consume` failures, `workflow.execute` failures or pending links | Roll back on a broad regression; for a single slow company check Hyperdrive/Neon status |
| Errors and invocations | Workers Logs invocation logs, Workers metrics | 5xx rate, exceptions, CPU time spikes, request volume changes | Roll back if 5xx or invocation errors rise after the release |
| OAuth and scopes | `/api/auth` logs, login 5xx rate, audit `insufficient_scope` count | Sign-in failures, redirect or cookie errors, clients stuck at 401 after deploy | Check `BETTER_AUTH_URL` matches the environment's URL/domain; roll back code if sign-in broke |
| Queues | Queue metrics and audit logs for `queue.publish` / `queue.consume` | Growing backlog, retries, dead-letter queue messages, consumer errors | Check the worker deployment and DLQ; roll back if the consumer is failing |
| Workflows and Tasks | Workflow metrics/traces, `get_report_status`, tasks list | Failed/stuck report runs, awaiting approval without progress, `workflow.execute` errors | Roll back if new failures start at release time; otherwise inspect the trace |
| Database | Neon dashboard (connections, CPU, storage), D1 metrics | Connection exhaustion, slow queries, D1 migration/row errors | Roll back code first; keep shared Neon queries tenant-scoped and read-only checks small |
| Client symptoms | Learner reports, `CROSS_CLIENT_TEST_PLAN.md` | Tool not chosen, widget blank, confirmation not shown in one host | Reproduce in that client, capture request/trace ID, roll back if widespread, add an eval/manual case after the fix |

Watch windows: every 5-10 minutes for 30 minutes after rollout, then hourly to 4 hours, then 24 hours. Log the on-call observation and any rollback decision in `NOTES.md`.
