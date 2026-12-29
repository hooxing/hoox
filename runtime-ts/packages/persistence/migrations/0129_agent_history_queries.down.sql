-- agent_history_queries：在此编写对应的回退；无法安全回退时应明确失败。
-- 已合并或执行的迁移不可修改；新变化必须追加迁移。
DROP INDEX agent_evaluation_runs_definition_history_idx,agent_evaluation_runs_definition_revision_idx;

DROP VIEW admin_run_screening_groups;
CREATE VIEW admin_run_screening_groups WITH (security_barrier=true) AS
SELECT batch.group_id,batch.id,batch.tenant_id,batch.actor_user_id,batch.idempotency_key,batch.created_at
FROM run_screening_batches batch
JOIN admin_integration_tenant_directory tenant USING (tenant_id)
JOIN platform_control_operators actor ON actor.user_id=NULLIF(current_setting('app.user_id',true),'')
JOIN user_accounts account ON account.user_id=actor.user_id
WHERE batch.group_id IS NOT NULL AND actor.role='admin' AND actor.status='active' AND account.status='active';
REVOKE ALL ON admin_run_screening_groups FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_screening_groups TO %I',current_setting('app.admin_control_role'));
END $$;
