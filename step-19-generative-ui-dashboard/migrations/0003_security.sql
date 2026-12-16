CREATE TABLE IF NOT EXISTS security_confirmations (
  nonce TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS security_confirmations_expiry ON security_confirmations(expires_at);
