# Stockroom distribution preparation

Prepared 2026-12-17. This is a bootcamp build using Stripe test mode. No directory submission or public release has been made. Deployment and human review evidence are recorded in NOTES.md; pending items below are not passes.

## Positioning and choice of distribution

Stockroom helps a small distributor's staff query sales, inspect intent-driven dashboards, draft orders and run approved reports inside their existing MCP client. The value is tenant-scoped access to their business workflow and data. Private customers can add an authenticated custom connector by URL. A public listing is optional for this step; the operator must complete the release items before submitting one.

## Assessed directory checklist

| Check | Current assessment |
| --- | --- |
| Standard Streamable HTTP and OAuth | Implemented with Better Auth, CIMD/DCR, explicit issuer/audience/expiry and Stockroom scopes; local tests pass. Learner completed both client connections/sign-in; independent HTTP/OAuth checks pass. |
| Tool and tenant security | Verified company comes from auth, schemas exclude tenant selection; billing RLS and attack tests pass. Background imports/reports recheck entitlement. |
| Billing boundary | Test-only Stripe key check, signed raw-body webhook, recorded Checkout session lookup, event idempotency/order checks; server enforces company usage. No card inputs or embedded Checkout. Actual completed sandbox Checkout, active matching Pro subscription and stored event receipt verified read-only. |
| Tool descriptions/annotations | Usage is read-only; upgrade is an external write with admin scope. Inherited tools retain their annotations. Live tool review still required. |
| Widget portability | Six bundled MCP Apps resources; usage widget uses host styling and app.openLink. Local resource tests pass. Usage widgets render in both clients’ inspected Free-limit/Pro screenshots. Full touch-target and light/dark review remain unrecorded. |
| Confirmation and fallback | Report/import costs stated before sealed approval. Stripe URL elicitation has a plain-link fallback. Actual client support must be recorded. |
| Authentication test account | Plan below; account and private credential delivery pending. |
| Privacy policy and terms | Drafts below. Operator identity/contact, publication URLs and acceptance process pending. |
| Screenshots/demo | Capture list below. Both clients’ initial, limit and Pro screenshots inspected and present; public listing/demo materials still need the operator’s release review. |
| Public ChatGPT commerce setting | Implemented `CHATGPT_LISTING_MODE`; removes plan names, upgrade links/tool and billing page while retaining usage enforcement. Separate endpoint and public review pending. |
| Hosting/reliability | No additional cron slots used. Periodic outbox recovery/confirmation cleanup unavailable in Step 20; disclose and resolve before a production reliability claim. |
| Submission package | Product description, policies, account instructions and screenshot plan drafted. Portal verification, plugin package/metadata, policy hosting and submission are pending. |

## Public ChatGPT listing setting

The bootcamp private custom connector uses `CHATGPT_LISTING_MODE=false` so the learner can exercise test upgrades. For a public ChatGPT listing, deploy a separate, stable endpoint with `CHATGPT_LISTING_MODE=true` in `cloudflare.config.ts`'s plain-text binding. Do not point a public listing at the private billing-demo endpoint. The flag is a server setting, not client-controlled metadata; it suppresses `upgrade_plan`, plan names and upgrade URLs in usage output, and returns 404 from `/billing/upgrade`. The widget also hides billing controls. Limits continue to apply, including clear usage/reset messages. Do not advertise subscriptions in the listing text, screenshots, descriptions or prompts. Test the deployed listing endpoint separately before submitting. Creating that additional deployment is outside this build and may need its own resource/capacity decision.

## Reviewer account plan

1. Operator creates dedicated bootcamp reviewer accounts through the final endpoint's sign-up flow. No real customers, passwords, payment information or business records go into the repo.
2. Seed synthetic sales data for a dedicated reviewer company. Provide an admin account and a member account through the directory portal's private credential field only. Give enough existing entitlement for report review without requesting a purchase. Do not seed company IDs through an MCP tool input.
3. Reviewer instructions: connect by HTTPS URL using OAuth; query pending orders; view a quarterly dashboard; view company usage; request a report and verify explicit cost approval. Member billing changes must be refused. Provide an independently prepared second company for tenant isolation checks.
4. Operator records the tested client versions, availability period and support contact. Revoke/reset reviewer accounts after review, and do not disable their access during a pending review.

## Screenshot and demonstration plan

