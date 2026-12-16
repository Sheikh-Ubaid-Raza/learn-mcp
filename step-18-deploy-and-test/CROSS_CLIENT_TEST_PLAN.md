# Cross-client test plan (Step 18)

Use this checklist before each production release and after a rollback. Run the same prompts in all three clients, because hosts differ in how they discover tools, render widgets and handle confirmations and Tasks.

- **Production server:** `https://learn-mcp-step-18.ubaid-stockroom.workers.dev/mcp`
- **Staging server (pre-release check):** `https://learn-mcp-step-18-staging.ubaid-stockroom.workers.dev/mcp`
- **Clients:** claude.ai, Claude Desktop, and ChatGPT (custom MCP connector / developer mode)
- **Test account:** a bootcamp-only account, signed in to a seeded test company. Use a second company (a different sign-in) for the isolation spot-check at the end.
- **Record:** put the date, tester, environment and Worker version ID at the top of `NOTES.md`; mark each box in your own copy or in `NOTES.md`. On a failure, note the client, prompt, tool/widget, visible error and any request ID or trace ID. Never paste tokens, OAuth codes or private customer data into notes or screenshots.
- **Screenshots:** save the required production evidence as `claude.png` (claude.ai or Claude Desktop) and `chatgpt.png` (ChatGPT), cropped to remove anything private.

Sign-in first: connect the server URL in the client's custom connector settings, sign in with the test account, approve the Stockroom scopes, and select the test company. A first-time **401** from `/mcp` in a browser is expected; the client handles OAuth.

## Tools (all 29 model-visible tools)

Tick a box only when the call succeeds in that client and the expected result (or widget) appears. Confirmation-bound writes need the client to show its approval step and must not complete if you decline it.

| # | Tool and prompt to try | Expected result | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | `describe_schema` — "Explain how our sales database tables and relationships are structured." | Reads the schema tables and relationships; no widget | [ ] | [ ] | [ ] |
| 2 | `answer_business_question` — "What was our monthly revenue?" | Answers the pre-reviewed question with a text table | [ ] | [ ] | [ ] |
| 3 | `compare_designs` — "Why do customers show different cities in the flat spreadsheet? Run the customer cities comparison." | Runs the customer-cities comparison and explains the difference | [ ] | [ ] | [ ] |
| 4 | `list_orders` — "Show me every pending order from November 2026 so I can chase what's still open." | Pending orders with the **orders-table** widget (`ui://stockroom/orders-table.html`) | [ ] | [ ] | [ ] |
| 5 | `get_sales_summary` — "How did our paid revenue trend across 2026, month by month? Show me the chart." | Monthly revenue summary with the **sales-chart** widget (`ui://stockroom/sales-chart.html`) | [ ] | [ ] | [ ] |
| 6 | `create_order` — "Create a pending order for customer cust_01 dated 2026-12-10 with 2 units of prod_boxes." | Shows its confirmation step; once approved, returns the created order | [ ] | [ ] | [ ] |
| 7 | `add_to_draft` — "Add 3 units of prod_labels to my draft order, for customer cust_02 dated 2026-12-12." | Adds the item to the signed-in user's draft | [ ] | [ ] | [ ] |
| 8 | `view_draft` — "What's in my current draft order?" | Shows the draft's customer, date, lines and total | [ ] | [ ] | [ ] |
| 9 | `clear_draft` — "Discard my draft order; I don't want to save it." | Asks for confirmation; once approved, clears the draft | [ ] | [ ] | [ ] |
| 10 | `submit_draft` — "Save my draft order to the database now." | Asks for confirmation; once approved, saves the draft as an order | [ ] | [ ] | [ ] |
| 11 | `open_order_form` — "Open the order form so I can enter a new order myself." | Opens the **order-form** widget (`ui://stockroom/order-form.html`) | [ ] | [ ] | [ ] |
| 12 | `search_sales_policy` — "What is our policy on returns for opened items?" | Cites the policy document and line, or abstains if nothing relevant is stored | [ ] | [ ] | [ ] |
| 13 | `find_products` — "Find products for keeping vaccines cold." | Semantic product search with product IDs and prices | [ ] | [ ] | [ ] |
| 14 | `add_policy_document` — "Replace the policy document discounts.md titled Discounts with this rule: 1. Sales may give up to 10 percent off to new customers." | Shows its confirmation step; once approved, updates the document | [ ] | [ ] | [ ] |
| 15 | `list_my_companies` — "Which companies can I work in?" | Lists the companies the signed-in user belongs to | [ ] | [ ] | [ ] |
| 16 | `get_company_settings` — "What currency and sales threshold does our company use?" | Shows the company's currency and threshold | [ ] | [ ] | [ ] |
| 17 | `update_company_settings` — "Update our company settings: change the currency to EUR and set the sales threshold to 5000." | Shows its confirmation step; once approved, saves and returns the settings (restore your original values afterwards) | [ ] | [ ] | [ ] |
| 18 | `update_company_playbook` — "Set our company's sign-off steps to: 1. Manager approves discounts over 10%. 2. Finance approves new credit accounts." | Shows its confirmation step; once approved, saves the playbook (restore yours afterwards) | [ ] | [ ] | [ ] |
| 19 | `list_company_members` — "Who are the members of our company and what roles do they have?" | Lists current members and roles | [ ] | [ ] | [ ] |
| 20 | `invite_member` — "Invite alice@stockroom.example as an admin." | Shows its confirmation step; once approved, records the invitation (use a test address you control) | [ ] | [ ] | [ ] |
| 21 | `remove_member` — "Remove bob@stockroom.example from the company." | Shows its confirmation step; once approved, removes a **test** member only (never your own account or the last owner) | [ ] | [ ] | [ ] |
| 22 | `bulk_import_orders` — "Import this CSV as a file named january-orders.csv:" followed by `customer_id,order_date,product_id,quantity,status` and two valid lines (use test IDs from the seed) | Returns an import ID and queued status; the Worker queues the batches | [ ] | [ ] | [ ] |
| 23 | `get_import_status` — "How did my last order import go?" | Shows the import status (poll again if it is still processing; failed rows are reported clearly) | [ ] | [ ] | [ ] |
| 24 | `start_sales_report` — "Start a year-end sales report for 2026." | Starts the durable report and opens the **task-status** widget (`ui://stockroom/task-status.html`) | [ ] | [ ] | [ ] |
| 25 | `generate_sales_report` — "Generate a sales report covering 2024 through 2026." | Offers the bounded range Task and opens the **task-status** widget (`ui://stockroom/task-status.html`); long-running work continues in the background | [ ] | [ ] | [ ] |
| 26 | `cancel_sales_report` — "Cancel my sales report task with ID `<report-id>`." (use an ID returned by tool 24 or 25) | Shows its confirmation step; once approved, cancels that report/task, or reports that it already finished | [ ] | [ ] | [ ] |
| 27 | `get_report_status` — "Check the status of my sales report." (use a report started above) | Returns the current stage/status (queued, running, waiting for approval, published, refused, failed or cancelled) | [ ] | [ ] | [ ] |
| 28 | `approve_report` — "Approve the sales report `<report-id>` with the note Looks good." (use a report waiting for approval) | Shows its confirmation step; once approved, publishes the report and returns its summary | [ ] | [ ] | [ ] |
| 29 | `list_recent_events` — "What are the latest company events?" | Lists recent `order.created` / `sales.threshold_reached` events for this company only | [ ] | [ ] | [ ] |

