https://learn-mcp-step-20.ubaid-stockroom.workers.dev/mcp

**Deployed and verified on 2026-12-17.** Production: the URL above. Staging: `https://learn-mcp-step-20-staging.ubaid-stockroom.workers.dev/mcp`. Both HTTP/OAuth verification commands passed. The learner subsequently reported connecting both clients, creating the company, seeding, embedding and testing prompts. Original screenshots show initial Free 0/20 usage; supporting screenshots now show Free 20/20 and Pro in both clients. Stripe sandbox products/prices and both signed webhook destinations are prepared, and all four Stripe test settings are installed on both Workers. The actual Stripe test purchase is verified read-only, and the Free-limit/Pro screenshots have been inspected in both clients. Per-case inherited evaluation results remain unrecorded. Temporary sandbox expiry: **2026-12-24**.

## Purpose and implementation

Stockroom's sales assistant now enforces company plans and monthly usage on the server. It keeps payment entry on Stripe's hosted test Checkout, outside chat and widgets, and prepares distribution materials without claiming a public listing.

| Plan | Monthly USD test price | Monthly usage units | Background imports/reports |
| --- | --- | --- | --- |
| Free | 0 | 20 | No |
| Pro | 19 | 2,000 | Yes |
| Team | 59 | 10,000 | Yes |

These are demonstration limits, not a measured profitability guarantee. Validate real query, AI, queue, Workflow and hosting costs before selling a live product. Ordinary dispatched tools consume one unit; imports consume 10 and reports 25 per requested calendar year. Usage persists through plan changes and resets on the first of each UTC month. `get_my_plan`, billing review, cancellation and job-status reads consume no monthly units; independent request/write rate limits still apply. Dispatched failures are not automatically refunded.

- Migration `016_billing.sql` adds the plan catalog, company billing, recorded Checkout sessions, processed event receipts and the exact-key routing index. Existing business schema and grants remain intact. New tenant billing tables force RLS; catalog is SELECT-only for the connector. Explicit REVOKEs undo inherited default grants before narrow grants.
- The routing index is inaccessible to the connector directly. Its RLS is enabled but deliberately not forced, allowing its owner-only SECURITY DEFINER function to return only the company for an exact session/subscription key. The insertion function derives its company from the current tenant transaction and refuses conflicting ownership. There is no metadata or client-input company routing.
- `OrgUsage` uses a storage transaction in a separate Durable Object named `org:<verified company ID>`. All members of the company share the counter. Different companies have separate objects. The HTTP security layer checks billing on dispatch, after scope/role/confirmation validation. Recovery/status paths recheck the plan without consuming units; usage and upgrade remain reachable after quota exhaustion.
- `get_my_plan` returns a standard MCP Apps usage widget and useful text. `upgrade_plan` is an admin-scoped write: the server creates and records a test Checkout, returns URL-mode elicitation when supported, and supplies a plain link otherwise. Open pending Checkouts are reused; an existing paid subscription must be managed/cancelled before another Checkout. Checkout is never rendered in a widget.
- Imports and calendar-year reports require paid background entitlement. Report/import confirmation states the unit cost and binds the exact arguments. Imports recheck the current plan before each row; reports do so at each durable database step, including publication. Task confirmation also rechecks entitlement. Cancellation stops unfinished work at its next check; already committed rows remain committed.
- `/billing/webhook` bounds the raw request body, verifies a fresh Stripe HMAC signature before JSON parsing, rejects live events/keys and uses recorded session routing. A tenant transaction locks company billing, records each event once and ignores older events. Subscription updates retrieve current test subscription state from Stripe; late Checkout cannot revive a same-second cancellation. Only configured server price IDs map to paid plans. Unknown routing returns 503 for Stripe retry.
- `/billing/upgrade` is an authenticated admin-only external review page; creation requires same-origin POST. `/billing/return` never grants entitlement. Missing Stripe configuration returns clear disabled/unavailable responses, without bypassing verification or granting a paid plan.
- Stripe secrets are optional deployment configuration, typed by `BillingEnv`. They are deliberately absent from `bindings.secret()` in `cloudflare.config.ts`: that declaration makes them required and prevents first deployment without keys. The initial attempt exposed this configuration error; removing only those four required declarations allowed deployment with Free access while keeping Checkout disabled. The later private secret-update commands below remain valid. Cloudflare CLI's deploy path preserves existing remote secrets.
- `CHATGPT_LISTING_MODE=true` hides plan names, upgrade links/tool and the billing review page while preserving usage enforcement. See DISTRIBUTION.md for a separate public-listing endpoint plan. The private bootcamp endpoint defaults to false for the required sandbox purchase demonstration.

