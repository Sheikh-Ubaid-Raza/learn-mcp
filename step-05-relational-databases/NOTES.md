# Step 05: Relational Databases and Normal Forms with Neon

**Live `/mcp` URL:** `https://learn-mcp-step-05.ubaidkamal62.workers.dev/mcp`

## Purpose
Replace the Workers KV notes store with a real business database in Neon Postgres while keeping Better Auth and sign-in data in Cloudflare D1. Take a messy flat sales spreadsheet (`staging.flat_sales`) through First, Second, and Third Normal Form (1NF, 2NF, 3NF) via numbered SQL migrations, enforce multi-tenant composite keys (`org_id` in every PK and FK), and expose the normalized data through three read-only MCP tools powered by fixed, parameterized SQL.

## What We Built & How
- **Dedicated Cloudflare & Auth Setup (`wrangler.jsonc`, `migrations/0001_better_auth.sql`):**
  - Created D1 database `learn-mcp-step-05-auth` (`fe1530b6-a33b-42e2-a8ed-c9a9b91bdee0`, bound as `DB`) for Better Auth only, and removed the `NOTES` KV namespace binding.
  - Applied `0001_better_auth.sql` to both local and remote D1, set `BETTER_AUTH_SECRET` as a Wrangler secret (and in git-ignored `.dev.vars`).
- **Neon Postgres Driver & Migration/Seed Scripts (`src/db.ts`, `scripts/migrate.ts`, `scripts/seed.ts`):**
  - `src/db.ts` wraps `pg.Client` (`node-postgres`) and attaches `client.on("error", ...)` to every client so dropped connections are logged instead of crashing the Worker.
  - `scripts/migrate.ts` (`npm run db:migrate`) applies `db/migrations/*.sql` in sorted order inside transactions and records each filename in `schema_migrations`.
  - `scripts/seed.ts` (`npm run db:seed -- --org <org_id>`) idempotently copies the Stockroom demo sales dataset from `org_demo_stockroom` into your signed-in company's `org_id`.
- **Numbered SQL Migrations (`db/migrations/`):**
  - `001_staging_flat_sales.sql`: Loads 19 flat sales rows into `staging.flat_sales` with deliberate anomalies (multi-product comma-separated cells, inconsistent customer cities for Karachi Foods, and changing catalog prices for Thermal Receipt Printer).
  - `002_1nf_atomic_cells.sql`: Normalizes to **1NF** (`staging.sales_1nf`), splitting multi-product cells into atomic rows.
  - `003_2nf_no_partial_dependencies.sql`: Normalizes to **2NF** (`staging.orders_2nf`, `staging.products_2nf`, `staging.order_items_2nf`), removing partial dependencies on the composite key `(order_id, line_no)`.
  - `004_3nf_normalized_schema.sql`: Normalizes to **3NF** (`customers`, `categories`, `products`, `orders`, `order_items`), removes transitive dependencies, enforces `NOT NULL`, `CHECK`, and `UNIQUE` constraints, includes `org_id` in every PK and FK, keeps `order_items.unit_price` as a deliberate copy of the sale price, and seeds `org_demo_stockroom`.
- **Read-Only MCP Tools (`src/sales-queries.ts`, `src/index.ts`):**
  - `describe_schema`: Returns the 5 normalized tables, columns, primary keys, and foreign keys (no sample rows).
  - `answer_business_question`: Enum of 10 named business questions (`monthly_revenue`, `top_products`, `best_customers`, `revenue_by_category`, `revenue_by_city`, `average_order_value`, `repeat_customers`, `order_status_breakdown`, `price_drift_check`, `recent_orders`) backed by fixed, parameterized SQL scoped to `caller.orgId`.
  - `compare_designs`: Compares `staging.flat_sales` against the 3NF tables across 4 scenarios (`customer_cities`, `product_prices`, `multi_product_cells`, `category_revenue`).
  - Kept `list_company_members` (admin-only D1 check) from Step 04.

## How It Works (1NF → 2NF → 3NF Walkthrough)
1. **Unnormalized (`staging.flat_sales`):** One row per spreadsheet line, repeating customer name/email/city and product name/category/catalog price, plus two rows (`ord_1002`, `ord_1006`) packing multiple products into one cell.
   - *Update anomaly:* Updating `Karachi Foods`'s city on `ord_1010` to `Lahore` left earlier rows saying `Karachi`.
   - *Insert anomaly:* You cannot add a new product or category without a fake order.
   - *Delete anomaly:* Deleting `ord_1007` would erase the only record of that line's details.
