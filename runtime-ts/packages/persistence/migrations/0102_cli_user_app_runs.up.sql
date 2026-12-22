SET LOCAL lock_timeout = '5s';

CREATE VIEW admin_user_app_run_origins WITH (security_barrier=true) AS
SELECT tenant_id,run_id FROM run_agent_snapshots WHERE user_app;

CREATE VIEW admin_cli_user_app_runs WITH (security_barrier=true) AS
SELECT snapshot.tenant_id, snapshot.run_id, snapshot.definition_id
FROM admin_access_tokens token
JOIN user_accounts account ON account.user_id=token.created_by
  AND account.status='active' AND account.personal_tenant_id=token.workspace_id
JOIN platform_control_operators actor ON actor.user_id=token.created_by
  AND actor.status='active' AND actor.role='admin'
JOIN agent_definitions agent ON agent.cli_workspace_id=token.workspace_id
JOIN run_agent_snapshots snapshot ON snapshot.definition_id=agent.id AND snapshot.user_app
WHERE token.id=NULLIF(current_setting('app.cli_user_app_token_id',true),'')::uuid
  AND token.created_by=NULLIF(current_setting('app.user_id',true),'')
  AND token.revoked_at IS NULL AND token.expires_at > clock_timestamp()
  AND 'user-app-runs:read'=ANY(token.delegated_scopes);

CREATE INDEX run_agent_snapshots_user_app_definition_idx
  ON run_agent_snapshots(definition_id,tenant_id,run_id) WHERE user_app;

ALTER TABLE run_screening_batches ADD COLUMN cli_user_app_only boolean NOT NULL DEFAULT false;

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_cli_user_app_runs, admin_user_app_run_origins TO %I',current_setting('app.admin_control_role'));
END $$;
