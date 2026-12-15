-- 追加缓存写入 Token 观测与只读的模型用量观测视图；历史迁移与既有观测行保持不变。
SET LOCAL lock_timeout = '5s';

ALTER TABLE thread_continuity_metric_observations
  DROP CONSTRAINT thread_continuity_metric_observations_metric_name_check;
ALTER TABLE thread_continuity_metric_observations
  ADD CONSTRAINT thread_continuity_metric_observations_metric_name_check CHECK (metric_name IN (
    'thread_input_total','steer_apply_latency_ms','steer_to_follow_up_total',
    'follow_up_queue_depth','follow_up_wait_ms','thread_writer_conflict_total',
    'context_rebuild_latency_ms','context_visible_tokens','context_tokens_before_compaction',
    'context_tokens_after_compaction','compaction_latency_ms','compaction_total',
    'context_recovery_digest_mismatch_total','context_window_number',
    'sandbox_handoff_total','sandbox_resume_total','sandbox_resume_latency_ms',
    'sandbox_create_latency_ms','workspace_materialize_latency_ms','sandbox_paused_seconds',
    'sandbox_snapshot_bytes','sandbox_cold_rebuild_total','sandbox_unknown_total',
    'sandbox_revision_mismatch_total','sandbox_idle_running_seconds',
    'model_input_tokens','model_output_tokens','model_cache_read_tokens',
    'model_cache_write_tokens','model_generation_duration_ms','model_generation_count'
  ));

-- 仅暴露模型用量数值观测（无正文）与 Run 固定计价快照中的模型名，供运营者读取；
-- model_id 缺失（无计价快照）归入空串。回退时整体删除，不改动既有视图。
CREATE VIEW admin_model_usage_observations WITH (security_barrier=true) AS
SELECT metric.tenant_id,metric.run_id,run.origin,COALESCE(pricing.model_id,'') AS model_id,
  metric.metric_name,metric.value,metric.observed_at
FROM thread_continuity_metric_observations metric
JOIN runs run ON run.tenant_id=metric.tenant_id AND run.id=metric.run_id
LEFT JOIN run_model_pricing_snapshots pricing
  ON pricing.tenant_id=metric.tenant_id AND pricing.run_id=metric.run_id
WHERE metric.metric_name IN ('model_input_tokens','model_output_tokens','model_cache_read_tokens',
    'model_cache_write_tokens','model_generation_duration_ms')
  AND EXISTS (SELECT 1 FROM platform_control_operators actor
    WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active');

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_model_usage_observations TO %I',current_setting('app.admin_control_role'));
END $$;