## Resource decisions and current deployment state

Account: `b0426decb223714368d1564836ee0c76`; Cloudflare CLI profile: `second-account`.

| Resource | Staging | Production |
| --- | --- | --- |
| Worker name | `learn-mcp-step-20-staging` | `learn-mcp-step-20` |
| Auth D1 name | `learn-mcp-step-20-staging-auth` | `learn-mcp-step-20-auth` |
| D1 ID | `8a8983be-704b-420a-a4dd-f8d79691dcdf` | `d1fa415c-36d3-40a4-b90d-f3a2e1a8cb13` |
| Settings KV title | `learn-mcp-step-20-staging-settings` | `learn-mcp-step-20-settings` |
| KV ID | `6fba0512068042468c83d738957d0eaa` | `41f9d238de53483fbdf2e8b8b2c7d8f1` |
| Queues | `learn-mcp-step-20-staging-order-imports`, `learn-mcp-step-20-staging-order-imports-dlq`, `learn-mcp-step-20-staging-events` | `learn-mcp-step-20-order-imports`, `learn-mcp-step-20-order-imports-dlq`, `learn-mcp-step-20-events` |
| Workflow name | `learn-mcp-step-20-staging-sales-report` | `learn-mcp-step-20-sales-report` |
| Workflow ID | `e8c00585-2ed2-411e-93ed-a39f60cb404a` | `c1a6c9eb-5d69-4f6d-a303-f1c62614390f` |
| UserState namespace | `1a30c77187834aeb95a4bb4917646d0d` | `95fe930d3d9d4fd5a25eddb44d94f3ac` |
| CompanyEvents namespace | `2907796651484010ba59ca9ab021cbd2` | `2f61012b7a9c4cf3a8a3a78259ad7bd7` |
| OrgUsage namespace | `e4009120a5774f349a71fd5adc06ccc3` | `1fb581ff7eb04f7b98d038d274fc5df7` |
| Worker version ID | `9e97d251-cb69-45f0-89b7-99d201d8354b` | `80a25742-196b-4625-8145-64fd36a77b4e` |
| Deployment ID | `5313120b-0a72-42c3-a77f-499ba970fe44` | `a40cb5a2-6093-4d6c-8c74-a030e910910b` |
| Upload/deployment timestamp UTC | `2026-12-17T11:20:37.714283Z` | `2026-12-17T11:21:25.976378Z` |
| Active traffic | 100% on version above | 100% on version above |
| Worker startup (Checkout repair deploy) | 105 ms | 214 ms |
| HTTP/OAuth verification | passed independently, attempt 1 | passed independently, attempt 1 |

Queue IDs (prefixes are the full environment-specific names in the table above):

| Queue suffix | Staging ID | Production ID |
| --- | --- | --- |
| `events` | `39ee4175a90a4342a1467c8ed6ad9df2` | `9e006ef7ae4d40cea329f772fc565dfe` |
| `order-imports` | `39baa5a7fd2f4848883e1191b61bd885` | `72d2243a08ae4900a4f04fc84b26d704` |
| `order-imports-dlq` | `b0e1a693b38c42989da3a31424ebab51` | `3c48ebbf2b52416abd32ba3dbb7e5895` |

Both environments intentionally reuse Hyperdrive `f8249994bfba4d7e846e3937fb5c921e` and the shared Step 17 Neon business database, as explicitly requested for the Free plan. They do not have independent Neon branches: business schema changes affect all users of that database. Migration 016 is additive; old Workers continue to use their existing tables. `db:migrate:all:prod` successfully confirmed all migrations already applied; a separate read-only database query confirmed `016_billing.sql`, the Free/Pro/Team catalog and forced RLS on all three tenant billing tables. No business data was seeded or embedded. The current billing webhook routes the shared database; dedicated enterprise databases would need a trusted billing routing design before enabling paid Checkout there.

