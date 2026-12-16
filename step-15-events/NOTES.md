Live MCP URL: https://learn-mcp-step-15.ubaid-stockroom.workers.dev/mcp

# Step 15 — Events

## Purpose and implementation

Stockroom managers can hear about committed orders and monthly sales targets instead of repeatedly asking whether anything changed. This step retains Step 14's authentication, tenant routing, tools, widgets, imports, Workflow and Tasks, then adds the MCP Events extension and `list_recent_events`.

- `order.created` contains the order ID, total and customer name (at most 200 characters). It contains no email, phone, address or full customer record. Names are explicitly untrusted data. `sales.threshold_reached` contains month, paid sales total and configured threshold. Calendar months use the order date; pending and refunded orders do not count. The target uses the existing `update_company_settings` tool and defaults to 1000.
- `create_order`, `submit_draft` and queued imports write an event outbox row inside the SAME tenant transaction as the order and lines. A rollback removes both. The existing draft/import order ID prevents duplicate orders; a unique company/deduplication key prevents duplicate events. A transaction-scoped advisory lock serializes Step 15 order commits for a company so simultaneous orders cannot both miss a threshold or produce an out-of-order replay cursor. Earlier Workers remain unchanged and do not emit Step 15 events.
- The additive `015_events.sql` migration creates only a new table, index, sequence, RLS policy and connector grants. Existing Neon tables and earlier Cloudflare resources are preserved. Both Hyperdrive bindings reuse Step 14's config `f8249994bfba4d7e846e3937fb5c921e` and its existing shared Neon database, including inherited shared routing for the enterprise binding. No new Neon branch or Hyperdrive config is created, per the resource-limit instruction.
- A scheduled service reads Step 15's D1 tenant registry every minute and publishes pending outbox rows to `learn-mcp-step-15-events`. It has no user-facing tool and cannot create orders or approve reports. Queue failure leaves the committed outbox row pending. Rows without a delivery acknowledgement become eligible again after two minutes, so queue retry exhaustion does not silently lose an event. A busy company is processed in pages of 100. Slow receivers affect the consumer, not order creation. This bootcamp implementation retains event history; production should add a deliberate retention policy and monitor pending backlog.
- Every queued event carries `orgId`, `userId`, `requestId` and its stable UUID. The consumer reloads the actual row through RLS and checks the envelope against it. It rechecks the originating member, then the company Durable Object rechecks each subscriber's current membership immediately before delivery. Removing a subscriber drops their subscription. Event receipt never authorizes a subsequent order, report or approval.
- Subscriptions and last delivered threshold IDs live in a NEW company-scoped `CompanyEvents` Durable Object named `org:<orgId>`. This is the README's company-object alternative: one place finds all company subscribers without a separate user index. Step 11's `UserState` still holds drafts/rate limits. The SQL outbox's unique monthly key is the transactional threshold deduplication ledger; the object records successful threshold delivery. One threshold alert per company/calendar month is intentional, even if the target later changes.
- `events/list`, `events/poll`, `events/subscribe`, `events/unsubscribe` use the standard Beta extension on MCP 2026-07-28. Poll and webhook are advertised; push is not advertised. Poll is stateless and a null cursor starts now. Cursors are company-bound and stable IDs let receivers ignore replays. Fallback `list_recent_events` starts with recent history and accepts its returned cursor for subsequent calls. Poll/push/webhook are alternatives in the specification, not three mandatory modes: a long-lived push request is less suitable for this stateless serverless deployment.
- Webhook subscriptions expire within one hour, are limited per member/company, and use a deterministic ID scoped to company, member, event name, empty arguments and callback URL. Every endpoint must echo a signed verification challenge before activation. Each delivery uses Standard Webhooks HMAC-SHA256 headers and the client-provided signing secret, stored only in protected Durable Object storage. The object records successful `(subscription,eventId)` deliveries and retries failed ones with the same event ID. At-least-once delivery still means the receiver must deduplicate after an accepted POST whose acknowledgement was lost.
- Webhooks accept only HTTPS on OpenAI/ChatGPT-owned callback domains, port 443, without embedded credentials/fragments/IP literals. A/AAAA addresses are rechecked before every attempt; private, loopback, link-local and metadata addresses are refused. Redirects are never followed. Arbitrary third-party webhook domains are deliberately refused; extending the allowlist requires reviewing its DNS ownership and SSRF protection. No webhook secret is printed, logged or stored in Git.

