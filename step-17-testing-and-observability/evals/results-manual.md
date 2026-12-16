# Manual eval pass (per client)

Run all 30 prompts from `evals/prompts.json` in each client, without pasting expected tools, and record FIRST-PASS results before changing any tool description. Check the tool chosen, its arguments, and that the named widget renders. Record final results after any description changes.

- Date (UTC): pending
- Account/company used: pending
- Client versions: pending

| # | Case | Prompt | Expected tool | Expected widget | claude.ai / Claude Desktop (first) | ChatGPT (first) | Final | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `list-pending-orders` | Show me every pending order from November 2026 so I can chase what's still open. | `list_orders` | `ui://stockroom/orders-table.html` | pending | pending | pending | |
| 2 | `sales-summary-monthly` | How did our paid revenue trend across 2026, month by month? Show me the chart. | `get_sales_summary` | `ui://stockroom/sales-chart.html` | pending | pending | pending | |
| 3 | `sales-summary-products` | Which products made the most paid revenue? Show me as a chart. | `get_sales_summary` | `ui://stockroom/sales-chart.html` | pending | pending | pending | |
| 4 | `describe-schema` | Explain how our sales database tables and relationships are structured. | `describe_schema` | none | pending | pending | pending | |
| 5 | `business-question-monthly-revenue` | What was our monthly revenue? | `answer_business_question` | none | pending | pending | pending | |
| 6 | `compare-customer-cities` | Why do customers show different cities in the flat spreadsheet? Run the customer cities comparison. | `compare_designs` | none | pending | pending | pending | |
| 7 | `policy-returns-opened-items` | What is our policy on returns for opened items? | `search_sales_policy` | none | pending | pending | pending | |
| 8 | `find-products-vaccine-cold` | Find products for keeping vaccines cold. | `find_products` | none | pending | pending | pending | |
| 9 | `create-order-cust-01` | Create a pending order for customer cust_01 dated 2026-12-10 with 2 units of prod_boxes. | `create_order` | none | pending | pending | pending | |
| 10 | `add-to-draft` | Add 3 units of prod_labels to my draft order, for customer cust_02 dated 2026-12-12. | `add_to_draft` | none | pending | pending | pending | |
| 11 | `view-draft` | What's in my current draft order? | `view_draft` | none | pending | pending | pending | |
| 12 | `clear-draft` | Discard my draft order; I don't want to save it. | `clear_draft` | none | pending | pending | pending | |
| 13 | `submit-draft` | Save my draft order to the database now. | `submit_draft` | none | pending | pending | pending | |
| 14 | `open-order-form` | Open the order form so I can enter a new order myself. | `open_order_form` | `ui://stockroom/order-form.html` | pending | pending | pending | |
| 15 | `add-policy-document-discounts` | Replace the policy document discounts.md titled Discounts with this rule: 1. Sales may give up to 10 percent off to new customers. | `add_policy_document` | none | pending | pending | pending | |
| 16 | `list-my-companies` | Which companies can I work in? | `list_my_companies` | none | pending | pending | pending | |
| 17 | `get-company-settings` | What currency and sales threshold does our company use? | `get_company_settings` | none | pending | pending | pending | |
| 18 | `update-company-settings` | Update our company settings: change the currency to EUR and set the sales threshold to 5000. | `update_company_settings` | none | pending | pending | pending | |
| 19 | `update-company-playbook` | Set our company's sign-off steps to: 1. Manager approves discounts over 10%. 2. Finance approves new credit accounts. | `update_company_playbook` | none | pending | pending | pending | |
| 20 | `list-company-members` | Who are the members of our company and what roles do they have? | `list_company_members` | none | pending | pending | pending | |
| 21 | `invite-member-admin` | Invite alice@stockroom.example as an admin. | `invite_member` | none | pending | pending | pending | |
| 22 | `remove-member` | Remove bob@stockroom.example from the company. | `remove_member` | none | pending | pending | pending | |
| 23 | `bulk-import-orders` | Import this CSV as a file named january-orders.csv: customer_id,order_date,product_id,quantity,status cust_01,2026-12-10,prod_boxes,2,paid cust_02,2026-12-11,prod_labels,1,pending | `bulk_import_orders` | none | pending | pending | pending | |
| 24 | `get-import-status` | How did my last order import go? | `get_import_status` | none | pending | pending | pending | |
| 25 | `start-sales-report` | Start a year-end sales report for 2026. | `start_sales_report` | `ui://stockroom/task-status.html` | pending | pending | pending | |
| 26 | `generate-range-report` | Generate a sales report covering 2024 through 2026. | `generate_sales_report` | `ui://stockroom/task-status.html` | pending | pending | pending | |
| 27 | `cancel-sales-report` | Cancel my sales report task with ID 00000000-0000-4000-8000-000000000123. | `cancel_sales_report` | none | pending | pending | pending | |
| 28 | `get-report-status` | Check the status of my sales report. | `get_report_status` | none | pending | pending | pending | |
| 29 | `approve-sales-report` | Approve the sales report rep_123 with the note Looks good. | `approve_report` | none | pending | pending | pending | |
| 30 | `list-recent-events` | What are the latest company events? | `list_recent_events` | none | pending | pending | pending | |

A complete manual pass replaces the automated run only if the learner has no Claude API credits; state the reason in `NOTES.md`.
