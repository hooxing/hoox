-- 回退删除缓存写入观测并恢复旧约束；admin_run_directory 追加的末尾列无害，保留以免破坏依赖视图。
SET LOCAL lock_timeout = '5s';

DROP VIEW IF EXISTS admin_model_usage_24h;
DELETE FROM thread_continuity_metric_observations WHERE metric_name='model_cache_write_tokens';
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
    'model_generation_duration_ms','model_generation_count'
  ));
