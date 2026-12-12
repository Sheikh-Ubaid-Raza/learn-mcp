# Step 06 — Production Data Tools on Neon

Live server: **https://learn-mcp-step-06.ubaidkamal62.workers.dev/mcp**

## What this step adds

Step 05 proved the schema was normalized. This step makes the same sales server safe to put in front of paying companies:

- **Hyperdrive** pools the Worker's Postgres connections to the `step-06` Neon branch, so the Worker never holds a connection string and never opens a raw connection per request.
- **Row-level security (RLS)** is enabled and forced on every business table (`customers`, `categories`, `products`, `orders`, `order_items`) with `USING` and `WITH CHECK` against `current_setting('app.tenant_id', true)`.
- **One tenant transaction per tool call**: `forTenant(connectionString, orgId, fn)` opens a transaction, runs `set_config('app.tenant_id', $1, true)` with the company from the verified token, runs the tool's queries and commits. The setting is transaction-local, so a pooled connection cannot carry one company's context into another company's request.
- **A least-privilege connector role** (`stockroom_connector`): `LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE`, reads all tables, writes only the five business tables, cannot `CREATE` in `public` and cannot `TRUNCATE` (RLS does not cover `TRUNCATE`). The password is never in a migration or in Git: it is set once by the owner with `ALTER ROLE ... PASSWORD` and lives only in the git-ignored `.env`/Hyperdrive config.
- **`list_orders`**: cursor pagination on `(order_date, order_id)` with filters for date range, customer, product and status, plus a per-page summary and `nextCursor`.
- **`get_sales_summary`**: paid revenue grouped by month, product or customer, with bounded rows and a note when the shown rows are less than the total.
- **`create_order`**: one transaction that checks the customer and products belong to this company, copies the current catalog price into `order_items.unit_price`, and returns the new order and total. Every "not found" is the same message whether the row is missing or belongs to another company, so the wording cannot be used to probe for other companies' IDs.
- **Migrations 005–007**: production indexes, the connector role, and the RLS policies.

The server keeps the step 05 tools (`describe_schema`, `answer_business_question`, `compare_designs`, `list_company_members`) and wires every business tool through the same tenant transaction.

## Production setup (this fork)

- Worker `learn-mcp-step-06`, built and deployed with the Cloudflare CLI (`cf`) and the Cloudflare Vite plugin; `compatibility_date` 2026-12-10.
- D1 `learn-mcp-step-06-auth` holds Better Auth data only (migration `0001_better_auth.sql` applied).
- Neon: branch `step-06` created from `step-05`, and `step-06-dev` created from `step-06` for local work. Migrations 001–007 are applied on both; the demo dataset (16 orders for `org_demo_stockroom`) is present and RLS is forced on all five business tables.
- Hyperdrive config `learn-mcp-step-06` points at the `step-06` branch with the connector role, and **query caching is disabled** (a cache keyed on SQL text cannot see the company set for the transaction).
- `BETTER_AUTH_SECRET` is set as a Worker secret with `cf deploy --secrets-file`; it is not in Git.
- Local files that hold secrets or connection strings (`.dev.vars`, `.env`, `.env.neon`, `.secrets`) are git-ignored, and `hyperdrive.json` (used to create the config) was deleted after creation.

## Tests and what they proved

`npm run typecheck` passes (`cf workers type && tsc`). `npm test` runs 19 tests in 3 files, all passing:

- `test/migrations.spec.ts` — migrations apply in order, the 3NF schema is intact, pagination and filters work, the summary totals are right (14 paid orders, 4463.00), `create_order` writes the order and its lines in one transaction and copies the catalog price, and missing customer/product return one identical message.
- `test/rls.spec.ts` — RLS is enabled **and forced** on every business table; the connector role has no `BYPASSRLS`, no `TRUNCATE` and no `CREATE` on `public`; the data matrix (as company A, against every table and every tool route) never sees company B's marker customer, product, order or order lines; a write for company B is refused by `WITH CHECK`; a connection with no tenant set sees nothing (fails closed); and the query check runs the same tools as a test role that **bypasses RLS** and still sees no company B rows, which proves the queries themselves filter on `org_id`.
- `test/server.spec.ts` — the server registers the 7 tools and keeps the Better Auth + role checks.

### Planted bugs (planted, run, reverted)

| Planted bug | Which check caught it | Result |
| --- | --- | --- |
| `customers` policy changed to `WITH CHECK (true)` | Data matrix (the "write for another company is refused" step) | `rls.spec.ts` failed as expected, then passed again after reverting |
| `list_orders` query with no `org_id` in `WHERE` | Query check (runs tools as a role that bypasses RLS) | Data matrix still passed (RLS hid the rows), query check failed as expected, then passed after reverting |
| `forTenant` without `set_config('app.tenant_id', ...)` | Matrix assertion that company A sees its own 16 orders (fails closed: 0 rows) | `forTenant` returned 0 rows with the bug on the real `step-06-dev` branch and 16 after reverting |

The third bug is the one the data matrix cannot catch on its own: RLS still hides the other company, so only a check of the SQL (or an assertion that the company sees its own rows) shows the missing filter.

## End-to-end status

- Deployed and reachable: `GET /` returns 200, OAuth discovery at `/.well-known/oauth-protected-resource` returns 200 with the `/mcp` resource, and `POST /mcp` without a token returns 401.
- Hyperdrive → Neon connectivity was verified with the same connector credentials Hyperdrive stores (16 demo orders visible under RLS on `step-06`).
- **Still to do in a client (manual):** connect Claude and ChatGPT, page through orders, create an order, and save `claude.png` / `chatgpt.png`. This account's own company must be seeded once after sign-up: `npm run db:seed:prod -- --org <your_org_id>` (reads the git-ignored `.env.neon`).

## Manual test prompts

Claude:

1. `List my 5 most recent orders, then use the cursor to show the next 5.`
2. `What was my paid revenue by month this year, and which product earned the most?`
3. `Create a pending order for cust_01 on 2026-12-10 with 2 of prod_printer and 5 of prod_paper. Show me the total first, then create it.`

ChatGPT:

1. `Page through my orders 5 at a time. After each page, tell me the page total and whether another page exists.`
2. `Summarize paid revenue by customer, top 5 only, and tell me exactly how much of the total those 5 rows cover.`
3. `Create an order for a customer ID that does not exist and explain the error. Then create a valid one for cust_02 and confirm it appears in list_orders.`

## Reflection

- **What I learned:** that forcing RLS on the table owner makes the tenant setting the single gate every path must pass, so `forTenant` becomes the one place to get right instead of every `WHERE` clause.
- **What was hard and how I got past it:** the Neon owner role has `CREATEROLE` but cannot alter the `SUPERUSER` attribute, so the role migration failed until I dropped `NOSUPERUSER` from the `ALTER ROLE` and left creation without it; I found this by testing the statements one at a time against the branch.
- **What I will learn next on my own:** how the step 07 tenant router keeps the same `forTenant` contract while adding dedicated databases for enterprise companies.
