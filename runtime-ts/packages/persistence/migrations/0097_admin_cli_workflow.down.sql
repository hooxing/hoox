DO $$ BEGIN
  EXECUTE format('REVOKE INSERT ON admin_access_token_audits FROM %I',current_setting('app.runtime_role'));
  EXECUTE format('REVOKE SELECT (personal_tenant_id) ON user_accounts FROM %I',current_setting('app.admin_control_role'));
END $$;
DROP POLICY admin_access_token_playground_audit ON admin_access_token_audits;
DROP VIEW admin_cli_playground_principal;
DROP POLICY user_accounts_cli_playground_read ON user_accounts;
ALTER POLICY agent_definitions_runtime_read ON agent_definitions USING (status='published');
ALTER TABLE agent_definitions DROP COLUMN cli_workspace_id;
ALTER TABLE agent_evaluation_suites DROP COLUMN cli_workspace_id;
ALTER TABLE admin_cli_login_requests DROP COLUMN workspace_id;
ALTER TABLE admin_access_tokens DROP COLUMN workspace_id;
