DO $$ BEGIN
  EXECUTE format('REVOKE SELECT (personal_tenant_id) ON user_accounts FROM %I',current_setting('app.admin_control_role'));
END $$;
DROP VIEW admin_cli_playground_audit;
DROP VIEW admin_cli_playground_principal;
DROP POLICY user_accounts_cli_playground_read ON user_accounts;
ALTER POLICY agent_definitions_runtime_read ON agent_definitions USING (status='published');
ALTER TABLE agent_definitions DROP COLUMN cli_workspace_id;
ALTER TABLE agent_evaluation_suites DROP COLUMN cli_workspace_id;
ALTER TABLE admin_cli_login_requests DROP COLUMN workspace_id;
ALTER TABLE admin_access_tokens DROP COLUMN workspace_id;
ALTER TABLE admin_access_tokens DROP COLUMN workflow_proof_hash;
