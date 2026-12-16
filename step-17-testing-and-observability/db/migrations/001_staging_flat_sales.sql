-- 001_staging_flat_sales.sql
-- Loads a messy, flat sales spreadsheet into staging.flat_sales.
-- Deliberately exhibits 1NF violations (multi-product cells) and update/insert/delete anomalies.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id INTEGER PRIMARY KEY,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  catalog_price TEXT NOT NULL,
  quantity TEXT NOT NULL,
  unit_price TEXT NOT NULL
);

INSERT INTO staging.flat_sales (
  row_id, order_id, order_date, status,
  customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, category_name, catalog_price, quantity, unit_price
) VALUES
  -- Q4 2025 / Q1 2026
  (1,  'ord_1001', '2025-12-15', 'paid', 'cust_01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi',
       'prod_printer', 'Thermal Receipt Printer', 'Hardware', '180.00', '2', '180.00'),
  (2,  'ord_1001', '2025-12-15', 'paid', 'cust_01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi',
       'prod_paper', 'Thermal Paper Roll (50pk)', 'Consumables', '25.00', '5', '25.00'),
  -- Multi-product cell (breaks 1NF: repeating group in one cell)
  (3,  'ord_1002', '2026-01-10', 'paid', 'cust_02', 'Lahore Fresh Mart', 'buying@lahorefresh.pk', 'Lahore',
       'prod_scanner, prod_scale', 'Barcode Scanner, Digital Shipping Scale', 'Hardware, Hardware', '120.00, 95.00', '2, 1', '115.00, 95.00'),
  (4,  'ord_1003', '2026-02-04', 'paid', 'cust_03', 'Islamabad Pharmacy', 'supply@isbpharma.pk', 'Islamabad',
       'prod_labels', 'Adhesive Shipping Labels (1000pk)', 'Consumables', '18.00', '10', '18.00'),
  (5,  'ord_1004', '2026-02-19', 'paid', 'cust_04', 'Multan Agro Supply', 'procure@multanagro.pk', 'Multan',
       'prod_boxes', 'Corrugated Shipping Boxes (25pk)', 'Packaging', '42.00', '6', '42.00'),
  (6,  'ord_1005', '2026-03-08', 'paid', 'cust_01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi',
       'prod_router', 'Dual-WAN POS Router', 'Networking', '210.00', '1', '210.00'),
  -- Multi-product cell #2 (breaks 1NF)
  (7,  'ord_1006', '2026-03-22', 'paid', 'cust_05', 'Peshawar Traders', 'accounts@peshawartraders.pk', 'Peshawar',
       'prod_tape, prod_boxes', 'Packing Tape (12pk), Corrugated Shipping Boxes (25pk)', 'Packaging, Packaging', '16.00, 42.00', '4, 3', '16.00, 40.00'),
  (8,  'ord_1007', '2026-04-11', 'refunded', 'cust_02', 'Lahore Fresh Mart', 'buying@lahorefresh.pk', 'Lahore',
       'prod_scanner', 'Barcode Scanner', 'Hardware', '120.00', '1', '120.00'),
  (9,  'ord_1008', '2026-05-03', 'paid', 'cust_03', 'Islamabad Pharmacy', 'supply@isbpharma.pk', 'Islamabad',
       'prod_printer', 'Thermal Receipt Printer', 'Hardware', '180.00', '1', '170.00'),
  (10, 'ord_1009', '2026-06-14', 'paid', 'cust_01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi',
       'prod_paper', 'Thermal Paper Roll (50pk)', 'Consumables', '25.00', '12', '24.00'),
  -- Update anomaly: Karachi Foods moved / opened a hub, updated on only this row to 'Lahore'
  (11, 'ord_1010', '2026-07-09', 'paid', 'cust_01', 'Karachi Foods', 'orders@karachifoods.pk', 'Lahore',
       'prod_labels', 'Adhesive Shipping Labels (1000pk)', 'Consumables', '18.00', '8', '18.00'),
  -- Catalog price of Thermal Receipt Printer raised to 195.00 on newer rows, creating catalog_price inconsistency
  (12, 'ord_1011', '2026-08-18', 'paid', 'cust_04', 'Multan Agro Supply', 'procure@multanagro.pk', 'Multan',
       'prod_printer', 'Thermal Receipt Printer', 'Hardware', '195.00', '3', '195.00'),
  (13, 'ord_1011', '2026-08-18', 'paid', 'cust_04', 'Multan Agro Supply', 'procure@multanagro.pk', 'Multan',
       'prod_paper', 'Thermal Paper Roll (50pk)', 'Consumables', '25.00', '6', '25.00'),
  (14, 'ord_1012', '2026-09-05', 'paid', 'cust_02', 'Lahore Fresh Mart', 'buying@lahorefresh.pk', 'Lahore',
       'prod_router', 'Dual-WAN POS Router', 'Networking', '210.00', '2', '205.00'),
  (15, 'ord_1013', '2026-10-12', 'paid', 'cust_05', 'Peshawar Traders', 'accounts@peshawartraders.pk', 'Peshawar',
       'prod_scale', 'Digital Shipping Scale', 'Hardware', '95.00', '2', '95.00'),
  (16, 'ord_1014', '2026-11-02', 'paid', 'cust_01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi',
       'prod_printer', 'Thermal Receipt Printer', 'Hardware', '195.00', '2', '195.00'),
  (17, 'ord_1014', '2026-11-02', 'paid', 'cust_01', 'Karachi Foods', 'orders@karachifoods.pk', 'Karachi',
       'prod_tape', 'Packing Tape (12pk)', 'Packaging', '16.00', '5', '16.00'),
  (18, 'ord_1015', '2026-11-21', 'pending', 'cust_03', 'Islamabad Pharmacy', 'supply@isbpharma.pk', 'Islamabad',
       'prod_labels', 'Adhesive Shipping Labels (1000pk)', 'Consumables', '18.00', '15', '18.00'),
  (19, 'ord_1016', '2026-12-01', 'paid', 'cust_02', 'Lahore Fresh Mart', 'buying@lahorefresh.pk', 'Lahore',
       'prod_boxes', 'Corrugated Shipping Boxes (25pk)', 'Packaging', '42.00', '10', '42.00')
ON CONFLICT (row_id) DO NOTHING;
