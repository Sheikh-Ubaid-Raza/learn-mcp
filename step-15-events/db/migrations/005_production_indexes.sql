-- 005_production_indexes.sql
-- Indexes that match the production list tools:
--   - list_orders pages by (order_date DESC, order_id DESC) inside one company
--   - filters look up a customer's orders and an order's lines
-- Every index starts with org_id, because every query starts with the company.

CREATE INDEX IF NOT EXISTS idx_orders_org_date
  ON orders (org_id, order_date DESC, order_id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_org_customer
  ON orders (org_id, customer_id, order_date DESC);

CREATE INDEX IF NOT EXISTS idx_order_items_org_order
  ON order_items (org_id, order_id);

CREATE INDEX IF NOT EXISTS idx_order_items_org_product
  ON order_items (org_id, product_id);

CREATE INDEX IF NOT EXISTS idx_customers_org_name
  ON customers (org_id, name);
