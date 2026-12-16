# Manual eval pass (per client)

Run all 20 prompts from `evals/prompts.json` in each client, without pasting expected tools or widget names, and record FIRST-PASS results before changing any tool description. Check the tool chosen, its arguments, and that the named widget renders (including a composed dashboard for `compose_dashboard` and `get_dashboard_kpis`). Record final results after any description changes.

- Date (UTC): pending
- Account/company used: pending
- Client versions: pending

| # | Case | Prompt | Expected tool | Expected widget | claude.ai / Claude Desktop (first) | ChatGPT (first) | Final | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `quarter-review-dashboard` | How did we do last quarter? Show me the quarter at a glance with headline figures, revenue by month and the paid orders behind it. | `compose_dashboard` | `ui://stockroom/dashboard.html` | pending | pending | pending | |
| 2 | `monthly-sales-review-dashboard` | Prepare our monthly sales review for November 2026. | `compose_dashboard` | `ui://stockroom/dashboard.html` | pending | pending | pending | |
| 3 | `revenue-trend-monthly` | How did our paid revenue trend across 2026, month by month? Show me the chart. | `get_sales_summary` | `ui://stockroom/sales-chart.html` | pending | pending | pending | |
| 4 | `top-products-chart` | Which products made the most paid revenue? Show me the chart. | `get_sales_summary` | `ui://stockroom/sales-chart.html` | pending | pending | pending | |
| 5 | `top-customers-dashboard` | Who are our best customers this year? Show me a dashboard with the top customers chart and table. | `compose_dashboard` | `ui://stockroom/dashboard.html` | pending | pending | pending | |
| 6 | `pending-orders-table` | Show me every pending order from November 2026 so I can chase what's still open. | `list_orders` | `ui://stockroom/orders-table.html` | pending | pending | pending | |
| 7 | `open-order-form` | Open the order form so I can enter a new order myself. | `open_order_form` | `ui://stockroom/order-form.html` | pending | pending | pending | |
| 8 | `draft-and-imports-dashboard` | Show my draft order and how my recent order imports went. | `compose_dashboard` | `ui://stockroom/dashboard.html` | pending | pending | pending | |
| 9 | `start-year-end-report` | Start a year-end sales report for 2026 and show its status. | `start_sales_report` | `ui://stockroom/task-status.html` | pending | pending | pending | |
| 10 | `threshold-kpis` | Are we above our sales threshold this year? Show me the KPI cards. | `get_dashboard_kpis` | `ui://stockroom/dashboard.html` | pending | pending | pending | |
| 11 | `latest-company-events` | What are the latest company events? | `list_recent_events` | none | pending | pending | pending | |
| 12 | `company-settings` | What currency and sales threshold does our company use? | `get_company_settings` | none | pending | pending | pending | |
| 13 | `policy-returns-opened-items` | What is our policy on returns for opened items? | `search_sales_policy` | none | pending | pending | pending | |
| 14 | `find-products-cold-chain` | Find products for keeping vaccines cold. | `find_products` | none | pending | pending | pending | |
| 15 | `add-lines-to-draft` | Add 3 units of prod_labels to my draft order, for customer cust_02 dated 2026-12-12. | `add_to_draft` | none | pending | pending | pending | |
| 16 | `explain-schema` | Explain how our sales database tables and relationships are structured. | `describe_schema` | none | pending | pending | pending | |
| 17 | `business-question-monthly-revenue` | What was our monthly revenue? | `answer_business_question` | none | pending | pending | pending | |
| 18 | `compare-customer-cities` | Why do customers show different cities in the flat spreadsheet? Run the customer cities comparison. | `compare_designs` | none | pending | pending | pending | |
| 19 | `bulk-import-orders` | Import this CSV as a file named january-orders.csv: customer_id,order_date,product_id,quantity,status cust_01,2026-12-10,prod_boxes,2,paid cust_02,2026-12-11,prod_labels,1,pending | `bulk_import_orders` | none | pending | pending | pending | |
| 20 | `get-import-status` | How did my last order import go? | `get_import_status` | none | pending | pending | pending | |

A complete manual pass replaces the automated run only if the learner has no Claude API credits; state the reason in `NOTES.md`.
