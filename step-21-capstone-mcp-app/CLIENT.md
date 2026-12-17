# Client Handover — Stockroom Inventory

> **Evidence Status:** This handover document contains the agreed product proposal, cost model, and structured templates for discovery, demo feedback, and acceptance testing. Real client interview notes, live demo feedback, and signed acceptance test results remain **Pending** until completed with the client.

## 1. Discovery Interview Notes (Template — Pending Client Interview)

- **Client / Business:** Small distributor / retailer (5–30 staff) *(Pending real client name)*
- **Interview Date & Participants:** *Pending*
- **Current Stock & Purchasing Workflow:** *Pending — document how they currently track SKUs, low-stock alerts, supplier terms, and PO approvals (spreadsheets, paper, ERP).*
- **Top Pain Points to Validate:**
  1. Checking low stock and drafting reorders across multiple suppliers takes too long.
  2. Staff forget supplier freight minimums and return/RMA rules buried in PDFs/emails.
  3. Bulk stock counts and supplier price updates from CSVs are error-prone.
  4. Standardizing weekly reorder reviews across staff and managers.

## 2. One-Page Proposal

### In Scope (Delivered in Stockroom Inventory)
- **Multi-tenant remote MCP server** on Cloudflare Workers (`/mcp`) with Better Auth OAuth sign-in, company workspaces, and staff (`member`) vs. manager (`admin`/`owner`) roles.
- **3NF Neon Postgres inventory & purchasing database** with forced Row-Level Security (`suppliers`, `products`, `stock_movements`, `purchase_orders`, `purchase_order_items`).
- **Four intent-selected MCP Apps screens** in Claude and ChatGPT:
  1. Stock Table (`list_stock`)
  2. Reorder Form (`open_reorder_form`)
  3. Purchase-Order Card (`list_purchase_orders`, `get_purchase_order`, `create_purchase_order`, `approve_purchase_order`, `receive_purchase_order`, `cancel_purchase_order`, `submit_po_draft`)
  4. KPI Dashboard (`get_inventory_kpis`)
- **Four justified Extras**:
  1. **Semantic search (`pgvector`)**: `search_supplier_terms` (exact document + line citations or abstention) and `find_products_by_meaning`.
  2. **Skills over MCP + plain-tool fallbacks**: `weekly-reorder-review` + tenant-private `company-playbook` (`get_reorder_review_guide` and `get_company_playbook` fallbacks).
  3. **Durable Objects (`UserState`)**: persistent multi-turn PO drafts and per-user rate limits.
  4. **Queues (`INVENTORY_IMPORTS`)**: bounded CSV imports (up to 50 rows / 64 KB) with failed-row reporting.
- **Security & Observability**: sealed confirmations before writes, prompt-injection framing, structured logs/traces, and cross-tenant isolation tests.

### Out of Scope (Explicitly Omitted to Keep Cost & Complexity Low)
- Company SSO (OIDC/SAML), dedicated enterprise Neon databases, Workers KV cache, Cloudflare Workflows/Tasks, real-time Events, Stripe self-serve billing, and public directory listing.

## 3. Pricing & Underlying Infrastructure Costs

- **Suggested Monthly Price:** **\$49/month per company** (up to 15 staff, 500 SKUs, bounded CSV imports) — or **\$1,500 one-time setup + \$49/month** managed hosting.
- **Underlying Free/Low-Cost Infrastructure Basis:**
  - **Cloudflare Workers + D1 + Durable Objects + Queues + Workers AI (`@cf/baai/bge-m3`)**: Free tier covers early pilot usage (100k Worker req/day, 10k AI neurons/day with content-hash embedding reuse); Workers Paid (\$5/month base) if scaled beyond free quotas.
  - **Neon Postgres**: Free tier (0.5 GB storage, 100 CU-hrs/month) for pilot; Neon Launch (~\$19/month) for production SLA.
  - **Estimated gross margin at \$49/mo** (on Launch + Workers Paid shared across 5+ companies): >\$40/company/month.

## 4. Live Demo Feedback (Pending)

- **Demo Date:** *Pending*
- **Client Reactions & Questions:** *Pending*
- **Follow-up Adjustments:** *Pending*

## 5. Client Acceptance Tests (Pending)

| ID | Acceptance Criterion (Client's Words) | Status | Notes |
| --- | --- | --- | --- |
| AT-1 | "Show me everything running low so I can see what to reorder today." | Pending | Verify Stock Table widget renders low-stock SKUs. |
| AT-2 | "Look up Apex Packaging's free freight minimum and show me where it says that." | Pending | Verify `search_supplier_terms` cites exact document and line range. |
| AT-3 | "Stage a reorder across two messages, submit it, and require my confirmation first." | Pending | Verify `UserState` PO draft + sealed confirmation + PO Card. |
| AT-4 | "Approve and receive a PO, and show the updated stock count." | Pending | Verify manager role enforcement + atomic stock increment. |
| AT-5 | "Upload a small stock-count CSV with one bad SKU and tell me which row failed." | Pending | Verify Queue import + `get_import_status` failed-row report. |
