SET LOCAL lock_timeout = '5s';

CREATE VIEW admin_evaluation_matrix_cells WITH (security_barrier=true) AS
SELECT j.evaluation_run_id AS batch_id,j.suite_id,j.case_id,j.is_imported,
  CASE WHEN j.is_imported THEN '[已脱敏导入用例]' ELSE j.case_name END AS case_name,
  coalesce(r.outcome,CASE j.status WHEN 'completed' THEN 'passed' WHEN 'starting' THEN 'running' ELSE j.status END) AS outcome,
  r.score
FROM agent_evaluation_case_jobs j JOIN agent_evaluation_runs batch
  ON batch.id=j.evaluation_run_id AND batch.suite_id=j.suite_id AND batch.tenant_id=j.tenant_id
LEFT JOIN agent_evaluation_results r
 ON r.evaluation_run_id=j.evaluation_run_id AND r.suite_id=j.suite_id AND r.case_id=j.case_id
 AND r.tenant_id=j.tenant_id AND r.run_id=j.run_id AND j.run_origin='evaluation'
WHERE EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
  AND actor.status='active' AND actor.role IN ('admin','operator'));

-- 比较配置，但不把 rubric、模型配置或可离线猜测的摘要暴露给结构读取。
CREATE VIEW admin_evaluation_reviewer_differences WITH (security_barrier=true) AS
SELECT selected.id AS batch_id,
  (job.reviewer_model,job.reviewer_rubric) IS DISTINCT FROM (baseline.reviewer_model,baseline.reviewer_rubric) AS differs
FROM agent_evaluation_runs selected
JOIN agent_evaluation_runs base ON base.suite_id=selected.suite_id AND base.id=current_setting('app.evaluation_matrix_baseline',true)
LEFT JOIN LATERAL (SELECT j.reviewer_model,j.reviewer_rubric FROM agent_evaluation_case_jobs j
  WHERE j.evaluation_run_id=selected.id AND j.suite_id=selected.suite_id AND j.tenant_id=selected.tenant_id ORDER BY j.case_id LIMIT 1) job ON true
LEFT JOIN LATERAL (SELECT j.reviewer_model,j.reviewer_rubric FROM agent_evaluation_case_jobs j
  WHERE j.evaluation_run_id=base.id AND j.suite_id=base.suite_id AND j.tenant_id=base.tenant_id ORDER BY j.case_id LIMIT 1) baseline ON true
WHERE selected.id=ANY(string_to_array(current_setting('app.evaluation_matrix_columns',true),','))
 AND EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
  AND actor.status='active' AND actor.role IN ('admin','operator'));

DO $$ BEGIN
  EXECUTE format('CREATE POLICY evaluation_matrix_batches_owner ON agent_evaluation_runs FOR SELECT TO %I USING (true)',current_user);
  EXECUTE format('CREATE POLICY evaluation_matrix_results_owner ON agent_evaluation_results FOR SELECT TO %I USING (true)',current_user);
END $$;

-- 共享运行表只读，避免建索引或装外键触发器时阻塞普通 Run 写入。证据绑定由运行角色的写入策略校验。
CREATE TABLE evaluation_tool_argument_evidence (
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  attempt_id text NOT NULL,
  call_id text NOT NULL,
  tool_name text NOT NULL,
  event_sequence bigint NOT NULL,
  capture_status text NOT NULL CHECK (capture_status IN ('available','partial','limit')),
  arguments jsonb,
  argument_bytes integer NOT NULL CHECK (argument_bytes BETWEEN 0 AND 4096),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,attempt_id,call_id),
  CHECK ((capture_status='limit')=(arguments IS NULL)),
  CHECK (arguments IS NULL OR jsonb_typeof(arguments)='object')
);
CREATE INDEX evaluation_tool_argument_expiration ON evaluation_tool_argument_evidence(expires_at);
ALTER TABLE evaluation_tool_argument_evidence ENABLE ROW LEVEL SECURITY;

