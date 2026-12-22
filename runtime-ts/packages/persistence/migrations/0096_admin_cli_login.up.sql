CREATE TABLE admin_cli_login_requests (
  proof_hash bytea PRIMARY KEY CHECK (octet_length(proof_hash) = 32),
  verification_code text UNIQUE NOT NULL CHECK (verification_code ~ '^[A-Z2-9]{8}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_polled_at timestamptz,
  approved_by text,
  approved_at timestamptz,
  write_access boolean,
  redeemed_token_id uuid,
  CHECK (expires_at > created_at),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CHECK ((approved_by IS NULL) = (write_access IS NULL)),
  CHECK (redeemed_token_id IS NULL OR approved_by IS NOT NULL)
);

CREATE INDEX admin_cli_login_requests_expiration_idx ON admin_cli_login_requests(expires_at);

ALTER TABLE admin_cli_login_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_cli_login_requests FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format('CREATE POLICY admin_cli_login_requests_control ON admin_cli_login_requests FOR ALL TO %I USING (true) WITH CHECK (true)', control_role);
  EXECUTE format('GRANT SELECT, INSERT, DELETE ON admin_cli_login_requests TO %I', control_role);
  EXECUTE format('GRANT UPDATE (last_polled_at, approved_by, approved_at, write_access, redeemed_token_id) ON admin_cli_login_requests TO %I', control_role);
END $$;
