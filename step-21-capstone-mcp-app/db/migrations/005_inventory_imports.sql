-- 005_inventory_imports.sql
-- Extra: Bounded background CSV import tracking for stock counts and supplier price lists.

CREATE TABLE IF NOT EXISTS inventory_imports (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  import_type TEXT NOT NULL CHECK (import_type IN ('stock_counts', 'supplier_prices')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'completed_with_errors', 'failed')),
  total_rows INTEGER NOT NULL CHECK (total_rows >= 0),
  processed_rows INTEGER NOT NULL DEFAULT 0 CHECK (processed_rows >= 0),
  succeeded_rows INTEGER NOT NULL DEFAULT 0 CHECK (succeeded_rows >= 0),
  failed_rows INTEGER NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
  error_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_inventory_imports_org ON inventory_imports (org_id, created_at DESC);

REVOKE ALL ON inventory_imports FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON inventory_imports TO stockroom_connector;

ALTER TABLE inventory_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_imports_tenant_isolation ON inventory_imports;
CREATE POLICY inventory_imports_tenant_isolation ON inventory_imports
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