CREATE VIEW expired_evaluation_argument_evidence WITH (security_barrier=true) AS
SELECT tenant_id,attempt_id,call_id,expires_at FROM evaluation_tool_argument_evidence
WHERE expires_at<=statement_timestamp();

CREATE VIEW admin_evaluation_cell WITH (security_barrier=true) AS
SELECT j.suite_id,j.evaluation_run_id,j.case_id,j.is_imported,j.tenant_id,j.run_id,j.planned_run_id,
  j.case_name,j.source,j.generation,j.status,j.actor_content_access,
  ARRAY(SELECT x->>'kind' FROM jsonb_array_elements(snapshot.assertions_snapshot) x) AS assertion_kinds,
  j.body_access AND (NOT j.is_imported OR EXISTS (
    SELECT 1 FROM admin_run_content_access_audits src
    WHERE src.audit_id=j.source->>'importAuditId' AND src.tenant_id=j.source->>'tenantId'
      AND src.run_id=j.source->>'runId' AND src.query_summary->>'threadId'=j.source->>'threadId'
      AND src.query_summary->>'suiteId'=j.suite_id AND src.query_summary->>'reason'='评测导入'
      AND src.query_summary->>'stage'='import'
  )) AND EXISTS (
    SELECT 1 FROM admin_run_content_access_audits a
    WHERE a.audit_id=current_setting('app.evaluation_cell_audit',true)
      AND a.access_transaction=pg_current_xact_id_if_assigned()
      AND a.actor_user_id=current_setting('app.user_id',true)
      AND a.tenant_id=j.tenant_id AND a.run_id=coalesce(j.run_id,j.planned_run_id)
      AND a.query_summary->>'reason'='评测结果详情' AND a.query_summary->>'suiteId'=j.suite_id
      AND a.query_summary->>'evaluationRunId'=j.evaluation_run_id AND a.query_summary->>'caseId'=j.case_id
  ) AS body_access
FROM admin_evaluation_job_projection j
JOIN agent_evaluation_case_jobs snapshot USING(evaluation_run_id,suite_id,case_id)
JOIN agent_evaluation_runs batch ON batch.id=j.evaluation_run_id AND batch.suite_id=j.suite_id AND batch.tenant_id=j.tenant_id
WHERE j.suite_id=current_setting('app.evaluation_cell_suite',true)
 AND j.evaluation_run_id=current_setting('app.evaluation_cell_batch',true)
 AND j.case_id=current_setting('app.evaluation_cell_case',true);

