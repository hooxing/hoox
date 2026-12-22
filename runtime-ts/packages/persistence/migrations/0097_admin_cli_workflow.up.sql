SET LOCAL lock_timeout = '5s';

ALTER TABLE admin_access_tokens ADD COLUMN workspace_id text CHECK (workspace_id IS NULL OR (
  length(workspace_id) BETWEEN 1 AND 128 AND 'agent-config:write' = ANY(scopes)
));
ALTER TABLE admin_cli_login_requests ADD COLUMN workspace_id text CHECK (workspace_id IS NULL OR write_access);

ALTER TABLE agent_definitions ADD COLUMN cli_workspace_id text;
ALTER TABLE agent_evaluation_suites ADD COLUMN cli_workspace_id text;
ALTER POLICY agent_definitions_runtime_read ON agent_definitions USING (
  status='published' AND (cli_workspace_id IS NULL OR cli_workspace_id=NULLIF(current_setting('app.tenant_id',true),''))
);

-- Runtime 只得到持有效授权的个人空间身份，并继续使用 Playground 已有的 Membership 与 RLS。
CREATE VIEW admin_cli_playground_principal WITH (security_barrier=true) AS
SELECT t.id AS token_id, t.created_by AS user_id, a.personal_tenant_id AS tenant_id, t.workspace_id
FROM admin_access_tokens t
JOIN user_accounts a ON a.user_id=t.created_by AND a.status='active'
JOIN platform_control_operators o ON o.user_id=t.created_by AND o.status='active' AND o.role='admin'
WHERE t.workspace_id=a.personal_tenant_id AND t.expires_at > clock_timestamp() AND t.revoked_at IS NULL
  AND 'agent-config:write'=ANY(t.scopes)
  AND t.token_prefix=left(current_setting('app.cli_playground_token',true),16)
  AND t.token_hash=sha256(t.token_salt||convert_to(current_setting('app.cli_playground_token',true),'UTF8'));

DO $$
DECLARE runtime_role text := current_setting('app.runtime_role');
        control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format($policy$CREATE POLICY user_accounts_cli_playground_read ON user_accounts FOR SELECT TO %I USING (EXISTS (
    SELECT 1 FROM admin_access_tokens t WHERE t.created_by=user_accounts.user_id
      AND t.token_prefix=left(current_setting('app.cli_playground_token',true),16)
      AND t.token_hash=sha256(t.token_salt||convert_to(current_setting('app.cli_playground_token',true),'UTF8'))
      AND t.workspace_id IS NOT NULL AND t.expires_at > clock_timestamp() AND t.revoked_at IS NULL
  ))$policy$, current_user);
  EXECUTE format('GRANT SELECT ON admin_cli_playground_principal TO %I',runtime_role);
  EXECUTE format('GRANT UPDATE (workspace_id) ON admin_cli_login_requests TO %I',control_role);
  EXECUTE format('GRANT SELECT (personal_tenant_id) ON user_accounts TO %I',control_role);
  EXECUTE format($policy$CREATE POLICY admin_access_token_playground_audit ON admin_access_token_audits FOR INSERT TO %I WITH CHECK (
    result='scope_allowed' AND route='POST /v1/playground/runs' AND EXISTS (
      SELECT 1 FROM admin_cli_playground_principal p WHERE p.token_id=admin_access_token_audits.token_id AND p.user_id=admin_access_token_audits.creator_user_id
    )
  )$policy$, runtime_role);
  EXECUTE format('GRANT INSERT ON admin_access_token_audits TO %I',runtime_role);
END $$;