Authenticated Windows CLI inventory confirmed 8 D1 databases before provisioning. Setup created only the two Step 20 auth databases, two KV namespaces and six queues, replaced configuration placeholders with their actual IDs and deployed both environment-specific Workers, Workflows and Durable Objects. All three auth migrations (`0001_better_auth.sql`, `0002_tenants.sql`, `0003_security.sql`) applied locally and remotely to each new D1; setup's rerun returned empty unapplied lists. Final API inventory confirms **10/10 D1 databases**, including all eight older databases. No database was deleted and no plan was upgraded. There is no remaining Free-plan D1 slot for a later step without a separate resource/account decision.

No additional cron trigger is configured for Step 20. A read-only API check confirmed both Step 20 Workers have empty schedule lists; the five existing triggers remain Step 17, Step 18 production/staging and Step 19 production/staging (`* * * * *`). Step 15/16 remain paused as previously authorized; this Step 20 deployment changed no older schedule. Queue producers/consumers and Workflows deployed successfully. Step 20 has no periodic event-outbox recovery or expired-confirmation row cleanup; request-time expiry validation remains active. Do not claim scheduled recovery or fully isolated environments; neither is implemented by this Free-plan arrangement.

Non-secret API evidence was refreshed at `2026-12-17T11:21:48.674Z` in ignored `.cloudflare/deployment-evidence.json`; the durable results are transcribed above. The Checkout API repair is deployed at 100% traffic in both environments, including the earlier README compliance/sandbox compatibility changes. D1/KV/queue/Workflow/Object namespace IDs are unchanged. No credential values were included.

## Actual validation in this continuation

- Windows execution diagnosis: `node:os.userInfo()` fails in the restricted runner with `uv_os_get_passwd` / `ENOMEM`, before `tsx` runs. The same lookup and CLI work under the learner's Windows account. On the learner's explicit request, the assistant used that authenticated Windows execution context. No dependency patch, global Git/Windows setting, re-login or credential replacement was needed.
- `npm run typecheck`: passed after the optional Stripe deployment fix. SDK envelope typing and stripping RPC disposal handles from the billing response type also remain validated.
- `npm test`: **176/176 passed across 20 files**, with no unhandled test errors. Includes all six required attacks: non-admin upgrade, recorded-company vs metadata, duplicate event, older event, 20 simultaneous usage calls and cancellation before queued report/import work. Billing RLS, signatures/tolerance, missing/test-only configuration, listing output, elicitation/fallback, costs and UTC usage reset are also covered. Tests cover test-key families, rejected live/public/malformed keys, account-free sandbox Checkout recording, mandatory signatures and rejecting live Stripe responses. Five additional offline tests validate the free setup helper's test-mode gate, fixed prices/endpoints, checkpoints/resumption and rejection of mismatched resources. Inherited auth/draft tests isolate the new billing gate with mocks; dedicated billing specs exercise the database and actual usage Durable Object.
- `npm run build`: passed after the sandbox compatibility update; 872 modules, main bundle 4,395.34 kB / 1,967.61 kB gzip. Both environment deployment builds passed; total upload 5,116.13 KiB / 2,079.27 KiB gzip. Inherited `INEFFECTIVE_DYNAMIC_IMPORT` warning for `src/events.ts` remains. Generated widget HTML is gzip-stored and lazily decompressed.
- Git Bash `bash scripts/check-architecture.sh`: passed ARCH-1 through ARCH-5. No rule or bootcamp tooling was edited.
- `npm run audit:git`: documentation/screenshot/free-tooling-inclusive audit passed: **1,463 Git-visible files, zero credential/private-file violations**. Auth/private env files, sandbox state/profile, dependency/build output and generated widgets were confirmed ignored. Git status showed only untracked Step 20 implementation/materials/screenshots, with the tracked bootcamp README unchanged.
- `npm run db:migrate:all:prod`: passed in the authenticated Windows context, reporting `[shared (DATABASE_URL)] All migrations are already applied.` The separate read-only check confirmed migration 016, catalog limits/prices and forced RLS. The pg client emitted its inherited SSL-mode future-compatibility notice; no credential or SSL setting was changed.
- `npm run evals -- --validate`: passed: **20 eval cases, 33 model-visible tools, 15 read-only connector cases**, no API calls or credits used.
- Live automated evals were not run; `evals/results-auto.md` remains pending. Account credits were not checked. The assistant did not sign in, seed, embed or perform a purchase; the learner reports completing sign-in/seeding/embedding and prompt testing. Exact embedding/seed counts and full per-case evaluation results have not been supplied.
- `npm run setup:prod -- --env all --skip-checks`: **passed on final run**, reporting `Provisioned and deployed: staging, production.` The first run provisioned resources/auth migrations, then stopped before creating the staging Worker because Stripe was incorrectly marked required; the configuration fix and idempotent rerun completed both deployments. Earlier restricted-runner failures are superseded.
- `npm run verify:staging` and `npm run verify:live`: **both passed independently on attempt 1** after setup. `/mcp` 401; `/login` 200; GET `/billing/webhook` 405; both OAuth discovery endpoints 200 with the correct resource/issuer and all three Stockroom scopes. Setup's first staging propagation probe saw transient 404/500, then passed attempt 2; final independent checks are clean.
- After the learner successfully resumed the temporary sandbox helper, read-only Stripe API checks confirmed both configured prices ($19/$59 monthly USD, test mode) and both enabled webhook destinations with the required events. On explicit learner request, the assistant installed all four Stripe settings on both Workers using authenticated bulk secret updates with values kept in memory and withheld from output. Existing bindings were preserved. Both independent HTTP/OAuth checks passed again on attempt 1. Each webhook now rejects an unsigned POST with **400** and accepts a harmless HMAC-signed unsupported probe with **200**. The probe does not change billing and is not proof of an actual Stripe event delivery or purchase. The active versions and 100% traffic are recorded above. Sandbox expires **2026-12-24**; actual Checkout, subscription and upgrade evidence remain pending.
- No commits, tags, pushes, portal submissions, platform MCP connections or bootcamp-owned file edits were made.

