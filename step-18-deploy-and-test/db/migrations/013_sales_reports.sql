-- 013_sales_reports.sql
-- Durable year-end sales reports (step 13).
--
-- One row is one report. The Workflow keeps the durable progress; this table
-- keeps the status the model can read, the computed summary, and the approval
-- decision. report_id is also the Workflow instance id, so an approval event
-- can be sent to exactly one run.
--
-- The summary is JSONB because its shape belongs to the report, not to the
-- relational model: it is written once, read whole, and never joined. Every
-- row carries org_id and row-level security, exactly like the sales tables.

CREATE TABLE IF NOT EXISTS sales_reports (
  org_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  report_year INTEGER NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'waiting_for_approval',
                      'published', 'refused', 'failed')),
  current_step TEXT,
  snapshot_at TIMESTAMPTZ NOT NULL,
  summary JSONB,
  approval_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'declined', 'expired')),
  approved_by TEXT,
  approval_note TEXT,
  refusal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  PRIMARY KEY (org_id, report_id)
);

CREATE INDEX IF NOT EXISTS idx_sales_reports_org_created
  ON sales_reports (org_id, created_at DESC);

ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON sales_reports;
CREATE POLICY tenant_isolation ON sales_reports
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The least-privilege connector may read and write reports, nothing more.
-- The ALTER DEFAULT PRIVILEGES in migration 006 already covers new tables; the
-- explicit grant keeps this migration readable on its own.
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_reports
  TO stockroom_connector_step11;
REVOKE TRUNCATE ON sales_reports FROM stockroom_connector_step11;
REVOKE TRUNCATE ON sales_reports FROM PUBLIC;
