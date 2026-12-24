SET LOCAL lock_timeout = '5s';

-- 运行归属改按实际发起人。控制角色没有快照表权限，只能经下面的视图得到运行对应的用户。
DO $$ BEGIN
  EXECUTE format($policy$CREATE POLICY run_skill_snapshots_admin_projection_read ON run_skill_snapshots FOR SELECT TO %I USING (EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'))$policy$, current_user);
END $$;

-- 用户目录按发起人跨租户统计运行数。
CREATE INDEX run_skill_snapshots_initiator_idx ON run_skill_snapshots(user_id,tenant_id,run_id);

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
  creator.email AS conversation_creator_email,
  creator.display_name AS conversation_creator_display_name
FROM runs run
JOIN threads thread ON thread.tenant_id=run.tenant_id AND thread.id=run.thread_id
LEFT JOIN run_execution_inputs input ON input.tenant_id=run.tenant_id AND input.run_id=run.id
LEFT JOIN run_skill_snapshots initiator ON initiator.tenant_id=run.tenant_id AND initiator.run_id=run.id
LEFT JOIN user_accounts account ON account.user_id=COALESCE(initiator.user_id,thread.created_by_user_id)
-- 只在发起人与对话创建者不同时给出创建者。
LEFT JOIN user_accounts creator ON creator.user_id=thread.created_by_user_id
  AND initiator.user_id<>thread.created_by_user_id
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

-- 集成目标目录由初始化管理员固定的个人空间标记默认值，不依赖当前操作者。

CREATE OR REPLACE VIEW admin_user_directory WITH (security_barrier=true) AS
SELECT
  account.user_id,account.email,account.display_name,account.status,account.created_at,
  GREATEST(conversation.last_active_at,session.last_active_at) AS last_active_at,
  COALESCE(session.active_sessions,0)::bigint AS active_sessions,
  COALESCE(conversation.conversation_count,0)::bigint AS conversation_count,
  initiated.run_count AS run_count,
  NULL::text AS source
FROM user_accounts account
LEFT JOIN LATERAL (
  SELECT max(thread.updated_at) AS last_active_at,count(*)::bigint AS conversation_count
  FROM threads thread
  WHERE thread.created_by_user_id=account.user_id AND NOT thread.is_playground
) conversation ON true
LEFT JOIN LATERAL (
  SELECT count(*)::bigint AS run_count FROM (
    SELECT run.id FROM run_skill_snapshots initiator
      JOIN runs run ON run.tenant_id=initiator.tenant_id AND run.id=initiator.run_id
      JOIN threads thread ON thread.tenant_id=run.tenant_id AND thread.id=run.thread_id
     WHERE initiator.user_id=account.user_id AND NOT thread.is_playground
    UNION ALL
    -- 没有快照的旧运行归对话创建者。
    SELECT run.id FROM threads thread
      JOIN runs run ON run.tenant_id=thread.tenant_id AND run.thread_id=thread.id
     WHERE thread.created_by_user_id=account.user_id AND NOT thread.is_playground
       AND NOT EXISTS (SELECT 1 FROM run_skill_snapshots initiator
         WHERE initiator.tenant_id=run.tenant_id AND initiator.run_id=run.id)
  ) attributed
) initiated ON true
LEFT JOIN LATERAL (
  SELECT max(candidate.created_at) AS last_active_at,
    count(*) FILTER (WHERE candidate.expires_at>clock_timestamp())::bigint AS active_sessions
  FROM user_sessions candidate WHERE candidate.user_id=account.user_id
) session ON true
WHERE EXISTS (SELECT 1 FROM platform_control_operators actor
  WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active' AND actor.role='admin')
UNION ALL
SELECT mapped.user_id,''::text,mapped.external_id COLLATE "default",mapped.status,mapped.created_at,
  conversation.last_active_at,0::bigint,conversation.conversation_count,initiated.run_count,'api_mapping'::text
FROM api_end_users mapped
LEFT JOIN LATERAL (
  SELECT max(thread.updated_at) AS last_active_at,count(*)::bigint AS conversation_count
  FROM threads thread
  WHERE thread.created_by_user_id=mapped.user_id AND NOT thread.is_playground
) conversation ON true
LEFT JOIN LATERAL (
  SELECT count(*)::bigint AS run_count FROM (
    SELECT run.id FROM run_skill_snapshots initiator
      JOIN runs run ON run.tenant_id=initiator.tenant_id AND run.id=initiator.run_id
      JOIN threads thread ON thread.tenant_id=run.tenant_id AND thread.id=run.thread_id
     WHERE initiator.user_id=mapped.user_id AND NOT thread.is_playground
    UNION ALL
    -- 没有快照的旧运行归对话创建者。
    SELECT run.id FROM threads thread
      JOIN runs run ON run.tenant_id=thread.tenant_id AND run.thread_id=thread.id
     WHERE thread.created_by_user_id=mapped.user_id AND NOT thread.is_playground
       AND NOT EXISTS (SELECT 1 FROM run_skill_snapshots initiator
         WHERE initiator.tenant_id=run.tenant_id AND initiator.run_id=run.id)
  ) attributed
) initiated ON true
WHERE EXISTS (SELECT 1 FROM platform_control_operators actor
  WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active' AND actor.role='admin');
