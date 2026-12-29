SET LOCAL lock_timeout = '5s';

CREATE INDEX agent_evaluation_runs_definition_history_idx
  ON agent_evaluation_runs(definition_id,created_at DESC,id DESC);
CREATE INDEX agent_evaluation_runs_definition_revision_idx
  ON agent_evaluation_runs(definition_id,revision_id);
CREATE INDEX run_agent_snapshots_definition_run_idx
  ON run_agent_snapshots(definition_id,tenant_id,run_id);

-- 通过已有管理员视图限制批次组访问。用快照的 Agent 标识定位成员，只公开分组关系。
CREATE VIEW admin_run_screening_group_agents WITH (security_barrier=true) AS
SELECT group_batch.group_id,snapshot.definition_id AS agent_definition_id
FROM run_agent_snapshots snapshot
JOIN run_screening_batch_runs member USING (tenant_id,run_id)
JOIN admin_run_screening_groups group_batch ON group_batch.tenant_id=member.tenant_id AND group_batch.id=member.batch_id;
REVOKE ALL ON admin_run_screening_group_agents FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_screening_group_agents TO %I',current_setting('app.admin_control_role'));
END $$;
