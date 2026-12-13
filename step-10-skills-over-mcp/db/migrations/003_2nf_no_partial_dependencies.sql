-- 003_2nf_no_partial_dependencies.sql
-- Second Normal Form (2NF): In a table with a composite key (order_id, line_no),
-- every non-key column must depend on the WHOLE key, not just part of it.
-- Order/customer facts depend only on order_id; product facts depend only on product_id.
-- unit_price stays on order_items_2nf as a deliberate copy of the price at the time of sale.

CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  order_id TEXT PRIMARY KEY,
  order_date DATE NOT NULL,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS staging.products_2nf (
  product_id TEXT PRIMARY KEY,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  catalog_price NUMERIC(10, 2) NOT NULL
);

CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  order_id TEXT NOT NULL REFERENCES staging.orders_2nf(order_id),
  line_no INTEGER NOT NULL,
  product_id TEXT NOT NULL REFERENCES staging.products_2nf(product_id),
  quantity INTEGER NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL,
  PRIMARY KEY (order_id, line_no)
);

-- Pick the canonical (most recent) customer city per order_id
INSERT INTO staging.orders_2nf (
  order_id, order_date, status, customer_id, customer_name, customer_email, customer_city
)
SELECT DISTINCT ON (order_id)
  order_id, order_date, status, customer_id, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY order_id, line_no
ON CONFLICT (order_id) DO NOTHING;

-- Pick the latest catalog_price per product_id
INSERT INTO staging.products_2nf (
  product_id, product_name, category_name, catalog_price
)
SELECT DISTINCT ON (product_id)
  product_id, product_name, category_name, catalog_price
FROM staging.sales_1nf
ORDER BY product_id, order_date DESC, line_no DESC
ON CONFLICT (product_id) DO NOTHING;

INSERT INTO staging.order_items_2nf (
  order_id, line_no, product_id, quantity, unit_price
)
SELECT
  order_id, line_no, product_id, quantity, unit_price
FROM staging.sales_1nf
ON CONFLICT (order_id, line_no) DO NOTHING;
