# Step 12 — Background Work with Queues

Live server: **https://learn-mcp-step-12.ubaidkamal62.workers.dev/mcp**

## Purpose

Let Stockroom's new customers bring their order history with them. A CSV import can be thousands of rows, far too much for one tool call, so the server queues the work, answers at once with an import ID, and a queue consumer writes the orders in the background. Bad rows are reported with a reason, retries are safe, and messages that keep failing end up in a dead-letter queue instead of disappearing.

## What we built and how

- **`src/order-imports.ts`**: the whole import feature in one module: CSV parsing (quoted fields and blank lines handled), header and size checks, row validation, message building, the idempotent consumer, the dead-letter consumer, and the status query.
- **Two tools**:
  - `bulk_import_orders` takes CSV text plus an optional `sourceName`, checks the header is exactly `customer_id,order_date,product_id,quantity,status`, enforces at most 1,000 rows and 200,000 characters, writes an `imports` row for the signed-in user, splits the rows into messages of 50, and returns the `importId` immediately.
  - `get_import_status` reads the signed-in user's five most recent imports (or one by `importId`) and returns rows done, failed and pending, whether the import is finished, the refusal reason, and up to five failed rows with their reasons.
- **Database**: migration `012_order_imports.sql` adds `imports` and `import_rows` in Neon. Both carry `org_id`, have row-level security forced on `app.tenant_id`, and get the same least-privilege connector grants as the sales tables. `import_rows` has a primary key of `(org_id, import_id, row_no)`, so the counters are counted from outcomes, never incremented.
- **Idempotent writes**: `orderIdForImportRow(importId, rowNo)` gives every row a stable order id. `createOrder` already reads an existing order back for a supplied id, so a message delivered twice finds the same order instead of creating a second one. A structural or validation failure is recorded in `import_rows` with a reason; a transient database error is thrown, which retries the whole message and rolls back its transaction.
- **Queue**: `learn-mcp-step-12-order-imports` is bound as producer (`bindings.queue`) and consumer (`triggers.queue`) in the same Worker. The consumer takes up to 10 messages per batch, waits at most 5 seconds to fill a batch, retries each message 3 times, then sends it to `learn-mcp-step-12-order-imports-dlq`.
- **At-least-once safety**: each message is acknowledged alone, so one bad message retries without re-running its neighbours. The DLQ consumer records its rows as failed with a reason and finishes the import, so a dead-lettered import never waits forever. Its update never overwrites a row that already succeeded.
- **Authority at run time**: every message carries the step 7 tenant envelope (`orgId`, `userId`, `requestId`). The consumer re-checks membership and role in D1, then refuses the import with a reason if the user was removed or demoted. It also refuses if the envelope user does not match the user who created the import.
- **Status is per user**: `get_import_status` filters on `org_id` and `created_by`, so a colleague cannot read another user's failed rows.
- **CSV shape**: one order per row, one product line per order. An empty `status` means `pending`; otherwise it must be `pending`, `paid` or `refunded`. `order_date` must be a real `YYYY-MM-DD` date and `quantity` a whole number from 1 to 1,000.

### How `bulk_import_orders` would change with MCP file uploads

Today the CSV travels as text in the tool call, so it passes through the model's context and must stay small (the 1,000-row / 200,000-character limit). When clients support the MCP File Uploads extension, the tool should return a pre-signed upload target instead, for example an R2 object keyed `org:<orgId>:imports/<importId>.csv`, and the client would upload the bytes directly. The server would then read the object in the queue consumer, keep the same `imports`/`import_rows` idempotency, and could raise the row limit without growing the model's context. The tool would still return the import ID at once and `get_import_status` would be unchanged.

## How it works

1. The signed-in user calls `bulk_import_orders`. The tool parses the CSV, rejects a bad header or oversized file with a clear error, and records a new `imports` row as `queued`.
2. It builds one message per 50 rows, wraps each in the tenant envelope, sends the batch to `ORDER_IMPORTS`, and returns the `importId`.
3. The Worker's `queue()` handler resolves the tenant from the envelope, re-checks membership and role, and opens one tenant transaction through the step 7 router (so RLS applies).
4. Inside the transaction it checks the import belongs to the company and was created by that user, marks it `processing`, and writes each valid row with `createOrder` using the derived order id. Invalid or missing customer/product rows are recorded as failed with a reason.
5. It recounts the outcomes and marks the import `completed` when every row has an outcome, otherwise `processing`.
6. Each message is acknowledged on success. A transient failure retries that message after 10 seconds; after 3 retries it goes to the DLQ consumer, which records its rows as failed and finishes the import.
7. `get_import_status` reads the counters and the first few failure reasons, so the model can tell the user exactly what to fix.

## Test results

- `npm run typecheck` (`cf workers types && tsc`): **passed** (0 errors).
- `npm test` (`vitest run`): **10 test files, 68/68 tests passed**. The new `test/order-imports.spec.ts` has 9 tests: CSV/header/size/row validation, good rows saved with bad rows recorded, the same batch processed twice without a duplicate order, five-row batches completing in order, another company unable to read or process the import, a message from a different user refused, a removed user refusing the remaining batch, and the DLQ recording its rows without overwriting a done row. The Postgres project now runs its PGlite files sequentially (`fileParallelism: false`) because several PGlite databases starting at once exceeded the hook timeout on this machine.
- `npm run build` (`cf build`): **passed** (bundle 5,309.86 KB, gzip 1,260.92 KB).
- Deployed `learn-mcp-step-12` (version `24b52923-6aec-4471-b679-544ae65ede9e`), upload 6,008.53 KiB / gzip 1,383.47 KiB. The Deploy output lists the KV, D1, both Hyperdrive bindings, the `ORDER_IMPORTS` producer, the main consumer and the DLQ consumer.
- `/mcp` without a token answers **401** with `WWW-Authenticate: Bearer` and the protected-resource metadata URL; the metadata loads with **200**.

