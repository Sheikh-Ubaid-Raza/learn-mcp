# Step 13 — Durable Jobs with Cloudflare Workflows

Live server: **https://learn-mcp-step-13.ubaidkamal62.workers.dev/mcp**

## Purpose

Stockroom's sales team wants a year-end report it can trust. Reading a year of paid orders, grouping them by month, product and customer takes longer than one tool call should, and the finished report must not reach the customer until a manager approves it. Step 13 turns that into a durable Workflow: the model starts a run and gets a report ID at once, polls the status, and a manager approves or declines it. The run survives a crash, a redeploy and a two-day wait without holding a request open.

## What we built and how

- **Migration `db/migrations/013_sales_reports.sql`** adds `sales_reports` in Neon, keyed by `(org_id, report_id)`, with a status check (`queued`, `running`, `waiting_for_approval`, `published`, `refused`, `failed`), an approval status (`pending`, `approved`, `declined`, `expired`), the JSONB summary, and timestamps. Row-level security is forced on `app.tenant_id`, and the least-privilege connector gets only SELECT/INSERT/UPDATE/DELETE.
- **`src/sales-reports.ts`** holds the database work and the small serializable values the Workflow saves between steps: insert/start/step updates, an idempotent `saveReportSummary`, `publishReportRow` (only from `waiting_for_approval`, so a replay cannot publish twice), refusal/failure updates that work even without a tenant session, `countReportOrders`, `readReportPage`, the pure `mergeReportPages`, status and approval-state readers, and `checkPublishAuthority`.
- **Paging is by order, not by line.** Each page query selects at most 250 orders with a CTE and joins their lines, so every order is wholly inside one page and monthly/customer order counts can be added without double counting. Every count and page uses the same `requestedAt` cutoff (`created_at <= snapshot`), so a retry sees the same orders even if new ones arrive.
- **`src/report-workflow.ts`** exports `GenerateSalesReport` (`WorkflowEntrypoint<Env, SalesReportParams>`). Its steps are `resolve-tenant`, `mark-running`, `count-orders`, `mark-reading`, `read-orders-page-N`, `merge-report`, `save-report`, `settle-before-approval` (`step.sleep` for 2 seconds), `await-approval` (`step.waitForEvent` for the `report-approval` event with a 7-day timeout), then `mark-expired`, `mark-invalid-approval`, `mark-declined` or `publish-report`. An outer catch marks the report failed and rethrows. Step names are fixed so a replayed run reuses saved results.
- **Three tools** in `src/index.ts`:
  - `start_sales_report` (write guard, insert the row, create the Workflow instance with the tenant envelope and report params, return the report ID at once).
  - `get_report_status` (read-only; own reports, or any report in the company for an owner/admin; overlays the Workflow instance status and error so an errored run is explained).
  - `approve_report` (owner/admin only; checks the DB state, sends the event, and the publish step re-checks the approver's admin role and the starter's membership).
- **Same Worker, same resources, no new Hyperdrive.** `cloudflare.config.ts` exports the Workflow class, binds it as `SALES_REPORT_WORKFLOW`, adds the step-13 D1/KV/queues, and reuses step 11/12's Hyperdrive config and Neon database because the account is at the free plan's 10-config limit. The `sales_reports` table sits beside the sales tables under the same RLS and connector role. When a graded step's Hyperdrive is deleted, create a dedicated step-13 config, set its ID in `cloudflare.config.ts`, and redeploy.
- **New resources:** D1 `learn-mcp-step-13-auth` (`f2f37e05-5738-440b-9d68-a274cdcfc843`), KV `learn-mcp-step-13-settings` (`abed24fc87054c82bd5a0c79451eb97e`), queues `learn-mcp-step-13-order-imports` (`e7f2d9f5af5e481aa2b022be9cce753c`) and `learn-mcp-step-13-order-imports-dlq` (`ade27f4b0fd64e07af497bbffc7ff1ad`). Hyperdrive `9d7e99f2ef6e42cc82a9749cb43b4f79` is shared, not new.

## How it works

