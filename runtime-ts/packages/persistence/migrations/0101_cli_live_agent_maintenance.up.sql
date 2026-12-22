SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_definitions ADD COLUMN runtime_public boolean;
ALTER POLICY agent_definitions_runtime_read ON agent_definitions USING (
  status='published' AND (
    COALESCE(runtime_public, cli_workspace_id IS NULL)
    OR cli_workspace_id=NULLIF(current_setting('app.tenant_id',true),'')
  )
);

CREATE TABLE agent_cli_publish_requests (
  id text PRIMARY KEY,
  token_id uuid NOT NULL REFERENCES admin_access_tokens(id),
  actor_user_id text NOT NULL REFERENCES app_users(id),
  workspace_id text NOT NULL,
  definition_id text NOT NULL REFERENCES agent_definitions(id),
  current_revision_id text NOT NULL,
  target_revision_id text NOT NULL,
  expected_generation bigint NOT NULL,
  user_app_generation bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (definition_id,current_revision_id) REFERENCES agent_revisions(definition_id,id),
  FOREIGN KEY (definition_id,target_revision_id) REFERENCES agent_revisions(definition_id,id)
);
ALTER TABLE agent_cli_publish_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_cli_publish_requests FORCE ROW LEVEL SECURITY;

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format('GRANT UPDATE (runtime_public) ON agent_definitions TO %I', control_role);
  EXECUTE format('GRANT SELECT, INSERT ON agent_cli_publish_requests TO %I', control_role);
  EXECUTE format($policy$
    CREATE POLICY agent_cli_publish_requests_admin ON agent_cli_publish_requests TO %I
    USING (actor_user_id=NULLIF(current_setting('app.user_id',true),'') AND EXISTS (
      SELECT 1 FROM platform_control_operators o
      WHERE o.user_id=actor_user_id AND o.status='active' AND o.role='admin'
    ))
  $policy$, control_role);
END $$;
