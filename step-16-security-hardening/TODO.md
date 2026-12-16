# Step 16 TODO

- [x] Read repository guidance, Step 16 requirements and Step 15 handoff.
- [x] Inspect inherited code and write ranked threat model before hardening.
- [x] Copy source/config/tests only; rename resources; reuse approved Hyperdrive/Neon.
- [x] Implement and validate tokens, scopes, confirmations, validation, output, background authority, limits and audit.
- [x] Add attack tests and map them to SECURITY.md: all 123 tests passed in 14 files.
- [x] Prepare fresh secrets without exposing them; verify third account before provisioning (learner terminal confirmed the exact account).
- [x] Install dependencies; pass typecheck, tests and build.
- [x] Provision only Step 16 resources, apply compatible migrations, recheck account and deploy.
- [x] Verify live MCP and OAuth discovery, including Stockroom scopes.
- [x] Write honest NOTES.md and manual evidence checklist; audit Git-visible files and ignores.

Fresh secrets prepared locally without displaying values. Learner terminal verified account b0426decb223714368d1564836ee0c76 under second-account. npm install added 211 packages, audited 212, and reported zero vulnerabilities; optional core-js-pure postinstall remained blocked.

Approved execution in the normal user environment resolved npm/Git restrictions. Typecheck, 123 tests and build passed. Full-repository audit checked 1002 Git-visible files with zero credential/private-file violations. Direct cf whoami verified the exact approved account and setup rechecked it immediately before deployment. Step 16 is deployed; all four public endpoint/discovery checks passed after initial propagation 404s. Shared Hyperdrive/Neon and all earlier resources were left unchanged.

Learner-owned evidence remains: client sign-up/connections, seeding/embedding, two-company manual checks, screenshots, any required defence/video, personal reflection, GitHub Desktop commit/tag/push and submission update. See NOTES.md. No code work is blocked; no commit or push was made.