## Account and deployment

The learner identifies this as the third Cloudflare account: `b0426decb223714368d1564836ee0c76`, subdomain `ubaid-stockroom.workers.dev`. Its CLI profile is historically named `second-account`; that label is not an account number. The learner confirmed `cf whoami` and account identity in their terminal. The sandbox's account API request failed with `fetch failed`; no alternate network route or escalation was used.

Only Step 15's D1 database, settings KV, three queues, Workflow and Durable Objects are created. Step 14's Hyperdrive is read/reused without changes. Older accounts are untouched. Newly generated Better Auth secrets are in ignored `.dev.vars` and `.secrets`. Owner-only migration/seed credentials were reused via scripts into ignored `.env.neon` without displaying their contents.

Deployment: completed in the learner's terminal on December 16, 2026; live MCP 401, login 200, OAuth resource discovery 200 and issuer metadata 200 verified. The first immediate check returned 404; the read-only follow-up passed.

Resource IDs: D1 ec372278-67e4-4f8d-8110-7414d4490449; KV 061d4d35cb704ad9992a530f5f710400. Deployment version e990579d-466b-4a83-b239-4014387fdd4b; startup 111 ms; uploaded gzip 1619.53 KiB.

Applied D1 migrations `0001_better_auth.sql` and `0002_tenants.sql` locally first, then remotely. The shared Neon migration command applied exactly `015_events.sql`; the prior 14 migrations were already recorded. Deployment registered `CompanyEvents` and `UserState`, the three queue consumers/producers, the one-minute schedule and `learn-mcp-step-15-sales-report` Workflow. The terminal verifier confirmed the resource and issuer metadata point to THIS Step 15 host.

Final Git audit: `git status` shows only Step 15 additions; no tracked earlier-step or bootcamp files changed. `git check-ignore` confirms `.dev.vars`, `.env.neon`, `.secrets`, Hyperdrive request files and private-key patterns are ignored. A script checked Git-visible files against known local credentials without displaying them: zero private environment files, zero credential matches and zero private keys. No temporary credential files remain, and nothing was committed or pushed.

The resumable `npm run setup:prod` script first checks `cf whoami` and the approved account, pins `CLOUDFLARE_ACCOUNT_ID`, runs typecheck/tests/build, creates or reuses ONLY Step 15 resource names, writes config IDs, applies D1 migrations locally before remotely, runs additive Neon migrations, rechecks the account immediately before deployment and verifies public endpoints. It never seeds company data, deletes resources, commits or pushes. Run it in the learner's terminal if the sandbox remains blocked.

## Verification and limits

Validation: npm run typecheck passed; npm test passed 106/106 tests in 13 files with zero unhandled errors (50.50 seconds); npm run build passed (866 modules, main bundle 1,504.32 kB gzip). These were run in the learner's terminal on December 16, 2026 because the sandbox could not run tsx.

The sandbox attempt at `npm run typecheck` failed in the tsx pre-script with `uv_os_get_passwd ENOMEM`, before TypeScript ran. Terminal checks identified and corrected the missing binding, optional metadata parsing and outdated test mock API. Negative assertions now run inside the Durable Object context so expected rejections are caught at their source; the full rerun passed cleanly. Setup then stopped before resource creation because `cf auth activate` rejects `--profile`; that invocation now uses the required positional profile. The `--skip-checks` resume flag avoids repeating the completed validation when only provisioning needs to resume.

New tests exercise atomic order/outbox rollback, one monthly threshold, pending-order exclusion, idempotent retries, RLS without a SQL company filter, cross-company cursors, stable replay IDs, outbox recovery after Queue failure, webhook URL/IP policy and signature verification. Workers-runtime tests exercise real Durable Object storage, subscriber removal, duplicate delivery, retry after HTTP 503, and authenticated modern event discovery. The inherited cross-tenant and report approval/removal tests remain required.

