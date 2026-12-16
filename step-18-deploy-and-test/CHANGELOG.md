# Changelog

All notable changes to the Stockroom MCP server are recorded here. The format follows Keep a Changelog and versions follow semantic versioning for the MCP surface.

## [Unreleased]

## [0.1.0] - 2026-12-16

### Added
- Step 18 deployment configuration in `cloudflare.config.ts` with separate `development`, `staging` and `production` modes from one typed config.
- Stage and production resources per environment: separate Worker names (`learn-mcp-step-18-staging`, `learn-mcp-step-18`), auth D1 databases, settings KV namespaces, queues and dead-letter queues, Workflow names and Durable Objects.
- Environment bindings for queue and Workflow names (`EVENTS_QUEUE_NAME`, `ORDER_IMPORT_QUEUE_NAME`, `ORDER_IMPORT_DLQ_NAME`, `WORKFLOW_NAME`) so runtime tracing and routing follow each deployed environment.
- CI/CD pipeline in `.github/workflows/ci.yml`: tests, architecture check, eval validation and build on every push; staging deploy on `main`; automated evals against staging as a release gate; manual-approval production deploy using prebuilt artifacts.
- `CROSS_CLIENT_TEST_PLAN.md` covering all 29 tools and 4 widgets in claude.ai, Claude Desktop and ChatGPT.
- `RELEASE_CHECKLIST.md` covering versioning, changelog, gradual rollout, rollback and post-release logs/traces to watch.
- `scripts/verify-production.mjs` (`--mode staging|production`), `scripts/setup-production.mjs` (`--env staging|production|all`), `scripts/ci-migrate.mjs` and `scripts/prepare-local.mjs` for environment setup and verification without printing secrets.
- `evals/results-auto.md` pass-rate gate (`EVAL_MIN_PASS_RATE`, default 1.0).

### Changed
- Worker and resource names, queue/workflow tracing names, server metadata and auth URLs moved from Step 17 to Step 18 (`learn-mcp-step-18`).
- `scripts/evals.ts` defaults to the Step 18 staging URL and blocks a release when the pass rate falls below `EVAL_MIN_PASS_RATE`.

### Security
- Staging and production each use fresh `BETTER_AUTH_SECRET` and `CONFIRMATION_SECRET` values supplied at deploy time; no secret values are stored in Git-visible files.
- `.gitignore` / audit checks cover `.secrets.staging` and `.secrets.production` in addition to the earlier private files.

### Known limits
- Staging and production currently share the Step 17 Hyperdrive and Neon business database (explicit reuse decision for this build). Staging tests must not write production data until a separate Neon branch is provisioned.
- Automated evals against staging and the cross-client manual pass are pending until the learner supplies the GitHub/Anthropic secrets and completes the manual checklist.
