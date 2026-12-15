SET LOCAL lock_timeout = '5s';

ALTER TABLE thread_continuity_metric_observations
  ADD COLUMN IF NOT EXISTS model_id text,
  ADD COLUMN IF NOT EXISTS model_name text;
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
    'model_input_tokens','model_output_tokens','model_cache_read_tokens','model_cache_write_tokens',
    'model_generation_duration_ms','model_generation_count'
  )) NOT VALID;

CREATE INDEX run_cache_write_observation_idx
  ON thread_continuity_metric_observations(tenant_id,run_id)
  WHERE metric_name='model_cache_write_tokens';

CREATE INDEX model_cache_write_admin_query_idx
  ON thread_continuity_metric_observations(observed_at)
  WHERE metric_name='model_cache_write_tokens';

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
  COALESCE(cache_write.tokens,0)::text AS cache_write_tokens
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
    sum(metric.value) FILTER (WHERE metric.metric_name='model_generation_duration_ms') AS generation_duration_ms
  FROM thread_continuity_metric_observations metric
  WHERE metric.tenant_id=run.tenant_id AND metric.run_id=run.id
    AND metric.metric_name IN ('model_input_tokens','model_output_tokens','model_cache_read_tokens','model_generation_duration_ms')
) usage ON true
LEFT JOIN LATERAL (
  SELECT sum(metric.value) AS tokens
  FROM thread_continuity_metric_observations metric
  WHERE metric.tenant_id=run.tenant_id AND metric.run_id=run.id
    AND metric.metric_name='model_cache_write_tokens'
) cache_write ON true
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

CREATE VIEW admin_model_usage_24h WITH (security_barrier=true) AS
WITH recent_model_usage AS (
  SELECT tenant_id,run_id,model_id,model_name,metric_name,value
  FROM thread_continuity_metric_observations
  WHERE observed_at>=statement_timestamp()-interval '24 hours'
    AND metric_name IN ('model_input_tokens','model_output_tokens','model_cache_read_tokens',
      'model_generation_duration_ms')
  UNION ALL
  SELECT tenant_id,run_id,model_id,model_name,metric_name,value
  FROM thread_continuity_metric_observations
  WHERE observed_at>=statement_timestamp()-interval '24 hours'
    AND metric_name='model_cache_write_tokens'
), usage AS (
  SELECT metric.model_id,metric.model_name,metric.metric_name,metric.value
  FROM recent_model_usage metric
  WHERE NOT EXISTS (
      SELECT 1 FROM runs run
      WHERE run.tenant_id=metric.tenant_id AND run.id=metric.run_id AND run.origin='playground'
    )
)
SELECT model_id,
  grouping(model_id)=1 AS all_models,
  max(model_name) AS model_name,
  COALESCE(sum(value) FILTER (WHERE metric_name='model_input_tokens'),0)::text AS input_tokens,
  COALESCE(sum(value) FILTER (WHERE metric_name='model_output_tokens'),0)::text AS output_tokens,
  COALESCE(sum(value) FILTER (WHERE metric_name='model_cache_read_tokens'),0)::text AS cache_read_tokens,
  COALESCE(sum(value) FILTER (WHERE metric_name='model_cache_write_tokens'),0)::text AS cache_write_tokens,
  COALESCE(sum(value) FILTER (WHERE metric_name='model_generation_duration_ms'),0)::text AS generation_duration_ms
FROM usage
GROUP BY GROUPING SETS ((),(model_id))
HAVING (grouping(model_id)=1 OR model_id IS NOT NULL)
  AND EXISTS (
    SELECT 1 FROM platform_control_operators actor
    WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'
  );

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_model_usage_24h TO %I',current_setting('app.admin_control_role'));
END $$;