Not yet tested: deployed authenticated event generation, actual ChatGPT webhook subscription/receiver behavior, Claude/ChatGPT widget rendering, local MCP Inspector, manual seeding and embeddings, screenshots, and the learner's project defence. These remain manual evidence; automated mocks do not establish live host support.

Webhook transport limitation: the implementation validates DNS immediately before `fetch`, but Workers `fetch` resolves the destination again rather than pinning the validated IP. The Beta specification asks for IP pinning. The restrictive OpenAI/ChatGPT-owned domain allowlist prevents arbitrary customer-controlled webhook hosts from using that gap; this is not a general-purpose, fully specification-hardened webhook transport. Do not expand the allowlist without solving IP pinning or using a reviewed egress gateway. Native ChatGPT delivery still needs the manual check below.

Client support checked December 16, 2026: the public matrix lists ChatGPT webhook support and no Events mode for Claude web/Desktop. Many implementations track earlier drafts; do not claim native delivery without observing it. The fallback works independently of native Events support. Sources: [Events overview](https://modelcontextprotocol.io/extensions/events/overview), [Beta specification](https://github.com/modelcontextprotocol/ext-events/blob/main/specification/beta/events/events.mdx), [client matrix](https://modelcontextprotocol.io/extensions/client-matrix).

## Manual setup and tests

1. After deployment, connect the top `/mcp` URL in Claude and ChatGPT Plugins, sign up and authorize. To create a second company, sign up with another email in an incognito browser window and reconnect under that company.
2. In the THIRD account's D1 dashboard, open `learn-mcp-step-15-auth` and run:

   ```sql
   SELECT id, name, slug FROM organization ORDER BY name;
   ```

3. Copy the company ID. Seed that company's inherited demo sales (repeat for the second company). Embeddings are optional for inherited semantic policy/product search; Events do not require them.

   ```powershell
   cd C:\mcp-apps\learn-mcp\step-15-events
   $orgId = 'paste-your-organization-id'
   npm run db:seed:prod -- --org $orgId
   npm run embed:prod -- --org $orgId
   ```

4. Claude: “Create a paid order dated 2032-01-02 for an existing customer: two printers. After a minute, list recent events and show the matching order.created event.”
5. ChatGPT: “Set the monthly sales threshold to 300. Create a paid order for two printers on 2032-02-02, then check sales.threshold_reached and offer a report task.”

   Use a month without existing paid orders, or choose a threshold just above its current paid total. Targets trigger on a paid ORDER crossing the target, not when only changing settings. An explicit user request to create an order supplies authorization; follow any company playbook sign-off before writing.
6. If ChatGPT offers native webhook subscription, subscribe to `order.created` before creating another order; confirm the host receives it. If it does not offer the extension, use `list_recent_events` and record the observed limitation. Save/carry its cursor to request only subsequent events. From company B, verify company A's order/event IDs and cursor do not reveal any data.
7. Example event-to-task/widget flow: receive/read `sales.threshold_reached`; ask the manager whether to investigate; on approval call `generate_sales_report` (or `start_sales_report` fallback), then use the inherited report-status widget. The event informs the model; it never starts work or approves publication on its own.
8. Save cropped `claude.png` and `chatgpt.png` from THIS step. Record the required defence (up to five minutes): working server, one tool end to end, one tenant-isolation decision and one change you made. Add your video link here: **pending learner recording**.
9. Review in GitHub Desktop; commit `step-15: add tenant-scoped MCP Events and transactional outbox`, create tag `step-15-done` from History and Push origin. Update the existing submission form with this URL after manual tests pass. No Git work has been performed by the agent.

## Reflection drafts — rewrite in your own words after testing

Learned — Writing an event in the order's transaction makes a notification describe something that actually committed.
Hard — A successful Queue send is not the same as a delivered event; the outbox acknowledgement and subscriber deduplication handle different failure points.
Next on my own — I will observe ChatGPT's native subscription behavior and explain how I would monitor and expire a growing outbox safely.