1. The user asks for a report. `start_sales_report` validates the year, inserts a `queued` row in the signed-in company, creates `GenerateSalesReport` with `reportId`, `year`, `requestedAt` and the tenant envelope, and returns the report ID and run ID.
2. The Workflow re-resolves membership from D1 before doing anything. If the starter was removed, it marks the report refused and ends.
3. It marks the row running, counts the paid orders in one step, and fails clearly if the year needs more pages than the 500-page safety limit.
4. It reads pages in named steps and saves only small partial totals, then merges them into the 12-month summary, top five products and top five customers.
5. It saves the summary with an upsert and moves to `waiting_for_approval`, then sleeps briefly and waits for the approval event.
6. `approve_report` sends the event after checking the caller is still an owner/admin and the report is waiting. The publish step re-checks both people in D1 at that moment, publishes with a guarded update, and records the approver and note. Decline, expiry, an invalid event, a removed approver or a removed starter all end as refused with a plain reason.

## Test results

- `npm run typecheck` (`cf workers types && tsc`): **passed**, 0 errors.
- `npm test` (`vitest run`): **11 test files, 82/82 tests passed**. The new `test/sales-reports.spec.ts` has 14 tests: report IDs and approval payloads; paid-order count; paging with no dropped or duplicated orders and the same merged totals; the snapshot cutoff excluding later orders; idempotent save and single publish; decline and failure states; member/admin visibility; cross-company isolation; status formatting; and publish authority for a current admin, a removed/demoted approver and a removed starter.
- `npm run build` (`cf build`): **passed** (bundle 5,342.38 KB, gzip 1,269.00 KB).
- Deployed `learn-mcp-step-13` (version `9ac91ead-e809-49ea-8a39-47a153a13249`), upload 6,040.28 KiB / gzip 1,391.22 KiB. The Deploy output lists D1, KV, both Hyperdrive bindings, `ORDER_IMPORTS`, `SALES_REPORT_WORKFLOW`, the queues and `workflow: learn-mcp-step-13-sales-report`.
- `cf workflows list` shows `learn-mcp-step-13-sales-report` on `learn-mcp-step-13`, class `GenerateSalesReport`, with no instances yet.
- `/mcp` without a token answers **401**; the protected-resource metadata answers **200**.
- D1 migrations `0001`–`0002` applied locally and remotely; `cf d1 migrations list` reports no unapplied files. Neon migration `013_sales_reports.sql` applied to the shared production database.
- **Windows setup note:** run `npm install` once in PowerShell. Installing from WSL instead leaves Windows without the `.cmd` shims, so `npx cf` and `npx tsx` fail with "not recognized" until Windows npm installs them.

## What was and was not tested

- Tested automatically: all database and Workflow-helper functions above, including tenant isolation, idempotency, the snapshot cutoff and the publish authority re-check. Typecheck and production build pass. The Worker deploys and its Workflow binding is registered.
- **Not tested live:** a full `start_sales_report` → poll → approve run through Claude or ChatGPT, and the 7-day `waitForEvent` timeout. The Workflow class itself has no unit test (it needs the Workflows runtime), so the manual prompts below are the end-to-end proof. No screenshots or defence video yet.

## Manual test prompts

Sign in from Claude once so the company exists, then copy its `org_id`:

```text
npx cf d1 query f2f37e05-5738-440b-9d68-a274cdcfc843 --sql "SELECT id, name, slug FROM organization"
```

Seed the company's sales data with the owner connection string (use the `id` column). Reports need orders, not embeddings; the embed command is only needed if you also test search in this step:

```text
npm run db:seed:prod -- --org <your_org_id>
npm run embed:prod -- --org <your_org_id>
```

**Claude** (start, poll, review, approve):

```text
Start a 2026 year-end sales report, poll get_report_status until it is waiting_for_approval, show me the totals and top products, then approve it and confirm it is published.
```

**ChatGPT** (a second company in a private/incognito window; test the decline path):

```text
Start a 2026 sales report, wait until it is waiting_for_approval, then decline it with the note "test decline" and confirm it ends as refused.
```

## Practice questions

Not attempted yet; answer the fifteen in the README before opening its answers, then add the one-line result here (for example `Practice: 1 C, 2 B, 3 A, …`).

## Reflection

- **What I learned:** A durable job is not one long call but a sequence of small, named steps whose results are saved. Naming steps predictably and making every write idempotent is what makes a redeploy or a retry safe, and a wait for approval belongs in `step.waitForEvent`, not in a loop.
- **What was hard and how I got past it:** Keeping the report stable while it pages through a changing sales table, without double counting orders or lines. Selecting whole orders per page and passing one snapshot cutoff through the count and every page fixed it, and making the publish update conditional on `waiting_for_approval` made replay safe.
- **What I will learn next on my own:** How MCP Tasks (step 14) let the model check and interact with a Workflow without building a custom status tool, and how an Events extension (step 15) would notify the user when a report is ready instead of polling.
