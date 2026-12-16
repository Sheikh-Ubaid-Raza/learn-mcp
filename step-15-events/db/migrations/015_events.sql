-- Additive Step 15 outbox. Older Workers do not write or consume this table.
CREATE TABLE IF NOT EXISTS event_outbox (
  org_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  position BIGINT GENERATED ALWAYS AS IDENTITY,
  name TEXT NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  user_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  data JSONB NOT NULL,
  dedupe_key TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  queued_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS event_outbox_pending ON event_outbox(org_id, position)
  WHERE delivered_at IS NULL;
ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE, DELETE ON event_outbox TO stockroom_connector_step11;
GRANT USAGE, SELECT ON SEQUENCE event_outbox_position_seq TO stockroom_connector_step11;
REVOKE TRUNCATE ON event_outbox FROM stockroom_connector_step11;