## Deployment completed — future retry commands only

Deployment, migration checks and live verification are already complete. These commands are retained for a future retry; the learner does not need to run them to finish the current deployment. Do not paste secrets or private files into chat.

```powershell
npm run db:migrate:all:prod
npm run evals -- --validate
npm run setup:prod -- --env all --skip-checks
npm run verify:staging
npm run verify:live
npm run audit:git
```

Setup reuses existing Step 20 resources and IDs. Do not delete a database if a future run reports the cap. The resource table above contains actual deployment/API output; the HTTP statuses above were observed on both environments. The remaining work below is learner-owned manual testing and evidence.

## Manual client connection, company, seed and embeddings

1. The learner reports completing this connection sequence; it is retained for reference. Add the production `/mcp` URL above as a custom connector in Claude's Connectors settings and as a custom MCP server/plugin in ChatGPT. Use OAuth and the same Step 20 account/company in both clients. Step 19's auth database is separate. Enable only Step 20 in the test chats. The original `claude.png` and `chatgpt.png` show Free 0/20. The additional `*-limit.png` and `*-pro.png` now document the reached limit and upgraded usage.
2. In Cloudflare D1 console, open **learn-mcp-step-20-auth** (production), not Step 19 or staging, and run:

   ```sql
   SELECT id, name, slug FROM organization ORDER BY createdAt DESC;
   ```

   Use the exact company `id` as `org_id`. A user ID, slug, Worker ID or database UUID is not the company ID. Production D1 UUID is `d1fa415c-36d3-40a4-b90d-f3a2e1a8cb13`; the read-only CLI equivalent is `npx cf d1 query d1fa415c-36d3-40a4-b90d-f3a2e1a8cb13 --sql "SELECT id, name, slug FROM organization;" --profile second-account`.
3. Seed and embed the company yourself, in the same PowerShell window. `.env.neon` is private and already prepared; never print it:

   ```powershell
   $step20OrgId = "PASTE_YOUR_ACTUAL_STEP20_ORGANIZATION_ID"
   npm run db:seed:prod -- --org $step20OrgId
   $env:CF_AUTH_PROFILE = "second-account"
   $env:CLOUDFLARE_ACCOUNT_ID = "b0426decb223714368d1564836ee0c76"
   $env:EMBEDDER_MODE = "workers-ai"
   Remove-Item Env:USE_TEST_EMBEDDER -ErrorAction SilentlyContinue
   npm run embed:prod -- --org $step20OrgId
   ```

   Record actual row/embedding counts. Seed is idempotent. The inherited embed script also prepares its default demo/beta bundles. If Workers AI auth fails, stop and share only the safe error; do not use deterministic test embeddings as live evidence. A test-only Workers AI token may be entered privately into the ignored env file if the profile cannot be read.