2. **1NF (`staging.sales_1nf`):** Rule: one atomic value per cell, no repeating groups. Splitting `product_id`, `product_name`, `category_name`, `catalog_price`, `quantity`, and `unit_price` with `regexp_split_to_array` gives every order line its own row keyed by `(order_id, line_no)`.
3. **2NF (`orders_2nf`, `products_2nf`, `order_items_2nf`):** Rule: every non-key column must depend on the *whole* composite key `(order_id, line_no)`. Order/customer columns depend only on `order_id`, and product columns depend only on `product_id`, so they move to their own tables. `unit_price` stays on `order_items_2nf` as a deliberate copy at the time of sale.
4. **3NF (`customers`, `categories`, `products`, `orders`, `order_items`):** Rule: no transitive dependencies (no non-key column depends on another non-key column). Customer details move out of `orders` into `customers`; category names move out of `products` into `categories`. Every table has `org_id` in its primary key and foreign keys so no row can ever reference another company's row.

```mermaid
erDiagram
    customers {
        text org_id PK
        text customer_id PK
        text name
        text email
        text city
    }
    categories {
        text org_id PK
        text category_id PK
        text name
    }
    products {
        text org_id PK
        text product_id PK
        text category_id FK
        text name
        numeric catalog_price
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
        text status
    }
    order_items {
        text org_id PK
        text order_id PK,FK
        int line_no PK
        text product_id FK
        int quantity
        numeric unit_price
    }

    customers ||--o{ orders : "places (org_id, customer_id)"
    categories ||--o{ products : "groups (org_id, category_id)"
    orders ||--|{ order_items : "contains (org_id, order_id)"
    products ||--o{ order_items : "ordered in (org_id, product_id)"
```

## Test Results
- `npm run typecheck` (`wrangler types && tsc`): **Passed** (0 errors).
- `npm test` (`vitest run`): **9 passed / 9 total** across 2 test projects:
  - `postgres` (`test/migrations.spec.ts` against in-process PGlite Postgres): **6 passed** — migration idempotency, `CHECK`/`UNIQUE`/cross-tenant composite FK constraints, `describeNormalizedSchema` (5 tables, no sample rows), all 10 `answer_business_question` queries, all 4 `compare_designs` scenarios, and `seedOrgFromDemo` tenant isolation.
  - `worker` (`test/server.spec.ts` in Cloudflare Workers runtime): **3 passed** — `401` + `WWW-Authenticate` discovery on `/mcp`, full OAuth PKCE flow + tool registration + admin-only `list_company_members` (403 for `member`), and CIMD fetcher SSRF/redirect guards.

## End-to-End Status
- Worker `learn-mcp-step-05` deployed to Cloudflare Workers with D1 auth (`learn-mcp-step-05-auth`) and `DATABASE_URL` secret configured.
- **Neon (`step-05` branch) verified:**
  - `npm run db:migrate` applied `001_staging_flat_sales.sql`, `002_1nf_atomic_cells.sql`, `003_2nf_no_partial_dependencies.sql`, and `004_3nf_normalized_schema.sql`.
  - Demo data loaded for `org_demo_stockroom`: `staging.flat_sales` (19), `staging.sales_1nf` (21), `customers` (5), `categories` (4), `products` (8), `orders` (16), `order_items` (21).
  - `describe_schema` (5 tables), all 10 `answer_business_question` queries (e.g., `average_order_value`: 14 paid orders, total revenue `4463.00`, AOV `318.79`), and all 4 `compare_designs` scenarios verified against Neon with non-empty results.
- **Remote D1 org check:** `SELECT id, name FROM organization;` returned `0` rows — sign up once when connecting Claude/ChatGPT, then run `npm run db:seed -- --org <your_org_id>`.

## Manual Test Prompts
- **Claude:** "Use `describe_schema` to explain the 3NF sales tables and why `org_id` is in every key, then call `answer_business_question` for `monthly_revenue` and `price_drift_check`."
- **ChatGPT:** "Call `compare_designs` with `customer_cities` to show why the flat spreadsheet gave Karachi Foods two cities, and then run `answer_business_question` for `top_products` and `best_customers`."

## Reflection
- **Learned:** How 1NF, 2NF, and 3NF eliminate update, insert, and delete anomalies in practice, and why keeping `unit_price` on `order_items` is an intentional break from 3NF to preserve historical invoice accuracy.
- **Hard:** Getting `information_schema` foreign key introspection to preserve exact column order on composite `(org_id, ...)` keys, which required joining `referential_constraints` on `position_in_unique_constraint`.
- **Next on my own:** Practice reading `EXPLAIN ANALYZE` plans on Neon Postgres and prepare for Hyperdrive pooling and Row-Level Security in Step 06.
