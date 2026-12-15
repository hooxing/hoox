-- 追加缓存写入 Token 观测，并在既有后台视图末尾追加缓存写入与按模型切分的 24h 用量列；
-- 不新增视图，沿用既有授权白名单。历史迁移与既有观测行保持不变。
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

CREATE OR REPLACE VIEW admin_run_directory WITH (security_barrier=true) AS
SELECT
  run.tenant_id, run.id AS run_id, run.thread_id, run.status, run.created_at, run.updated_at,
  snapshot.definition_id AS agent_definition_id, snapshot.revision_id AS agent_revision_id,
  run.origin,
  COALESCE(attempts.attempt_count,0)::bigint AS attempt_count,
  COALESCE(attempts.items,'[]'::jsonb) AS attempts,
  latest.attempt_id AS latest_attempt_id, latest.status AS latest_attempt_status,
  latest.created_at AS latest_attempt_started_at, latest.finished_at AS latest_attempt_finished_at,
  COALESCE(usage.model_calls,0)::bigint AS model_calls,
  COALESCE(usage.input_tokens,0)::text AS input_tokens,
  COALESCE(usage.output_tokens,0)::text AS output_tokens,
  COALESCE(usage.cache_read_tokens,0)::text AS cache_read_tokens,
  COALESCE(usage.generation_duration_ms,0)::text AS generation_duration_ms,
  COALESCE(events.event_count,0)::bigint AS event_count,
  COALESCE(events.tool_calls,0)::bigint AS tool_calls,
  COALESCE(events.failed_tool_calls,0)::bigint AS failed_tool_calls,
  COALESCE(events.error_count,0)::bigint AS error_count,
  CASE WHEN EXISTS (SELECT 1 FROM platform_control_operators admin
    WHERE admin.user_id=NULLIF(current_setting('app.user_id',true),'')
      AND admin.status='active' AND admin.role='admin') THEN thread.title ELSE '' END AS thread_title,
  CASE WHEN EXISTS (SELECT 1 FROM platform_control_operators admin
    WHERE admin.user_id=NULLIF(current_setting('app.user_id',true),'')
      AND admin.status='active' AND admin.role='admin') THEN input.input_text ELSE NULL END AS user_input,
  account.email AS user_email,
  account.display_name AS user_display_name,
  snapshot.content->>'displayName' AS agent_display_name,
  -- 无观测行（历史 Run 或 Provider 未上报）为 NULL，与上报 0 区分。
  usage.cache_write_tokens::text AS cache_write_tokens
