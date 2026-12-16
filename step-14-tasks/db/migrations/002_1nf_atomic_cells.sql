-- 002_1nf_atomic_cells.sql
-- First Normal Form (1NF): Every cell holds one atomic value, with no repeating groups.
-- Splits comma-separated multi-product cells from staging.flat_sales into one row per order line.

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  order_id TEXT NOT NULL,
  line_no INTEGER NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  catalog_price NUMERIC(10, 2) NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price NUMERIC(10, 2) NOT NULL,
  PRIMARY KEY (order_id, line_no)
);

WITH exploded AS (
  SELECT
    f.row_id,
    f.order_id,
    f.order_date,
    f.status,
    f.customer_id,
    f.customer_name,
    f.customer_email,
    f.customer_city,
    btrim(pid.val) AS product_id,
    btrim((regexp_split_to_array(f.product_name, ','))[pid.ord]) AS product_name,
    btrim((regexp_split_to_array(f.category_name, ','))[pid.ord]) AS category_name,
    btrim((regexp_split_to_array(f.catalog_price, ','))[pid.ord])::NUMERIC(10, 2) AS catalog_price,
    btrim((regexp_split_to_array(f.quantity, ','))[pid.ord])::INTEGER AS quantity,
    btrim((regexp_split_to_array(f.unit_price, ','))[pid.ord])::NUMERIC(10, 2) AS unit_price,
    pid.ord AS split_ord
  FROM staging.flat_sales f
  CROSS JOIN LATERAL unnest(regexp_split_to_array(f.product_id, ',')) WITH ORDINALITY AS pid(val, ord)
),
numbered AS (
  SELECT
    *,
    ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY row_id, split_ord) AS line_no
  FROM exploded
)
INSERT INTO staging.sales_1nf (
  order_id, line_no, order_date, status,
  customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, category_name, catalog_price, quantity, unit_price
)
SELECT
  order_id, line_no, order_date, status,
  customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, category_name, catalog_price, quantity, unit_price
FROM numbered
ON CONFLICT (order_id, line_no) DO NOTHING;
