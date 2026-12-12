-- 004_3nf_normalized_schema.sql
-- Third Normal Form (3NF) + Multi-Tenant Composite Keys (book lesson 19.7).
-- Removes transitive dependencies:
--   - Customer facts move out of orders into customers
--   - Category facts move out of products into categories
-- Keeps unit_price on order_items as a deliberate copy at the time of sale.
-- Includes org_id in every primary key and every foreign key so no row can link across companies.

CREATE TABLE IF NOT EXISTS customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  city TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  catalog_price NUMERIC(10, 2) NOT NULL CHECK (catalog_price >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories(org_id, category_id)
);

CREATE TABLE IF NOT EXISTS orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('paid', 'pending', 'refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)
);

CREATE TABLE IF NOT EXISTS order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  line_no INTEGER NOT NULL CHECK (line_no > 0),
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  -- Deliberate break from 3NF: preserves the sale price even when catalog_price changes later
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, product_id)
);

-- Seed the demo company ('org_demo_stockroom') from the 2NF staging tables.
-- For Karachi Foods (cust_01), resolve the city anomaly to its canonical HQ city ('Karachi').
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT DISTINCT ON (customer_id)
  'org_demo_stockroom',
  customer_id,
  customer_name,
  customer_email,
  CASE WHEN customer_id = 'cust_01' THEN 'Karachi' ELSE customer_city END
FROM staging.orders_2nf
ORDER BY customer_id, order_date ASC
ON CONFLICT (org_id, customer_id) DO NOTHING;

INSERT INTO categories (org_id, category_id, name)
SELECT DISTINCT
  'org_demo_stockroom',
  'cat_' || lower(regexp_replace(category_name, '[^a-zA-Z0-9]+', '_', 'g')),
  category_name
FROM staging.products_2nf
ON CONFLICT (org_id, category_id) DO NOTHING;

INSERT INTO products (org_id, product_id, category_id, name, catalog_price)
SELECT
  'org_demo_stockroom',
  product_id,
  'cat_' || lower(regexp_replace(category_name, '[^a-zA-Z0-9]+', '_', 'g')),
  product_name,
  catalog_price
FROM staging.products_2nf
ON CONFLICT (org_id, product_id) DO NOTHING;

INSERT INTO orders (org_id, order_id, customer_id, order_date, status)
SELECT
  'org_demo_stockroom',
  order_id,
  customer_id,
  order_date,
  status
FROM staging.orders_2nf
ON CONFLICT (org_id, order_id) DO NOTHING;

INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
SELECT
  'org_demo_stockroom',
  order_id,
  line_no,
  product_id,
  quantity,
  unit_price
FROM staging.order_items_2nf
ON CONFLICT (org_id, order_id, line_no) DO NOTHING;
