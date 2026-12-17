-- Additive: earlier Workers keep their existing tables and permissions.
CREATE TABLE billing_plans (
  plan_id text PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'team')),
  monthly_units integer NOT NULL CHECK (monthly_units > 0),
  monthly_price_cents integer NOT NULL CHECK (monthly_price_cents >= 0),
  background_jobs boolean NOT NULL
);
INSERT INTO billing_plans VALUES ('free',20,0,false),('pro',2000,1900,true),('team',10000,5900,true);
REVOKE ALL ON billing_plans FROM PUBLIC, stockroom_connector_step11;
GRANT SELECT ON billing_plans TO stockroom_connector_step11;

CREATE TABLE company_billing (
  org_id text PRIMARY KEY,
  plan_id text NOT NULL DEFAULT 'free' REFERENCES billing_plans(plan_id),
  subscription_id text,
  last_event_created bigint NOT NULL DEFAULT 0,
  last_event_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE billing_checkout_sessions (
  org_id text NOT NULL,
  session_id text NOT NULL UNIQUE,
  plan_id text NOT NULL REFERENCES billing_plans(plan_id),
  subscription_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, session_id)
);
CREATE TABLE billing_processed_events (
  org_id text NOT NULL,
  event_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

-- No direct grants on this routing index. Its owner alone can bypass its RLS
-- (deliberately not FORCE); the fixed SECURITY DEFINER functions expose only
-- exact-key lookup and insertion for the transaction's current tenant.
CREATE TABLE billing_lookup (lookup_key text PRIMARY KEY, org_id text NOT NULL);
ALTER TABLE billing_lookup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON billing_lookup FROM PUBLIC, stockroom_connector_step11;
CREATE FUNCTION billing_lookup_org(p_key text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ SELECT org_id FROM public.billing_lookup WHERE lookup_key = p_key $$;
REVOKE ALL ON FUNCTION billing_lookup_org(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_lookup_org(text) TO stockroom_connector_step11;
CREATE FUNCTION billing_record_lookup(p_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE tenant text := current_setting('app.tenant_id', true);
BEGIN
  IF tenant IS NULL OR tenant = '' THEN RAISE EXCEPTION 'Tenant required'; END IF;
  INSERT INTO public.billing_lookup(lookup_key, org_id) VALUES (p_key, tenant)
    ON CONFLICT (lookup_key) DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM public.billing_lookup WHERE lookup_key = p_key AND org_id = tenant)
    THEN RAISE EXCEPTION 'Billing routing conflict'; END IF;
END $$;
REVOKE ALL ON FUNCTION billing_record_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_record_lookup(text) TO stockroom_connector_step11;

ALTER TABLE company_billing ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_billing FORCE ROW LEVEL SECURITY;
CREATE POLICY company_billing_tenant ON company_billing
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE billing_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_checkout_tenant ON billing_checkout_sessions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE billing_processed_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_processed_events FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_events_tenant ON billing_processed_events
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE ALL ON company_billing, billing_checkout_sessions, billing_processed_events FROM PUBLIC, stockroom_connector_step11;
GRANT SELECT, INSERT, UPDATE ON company_billing, billing_checkout_sessions TO stockroom_connector_step11;
GRANT SELECT, INSERT ON billing_processed_events TO stockroom_connector_step11;
