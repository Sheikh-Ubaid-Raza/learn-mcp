# Step 20 README requirement review

The bootcamp README remains unchanged. This review maps its build instructions and submission checklist to the learner's implementation and actual evidence. It does not waive missing requirements.

| README instruction | Implementation / evidence | Remaining work |
| --- | --- | --- |
| 1. Copy Step 19 into a separate Step 20 | Independent source/config/dependencies; separate staging/production Workers, D1, KV, queues, Workflow and Durable Objects. IDs and live URLs in NOTES.md. | Shared Neon/Hyperdrive and no additional cron are explicit learner-authorized Free-plan exceptions, documented in NOTES.md. |
| 2. Design three plans and monthly limits | Neon catalog: Free 20 units, Pro 2,000/$19, Team 10,000/$59; per-company transactional OrgUsage meter. | Actual operating-cost calibration before commercial sale; demonstration prices are not a profitability claim. |
| 3. Stripe test Checkout and signed webhook | Admin-only server-created/recorded sessions; exact-key company lookup; tenant transaction; raw-body HMAC; once-per-event receipts; event ordering; current subscription check. | Sandbox, actual test products/prices and both registered webhooks verified; four test settings installed on both Workers. Unsigned POST 400 and harmless signed probe 200. Actual completed test Checkout, active Pro subscription and matching stored event/plan verified read-only; expires 2026-12-24. |
| 4. Gate tools; show usage; elicit upgrade and costly approval | Server gates, usage widget, URL elicitation/link fallback, sealed cost confirmation; cancellation/status remain reachable. | Limit/Pro screenshots in both clients and actual Checkout independently verified. Cost-approval walkthrough is learner-reported successful; detailed transcript/client capability behavior not supplied. |
| 5. Six billing attacks | Automated coverage: non-admin refusal, recorded company vs metadata, duplicate, late event, 20 simultaneous calls, queued import/report cancellation. Real Workers runtime for usage and Postgres RLS tests. | 176/176 tests pass; actual test purchase is separately verified. |
| 6. Distribution preparation | DISTRIBUTION.md includes assessed checklist, privacy/terms drafts, reviewer-account plan, screenshot plan and ChatGPT listing mode. | Actual public directory submission is explicitly optional. Operator details/policy hosting/reviewer credentials remain release preparation; no public release is claimed. |
| 7. Deploy and test in both clients | Both environments deployed; HTTP/OAuth checks pass. Learner reports connecting both clients, creating company, seeding, embedding and testing prompts. Original images show Free 0/20; supporting images show Free 20/20 and Pro in both clients. | Both clients’ limit/Pro screenshots inspected; test purchase independently verified. Per-case inherited manual evaluation log remains unrecorded. |

## Submission checklist interpretation

- Code, tests, tenant isolation, live endpoint and distribution drafts have implementation evidence in this folder.
- Existing `claude.png` and `chatgpt.png` document initial Free usage. Additional claude-limit.png/chatgpt-limit.png show Free 20/20; claude-pro.png/chatgpt-pro.png show Pro 20/2000 and 22/2000. All six images were inspected and retained.
- `NOTES.md` starts with the deployed MCP URL. Its final three-line reflection was written at the learner’s explicit request from observed work and acknowledges AI assistance.
- Fork sync, review, commit, tag `step-20-done`, push and submission-form update remain learner-owned. The assistant never performs them.
- The README requires Stripe **test mode**, not a real-money merchant activation, foreign company formation or a paid Cloudflare plan.
- A temporary Stripe sandbox is an implementation/testing option, not an automatic exemption from account eligibility or a durable grading environment. Its documented lifetime is seven days. Lack of sandbox access leaves the live billing walkthrough pending; only the bootcamp maintainer can approve substitute evidence.

## Sandbox compatibility repair

The original implementation accepted only `sk_test_`. Stripe also documents restricted test credentials and account-free sandbox credentials (`rk_test_`, `rkcs_test_`). A single test-key classifier now governs Checkout, upgrade-link availability and webhook readiness. Live/public/organization keys and malformed values remain rejected; signature verification, Stripe permissions, HTTPS Checkout-origin checks and `livemode:false` validation remain mandatory.

This repair enables supported test credentials. The learner subsequently provisioned the temporary sandbox successfully, and read-only checks confirmed price/webhook access. Actual Checkout remains a separate manual test.

## Zero-spend setup assistance

The learner cannot spend money. [FREE-STRIPE.md](FREE-STRIPE.md) provides the manual sequence and official source links. `npm run stripe:test:prepare -- --check` has passed without creating an account or credentials. The real helper is run by the learner with their email; it prepares actual Stripe test prices/webhooks when provider access is granted, saves credentials only under ignored `.cloudflare/stripe-test/`, and initially left Cloudflare key entry and hosted test Checkout manual. On the learner's subsequent explicit request, the assistant installed the settings on both Workers and verified configuration; the learner subsequently completed the hosted test Checkout. Provider/database checks independently verify active Pro and its recorded Checkout event. Its five offline guardrail/resumption tests bring the complete suite to 176 passing tests in 20 files. Test coverage is not represented as a completed Stripe purchase. No paid service, company formation or live payment has been requested.

Sources: [README](README.md), [Stripe sandbox CLI](https://docs.stripe.com/cli/sandbox), [Stripe API key types](https://docs.stripe.com/keys).
