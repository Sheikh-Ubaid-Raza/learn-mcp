# Finish Step 20 without spending money

**Current status (2026-12-17): setup, Free-limit and Pro-upgrade walkthroughs are complete.** The learner prepared the actual sandbox products/prices and webhook destinations. The assistant verified them read-only, installed all four test settings on both Workers, and passed both HTTP/OAuth checks plus unsigned/signed webhook probes. The learner has completed one real test Checkout; read-only provider/database proof and both clients’ screenshots confirm Pro. **Do not create another subscription. Finish the remaining manual evaluation records and GitHub Desktop submission; the sandbox expires on 2026-12-24.** Earlier setup sections are retained for future reference only.

Use this guide after the existing Claude/ChatGPT connections, company seed and embeddings. Those tasks are already learner-reported complete. No paid Cloudflare plan, foreign incorporation, real card or live Stripe activation is required by the Step 20 README.

The Pro/Team amounts below are **simulated subscription prices in a Stripe test sandbox**. A test Checkout does not transfer real money. The existing deployed server accepts only test credential families and checks signed webhook events; this guide does not introduce a fake paid-plan bypass.

## 1. Check the free tooling

In your normal Windows PowerShell:

```powershell
cd C:\mcp-apps\learn-mcp\step-20-billing-and-distribution
npm run stripe:test:prepare -- --check
```

This has already been checked successfully by the assistant. It uses the official `@stripe/cli` package pinned to the inspected version 1.56.4; no global installation is needed. It checks ignored file paths and the CLI version only. It does not create a Stripe account or resources.

