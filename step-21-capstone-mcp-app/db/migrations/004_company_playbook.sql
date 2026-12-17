-- 004_company_playbook.sql
-- Extra: Tenant-private company playbook for Skills over MCP + plain-tool fallback.

CREATE TABLE IF NOT EXISTS company_playbooks (
  org_id TEXT PRIMARY KEY,
  reorder_policy TEXT NOT NULL,
  approvers_note TEXT NOT NULL,
  preferred_lead_buffer_days INTEGER NOT NULL DEFAULT 2 CHECK (preferred_lead_buffer_days >= 0),
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

REVOKE ALL ON company_playbooks FROM PUBLIC, stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON company_playbooks TO stockroom_connector;

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_playbooks_tenant_isolation ON company_playbooks;
CREATE POLICY company_playbooks_tenant_isolation ON company_playbooks
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
