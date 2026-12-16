# Step 17 TODO

- [x] Read repository guidance, Step 17 README and Step 16 handoff.
- [x] Copy Step 16 source/config/tests/migrations/widgets selectively; rename Worker, resources, URLs and package metadata.
- [x] Prepare fresh local secrets without printing values; reuse shared Hyperdrive/Neon credentials only.
- [x] Implement structured tool-call logging, custom spans around database/queue/workflow calls and observability configuration.
- [x] Add/extend tests for logging, tracing, integration and isolation; validate typecheck, tests and build.
- [x] Build 30-case eval set, `npm run evals` choice-only + read-only MCP script and results tables.
- [x] Write `ARCHITECTURE.md`, `scripts/check-architecture.sh`; run check and record deliberate violation then undo.
- [x] Write `OBSERVABILITY.md`, CI workflow, and Step 17 `NOTES.md` using real validation results.
- [x] Provision only Step 17 D1/KV/queues, deploy `learn-mcp-step-17`, verify live MCP and OAuth endpoints.
- [x] Audit Git-visible files and ignored private/generated paths; leave learner evidence and commit instructions.

Pending learner-owned evidence (not agent-completable without credentials/user action): client connections/sign-up, D1 company ID lookup, seeding/embedding, live authenticated tool calls and widget checks, automated eval run with `EVAL_MCP_TOKEN` or complete manual replacement, manual pass in both clients, screenshots `claude.png`/`chatgpt.png`, live logs/trace/metrics capture, CI run after first push, learner's own reflection and practice answers, and commit/tag/push.