Official references: [Stripe CLI installation](https://docs.stripe.com/cli/install), [official CLI repository](https://github.com/stripe/stripe-cli), [temporary sandbox command](https://docs.stripe.com/cli/sandbox).

## 2. Create and prepare a temporary free test sandbox

Run the following yourself, replacing only the example with your real email:

```powershell
npm run stripe:test:prepare -- --email "YOUR_REAL_EMAIL_ADDRESS"
```

Your email is used by Stripe for the potential later claim/registration process. The helper does not infer your identity from Git, choose a business country, activate live payments or ask for a bank/card/company registration. It uses a separate local CLI configuration so an existing Stripe login or environment key cannot accidentally select a live account.

The helper:

1. Requests Stripe's account-free temporary sandbox and saves its test credentials privately.
2. Verifies test-only credential format and price-catalog access, without requiring unrelated balance permissions. Every returned/created price and webhook must report `livemode:false`.
3. Creates Pro ($19/month) and Team ($59/month) recurring USD test prices/products.
4. Creates Snapshot webhook endpoints for both deployed Step 20 Workers, with the three required billing events and the implementation's API version.
5. Saves progress after every resource and reuses saved resources on a rerun. Stripe idempotency keys additionally protect immediate retries; they are not an indefinite provider guarantee.
6. Prints no keys or private claim link, makes no purchase and changes no Cloudflare settings.

Successful output says the test prices and both webhook destinations are prepared and shows the actual expiry date. The helper checks provider access rather than assuming that the account-free service is available to every user or region. HTTP 401/403 or provisioning failure means stop and use step 8; do not submit invented country/business details.

If you used the earlier helper and received HTTP 403 immediately after sandbox creation, the unnecessary balance preflight has been fixed. Read-only diagnosis confirmed this sandbox's balance request is denied but catalog access succeeds. Keep your saved files and resume with `npm run stripe:test:prepare` (no email argument needed). The helper reuses the existing sandbox and checkpoints; no new account is created. Any later permission error identifies the actual required endpoint and must be assessed separately.

**Important:** Stripe documents that these temporary sandboxes expire after seven days. Finish the purchase and evidence while it is valid. This is a temporary development facility, not a promise of permanent merchant eligibility. [Stripe sandbox lifetime and claiming](https://docs.stripe.com/cli/sandbox).

## 3. Open the private configuration locally

Open this file in your own editor:

```text
C:\mcp-apps\learn-mcp\step-20-billing-and-distribution\.cloudflare\stripe-test\setup.json
```

Do not send, screenshot or commit it. The helper's CLI profile in the same directory is private too. Both paths are ignored by Git and covered by `npm run audit:git`.

Use these mappings:

| File field | Cloudflare secret |
| --- | --- |
| `secretKey` | `STRIPE_SECRET_KEY` on each Worker |
| `prices.pro` | `STRIPE_PRICE_PRO` on each Worker |
| `prices.team` | `STRIPE_PRICE_TEAM` on each Worker |
| `webhooks.production.secret` | production `STRIPE_WEBHOOK_SECRET` |
| `webhooks.staging.secret` | staging `STRIPE_WEBHOOK_SECRET` |

The `claimUrl` is also private. It is optional for this short test and opens Stripe's registration/claim process; that process can have eligibility requirements. Do not select a false country to retain a sandbox. Expiry means this test environment stops being a dependable basis for a repeatable review; record the date in your evidence.

## 4. Enter the values privately into the Workers

Run each command individually. Copy the matching value from your local editor and paste it only at the hidden prompt. Do not add a `--text` argument with a key or put keys in chat.

Production:

```powershell
npx cf workers secrets update STRIPE_SECRET_KEY --type secret_text --worker learn-mcp-step-20 --profile second-account
npx cf workers secrets update STRIPE_PRICE_PRO --type secret_text --worker learn-mcp-step-20 --profile second-account
npx cf workers secrets update STRIPE_PRICE_TEAM --type secret_text --worker learn-mcp-step-20 --profile second-account
npx cf workers secrets update STRIPE_WEBHOOK_SECRET --type secret_text --worker learn-mcp-step-20 --profile second-account
```

Staging:

```powershell
npx cf workers secrets update STRIPE_SECRET_KEY --type secret_text --worker learn-mcp-step-20-staging --profile second-account
npx cf workers secrets update STRIPE_PRICE_PRO --type secret_text --worker learn-mcp-step-20-staging --profile second-account
npx cf workers secrets update STRIPE_PRICE_TEAM --type secret_text --worker learn-mcp-step-20-staging --profile second-account
npx cf workers secrets update STRIPE_WEBHOOK_SECRET --type secret_text --worker learn-mcp-step-20-staging --profile second-account
```

The two webhook signing secrets are different. Wait for every update to succeed, then run:

```powershell
npm run verify:staging
npm run verify:live
npm run audit:git
```

Use the existing **production** MCP connection in both clients for the remaining walkthrough:

```text
https://learn-mcp-step-20.ubaid-stockroom.workers.dev/mcp
```

Cloudflare's production environment still uses Stripe **test** credentials. The environment name does not require a live payment.

## 5. Capture the limit before upgrading

Your existing images show Free 0/20. Preserve them. In either client request fresh reads:

> Call list_orders exactly once for November 2026 pending orders. Make a fresh tool call.

Repeat until `get_my_plan` shows 20/20 used. It costs no money to use these test allowance units; ordinary reads consume the company's internal counter. Checking `get_my_plan` does not consume units. Avoid unnecessary calls beyond the required proof; Cloudflare usage is still subject to its existing Free-plan quotas.

In **both** clients, request one more ordinary sales read. It should return the limit/reset message while `get_my_plan` remains reachable. Save `claude-limit.png` and `chatgpt-limit.png` in this folder, cropped to remove private data.

## 6. Complete one simulated Stripe purchase

The reported Checkout-unavailable error was diagnosed as a removed Stripe Endive request parameter and fixed on both Workers on 2026-12-17. A disposable unpaid test Checkout was successfully created and expired. Retry the prompt below; no new sandbox, secret entry or Free-limit reset is needed. The learner subsequently completed the company test purchase, verified by provider/database evidence and both Pro screenshots. The prompt below is retained as reference; do not repeat the purchase.

As your company owner/admin, ask Claude:

> Call upgrade_plan with plan pro. Open Stripe's test Checkout outside this chat so I can review and approve the simulated subscription.

The response must use URL elicitation or its external-link fallback. On Stripe's test Checkout page use **4242 4242 4242 4242**, a future expiry such as **12/34**, and a test CVC such as **123**. Enter no real card data. Stripe documents this test card and explains that sandbox transactions do not move funds. [Stripe test cards](https://docs.stripe.com/testing#cards).

Complete Checkout once for the shared company. Do not buy a second subscription from ChatGPT. After webhook processing, ask each client:

> Call get_my_plan now and show the updated plan and monthly usage.

Expect Pro with a 2,000-unit limit, retaining previously consumed units. A success redirect alone must not grant Pro; the signed webhook performs the update. If it stays Free, save the non-secret error and ask the assistant to inspect delivery/runtime logs; never manually update the billing table to fabricate a successful Stripe test.

Save upgraded views in both clients, using the required `claude.png` and `chatgpt.png` plus supporting before/after files if needed. Preserve the initial images separately before replacing them yourself. Retry a previously blocked read in each client.

## 7. Finish the remaining README evidence

In both clients, test an explicit cost approval:

> Prepare the 2026 sales report. Explain its monthly usage cost and ask me before starting.

The first call must state 25 units and require approval. Approve deliberately; inspect status and separately approve publication if requested. Complete the manual cases in `evals/results-manual.md`, using paid test entitlement for reports/imports. Record what each client actually did.

If demonstrating cancellation, cancel the subscription **immediately in the test sandbox while it still exists**, wait for its signed event, then confirm queued work stops at its next entitlement check. Sandbox expiry is not proof of a subscription-cancellation event.

Update NOTES/TODO with your actual sandbox expiry, successful purchase, plan/limit evidence, selected tools, safe errors and personal reflection. Leave automated API eval results pending unless actually run. Complete your GitHub Desktop review, commit, tag `step-20-done`, push to your fork and [submission-form update](https://forms.gle/u1m8F7UjDJxk3J9M6). An actual public directory submission is not required.

## 8. Free fallback if Stripe blocks the temporary sandbox

Ask the bootcamp instructor for a **dedicated sandbox invitation** with permission to manage test prices, Checkout/subscriptions and webhook endpoints. Stripe supports sandbox-only access without live data access. [Official sandbox invitation documentation](https://docs.stripe.com/sandboxes/dashboard/manage-access).

Suggested message (send it yourself):

> I am completing Step 20 from Pakistan and cannot spend money. Please invite my email to a dedicated Stripe test sandbox for test products/prices, Checkout subscriptions and signed webhooks. I do not need live payment access.

Use your own invited login; configure that sandbox using the manual product/webhook directions in NOTES.md. The temporary helper uses its isolated anonymous profile and does not assume access to an invited account.

If neither free access route is available, keep the live purchase and upgrade evidence marked pending and ask the maintainer which substitute evidence they accept. The implementation and automated tests remain valid, but mocked results cannot be labelled a completed Stripe purchase. Do not pay for Atlas, a foreign company, a purchased account, a VPN workaround or a paid Cloudflare plan for this exercise.

Do not delete private sandbox files or recreate a sandbox automatically to hide an expiry or failed test. A different sandbox has different prices, keys, webhook secrets and subscription IDs; replacement requires deliberate reconfiguration and honest evidence.
