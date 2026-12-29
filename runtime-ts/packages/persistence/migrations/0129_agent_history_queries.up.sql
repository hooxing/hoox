-- agent_history_queries：在此编写向前迁移。
-- 已合并或执行的迁移不可修改；新变化必须追加迁移。
SET LOCAL lock_timeout = '5s';

CREATE INDEX agent_evaluation_runs_definition_history_idx
  ON agent_evaluation_runs(definition_id,created_at DESC,id DESC);
CREATE INDEX agent_evaluation_runs_definition_revision_idx
  ON agent_evaluation_runs(definition_id,revision_id);

-- 批次组跨空间，只在原有管理员视图中提供成员 Run 的 Agent 标识。
CREATE OR REPLACE VIEW admin_run_screening_groups WITH (security_barrier=true) AS
SELECT batch.group_id,batch.id,batch.tenant_id,batch.actor_user_id,batch.idempotency_key,batch.created_at,
       ARRAY(SELECT DISTINCT snapshot.definition_id
         FROM run_screening_batch_runs member
         JOIN run_agent_snapshots snapshot USING (tenant_id,run_id)
         WHERE member.tenant_id=batch.tenant_id AND member.batch_id=batch.id) AS agent_definition_ids
FROM run_screening_batches batch
JOIN admin_integration_tenant_directory tenant USING (tenant_id)
JOIN platform_control_operators actor ON actor.user_id=NULLIF(current_setting('app.user_id',true),'')
JOIN user_accounts account ON account.user_id=actor.user_id
WHERE batch.group_id IS NOT NULL AND actor.role='admin' AND actor.status='active' AND account.status='active';