- Bootcamp: `claude.png` and `chatgpt.png`, each supported by evidence of both a reached usage limit and `get_my_plan` after a Stripe test upgrade. Use extra files such as `claude-limit.png`, `claude-upgraded.png`, `chatgpt-limit.png`, `chatgpt-upgraded.png` if one image cannot show both states clearly. Capture the limit in both clients before upgrading their shared company.
- Claude directory: prepare 3–5 PNGs at least 1,000 px wide, focused on the app response: usage, dashboard, report approval/status and order workflow. Crop private information. Follow the live portal's final specifications.
- Public ChatGPT package: capture only the separate listing endpoint's usage/dashboard/order flows, with plans, prices and payment promotion absent. Include listing icon/branding, representative prompts and a reliable reviewer walkthrough.
- Human checks: both light/dark themes, mobile width, readable labels/contrast, keyboard navigation, external-link handling and no nested scrolling. Record failures honestly.
- Defence/demo recording: learner explains one request through auth, tenant routing, billing meter and tool dispatch; shows the signed-webhook boundary and one cross-company test. Store only a shareable video link in NOTES.md.

## Privacy policy draft — operator must complete and publish

**Service:** Stockroom, operated by **[operator legal/display name]**. **Contact:** **[support/privacy contact]**. **Effective date:** **[publication date]**.

Stockroom uses account details, organization membership/roles, OAuth sessions and access grants to sign users in and restrict access to their company. It processes company sales records, product/policy documents, drafts, background imports, reports and usage counts to provide requested tools and dashboards. Stripe identifiers, subscription state and processed event IDs support billing. Stockroom never requests card numbers or payment secrets in chat; payment entry takes place on Stripe's pages. This bootcamp version accepts test-mode configuration only.

Cloudflare hosts the Worker, authentication database, caches, objects, queues and Workflows. Neon stores business and billing records. Stripe handles test Checkout and subscription events. The user's chosen MCP client receives requested tool output; its own terms and privacy policy govern its processing. The server holds no model subscription for ordinary tool execution. Optional automated eval scripts contact Anthropic only when the operator supplies credentials and explicitly runs them.

Access is scoped to a company and checked on requests and consequential background actions. Operational audit logs include company/user identifiers, request/trace IDs, action names, timestamps and outcome labels. They are designed to exclude tokens, card data, raw tool arguments and business text; human screenshots must also be cropped. The operator has not yet established a published retention period or automatic deletion schedule. Before a public launch the operator must document retention for every provider, backups and logs, provide a contact and working access/deletion request process, and test it. Until then, use synthetic bootcamp data only.

Users can disconnect the connector in their MCP client and request that the operator revoke access or delete data. Do not claim that disconnecting automatically deletes business, billing or provider log records. The operator must explain any records retained for security or legal obligations and the actual deletion timeline. Material policy changes will be published at **[privacy URL]** and communicated through **[operator channel]**.

## Terms draft — operator must complete and publish

Stockroom is a bootcamp demonstration for synthetic sales data. The current build uses Stripe test mode; test purchases create no live payment entitlement outside this demonstration. Free includes 20 monthly usage units, Pro 2,000 and Team 10,000, resetting at the first day of each UTC month. Ordinary dispatched tools use one unit; bulk imports use 10 and calendar-year reports use 25 per year requested (maximum three years through the tool schema). Reading usage, reviewing billing, checking job status and cancelling work do not consume company units. Request-rate and write-rate controls also apply independently. An accepted dispatch consumes its units even if downstream work later fails; automatic refunds and overage billing are not implemented.

Only company owners/admins may start Checkout; Stripe's verified subscription state governs paid access. Cancellation scheduled for period end retains access while Stripe reports active; immediate cancellation or a non-active/non-trialing state removes paid background access. Work already committed remains committed; queued/running work stops at its next entitlement check. Report publication still requires a current authorized manager's approval.

Users must have permission to access their company's data and approve consequential actions. They must not use the service to bypass another company's access controls or place real payment credentials in chat. Availability is not guaranteed by this demonstration; scheduled recovery is limited as disclosed above. The operator must set support procedures, acceptable use, cancellation/refund terms for any eventual live product, applicable jurisdiction, legal entity and public terms URL before selling or listing it as production-ready. These placeholders are release blockers.

## Sources reviewed

- [Claude submission](https://claude.com/docs/connectors/building/submission) and [pre-submission review](https://claude.com/docs/connectors/building/review-criteria).
- [OpenAI plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines#commerce-and-monetization) and [submission guide](https://developers.openai.com/plugins/deploy/submission).
- [Stripe Checkout sessions](https://docs.stripe.com/api/checkout/sessions/create) and [webhook signatures/delivery](https://docs.stripe.com/events/manage-webhook-endpoints).
- Repo build-mcp-app skill's `references/directory-checklist.md` was read without modification. Directory acceptance has not been requested or guaranteed.