FROM runs run
JOIN threads thread ON thread.tenant_id=run.tenant_id AND thread.id=run.thread_id
LEFT JOIN run_execution_inputs input ON input.tenant_id=run.tenant_id AND input.run_id=run.id
LEFT JOIN user_accounts account ON account.user_id=thread.created_by_user_id
LEFT JOIN run_agent_snapshots snapshot ON snapshot.tenant_id=run.tenant_id AND snapshot.run_id=run.id
LEFT JOIN LATERAL (
  SELECT count(*)::bigint AS attempt_count,
    jsonb_agg(jsonb_build_object('attemptId',attempt.attempt_id,'status',attempt.status,
      'stage',attempt.stage,'createdAt',attempt.created_at,'finishedAt',attempt.finished_at)
      ORDER BY attempt.created_at,attempt.attempt_id) AS items
  FROM execution_attempts attempt WHERE attempt.tenant_id=run.tenant_id AND attempt.run_id=run.id
) attempts ON true
LEFT JOIN LATERAL (
  SELECT attempt.attempt_id,attempt.status,attempt.created_at,attempt.finished_at
  FROM execution_attempts attempt WHERE attempt.tenant_id=run.tenant_id AND attempt.run_id=run.id
  ORDER BY attempt.created_at DESC,attempt.attempt_id DESC LIMIT 1
) latest ON true
LEFT JOIN LATERAL (
  SELECT count(*) FILTER (WHERE metric.metric_name='model_output_tokens') AS model_calls,
    sum(metric.value) FILTER (WHERE metric.metric_name='model_input_tokens') AS input_tokens,
    sum(metric.value) FILTER (WHERE metric.metric_name='model_output_tokens') AS output_tokens,
    sum(metric.value) FILTER (WHERE metric.metric_name='model_cache_read_tokens') AS cache_read_tokens,
    sum(metric.value) FILTER (WHERE metric.metric_name='model_cache_write_tokens') AS cache_write_tokens,
    sum(metric.value) FILTER (WHERE metric.metric_name='model_generation_duration_ms') AS generation_duration_ms
  FROM thread_continuity_metric_observations metric
  WHERE metric.tenant_id=run.tenant_id AND metric.run_id=run.id
    AND metric.metric_name IN ('model_input_tokens','model_output_tokens','model_cache_read_tokens','model_cache_write_tokens','model_generation_duration_ms')
) usage ON true
LEFT JOIN LATERAL (
  SELECT count(*) AS event_count,
    count(*) FILTER (WHERE event.kind='agent_event' AND event.payload->>'type'='tool.started') AS tool_calls,
    count(*) FILTER (WHERE event.kind='agent_event' AND event.payload->>'type'='tool.completed' AND event.payload->'isError'='true'::jsonb) AS failed_tool_calls,
    count(*) FILTER (WHERE (event.kind='agent_event' AND event.payload->>'type' IN ('error','runtime.notice'))
      OR (event.kind='attempt_state_changed' AND (event.payload ? 'code' OR event.payload->>'status' IN ('failed','cancelled','abandoned','recovery_required')))
      OR event.kind='artifact_correction_requested') AS error_count
  FROM run_events event WHERE event.tenant_id=run.tenant_id AND event.attempt_id=latest.attempt_id
) events ON true
WHERE EXISTS (SELECT 1 FROM platform_control_operators actor
  WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active');

CREATE OR REPLACE VIEW admin_runtime_statistics WITH (security_barrier=true) AS
WITH business_runs AS NOT MATERIALIZED (SELECT * FROM runs WHERE origin<>'playground'),
business_threads AS NOT MATERIALIZED (SELECT t.created_at,t.created_by_user_id,t.updated_at,t.status,t.is_playground FROM threads t WHERE NOT t.is_playground),
business_metrics AS NOT MATERIALIZED (
  SELECT metric.* FROM thread_continuity_metric_observations metric
   WHERE NOT EXISTS (SELECT 1 FROM runs pg WHERE pg.tenant_id=metric.tenant_id AND pg.id=metric.run_id AND pg.origin='playground')
)
SELECT
  clock_timestamp() AS generated_at,
  (SELECT count(*)::bigint FROM business_runs) AS runs_total,
  (SELECT count(*)::bigint FROM business_runs WHERE status='queued') AS runs_queued,
  (SELECT count(*)::bigint FROM business_runs WHERE status='running') AS runs_running,
  (SELECT count(*)::bigint FROM business_runs WHERE status='succeeded' AND updated_at>=clock_timestamp()-interval '24 hours') AS runs_succeeded_24h,
  (SELECT count(*)::bigint FROM business_runs WHERE status='failed' AND updated_at>=clock_timestamp()-interval '24 hours') AS runs_failed_24h,
  (SELECT count(*)::bigint FROM business_runs WHERE status='cancelled' AND updated_at>=clock_timestamp()-interval '24 hours') AS runs_cancelled_24h,
  (SELECT count(*)::bigint FROM run_dispatch_outbox WHERE state='ready') AS dispatch_pending,
  (SELECT count(*)::bigint FROM run_dispatch_outbox WHERE state='claimed') AS dispatch_claimed,
  (SELECT count(*)::bigint FROM sandbox_registry WHERE state='ready') AS sandboxes_active,
  (SELECT count(*)::bigint FROM sandbox_registry WHERE state='paused') AS sandboxes_paused,
  (SELECT count(*)::bigint FROM cleanup_outbox WHERE state IN ('pending','started','unknown')) AS sandbox_cleanup_pending,
  (SELECT count(*)::bigint FROM memory_ingestion_outbox WHERE state IN ('pending','claimed','submitted')) AS memory_pending,
  (SELECT count(*)::bigint FROM memory_ingestion_outbox WHERE state='failed') AS memory_failed,
  (SELECT count(*)::bigint FROM scheduled_tasks WHERE status='active') AS automations_active,
  (SELECT count(*)::bigint FROM scheduled_task_occurrences WHERE state='failed' AND updated_at>=clock_timestamp()-interval '24 hours') AS automation_failed_occurrences_24h,
  (SELECT count(*)::bigint FROM skills WHERE status='active') AS skills_published,
  (SELECT count(*)::bigint FROM tenant_skill_installations WHERE status IN ('enabled','disabled')) AS skills_installed,
  (SELECT count(*)::bigint FROM user_accounts) AS users_total,
  (SELECT count(*)::bigint FROM user_accounts WHERE created_at>=clock_timestamp()-interval '24 hours') AS users_registered_24h,
  (SELECT count(DISTINCT created_by_user_id)::bigint FROM business_threads WHERE updated_at>=clock_timestamp()-interval '7 days') AS users_active_7d,
  (SELECT count(*)::bigint FROM user_accounts WHERE status='disabled') AS users_disabled,
  (SELECT count(*)::bigint FROM business_threads) AS conversations_total,
  (SELECT count(*)::bigint FROM business_threads WHERE created_at>=clock_timestamp()-interval '24 hours') AS conversations_created_24h,
  (SELECT count(*)::bigint FROM business_threads WHERE updated_at>=clock_timestamp()-interval '24 hours') AS conversations_active_24h,
  (SELECT count(*)::bigint FROM business_threads WHERE status='archived') AS conversations_archived,
  (SELECT COALESCE(sum(value),0)::text FROM business_metrics
    WHERE metric_name='model_input_tokens' AND observed_at>=clock_timestamp()-interval '24 hours') AS model_input_tokens_24h,
  (SELECT COALESCE(sum(value),0)::text FROM business_metrics
    WHERE metric_name='model_output_tokens' AND observed_at>=clock_timestamp()-interval '24 hours') AS model_output_tokens_24h,
  (SELECT COALESCE(sum(value),0)::text FROM business_metrics
    WHERE metric_name='model_cache_read_tokens' AND observed_at>=clock_timestamp()-interval '24 hours') AS model_cache_read_tokens_24h,
  (SELECT COALESCE(sum(value),0)::text FROM business_metrics
    WHERE metric_name='model_generation_duration_ms' AND observed_at>=clock_timestamp()-interval '24 hours') AS model_generation_duration_ms_24h
  ,(SELECT COALESCE(sum(value),0)::text FROM business_metrics
    WHERE metric_name='model_cache_write_tokens' AND observed_at>=clock_timestamp()-interval '24 hours') AS model_cache_write_tokens_24h,
  -- 按 Run 创建时固定的计价快照模型切分；无快照归入空串（未知模型）。
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'modelId',g.model_id,'inputTokens',g.input_tokens,'outputTokens',g.output_tokens,
      'cacheReadTokens',g.cache_read_tokens,'cacheWriteTokens',g.cache_write_tokens,
      'generationDurationMs',g.generation_duration_ms) ORDER BY g.model_id),'[]'::jsonb)
     FROM (
       SELECT COALESCE(pricing.model_id,'') AS model_id,
         COALESCE(sum(m.value) FILTER (WHERE m.metric_name='model_input_tokens'),0) AS input_tokens,
         COALESCE(sum(m.value) FILTER (WHERE m.metric_name='model_output_tokens'),0) AS output_tokens,
         COALESCE(sum(m.value) FILTER (WHERE m.metric_name='model_cache_read_tokens'),0) AS cache_read_tokens,
         COALESCE(sum(m.value) FILTER (WHERE m.metric_name='model_cache_write_tokens'),0) AS cache_write_tokens,
         COALESCE(sum(m.value) FILTER (WHERE m.metric_name='model_generation_duration_ms'),0) AS generation_duration_ms
       FROM business_metrics m
       LEFT JOIN run_model_pricing_snapshots pricing ON pricing.tenant_id=m.tenant_id AND pricing.run_id=m.run_id
       WHERE m.observed_at>=clock_timestamp()-interval '24 hours'
         AND m.metric_name IN ('model_input_tokens','model_output_tokens','model_cache_read_tokens',
           'model_cache_write_tokens','model_generation_duration_ms')
       GROUP BY COALESCE(pricing.model_id,'')
     ) g) AS model_usage_24h
WHERE EXISTS (
  SELECT 1 FROM platform_control_operators actor
   WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
     AND actor.status='active'
);
