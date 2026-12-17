---
name: weekly-reorder-review
description: Weekly stockroom reorder review: inspect low stock, check supplier terms, draft or submit purchase orders, and verify company approval rules.
---

# Weekly Reorder Review

Follow these steps in order when a stockroom manager or staff member asks for a weekly reorder review:

1. **Read the company playbook first**: read `company-playbook` (or call `get_company_playbook` if Skills are not supported) to get the company's reorder policy, approval rules, and lead-time buffer.
2. **Check low-stock items**: call `list_stock` with `lowStockOnly: true` to open the Stock Table and see every SKU at or below its reorder point.
3. **Review inventory KPIs**: call `get_inventory_kpis` when the user wants an executive overview of inventory value and open PO spend.
4. **Check supplier terms before ordering**: call `search_supplier_terms` for minimum order quantities, freight rules, or return terms. Cite the document and line numbers, or state clearly if the server abstained.
5. **Build or submit purchase orders**:
   - For multi-turn drafting, use `add_to_po_draft`, `view_po_draft`, and `submit_po_draft`.
   - For a direct single-step order, use `open_reorder_form` or `create_purchase_order` (which always requires explicit user confirmation).
6. **Summarize using the template** in `references/review-template.md`.
