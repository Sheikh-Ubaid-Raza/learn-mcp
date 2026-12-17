-- 009_pgvector_search.sql
-- Enables pgvector and adds tenant-scoped policy documents, passages, and
-- product description embeddings under forced row-level security.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS policy_documents (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  title TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS policy_passages (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  line INTEGER NOT NULL CHECK (line > 0),
  content TEXT NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES policy_documents(org_id, document_id)
    ON DELETE CASCADE
);

GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_connector_step11;

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON policy_documents;
CREATE POLICY tenant_isolation ON policy_documents
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON policy_passages;
CREATE POLICY tenant_isolation ON policy_passages
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Populate plain-sentence descriptions for the demo company's products under RLS.
SELECT set_config('app.tenant_id', 'org_demo_stockroom', true);

UPDATE products
SET description = CASE product_id
  WHEN 'prod_printer' THEN 'High-speed 80mm thermal receipt printer with USB and Ethernet ports for retail checkout counters.'
  WHEN 'prod_paper' THEN 'Case of 50 BPA-free 80mm thermal receipt paper rolls for point-of-sale printers.'
  WHEN 'prod_scanner' THEN 'Handheld 1D and 2D wireless barcode scanner for fast inventory and checkout scanning.'
  WHEN 'prod_scale' THEN 'Stainless-steel digital parcel scale up to 50 kg for warehouse and dispatch stations.'
  WHEN 'prod_labels' THEN 'Roll of 1,000 weather-resistant adhesive shipping labels for thermal label printers.'
  WHEN 'prod_boxes' THEN 'Bundle of 25 heavy-duty double-wall corrugated cardboard boxes for parcel shipping.'
  WHEN 'prod_router' THEN 'Business dual-WAN router with automatic 4G failover to keep point-of-sale terminals online.'
  WHEN 'prod_tape' THEN 'Pack of 12 clear acrylic carton-sealing packing tape rolls for warehouse fulfillment.'
  ELSE description
END
WHERE org_id = 'org_demo_stockroom';
