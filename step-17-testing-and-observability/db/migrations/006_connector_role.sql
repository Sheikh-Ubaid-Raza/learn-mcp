-- 006_connector_role.sql
-- A least-privilege role for the Worker (book lesson 19.10).
--
-- Why a migration and not the Neon console: a role created in the console or API
-- joins neon_superuser and gets BYPASSRLS, which skips every policy. This role is
-- created with NOBYPASSRLS and can only read and write business rows.
--
-- The password is NOT set here. A committed migration must never hold a secret.
-- After this migration, the owner runs one ALTER ROLE ... PASSWORD statement in
-- the Neon SQL editor (see NOTES.md), then uses that role in Hyperdrive.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector_step11') THEN
    CREATE ROLE stockroom_connector_step11 LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOSUPERUSER;
  END IF;
END
$$;

-- Re-assert the guard on every run, in case the role existed already.
-- NOSUPERUSER is deliberately absent: on Neon the owner (neondb_owner) has
-- CREATEROLE but not superuser, and only a superuser may alter the SUPERUSER
-- attribute. The role was created without SUPERUSER above, so it never gains it.
ALTER ROLE stockroom_connector_step11 NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- The connector may use the public schema but may not create objects in it.
REVOKE ALL ON SCHEMA public FROM stockroom_connector_step11;
GRANT USAGE ON SCHEMA public TO stockroom_connector_step11;

-- The connector can read every table (schema metadata included) and can write
-- only the five business tables. It cannot create, alter or drop them.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO stockroom_connector_step11;
GRANT INSERT, UPDATE, DELETE
  ON customers, categories, products, orders, order_items
  TO stockroom_connector_step11;

-- Tables added by later migrations get the same rights, never more.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO stockroom_connector_step11;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector_step11;

-- Row-level security does not apply to TRUNCATE, so take it away explicitly.
-- Nobody needs it: a reset is a migration, not a tool call.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM stockroom_connector_step11;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC;

-- The connector inherits CONNECT from PUBLIC, which Neon grants by default.
-- We do not run GRANT CONNECT ON DATABASE here: the database name varies per
-- branch, and a dynamic grant inside a transaction is not reliable in every
-- Postgres build (PGlite, used by the tests, rejects it). If a client ever
-- revokes CONNECT from PUBLIC, run this once as the owner, on that branch:
--   GRANT CONNECT ON DATABASE <database_name> TO stockroom_connector_step11;