## End-to-end status

- D1 `learn-mcp-step-12-auth` (`38f4cd62-ebd4-408d-a100-f07d03f097a7`) created; migrations `0001`–`0002` applied locally and remotely. `cf d1 migrations list` reports no unapplied files.
- KV `learn-mcp-step-12-settings` (`cd24de02f4264ba8b39ce1300525e262`) created.
- Queues created: `learn-mcp-step-12-order-imports` (`ae4cf5fec1264018ab9f4f95cf782a30`) and `learn-mcp-step-12-order-imports-dlq` (`010eef72294b49c6b4df568287c779c2`). Both have the `learn-mcp-step-12` consumer; the main queue points at the DLQ. `cf queues consumers list` confirms batch size 10, max retries 3 and a 5-second wait on both.
- Neon migration `012_order_imports.sql` applied to `neondb_step11_dev` and `neondb_step11`; re-running `npm run db:migrate` and `npm run db:migrate:prod` reports all migrations already applied.
- **Hyperdrive free-plan limit:** the account already holds 10 configs (steps 6–11), the Workers Free cap. Step 12 reuses step 11's Hyperdrive config (`9d7e99f2ef6e42cc82a9749cb43b4f79`) and its Neon database (`neondb_step11`), so the import tables live beside the sales tables under the same RLS and connector role (`stockroom_connector_step11`). This keeps every earlier step live; it does not create a separate Step 12 database. When a graded step's Hyperdrive is deleted, create a dedicated Step 12 config and database, set its id in `cloudflare.config.ts`, and redeploy.
- `.dev.vars` (new `BETTER_AUTH_SECRET`), `.env`, `.env.neon` and `.secrets` are git-ignored; `git check-ignore` confirms none can be committed, and no secret was written to a tracked file or printed. `BETTER_AUTH_SECRET` was generated fresh for this step and uploaded with `cf deploy --secrets-file .secrets`; the Neon connector password was reused with the shared database, so no new role or password was needed.
- Pending by hand: connect from Claude and ChatGPT so the company exists, seed it, take `claude.png` and `chatgpt.png`, record the defence, commit, tag and push.

## Manual test prompts

Sign in from Claude once so the company and its `tenants` row exist, then read the `org_id` from the new D1 database:

```text
npx cf d1 query 38f4cd62-ebd4-408d-a100-f07d03f097a7 --sql "SELECT id, name, slug FROM organization"
```

Seed that company's demo sales data with the owner connection string (use the `id` column):

```text
npm run db:seed:prod -- --org <your_org_id>
```

**Claude** (start an import with good and bad rows, then poll the status):

```text
Use bulk_import_orders with this CSV (keep the header exactly):
customer_id,order_date,product_id,quantity,status
cust_01,2026-12-13,prod_paper,4,paid
cust_02,2026-12-13,prod_boxes,2,pending
cust_03,2026-02-30,prod_labels,3,paid
cust_04,2026-12-13,prod_missing,1,paid
cust_05,2026-12-13,prod_tape,not-a-number,refunded

Then wait a few seconds and call get_import_status with the importId until finished is true. Tell me how many rows were saved, which rows failed and why.
```

**ChatGPT** (second company, signed in through a private/incognito window with its own seeded company):

```text
Use bulk_import_orders with this CSV:
customer_id,order_date,product_id,quantity,status
cust_01,2026-12-13,prod_scanner,1,paid
cust_02,2026-12-13,prod_labels,0,paid

Then poll get_import_status until finished is true. Show me the saved row and the failed row with its reason.
```

Optional queue backlog check (queue IDs, not names, for metrics):

```text
npx cf queues metrics get ae4cf5fec1264018ab9f4f95cf782a30
npx cf queues metrics get 010eef72294b49c6b4df568287c779c2
```

**Remove a member mid-import (optional manual proof):** start a longer import, remove the user who started it from the company before the remaining batches run, then check that `get_import_status` shows `refused` with the membership reason. The automated version of this is in `test/order-imports.spec.ts`.

## Practice questions

Not attempted yet; answer the fifteen in the README before opening its answers, then add the one-line result here (for example `Practice: 1 B, 2 D, 3 A, …`).

## Reflection

- **What I learned:** A queue is a promise to do the work later, so the design has to survive the message arriving twice, arriving after the user has lost access, and never arriving at all. Stable row ids, outcome rows counted as the source of truth, and a DLQ consumer turned those three cases into ordinary status the model can explain.
- **What was hard and how I got past it:** Making the import safe to retry without double counting or double writing. Deriving the order id from `(importId, rowNo)` and counting from `import_rows` instead of incrementing counters fixed it, and running the tests with PGlite forced me to serialize the Postgres test files so the suite fit the hook timeout.
- **What I will learn next on my own:** How Workflows (step 13) differ from Queues when the job is one ordered sequence with waits, and how Tasks (step 14) let the model check a long-running job without polling the queue itself.
