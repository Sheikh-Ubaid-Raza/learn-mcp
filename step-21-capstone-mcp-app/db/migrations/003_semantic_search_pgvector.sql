-- 003_semantic_search_pgvector.sql
-- Extra: Semantic search over supplier terms/policies and product catalog (1024-dim bge-m3).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS supplier_documents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('supplier_terms', 'return_policy', 'catalog_spec')),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_supplier_docs_org ON supplier_documents (org_id, doc_type, title);

CREATE TABLE IF NOT EXISTS document_passages (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES supplier_documents(id) ON DELETE CASCADE,
  line_start INTEGER NOT NULL CHECK (line_start >= 1),
  line_end INTEGER NOT NULL CHECK (line_end >= line_start),
  passage_text TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding vector(1024) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_doc_passages_org_doc ON document_passages (org_id, document_id);

CREATE TABLE IF NOT EXISTS product_embeddings (
  product_id TEXT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding vector(1024) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_embeddings_org ON product_embeddings (org_id);

REVOKE ALL ON supplier_documents, document_passages, product_embeddings FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON supplier_documents, document_passages, product_embeddings TO stockroom_connector;

ALTER TABLE supplier_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplier_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS supplier_documents_tenant_isolation ON supplier_documents;
CREATE POLICY supplier_documents_tenant_isolation ON supplier_documents
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE document_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_passages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS document_passages_tenant_isolation ON document_passages;
CREATE POLICY document_passages_tenant_isolation ON document_passages
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE product_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_embeddings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS product_embeddings_tenant_isolation ON product_embeddings;
CREATE POLICY product_embeddings_tenant_isolation ON product_embeddings
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
