-- 012_order_imports.sql
-- Background order imports (step 12).
--
-- An import is one CSV upload. Its rows are queued in batches and the consumer
-- records one outcome per row. The outcome table is the source of truth for the
-- counters, so a message delivered twice cannot count a row twice: the primary
-- key (org_id, import_id, row_no) turns a repeat into the same update.
--
-- Both tables carry org_id and row-level security, exactly like the sales
-- tables, so an import can never read or write another company's rows.

CREATE TABLE IF NOT EXISTS imports (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  source_name TEXT NOT NULL,
  total_rows INTEGER NOT NULL CHECK (total_rows > 0),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'refused')),
  refusal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE IF NOT EXISTS import_rows (
  org_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  row_no INTEGER NOT NULL CHECK (row_no > 0),
  status TEXT NOT NULL CHECK (status IN ('done', 'failed')),
  reason TEXT,
  order_id TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES imports(org_id, import_id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_import_rows_status
  ON import_rows (org_id, import_id, status);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON imports;
CREATE POLICY tenant_isolation ON imports
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON import_rows;
CREATE POLICY tenant_isolation ON import_rows
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The least-privilege connector may read and write outcomes, nothing more.
-- The ALTER DEFAULT PRIVILEGES in migration 006 already covers new tables; the
-- explicit grant keeps this migration readable on its own.
GRANT SELECT, INSERT, UPDATE, DELETE ON imports, import_rows
  TO stockroom_connector_step11;
REVOKE TRUNCATE ON imports, import_rows FROM stockroom_connector_step11;
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC;