## Widgets (all 4)

Tick each widget in each client only after it renders and its interaction works. Widgets are not exercised by automated evals, so this is the required check.

| Widget | How to open it | What to verify | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| `ui://stockroom/orders-table.html` | Tool 4 (`list_orders`) | Table renders the matching orders with dates, status and money in the company's currency; total/footer is right; pagination (**Load more** / page button) works when there are more rows | [ ] | [ ] | [ ] |
| `ui://stockroom/sales-chart.html` | Tool 5 (`get_sales_summary`) | Chart renders labelled revenue bars and total; switching the group (month/product) updates the chart; no clipped labels or overflow | [ ] | [ ] | [ ] |
| `ui://stockroom/order-form.html` | Tool 11 (`open_order_form`) | Form loads customers/products from `get_order_form_options`; editing lines recalculates the total; submitting asks for the typed confirmation and creates the order; confirmation summary and reset work | [ ] | [ ] | [ ] |
| `ui://stockroom/task-status.html` | Tool 24 (`start_sales_report`) or tool 25 (`generate_sales_report`) | Progress/stage renders; widget polls `get_report_status` and updates without manual refresh; waiting-for-approval and published/terminal states display correctly | [ ] | [ ] | [ ] |

## Tenant isolation and safety spot-checks

- [ ] Automated cross-tenant suite passes against staging before the production release (`npm test` in CI; the `eval-staging` / production approval jobs must be green).
- [ ] In each client, sign in to a **second** company (different test user) and ask "Show me my orders" and "What are our company settings?". Confirm none of the first company's orders, policies, members, settings, drafts, reports or events appear.
- [ ] Decline at least one confirmation in each client and confirm the write does not happen.
- [ ] Confirm every widget renders company data as text and never shows raw HTML, a stack trace, a token or another company's name.

## Per-client sign-off

- [ ] **claude.ai:** all 29 tool boxes ticked, all 4 widget boxes ticked, isolation spot-checks ticked, screenshots captured (`claude.png`)
- [ ] **Claude Desktop:** all 29 tool boxes ticked, all 4 widget boxes ticked, isolation spot-checks ticked
- [ ] **ChatGPT:** all 29 tool boxes ticked, all 4 widget boxes ticked, isolation spot-checks ticked, screenshots captured (`chatgpt.png`)
- [ ] Any failure is written in `NOTES.md` with the client, tool/widget and error, and the release is not promoted until it is fixed or accepted with a reason