## Stripe sandbox configuration completed — future replacement reference only

Use a bootcamp-only Stripe sandbox/test environment. Create two monthly recurring USD prices: Stockroom Pro **$19**, Stockroom Team **$59**; Free has no Checkout price. Keep the `price_...` IDs from this same sandbox. Create separate webhook destinations for staging and production at `/billing/webhook`, with events `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`. Each destination has its own signing secret. Use immediate card payments; asynchronous payment methods are not enabled.

**Already completed on 2026-12-17:** the learner prepared the sandbox and the assistant configured both Workers. Do not rerun key entry for this setup. Continue with the limit/purchase walkthrough below. These commands are retained only for a deliberate future credential replacement. Enter any replacement value only at the private prompt, never as `--text` or a chat message; use that environment's webhook signing secret:

```powershell
npx cf workers secrets update STRIPE_SECRET_KEY --type secret_text --worker learn-mcp-step-20-staging --profile second-account
npx cf workers secrets update STRIPE_WEBHOOK_SECRET --type secret_text --worker learn-mcp-step-20-staging --profile second-account
npx cf workers secrets update STRIPE_PRICE_PRO --type secret_text --worker learn-mcp-step-20-staging --profile second-account
npx cf workers secrets update STRIPE_PRICE_TEAM --type secret_text --worker learn-mcp-step-20-staging --profile second-account
npx cf workers secrets update STRIPE_SECRET_KEY --type secret_text --worker learn-mcp-step-20 --profile second-account
npx cf workers secrets update STRIPE_WEBHOOK_SECRET --type secret_text --worker learn-mcp-step-20 --profile second-account
npx cf workers secrets update STRIPE_PRICE_PRO --type secret_text --worker learn-mcp-step-20 --profile second-account
npx cf workers secrets update STRIPE_PRICE_TEAM --type secret_text --worker learn-mcp-step-20 --profile second-account
```

The installed CLI 1.1.0's command help and implementation were inspected: with `--type secret_text` and no `--text`, it requests the value through a secret input prompt. Do not put a secret in shell history or chat. Only the test secret key is accepted by the application; do not use a publishable key or a live key. Verify successful Worker deployment after key updates using the normal verification commands; secret-update/version behavior must be confirmed from your terminal output. Existing secrets should be preserved by later deployments; do not add empty Stripe entries to the deployment secret files.

## Manual limit, purchase and upgrade walkthrough

Do this in both clients while connected to the same production company. Do not create a second company accidentally.

1. Claude prompt: `Show my company usage, then list November 2026 pending orders.` ChatGPT prompt: `Show my company usage and chart our paid revenue by product for 2026.` Confirm normal data/widgets first. Ask for usage again; record its actual count/reset date.
2. Reach the Free limit with explicit one-call requests, for example `List November 2026 pending orders once.` Repeat until 20 units have been consumed. Do not use writes for this. Have **both** clients make one ordinary sales read after the shared limit; both must get the limit/reset message, while `get_my_plan` remains usable. Capture each limit screenshot before upgrading.
3. In Claude, as company owner/admin: `Review the Pro test subscription for my company. Open Checkout outside this chat.` Approve opening Stripe's own HTTPS page through URL elicitation or the plain link fallback. Use Stripe's documented test card, for example `4242 4242 4242 4242`, a future expiry and a test CVC, only on Stripe's test page. Never enter card details in chat. Do not purchase a second subscription from ChatGPT for the same company.
4. Wait for the signed webhook to succeed in Stripe's test delivery log, then in **both** clients call `get_my_plan`. Pro should have a 2,000-unit limit and retain the already consumed units; a success redirect alone must not upgrade anything. Capture usage-after-upgrade screenshots. Retry one previously blocked sales read to prove it now succeeds.
5. Claude: `Prepare a sales report for 2026. Explain its usage cost and ask me before starting.` First call must request sealed confirmation and state 25 units. No report should run before approval. Approve explicitly, then inspect status and approve publication only as an authorized manager. ChatGPT: `Import this one test order only after explaining the monthly usage cost and asking me to confirm.` Supply a deliberate synthetic CSV only if you want the write; the first call must state 10 units and require confirmation.
6. Optional manual cancellation proof: start a report/import, then **cancel immediately** in Stripe test dashboard and wait for the cancellation webhook. Its next entitlement check must stop unfinished work. Scheduling cancellation at period end intentionally keeps access while Stripe still reports active. Record any already committed rows honestly.
7. Member refusal and cross-company isolation are covered automatically; if doing manual proofs, use deliberately separate synthetic accounts/companies. Do not ask an MCP tool to take a company ID. Record actual client versions, tool choices, elicitation/fallback behavior, widget results and safe errors in `evals/results-manual.md` and this file. Inherited 20-prompt eval cases involving paid work require a paid test entitlement and adequate units.

