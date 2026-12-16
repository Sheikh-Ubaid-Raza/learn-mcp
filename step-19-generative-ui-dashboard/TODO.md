# Step 19 TODO

- [x] Read repository guidance, Step 19 README, and Step 18 notes/code to understand the baseline and constraints.
- [x] Copy Step 18 source/config/scripts/tests/evals/widgets into `step-19-generative-ui-dashboard/` selectively (skip bootcamp README, NOTES, screenshots, private env files, generated output, build artifacts, and `node_modules/`).
- [x] Rename Step 19 identifiers and configure environment resources. Windows setup provisioned both environments' D1/KV/queues and replaced the copied Step 18 D1/KV IDs. Both environments' Workflows, Durable Objects and cron schedules deployed. Shared Hyperdrive/Neon unchanged.
- [x] Design and implement the composable widget library (KPI card, table, chart, form, report) with consistent typed props, theming, and model-facing descriptions.
- [x] Design intent-to-UI mapping for ten example intents; add or update tools, MCP Apps widget bindings, and the `monthly-sales-review` skill, including safe structured composition with schema validation and tenant/role checks.
- [x] Add the 20-prompt evaluation set and script/run guidance with expected tool and widget per realistic prompt; validate the evaluation data and tests.
- [x] Add/update tests for the widget library, intents, schemas, tenant isolation, skills, evals, and architecture checks.
- [x] Fix the Miniflare worker-exit test crash by storing each widget's self-contained HTML as lazy-loaded gzip+base64 in `src/widgets/generated.ts` (module shrank from 4.77 MB to 1.48 MB); full suite now passes 150/150.
- [x] Install dependencies, prepare ignored local secret files, run the production build, and run the Git secret audit.
- [x] Run `npm install` on Windows and `npm run setup:prod -- --env all --skip-checks`; provision both environments' D1/KV/queues and apply auth migrations. No unapplied remote D1 migrations remain.
- [x] Verify staging HTTP/OAuth discovery: `/mcp` 401; login and both metadata endpoints 200, matching resource/issuer/scopes.
- [x] Resolve Cloudflare error 10072 while staying Free: with explicit learner authorization, back up and remove only Step 15/16 cron schedules. Keep all databases/Workers intact, preserve Step 17/18 schedules and deploy both Step 19 environments with cron. Final read-only inventory: five active triggers, eight D1 databases. Restoration/paused-maintenance impact documented in NOTES.md.
- [x] Pass `npm run verify:live` after production deployment. Final result: passed attempt 1, `/mcp` 401 and login/both metadata routes 200 with matching issuer/resource/scopes. Separate final staging verification also passed.
- [x] Run typecheck, tests, build, architecture check, and eval validation locally.
- [x] Audit Git status, ignored files, and Git-visible secrets; remove temporary test logs.
- [x] Update `NOTES.md` with real D1/KV IDs, queue/Workflow details, both deployed versions/timestamps, passing staging/production verification and the resolved cron-limit issue. Windows Git audit: 1,335 Git-visible files, zero credential/private-file violations.
- [ ] Add learner-owned client results/screenshots and reflection. Automated evals remain pending: Anthropic key present (credits unverified), staging `EVAL_MCP_TOKEN` absent.
- [ ] Leave learner-owned client connections, seeding/embedding, dashboard screenshots/evidence, commit/tag/push, and form submission in GitHub Desktop.
