SET LOCAL lock_timeout = '5s';

ALTER TABLE admin_access_tokens ADD COLUMN auto_renew boolean NOT NULL DEFAULT false;
ALTER TABLE admin_access_token_audits ADD COLUMN used_at timestamptz;
CREATE INDEX admin_access_token_successful_uses_idx
  ON admin_access_token_audits (token_id, used_at DESC) WHERE used_at IS NOT NULL;

-- 复用逐请求审计记录最近成功使用时间，避免并发请求更新同一令牌行。
CREATE VIEW admin_access_token_lifetimes AS
SELECT token.id,
       CASE WHEN token.auto_renew THEN use.used_at ELSE token.last_used_at END AS last_used_at,
       GREATEST(token.expires_at, use.used_at + interval '720 hours') AS expires_at
FROM admin_access_tokens token
LEFT JOIN LATERAL (
  SELECT used_at FROM admin_access_token_audits
  WHERE token.auto_renew AND token_id=token.id AND used_at IS NOT NULL
    AND (token.revoked_at IS NULL OR used_at < token.revoked_at)
  ORDER BY used_at DESC LIMIT 1
) use ON true;

CREATE OR REPLACE VIEW admin_cli_playground_principal WITH (security_barrier=true) AS
SELECT t.id AS token_id, t.created_by AS user_id, a.personal_tenant_id AS tenant_id, t.workspace_id
FROM admin_access_tokens t
JOIN admin_access_token_lifetimes lifetime ON lifetime.id=t.id
JOIN user_accounts a ON a.user_id=t.created_by AND a.status='active'
JOIN platform_control_operators o ON o.user_id=t.created_by AND o.status='active' AND o.role='admin'
WHERE t.workspace_id=a.personal_tenant_id AND lifetime.expires_at > statement_timestamp() AND t.revoked_at IS NULL
  AND 'agent-config:write'=ANY(t.scopes)
  AND encode(t.workflow_proof_hash,'hex')=current_setting('app.cli_playground_proof',true);

CREATE OR REPLACE VIEW admin_cli_playground_audit WITH (security_barrier=true) AS
SELECT audit_id,token_id,creator_user_id,route,result,used_at FROM admin_access_token_audits a
WHERE route='POST /v1/playground/runs' AND result='scope_allowed'
  AND (used_at IS NULL OR used_at=statement_timestamp())
  AND EXISTS (SELECT 1 FROM admin_cli_playground_principal p WHERE p.token_id=a.token_id AND p.user_id=a.creator_user_id)
WITH LOCAL CHECK OPTION;

CREATE OR REPLACE VIEW admin_cli_user_app_runs WITH (security_barrier=true) AS
SELECT snapshot.tenant_id, snapshot.run_id, snapshot.definition_id
FROM admin_access_tokens token
JOIN admin_access_token_lifetimes lifetime ON lifetime.id=token.id
JOIN user_accounts account ON account.user_id=token.created_by
  AND account.status='active' AND account.personal_tenant_id=token.workspace_id
JOIN platform_control_operators actor ON actor.user_id=token.created_by
  AND actor.status='active' AND actor.role='admin'
JOIN agent_definitions agent ON agent.cli_workspace_id=token.workspace_id
JOIN run_agent_snapshots snapshot ON snapshot.definition_id=agent.id AND snapshot.user_app
WHERE token.id=NULLIF(current_setting('app.cli_user_app_token_id',true),'')::uuid
  AND token.created_by=NULLIF(current_setting('app.user_id',true),'')
  AND token.revoked_at IS NULL AND lifetime.expires_at > statement_timestamp()
  AND 'user-app-runs:read'=ANY(token.delegated_scopes);

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_access_token_lifetimes TO %I', current_setting('app.admin_control_role'));
  EXECUTE format($policy$ALTER POLICY user_accounts_cli_playground_read ON user_accounts TO %I USING (EXISTS (
    SELECT 1 FROM admin_access_tokens t
    JOIN admin_access_token_lifetimes lifetime ON lifetime.id=t.id
    WHERE t.created_by=user_accounts.user_id
      AND encode(t.workflow_proof_hash,'hex')=current_setting('app.cli_playground_proof',true)
      AND t.workspace_id IS NOT NULL AND lifetime.expires_at > statement_timestamp() AND t.revoked_at IS NULL
  ))$policy$, current_user);
END $$;
