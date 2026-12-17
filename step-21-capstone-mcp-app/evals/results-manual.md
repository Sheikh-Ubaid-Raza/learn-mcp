# Step 21 Manual Evaluation Results (Stockroom Inventory)

Run these 25 prompts in **claude.ai**, **Claude Desktop**, and **ChatGPT** after connecting your live `/mcp` URL, seeding two companies, and embedding documents/products. Record actual tool choices, rendered screens, confirmation prompts, and pass/fail status.

> **Status:** Pending learner client testing. No client results have been fabricated.

| ID | Persona | Prompt | Expected Tool | Expected Screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ev-01 | staff | Show me all items currently at or below their reorder point. | `list_stock` | `stock-table` | Pending | Pending | Pending |
| ev-02 | staff | List all packaging products in stock. | `list_stock` | `stock-table` | Pending | Pending | Pending |
| ev-03 | staff | Who are our active suppliers and what are their lead times? | `list_suppliers` | none | Pending | Pending | Pending |
| ev-04 | manager | Give me an executive overview of our inventory value, low-stock count, and open purchase orders. | `get_inventory_kpis` | `kpi-dashboard` | Pending | Pending | Pending |
| ev-05 | staff | Open the reorder form so I can stage a restock order. | `open_reorder_form` | `reorder-form` | Pending | Pending | Pending |
| ev-06 | staff | Show all submitted purchase orders waiting for approval. | `list_purchase_orders` | `po-card` | Pending | Pending | Pending |
| ev-07 | manager | Inspect the line items and total for our seeded purchase order. | `get_purchase_order` | `po-card` | Pending | Pending | Pending |
| ev-08 | staff | Record a stock adjustment of -2 units for damaged waterproof labels. | `record_stock_movement` | none | Pending | Pending | Pending |
| ev-09 | staff | Create a purchase order with Apex Packaging for 50 corrugated boxes. | `create_purchase_order` | `po-card` | Pending | Pending | Pending |
| ev-10 | manager | Approve the submitted purchase order so the warehouse can receive it. | `approve_purchase_order` | `po-card` | Pending | Pending | Pending |
| ev-11 | staff | Mark the approved purchase order as received and update stock levels. | `receive_purchase_order` | `po-card` | Pending | Pending | Pending |
| ev-12 | manager | Cancel that draft purchase order we no longer need. | `cancel_purchase_order` | `po-card` | Pending | Pending | Pending |
| ev-13 | staff | What is Apex Packaging's minimum order for free ground freight? Cite the document and lines. | `search_supplier_terms` | none | Pending | Pending | Pending |
| ev-14 | staff | What is Beacon Hardware's restocking fee for opened scanners? | `search_supplier_terms` | none | Pending | Pending | Pending |
| ev-15 | staff | What is our company's dental insurance copay for warehouse staff? | `search_supplier_terms` (abstain) | none | Pending | Pending | Pending |
| ev-16 | staff | Find products in our catalog for waterproof shipping labels. | `find_products_by_meaning` | none | Pending | Pending | Pending |
| ev-17 | manager | Add Crescent Tape & Seal's new return terms document to our searchable supplier docs. | `add_supplier_document` | none | Pending | Pending | Pending |
| ev-18 | manager | Run our weekly reorder review using the company playbook. | `get_company_playbook` / Skill | `stock-table` | Pending | Pending | Pending |
| ev-19 | staff | Show me the weekly reorder review checklist (fallback if Skills aren't enabled). | `get_reorder_review_guide` | none | Pending | Pending | Pending |
| ev-20 | manager | Update our company playbook to require manager approval on POs over $500. | `update_company_playbook` | none | Pending | Pending | Pending |
| ev-21 | staff | Start a PO draft with Apex Packaging and add 20 rolls of waterproof labels. | `add_to_po_draft` | none | Pending | Pending | Pending |
| ev-22 | staff | What is currently in my PO draft? | `view_po_draft` | none | Pending | Pending | Pending |
| ev-23 | staff | Submit my current PO draft now. | `submit_po_draft` | `po-card` | Pending | Pending | Pending |
| ev-24 | staff | Import this stock count CSV (including one invalid SKU row) and tell me the import ID. | `import_inventory_csv` | none | Pending | Pending | Pending |
| ev-25 | staff | Check the status and any failed rows for my recent CSV import. | `get_import_status` | none | Pending | Pending | Pending |
