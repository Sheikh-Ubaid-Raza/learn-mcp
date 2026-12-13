-- 011_company_playbook.sql
-- One playbook row per company: its sales targets, product terms and sign-off
-- steps, written by an admin through update_company_playbook and rendered into
-- that company's company-playbook skill.
--
-- The values are plain text and are always quoted as data inside a fixed skill
-- template. They are not free-form instructions to the model, and they never
-- change what the server lets a caller do.
--
-- Lengths are capped here as well as in the tool schema, because the database is
-- the last line of defence: a playbook is a few short rules, not a document.

CREATE TABLE IF NOT EXISTS company_playbook (
  org_id TEXT PRIMARY KEY,
  sales_targets TEXT NOT NULL DEFAULT '',
  product_terms TEXT NOT NULL DEFAULT '',
  signoff_steps TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT company_playbook_lengths CHECK (
    char_length(sales_targets) <= 500
    AND char_length(product_terms) <= 500
    AND char_length(signoff_steps) <= 500
  )
);

GRANT SELECT, INSERT, UPDATE, DELETE ON company_playbook TO stockroom_connector_step11;

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON company_playbook;
CREATE POLICY tenant_isolation ON company_playbook
  FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
