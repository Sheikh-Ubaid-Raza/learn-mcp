# Step 20 completion

- [x] Read the handoff, README, repo rules and Step 19 deployment notes; inspect the copied implementation.
- [x] Implement additive billing migration, tenant-safe webhook lookup, Stripe test-mode Checkout and event processing.
- [x] Add company usage Durable Object, tool gates, cost confirmation, runtime cancellation checks and plan widget.
- [x] Add billing attack tests and keep inherited tests passing: 176/176 tests across 20 files including the free setup helper.
- [x] Implement free-only sandbox setup helper; check CLI/ignored paths without signup; mock-test test-mode refusal, fixed prices/endpoints, checkpointing and resumption. Provisioning was subsequently completed by the learner.
- [x] Add FREE-STRIPE.md with exact zero-spend manual steps, private credential mappings, seven-day expiry and free invitation fallback.
- [x] Diagnose the learner's first sandbox HTTP 403: balance access denied, price catalog read succeeds. Remove the unnecessary balance permission requirement; five helper regression tests pass. Existing credentials preserved; no duplicate sandbox or API write performed in diagnosis.
- [x] Review all README build/submission requirements; record implementation evidence and remaining human work in README-CHECK.md without editing the bootcamp README.
- [x] Accept documented standard/restricted/account-free test credentials consistently; retain live-key rejection, required signatures and livemode validation.
- [x] Run typecheck, tests, build, architecture and Git-visible secret audit sequentially; all passed on completed runs. Final post-documentation checks below.
- [x] Resolve Windows runner/user-context errors using the learner's authenticated Windows account; no dependency/global settings changes or re-login needed.
- [x] Confirm remote migration 016, plan catalog and forced billing RLS; all Neon migrations already applied.
- [x] Inventory/provision only Step 20 resources; both D1 auth migrations applied locally/remotely; account now 10/10 D1, no databases deleted.
- [x] Fix optional Stripe deployment configuration; deploy staging and production without entering Stripe keys or adding cron triggers.
- [x] Verify both live environments independently: MCP 401, login/discovery 200, webhook GET 405 and unconfigured POST 503. Confirm 100% traffic on recorded version IDs.
- [x] Write DISTRIBUTION.md and accurate NOTES with test evidence, limitations and exact manual instructions.
- [x] Run separate `npm run evals -- --validate`: 20 cases, 33 model-visible tools, 15 read-only connector cases passed.
- [x] Deploy README compliance/sandbox compatibility update to staging and production; both live verification commands pass independently on attempt 1, unchanged resources and no additional cron.
- [x] Extend secret audit to private sandbox state/profile and leaked copies. Final audit result is recorded in NOTES.md; no commits, tags or pushes.

- [x] Fix the real Checkout HTTP 400 by migrating Endive creation to `allowed_payment_method_types[0]=card`; regression assertions, 176 tests, typecheck, architecture and both deployment builds pass. Actual Stripe test Checkout creation and immediate unpaid expiry both return 200. Both environments deployed/verified with preserved secrets; the learner later completed the real test Checkout and final read-only proof confirms Pro.

## Learner-owned work

- [x] Learner prepared the temporary free Stripe test sandbox, actual Pro/Team prices and both webhook destinations; expires 2026-12-24.
- [x] On learner request, assistant verified test prices/webhooks read-only and installed all four Stripe settings on both Workers without displaying values; existing bindings preserved. HTTP/OAuth checks pass; unsigned webhook POST 400, harmless signed ignored probe 200 in both environments. Actual test purchase is now verified by provider/database evidence and both clients’ Pro screenshots.
- [x] Connect Claude and ChatGPT, sign in and obtain the Step 20 organization ID (learner-reported).
- [x] Seed/embed the company and test prompts in both clients (learner-reported; exact run counts not supplied).
- [x] Inspect initial Free-plan screenshots `claude.png` and `chatgpt.png` (0/20 usage).
- [x] Learner reports all requested billing checks passed. Both clients’ Free-limit and Pro screenshots inspected; read-only Stripe/Neon proof confirms completed test Checkout, active matching Pro subscription and recorded event receipt. Cost confirmation is learner-reported; no separate approval screenshot was supplied.
- [x] Inspect all six screenshots for private data; retain originals and additional limit/Pro evidence.
- [x] Write reflection at the learner’s explicit request, grounded in observed work and acknowledging AI assistance.
- [ ] Record the 20 inherited manual eval cases and client versions in evals/results-manual.md from actual runs; no per-case passes fabricated. Keep evals/results-auto.md pending unless actually run.
- [ ] Review in GitHub Desktop, commit, tag `step-20-done`, push and update submission form.

- [x] Final security review: 1,463 Git-visible files with zero violations; 1,351 reachable Git blobs with zero known-private-credential matches; all 41 advertised remote heads/tags covered, no oversized blobs skipped. Scope excludes unknown credentials, deleted refs and third-party copies.

## Constraints

Shared Neon database/Hyperdrive reused with additive migrations. Step 20 has no cron schedules; the five earlier active schedules remain unchanged. Both Workers are deployed and verified. Stripe test settings are installed on both Workers; temporary sandbox expires 2026-12-24. Use the authenticated Windows account for CLI/tsx commands; the restricted runner's user lookup fails before tsx can start. Client connections and seeding/embedding are learner-reported complete; hosted test purchase is verified and screenshots/reflection are present. Per-case manual eval records and GitHub Desktop/submission work remain pending.