CREATE VIEW admin_evaluation_cell_snapshot WITH (security_barrier=true) AS
SELECT p.case_name,CASE WHEN formal.id IS NOT NULL THEN p.source||jsonb_build_object(
         'origin',formal.origin,'importedByUserId',src.actor_user_id,
         'importedAt',to_char(src.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS source,
       j.case_snapshot->>'inputText' AS input_text,
       coalesce(j.case_snapshot->'attachments','[]'::jsonb) AS attachments,j.assertions_snapshot AS assertions
FROM admin_evaluation_cell p JOIN agent_evaluation_case_jobs j USING(evaluation_run_id,suite_id,case_id)
LEFT JOIN admin_run_content_access_audits src ON src.audit_id=p.source->>'importAuditId'
LEFT JOIN runs formal ON formal.tenant_id=src.tenant_id AND formal.id=src.run_id
  AND formal.thread_id=p.source->>'threadId' AND formal.origin IN ('normal','api')
WHERE p.body_access;

CREATE VIEW admin_evaluation_cell_attempts WITH (security_barrier=true) AS
SELECT a.attempt_id,a.created_at,a.next_event_sequence,c.body_access,
  EXISTS(SELECT 1 FROM run_events e WHERE e.tenant_id=c.tenant_id AND e.attempt_id=a.attempt_id) AS has_events,
  EXISTS(SELECT 1 FROM run_events e LEFT JOIN evaluation_tool_argument_evidence f
     ON f.tenant_id=e.tenant_id AND f.attempt_id=e.attempt_id AND f.event_sequence=e.sequence
      AND f.call_id=e.payload->>'callId' AND f.tool_name=e.payload->>'name' AND f.expires_at>statement_timestamp()
    WHERE e.tenant_id=c.tenant_id AND e.attempt_id=a.attempt_id AND e.kind='agent_event'
      AND e.payload->>'type'='tool.started' AND f.capture_status IS DISTINCT FROM 'available') AS missing_args
FROM admin_evaluation_cell c JOIN execution_attempts a ON a.tenant_id=c.tenant_id AND a.run_id=c.run_id
JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id AND r.origin='evaluation';

CREATE VIEW admin_evaluation_cell_events WITH (security_barrier=true) AS
SELECT e.attempt_id,e.sequence,e.occurred_at,e.kind,coalesce(e.payload->>'type',e.kind) AS event_type,
  e.payload->>'callId' AS call_id,gate.allowed AS body_access,
  CASE WHEN gate.allowed THEN e.payload - 'arguments' END AS payload,
  CASE WHEN gate.allowed THEN f.arguments END AS arguments
FROM admin_evaluation_cell c JOIN execution_attempts a ON a.tenant_id=c.tenant_id AND a.run_id=c.run_id
JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id AND r.origin='evaluation'
JOIN run_events e ON e.tenant_id=a.tenant_id AND e.attempt_id=a.attempt_id
LEFT JOIN evaluation_tool_argument_evidence f ON f.tenant_id=e.tenant_id AND f.attempt_id=e.attempt_id
  AND f.event_sequence=e.sequence AND f.call_id=e.payload->>'callId' AND f.tool_name=e.payload->>'name'
  AND f.expires_at>statement_timestamp()
CROSS JOIN LATERAL (SELECT c.body_access AND EXISTS (
  SELECT 1 FROM admin_run_content_access_audits audit
  WHERE audit.audit_id=current_setting('app.evaluation_cell_audit',true) AND audit.attempt_id=a.attempt_id
    AND audit.access_transaction=pg_current_xact_id_if_assigned()
) AS allowed) gate
WHERE a.attempt_id=current_setting('app.evaluation_cell_attempt',true);

CREATE VIEW admin_evaluation_argument_review WITH (security_barrier=true) AS
SELECT j.evaluation_run_id,j.case_id,a.attempt_id,e.sequence AS event_sequence,f.tool_name,f.capture_status,f.arguments,e.payload->>'name' AS started_name
FROM admin_evaluation_review_job permitted
JOIN agent_evaluation_case_jobs j USING(evaluation_run_id,case_id)
JOIN runs r ON r.tenant_id=j.tenant_id AND r.id=j.planned_run_id AND r.origin='evaluation' AND r.status='succeeded'
JOIN LATERAL (SELECT a.attempt_id FROM execution_attempts a WHERE a.tenant_id=r.tenant_id AND a.run_id=r.id
  ORDER BY a.created_at DESC,a.attempt_id DESC LIMIT 1) a ON true
JOIN run_events e ON e.tenant_id=j.tenant_id AND e.attempt_id=a.attempt_id AND e.kind='agent_event' AND e.payload->>'type'='tool.started'
LEFT JOIN evaluation_tool_argument_evidence f ON f.tenant_id=e.tenant_id AND f.run_id=r.id AND f.attempt_id=e.attempt_id
  AND f.event_sequence=e.sequence AND f.call_id=e.payload->>'callId' AND f.tool_name=e.payload->>'name'
  AND f.expires_at>statement_timestamp();

-- 读固定计价快照及 Run 数值观测，不进入含事件聚合的通用 Run 浏览投影。
CREATE VIEW admin_evaluation_selected_run_usage WITH (security_barrier=true) AS
SELECT j.evaluation_run_id,j.case_id,j.tenant_id,j.run_id,
  u.input_tokens,u.output_tokens,u.cache_read_tokens,u.model_generation_ms,
  CASE WHEN a.status IN ('succeeded','failed','cancelled','recovery_required','abandoned')
    AND a.model_execution_started AND a.finished_at>=started.occurred_at
    THEN extract(epoch FROM (a.finished_at-started.occurred_at))*1000 END AS latency_ms,
  CASE WHEN p.currency IS NOT NULL AND u.input_tokens IS NOT NULL AND u.output_tokens IS NOT NULL
    AND u.cache_read_tokens IS NOT NULL
    AND (p.input_per_million IS NOT NULL OR p.output_per_million IS NOT NULL OR p.cache_read_per_million IS NOT NULL)
    AND (u.input_tokens=0 OR p.input_per_million IS NOT NULL)
    AND (u.output_tokens=0 OR p.output_per_million IS NOT NULL)
    AND (u.cache_read_tokens=0 OR p.cache_read_per_million IS NOT NULL)
    THEN (coalesce(u.input_tokens*p.input_per_million,0)+coalesce(u.output_tokens*p.output_per_million,0)
      +coalesce(u.cache_read_tokens*p.cache_read_per_million,0))/1000000 END AS cost,p.currency
FROM agent_evaluation_case_jobs j
JOIN runs r ON r.tenant_id=j.tenant_id AND r.id=j.run_id AND r.origin='evaluation' AND j.run_origin='evaluation'
LEFT JOIN run_model_pricing_snapshots p ON p.tenant_id=r.tenant_id AND p.run_id=r.id
LEFT JOIN LATERAL (SELECT a.attempt_id,a.status,a.model_execution_started,a.finished_at FROM execution_attempts a
  WHERE a.tenant_id=r.tenant_id AND a.run_id=r.id ORDER BY a.created_at DESC,a.attempt_id DESC LIMIT 1) a ON true
LEFT JOIN LATERAL (
  SELECT e.occurred_at FROM run_events e
  WHERE a.model_execution_started AND a.status IN ('succeeded','failed','cancelled','recovery_required','abandoned')
    AND e.tenant_id=r.tenant_id AND e.attempt_id=a.attempt_id AND e.kind='attempt_state_changed'
    AND e.payload->>'status'='running' AND e.payload->>'stage'='model_execution_started'
  ORDER BY e.sequence LIMIT 1
) started ON true
LEFT JOIN LATERAL (
  SELECT sum(m.value) FILTER (WHERE m.metric_name='model_input_tokens') AS input_tokens,
    sum(m.value) FILTER (WHERE m.metric_name='model_output_tokens') AS output_tokens,
    sum(m.value) FILTER (WHERE m.metric_name='model_cache_read_tokens') AS cache_read_tokens,
    sum(m.value) FILTER (WHERE m.metric_name='model_generation_duration_ms') AS model_generation_ms
  FROM thread_continuity_metric_observations m WHERE m.tenant_id=r.tenant_id AND m.run_id=r.id
    AND m.metric_name IN ('model_input_tokens','model_output_tokens','model_cache_read_tokens','model_generation_duration_ms')
) u ON true
WHERE j.evaluation_run_id=ANY(string_to_array(current_setting('app.evaluation_usage_batch_ids',true),','))
 AND EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
   AND actor.status='active' AND actor.role IN ('admin','operator'));

-- 默认权限可能包含其他服务角色；只清理新对象，既有业务表不重新装配。
DO $$ DECLARE
  runtime_role text:=nullif(current_setting('app.runtime_role',true),'');
  relation_name text;
  grantee_id oid;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['evaluation_tool_argument_evidence','expired_evaluation_argument_evidence',
    'admin_evaluation_matrix_cells','admin_evaluation_reviewer_differences','admin_evaluation_cell',
    'admin_evaluation_cell_snapshot','admin_evaluation_cell_attempts','admin_evaluation_cell_events',
    'admin_evaluation_argument_review','admin_evaluation_selected_run_usage'] LOOP
    FOR grantee_id IN
      SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid=to_regclass(format('%I.%I',current_schema(),relation_name)) AND acl.grantee<>c.relowner
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %s',current_schema(),relation_name,
        CASE WHEN grantee_id=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee_id)) END);
    END LOOP;
  END LOOP;
  EXECUTE format('GRANT SELECT ON admin_evaluation_matrix_cells,admin_evaluation_reviewer_differences,admin_evaluation_cell,admin_evaluation_cell_snapshot,admin_evaluation_cell_attempts,admin_evaluation_cell_events,admin_evaluation_argument_review,admin_evaluation_selected_run_usage TO %I',current_setting('app.admin_control_role'));
  EXECUTE format('GRANT SELECT,DELETE ON expired_evaluation_argument_evidence TO %I',current_setting('app.admin_control_role'));
  IF runtime_role IS NOT NULL THEN
    EXECUTE format('GRANT INSERT,SELECT(tenant_id,attempt_id,argument_bytes) ON evaluation_tool_argument_evidence TO %I',runtime_role);
    EXECUTE format('CREATE POLICY evaluation_arguments_runtime_budget ON evaluation_tool_argument_evidence FOR SELECT TO %I USING (tenant_id=current_setting(''app.tenant_id'',true))',runtime_role);
    EXECUTE format('CREATE POLICY evaluation_arguments_runtime_write ON evaluation_tool_argument_evidence FOR INSERT TO %I WITH CHECK (NULLIF(current_setting(''app.user_id'',true),'''') IS NULL AND tenant_id=current_setting(''app.tenant_id'',true) AND EXISTS (SELECT 1 FROM runs r WHERE r.tenant_id=evaluation_tool_argument_evidence.tenant_id AND r.id=evaluation_tool_argument_evidence.run_id AND r.origin=''evaluation'') AND
      EXISTS (SELECT 1 FROM execution_attempts a WHERE a.tenant_id=evaluation_tool_argument_evidence.tenant_id
        AND a.run_id=evaluation_tool_argument_evidence.run_id AND a.attempt_id=evaluation_tool_argument_evidence.attempt_id) AND
      EXISTS (SELECT 1 FROM effect_invocations i WHERE i.tenant_id=evaluation_tool_argument_evidence.tenant_id
        AND i.attempt_id=evaluation_tool_argument_evidence.attempt_id AND i.call_id=evaluation_tool_argument_evidence.call_id
        AND i.tool_name=evaluation_tool_argument_evidence.tool_name) AND
      EXISTS (SELECT 1 FROM run_events e WHERE e.tenant_id=evaluation_tool_argument_evidence.tenant_id
        AND e.attempt_id=evaluation_tool_argument_evidence.attempt_id AND e.sequence=evaluation_tool_argument_evidence.event_sequence
        AND e.kind=''agent_event'' AND e.payload->>''type''=''tool.started''
        AND e.payload->>''callId''=evaluation_tool_argument_evidence.call_id
        AND e.payload->>''name''=evaluation_tool_argument_evidence.tool_name) AND (
      EXISTS (SELECT 1 FROM external_effect_permits p WHERE p.tenant_id=evaluation_tool_argument_evidence.tenant_id
        AND p.attempt_id=evaluation_tool_argument_evidence.attempt_id AND p.call_id=evaluation_tool_argument_evidence.call_id
        AND p.tool_name=evaluation_tool_argument_evidence.tool_name AND p.effect=''tool_execution'' AND p.consumed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM client_tool_calls c WHERE c.tenant_id=evaluation_tool_argument_evidence.tenant_id
        AND c.run_id=evaluation_tool_argument_evidence.run_id AND c.attempt_id=evaluation_tool_argument_evidence.attempt_id
        AND c.call_id=evaluation_tool_argument_evidence.call_id AND c.tool_name=evaluation_tool_argument_evidence.tool_name)))',runtime_role);
  END IF;
END $$;
