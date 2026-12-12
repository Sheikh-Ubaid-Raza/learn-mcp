# Step 09 — Generative UI with MCP Apps

Live server: **https://learn-mcp-step-09.ubaidkamal62.workers.dev/mcp**

## Purpose

Give Stockroom's sales server a face. The same tools that returned plain text now return an interface the chat host renders at the moment it is needed: an Orders table for browsing, a Sales chart for totals and trends, and an order form that collects the customer, products and quantities, reviews them, and only then calls `create_order`. Every widget is a standard `ui://` MCP Apps resource, so it works in Claude and ChatGPT without any client-specific API.

## What we built and how

- **`widgets/`**: three React 19 widgets, one per screen.
  - `orders-table.tsx` renders `list_orders` rows and calls `list_orders` again for the next page.
  - `sales-chart.tsx` renders `get_sales_summary` as a bar chart and calls the tool again when the user switches between month, product and customer.
  - `order-form.tsx` loads bounded pick-lists, reviews the draft, and calls `create_order` only after the user confirms. It then reports the new order to the model with `updateModelContext` and `sendMessage`.
- **`widgets/shared/`**: one connection helper (`useApp` + `useHostStyles`), shared types, formatting, and a stylesheet that uses the host's CSS variables with light/dark fallbacks, so the widgets adopt Claude's or ChatGPT's theme.
- **`scripts/build-widgets.ts`**: esbuild bundles each widget into a single self-contained HTML document with React, the MCP Apps client and the CSS inlined. A sandboxed iframe blocks every outside origin by default, so nothing is loaded from a CDN. It writes the git-ignored `src/widgets/generated.ts`.
- **`package.json`**: `build:widgets` plus `pretypecheck`, `pretest`, `prebuild` and `predeploy` hooks, so the bundles are always rebuilt before a check, test, build or deploy.
- **`src/widgets.ts`**: `registerAppResource` publishes `ui://stockroom/orders-table.html`, `sales-chart.html` and `order-form.html` with `RESOURCE_MIME_TYPE`.
- **`src/index.ts`**:
  - `list_orders`, `get_sales_summary` and `open_order_form` are now `registerAppTool` tools with `_meta.ui.resourceUri`.
  - `open_order_form` opens the form and writes nothing; its text says so.
  - `get_order_form_options` is app-only (`_meta.ui.visibility: ["app"]`), so the model never sees it, but the form uses it to fill its customer and product pickers.
  - Text results are unchanged, so a client that does not render apps still gets a usable answer.
- **`src/sales-queries.ts`**: `getOrderFormOptions` returns bounded customer and product lists with a truncation note, scoped to the caller's company.
- **Tests**: `test/server.spec.ts` checks the tool-to-resource links, the app-only visibility, the three resources (MCP Apps MIME type, `id="root"`, no external script or stylesheet, more than 10 KB), and that opening the form writes nothing. The tenant suite now expects 17 tools and still proves no input schema accepts a company or user id.

## How it works

1. The model calls a tool such as `list_orders`. The tool's `_meta.ui.resourceUri` tells the host which interface to show.
2. The host fetches that `ui://` resource and renders its HTML in a sandboxed iframe.
3. The widget connects with the standard `ui/initialize` handshake, receives the tool's result as `ontoolresult`, and renders it. It keeps a text fallback in the same result for hosts without apps.
4. Buttons inside the widget call the same server tools through the host (`callServerTool`), so the company still comes only from the verified token and every call re-checks membership and role.
5. The order form never writes while the user edits. It calls `create_order` only after **Confirm and create order**, and the existing transactional tool validates the customer and products inside the tenant transaction.

## Test results

- `npm run typecheck` (`cf workers types && tsc`): **passed** (0 errors).
- `npm test` (`vitest run`): **7 test files, 43/43 tests passed**, including the new widget tests and the tenant-isolation suite with 17 tools.
- `npm run build` (`cf build`): **passed** (bundle 5,186 KB, gzip 1,226 KB).
- Deployed `learn-mcp-step-09` (version `e494459d-5094-4294-a2a4-029db88d8548`), upload 5,888 KiB / gzip 1,349 KiB, startup 131 ms.
- `/mcp` without a token answers **401** with `WWW-Authenticate: Bearer` and the protected-resource metadata URL.
- `getOrderFormOptions` checked against the demo company: 5 customers and 8 products, with the category join and prices intact.

## End-to-end status

- D1 `learn-mcp-step-09-auth` (`74f81688-5a58-4a5d-acf8-cb7d2d4e29ef`) created, migrations `0001`–`0002` applied locally and remotely.
- KV `learn-mcp-step-09-settings` (`2accdce715424d3db73264f8de119ad9`) created.
- Neon databases `neondb_step09` and `neondb_step09_enterprise` created on the step 08 hosts, with the `_dev` pair for local development. Migrations `001`–`010` are applied to all four.
- Least-privilege role `stockroom_connector_step09` (`NOBYPASSRLS`, `NOSUPERUSER`) has a password on all four databases.
- Hyperdrive `learn-mcp-step-09` (`80286c88583b45f3bfcf1ef66a41948a`) and `learn-mcp-step-09-enterprise` (`7e26ce2f4fd9417583ef53cd18b15933`) created with query caching disabled.
- Real bge-m3 embeddings seeded for `org_demo_stockroom` and `org_beta_wholesale` (3 documents, 9 passages and 8 products each).
- `.dev.vars`, `.env`, `.env.neon` and `.secrets` are git-ignored; `git check-ignore` confirms none can be committed.
- Pending by hand: sign in from Claude and ChatGPT, seed your own company, take `claude.png` and `chatgpt.png`, and tag the commit.

## Manual test prompts

First sign in from Claude so your company exists, then find its id and seed it:

```text
npx cf d1 query 74f81688-5a58-4a5d-acf8-cb7d2d4e29ef --sql "SELECT id, name FROM organization"
npm run db:seed:prod -- --org <your_org_id>
npm run embed:prod -- --org <your_org_id>
```

- **Claude:** `Show me our orders in a table. Start with the most recent page, then load the next page. Then show paid revenue by month as a chart, and switch it to top customers. Finally open the order form so I can enter an order myself.`
- **ChatGPT:** `Open the order form and let me create an order for one of our customers. Show the total before I confirm. Then show this month's orders in a table and our revenue by product.`

For a second company, sign up in a private window (the clients share the browser session, so use incognito) and seed it with `npm run db:seed:prod -- --org <second_org_id>`. Its tables and charts must show only its own rows.

If a client does not render MCP Apps, the same tools still return their text summary, so the server stays usable.

## Reflection

- **What I learned:** A widget is not a second server. It is the same tool call rendered twice: structured content for the interface, text for everything else, and both bounded by the tenant transaction already in place.
- **What was hard and how I got past it:** Making one HTML file that works inside a block-all sandbox: React, the MCP Apps client and the CSS all had to be inlined, with host theme variables and fallbacks. Building the bundles before every check kept the generated file out of Git and out of sync errors.
- **What I will learn next on my own:** How to budget widget payloads as the dashboard grows, and how to test a widget's accessibility and keyboard flow in a real host rather than only its HTML.
