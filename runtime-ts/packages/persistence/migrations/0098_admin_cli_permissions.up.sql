SET LOCAL lock_timeout = '5s';

ALTER TABLE admin_cli_login_requests ADD COLUMN delegated_scopes text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(delegated_scopes) = 0 OR (workspace_id IS NOT NULL
    AND cardinality(delegated_scopes) <= 16 AND array_position(delegated_scopes, NULL) IS NULL));
ALTER TABLE admin_access_tokens ADD COLUMN delegated_scopes text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(delegated_scopes) = 0 OR (workspace_id IS NOT NULL
    AND cardinality(delegated_scopes) <= 16 AND array_position(delegated_scopes, NULL) IS NULL));

DO $$
BEGIN
  EXECUTE format('GRANT UPDATE (delegated_scopes) ON admin_cli_login_requests TO %I',
    current_setting('app.admin_control_role'));
END $$;
