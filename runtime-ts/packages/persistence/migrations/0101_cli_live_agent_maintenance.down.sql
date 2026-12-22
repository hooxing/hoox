SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_definitions NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM agent_definitions
    WHERE runtime_public IS DISTINCT FROM (cli_workspace_id IS NULL)
      AND runtime_public IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Agent 的公开范围与 CLI 归属已经分离，无法安全回退';
  END IF;
END $$;
ALTER TABLE agent_definitions FORCE ROW LEVEL SECURITY;

DROP TABLE agent_cli_publish_requests;
ALTER POLICY agent_definitions_runtime_read ON agent_definitions USING (
  status='published' AND (cli_workspace_id IS NULL OR cli_workspace_id=NULLIF(current_setting('app.tenant_id',true),''))
);
ALTER TABLE agent_definitions DROP COLUMN runtime_public;
