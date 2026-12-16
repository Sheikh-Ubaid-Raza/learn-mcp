# Step 18 TODO

## Completed in this build session

- [x] Read repository guidance, Step 18 README, Step 17 NOTES/code and existing work.
- [x] Copy Step 17 source/config/tests/migrations/widgets/evals selectively; rename Worker, resources, URLs and package metadata.
- [x] Prepare ignored local credential files for staging and production without printing secret values.
- [x] Implement `cloudflare.config.ts` modes (development, staging, production) with separate D1, KV, queues, Workflow and Durable Objects; reuse the shared Hyperdrive and Neon database with additive migrations only.
- [x] Add per-environment npm scripts for build/deploy and a configurable custom-domain placeholder with an honest `workers.dev` fallback.
- [x] Extend CI workflow: tests on every push, staging deploy on main, automated evals against staging gating manual-approval production deploy, prebuilt deploy artifacts.
- [x] Write `CROSS_CLIENT_TEST_PLAN.md` covering every tool and widget in claude.ai, Claude Desktop and ChatGPT.
- [x] Write `RELEASE_CHECKLIST.md` (versioning, changelog, gradual rollout, rollback, logs/traces to watch) and `CHANGELOG.md`, and practice a staging rollback (record in `NOTES.md`).
- [x] Provision Step 18 staging and production D1/KV/queues/DOs/Workflows, apply migrations, deploy prebuilt `learn-mcp-step-18-staging` and `learn-mcp-step-18`, verify live `/mcp` and OAuth discovery, and confirm migration records.
- [x] Run `npm run typecheck`, `npm test`, `npm run build`, architecture check, eval validation and Git/secrets audit.
- [x] Write `NOTES.md` with live URL, resources, real results, limitations, practice rollback record and pending learner checklist; add pending eval templates without fabricating results.

## Learner-owned follow-ups (not done by the agent)

- [ ] Commit and push `step-18-deploy-and-test` plus `.github/workflows/ci.yml`, tag `step-18-done`, and update the submission form.
- [ ] Add GitHub `staging` and `production` environment secrets and required production reviewers; run CI and approve production deployment.
- [ ] Connect production in claude.ai / Claude Desktop and ChatGPT with a bootcamp-only account.
- [ ] Look up company ID in D1, seed and embed the shared database for that org.
- [ ] Complete `CROSS_CLIENT_TEST_PLAN.md` (29 tools + 4 widgets) and `evals/results-manual.md` in both clients, or provide `EVAL_MCP_TOKEN` + Anthropic credits and run `npm run evals`.
- [ ] Add screenshots `claude.png` and `chatgpt.png`.
- [ ] Add project defence link and replace the three reflection lines with your own words.
- [ ] Optional: provision a separate Neon branch for staging if strict environment data separation is required.