## Evidence and GitHub Desktop (learner-owned)

- Save `claude.png` and `chatgpt.png` in this folder and supporting limit/upgraded images as needed; crop secrets and private account information. Each client needs proof of a reached limit and the usage view after test upgrade. Complete the screenshot/demo plan in DISTRIBUTION.md; directory submission itself is not required by this step.
- Add the defence/demo link, actual deployment/resource IDs, seed/embed counts, manual results and honest limitations here. Keep automated eval results pending unless actually run with credentials and credits. Finish the personal reflection below in your own words.
- Run typecheck, tests, build, architecture and audit again after any code changes. Review **only Step 20** in GitHub Desktop, excluding all ignored secrets/dependencies/build files and unrelated earlier work.
- Suggested commit: `step-20: add tenant billing, usage limits and distribution materials`. Learner creates tag `step-20-done` via History → right-click commit → Create Tag…, then Push origin to their fork. No upstream bootcamp PR.
- Update the [submission form](https://forms.gle/u1m8F7UjDJxk3J9M6) only after the real live URL and manual evidence are complete.

## Free-only completion route

The learner explicitly cannot spend money. [FREE-STRIPE.md](FREE-STRIPE.md) is the recommended next-step guide. `npm run stripe:test:prepare -- --check` passed with official Stripe CLI 1.56.4, confirming CLI availability and ignored private paths without creating an account, credentials or Stripe resources. The learner has now run the real setup command successfully. Both Workers have been configured by the assistant; the hosted test purchase remains learner-owned.

The helper creates only temporary Stripe test resources, validates test credential format and catalog access, requires `livemode:false` on every resource, uses fixed Step 20 price amounts/webhook destinations, captures credentials without printing them, and checkpoints/resumes saved resources. No API request creates a Checkout session, subscription or payment. The audit checks private sandbox files and leaked credential copies. The learner successfully created a temporary sandbox, then the original helper stopped at an unnecessary balance permission check. Read-only diagnosis confirmed GET balance HTTP 403 and GET prices HTTP 200 with an empty catalog; no prices or webhooks had been saved and the sandbox was not expired. The helper now uses the needed price catalog preflight instead, with five regression tests passing. Existing credentials were preserved; no replacement sandbox or Stripe API write was performed by this diagnosis. The learner subsequently resumed successfully: actual test prices/webhooks are prepared, and the assistant verified them read-only and installed the four settings on each Worker. The learner subsequently completed the test purchase; final read-only checks and both clients’ limit/Pro screenshots now verify it. The 20-case manual eval log remains unrecorded. The seven-day expiry is a real limitation; an instructor-provided sandbox invitation is the free fallback if needed permissions are genuinely unavailable. Mock tests are not a substitute for the README's live test-mode purchase evidence.

Worker application code is unchanged by this configuration continuation. The secret updates configured billing; the later Checkout API repair created the active Worker versions recorded above. No new Cloudflare resources, paid plans or real-money payments were requested.

## Checkout API repair (2026-12-17)

The learner's actual `upgrade_plan` attempt returned the safe generic unavailable response; no Checkout or plan change was reported. A private test-only API diagnostic reproduced HTTP 400: Endive removed the `payment_method_types` creation parameter. The application now sends `allowed_payment_method_types[0]=card` while retaining its pinned `2026-11-18.endive` API version. The existing Checkout regression test asserts the current parameter, absence of the removed parameter and matching API version.

A real provider request with the corrected parameters returned HTTP 200, `livemode:false`, a test session ID and the expected `checkout.stripe.com` hostname. That disposable unpaid diagnostic session was immediately expired with HTTP 200. No payment details were entered, no purchase/subscription was made, and no company plan or usage was modified by the diagnostic. This establishes Checkout creation compatibility, not end-to-end purchase evidence. See [Stripe's parameter migration](https://docs.stripe.com/changelog/endive/2026-09-30/remove-payment-method-types-checkout-sessions).

Post-repair verification: **176/176 tests across 20 files**, typecheck, both deployment builds, architecture ARCH-1–ARCH-5, and independent staging/production HTTP/OAuth checks passed. Both Workers retain all four Stripe settings; unsigned webhook probes return 400 and harmless signed ignored-event probes return 200. API inventory confirms 100% traffic on the new versions with unchanged resources/schedules. The first deployment attempt selected an expired default CLI profile; explicitly passing `--profile second-account` used the already authenticated profile and completed both deployments without re-login. Final post-repair audit: 1,461 Git-visible files, zero credential/private-file violations; the two new learner limit screenshots are included. This was the status immediately after repair. The learner subsequently completed Checkout and supplied both clients’ limit/Pro screenshots; final verification is recorded below.

## Final learner walkthrough and pre-commit review (2026-12-17)

The learner reports completing the tests successfully. The assistant inspected all six screenshots: the original Claude/ChatGPT images show Free 0/20; both limit images show Free 20/20; Claude Pro shows 20/2000 and ChatGPT Pro shows 22/2000, with reset 2027-01-01T00:00:00.000Z. No credentials, card details or private account information were visible in those six images. The supporting files remain intact alongside the required filenames.

A read-only Stripe/Neon check independently confirmed exactly one completed paid **test** Checkout event, an active Pro test subscription, a matching stored Pro plan/subscription and the recorded Checkout event receipt. No customer, organization, subscription or event IDs were printed. No purchase or data mutation was performed by the assistant. These are real provider/database results, separate from the earlier harmless signed probes and disposable unpaid Checkout diagnostic.

Both verify:staging and verify:live passed again on attempt 1. The last application validation remains 176/176 tests, passing typecheck/builds/architecture; no application code changed during this final review. Final Git-visible audit: **1,463 files, zero credential/private-file violations**. Private env/secret files and sandbox state/profile remain ignored. A separate known-credential history audit scanned **1,351 reachable Git blobs**, skipped no oversized blobs and found **zero matches** against private credentials held locally across step folders. All **41 advertised origin heads/tags** were already represented in the audited local object history. The origin repository is public; Step 20 remains untracked/uncommitted locally. This audit does not establish absence of unknown credentials, deleted refs, third-party copies or cached historical content.

The 20-case inherited manual evaluation table is still unrecorded: the learner's broad statement that tests passed does not establish individual prompts, tool choices, first-pass results or client versions. Those entries remain pending in evals/results-manual.md; automated API eval results remain pending as well, with no paid API run performed. Public directory submission remains optional, and public-release identity/policy/reviewer-account placeholders remain release preparation, not a claimed launch. The temporary sandbox expires **2026-12-24**, so later live billing rechecks require valid sandbox access/configuration.

The learner explicitly asked the assistant to write the following reflection from the observed work; it is not a claim that the learner independently diagnosed every fault. GitHub Desktop review/commit/tag/push and the submission-form update remain learner-owned. No Step 21 files or Cloudflare resources were created or changed during this final review.

## Reflection

Learned: I learned how per-company usage limits, external Stripe test Checkout and signed webhook processing work together, and why returning from Checkout alone must not grant Pro access.
Hard: Checkout initially failed because the request used a parameter removed by the selected Stripe API version. With AI assistance, I used the provider error to identify the mismatch, updated the parameter, checked the tests and retried the real test flow successfully.
Next on my own: I will apply tenant isolation, deliberate feature choices and cost planning to Stockroom Inventory in Step 21, and practise explaining the architecture and evidence in my own words.
