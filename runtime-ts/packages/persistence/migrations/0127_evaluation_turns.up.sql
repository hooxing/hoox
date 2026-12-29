SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_evaluation_cases
  ADD COLUMN goal text CHECK (length(goal) BETWEEN 1 AND 65536),
  ADD COLUMN max_turns integer NOT NULL DEFAULT 10 CHECK (max_turns BETWEEN 1 AND 20);

-- planned_run_id 始终是第一轮和 Thread 的标识。run_id 指向最近已受理的轮次。
-- 原约束已限定旧任务 run_id=planned_run_id，只需对之后写入的轮次校验所属 Thread。
ALTER TABLE agent_evaluation_case_jobs DROP CONSTRAINT agent_evaluation_case_jobs_check,
  ADD CONSTRAINT evaluation_job_thread FOREIGN KEY (tenant_id,run_id,planned_run_id)
    REFERENCES runs(tenant_id,id,thread_id) NOT VALID;

-- 一个已完成的轮次至多提交一次决定。下一句与预留的 Run 一起落库，重领租约沿用该 Run。
CREATE TABLE agent_evaluation_turns (
  evaluation_run_id text NOT NULL,
  case_id text NOT NULL,
  tenant_id text NOT NULL,
  thread_id text NOT NULL,
  turn_number integer NOT NULL CHECK (turn_number BETWEEN 1 AND 20),
  run_id text NOT NULL,
  attempt_id text,
  next_run_id text UNIQUE,
  next_input text,
  stop_reason text CHECK (stop_reason IN ('completed','blocked','simulation_error')),
  explanation text CHECK (length(explanation) BETWEEN 1 AND 2000),
  PRIMARY KEY (evaluation_run_id,case_id,turn_number),
  UNIQUE (tenant_id,run_id),
  FOREIGN KEY (evaluation_run_id,case_id) REFERENCES agent_evaluation_case_jobs ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,run_id,thread_id) REFERENCES runs(tenant_id,id,thread_id),
  FOREIGN KEY (tenant_id,run_id,attempt_id) REFERENCES execution_attempts(tenant_id,run_id,attempt_id),
  CHECK ((next_run_id IS NOT NULL AND next_input IS NOT NULL AND length(next_input) BETWEEN 1 AND 2000
          AND stop_reason IS NULL AND explanation IS NULL AND attempt_id IS NOT NULL)
      OR (next_run_id IS NULL AND next_input IS NULL AND stop_reason IS NOT NULL AND explanation IS NOT NULL))
);
ALTER TABLE agent_evaluation_turns ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_turns FORCE ROW LEVEL SECURITY;

CREATE VIEW admin_evaluation_case_dialogue WITH (security_barrier=true) AS
SELECT suite_id,id,goal,max_turns FROM agent_evaluation_cases WHERE goal IS NOT NULL AND EXISTS (
  SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING(user_id)
  WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'
    AND actor.role='admin' AND account.status='active');

-- 仅供受限投影连接，不向业务角色直接授权。
CREATE VIEW evaluation_turn_runs WITH (security_barrier=true) AS
SELECT j.evaluation_run_id,j.case_id,j.tenant_id,j.planned_run_id AS thread_id,
  t.turn_number,t.run_id,t.input,d.attempt_id,d.stop_reason,d.explanation,d.next_run_id
FROM agent_evaluation_case_jobs j CROSS JOIN LATERAL (
  SELECT 1 AS turn_number,j.planned_run_id AS run_id,j.case_snapshot->>'inputText' AS input
  UNION ALL
  SELECT prev.turn_number+1,prev.next_run_id,prev.next_input FROM agent_evaluation_turns prev
    WHERE (prev.evaluation_run_id,prev.case_id)=(j.evaluation_run_id,j.case_id) AND prev.next_run_id IS NOT NULL
) t LEFT JOIN agent_evaluation_turns d ON (d.tenant_id,d.run_id)=(j.tenant_id,t.run_id);

CREATE OR REPLACE VIEW evaluation_run_command WITH (security_barrier=true) AS
SELECT j.planned_run_id,j.evaluation_run_id,CASE WHEN m.status='active' AND account.status='active' AND actor.role='admin' AND actor.status='active' AND b.cancel_requested_at IS NULL THEN j.case_snapshot - 'goal' - 'maxTurns' END AS case_snapshot,
       b.definition_id,b.revision_id,b.cancel_requested_at,COALESCE(m.status='active',false) AS member_active,
       COALESCE(account.status='active',false) AS account_active,
       COALESCE(actor.role='admin' AND actor.status='active',false) AS actor_active
  FROM agent_evaluation_case_jobs j JOIN agent_evaluation_runs b ON b.id=j.evaluation_run_id
  LEFT JOIN user_accounts account ON account.user_id=b.created_by AND account.personal_tenant_id=b.tenant_id
  LEFT JOIN memberships m ON m.user_id=b.created_by AND m.tenant_id=b.tenant_id
  LEFT JOIN platform_control_operators actor ON actor.user_id=b.created_by
 WHERE b.created_by=current_setting('app.user_id',true) AND j.tenant_id=b.tenant_id
   AND j.tenant_id=current_setting('app.tenant_id',true)
   AND j.claim_token::text=current_setting('app.evaluation_token',true)
   AND j.generation::text=current_setting('app.evaluation_generation',true)
   AND b.id=current_setting('app.evaluation_batch',true)
   AND j.status IN ('starting','running') AND j.lease_until>statement_timestamp();

CREATE VIEW evaluation_turn_command WITH (security_barrier=true) AS
SELECT c.*,t.run_id,CASE WHEN c.case_snapshot IS NOT NULL THEN t.input END AS input FROM evaluation_run_command c
JOIN evaluation_turn_runs t ON t.evaluation_run_id=c.evaluation_run_id AND t.thread_id=c.planned_run_id
WHERE t.next_run_id IS NULL AND t.stop_reason IS NULL;

CREATE OR REPLACE VIEW admin_evaluation_cell WITH (security_barrier=true) AS
SELECT j.suite_id,j.evaluation_run_id,j.case_id,j.is_imported,j.tenant_id,coalesce(selected.run_id,j.run_id) AS run_id,j.planned_run_id,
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
      AND a.tenant_id=j.tenant_id AND a.run_id=coalesce(selected.run_id,j.run_id,j.planned_run_id)
      AND a.query_summary->>'reason'='评测结果详情' AND a.query_summary->>'suiteId'=j.suite_id
      AND a.query_summary->>'evaluationRunId'=j.evaluation_run_id AND a.query_summary->>'caseId'=j.case_id
  ) AS body_access
FROM admin_evaluation_job_projection j
JOIN agent_evaluation_case_jobs snapshot USING(evaluation_run_id,suite_id,case_id)
JOIN agent_evaluation_runs batch ON batch.id=j.evaluation_run_id AND batch.suite_id=j.suite_id AND batch.tenant_id=j.tenant_id
LEFT JOIN evaluation_turn_runs selected ON (selected.evaluation_run_id,selected.case_id)=(j.evaluation_run_id,j.case_id)
  AND selected.run_id=current_setting('app.evaluation_turn_run',true) AND selected.attempt_id IS NOT NULL
WHERE j.suite_id=current_setting('app.evaluation_cell_suite',true)
 AND j.evaluation_run_id=current_setting('app.evaluation_cell_batch',true)
 AND j.case_id=current_setting('app.evaluation_cell_case',true);

CREATE VIEW admin_evaluation_turns WITH (security_barrier=true) AS
SELECT t.evaluation_run_id,t.case_id,t.tenant_id,t.thread_id,t.run_id,t.turn_number,t.attempt_id,t.next_run_id,
  t.stop_reason,j.case_snapshot->>'goal' AS goal,(j.case_snapshot->>'maxTurns')::int AS max_turns,
  CASE WHEN reviewing.case_id IS NOT NULL OR c.run_id=t.run_id THEN t.input END AS input,
  CASE WHEN reviewing.case_id IS NOT NULL OR c.run_id=t.run_id THEN t.explanation END AS explanation
FROM evaluation_turn_runs t JOIN agent_evaluation_case_jobs j USING(evaluation_run_id,case_id,tenant_id)
LEFT JOIN admin_evaluation_review_job reviewing ON j.tenant_id=current_setting('app.tenant_id',true)
  AND (reviewing.evaluation_run_id,reviewing.case_id)=(t.evaluation_run_id,t.case_id)
LEFT JOIN admin_evaluation_cell c ON c.body_access AND (c.evaluation_run_id,c.case_id,c.tenant_id)=(t.evaluation_run_id,t.case_id,t.tenant_id)
WHERE j.case_snapshot ? 'goal' AND (reviewing.case_id IS NOT NULL OR c.case_id IS NOT NULL);

CREATE VIEW admin_evaluation_turn_summary WITH (security_barrier=true) AS
SELECT j.evaluation_run_id,j.case_id,coalesce(t.next_run_id,j.run_id,j.planned_run_id) AS current_run_id,
  -- 扮演模型返回前取消时还没有轮次决定，已成功的 Run 仍有可审计的回复。
  coalesce(t.attempt_id,CASE WHEN j.status='cancelled' AND r.status='succeeded' THEN (
    SELECT a.attempt_id FROM execution_attempts a WHERE (a.tenant_id,a.run_id)=(r.tenant_id,r.id) AND a.status='succeeded'
    ORDER BY a.created_at DESC,a.attempt_id DESC LIMIT 1) END) AS attempt_id,
  CASE WHEN j.run_id IS NULL THEN 0 ELSE t.turn_number END AS turn_count,
  CASE WHEN j.status='cancelled' THEN 'cancelled'
       WHEN t.stop_reason IS NOT NULL THEN t.stop_reason
       WHEN t.turn_number=(j.case_snapshot->>'maxTurns')::int AND r.status='succeeded' THEN 'max_turns'
       WHEN r.status='failed' OR j.status='failed' THEN 'run_failed' END AS stop_reason
FROM agent_evaluation_case_jobs j LEFT JOIN evaluation_turn_runs t
  ON (t.evaluation_run_id,t.case_id,t.run_id)=(j.evaluation_run_id,j.case_id,j.run_id)
LEFT JOIN runs r ON (r.tenant_id,r.id)=(j.tenant_id,j.run_id) AND r.origin='evaluation'
WHERE j.case_snapshot ? 'goal' AND EXISTS (SELECT 1 FROM platform_control_operators a
  WHERE a.user_id=current_setting('app.user_id',true) AND a.status='active' AND a.role IN ('admin','operator'));

CREATE OR REPLACE VIEW runtime_evaluation_tool_responses WITH (security_barrier=true) AS
SELECT r.tenant_id,r.id AS run_id,job.case_snapshot->'toolResponses' AS tool_responses
FROM agent_evaluation_case_jobs job JOIN runs r ON (r.tenant_id,r.thread_id)=(job.tenant_id,job.planned_run_id)
WHERE r.origin='evaluation' AND r.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NULL;

CREATE OR REPLACE VIEW admin_evaluation_argument_review WITH (security_barrier=true) AS
SELECT j.evaluation_run_id,j.case_id,a.attempt_id,e.sequence AS event_sequence,f.tool_name,f.capture_status,f.arguments,e.payload->>'name' AS started_name
FROM admin_evaluation_review_job permitted
JOIN agent_evaluation_case_jobs j USING(evaluation_run_id,case_id)
JOIN runs r ON r.tenant_id=j.tenant_id AND r.thread_id=j.planned_run_id AND r.origin='evaluation' AND r.status='succeeded'
JOIN LATERAL (SELECT a.attempt_id FROM execution_attempts a WHERE a.tenant_id=r.tenant_id AND a.run_id=r.id
  ORDER BY a.created_at DESC,a.attempt_id DESC LIMIT 1) a ON true
JOIN run_events e ON e.tenant_id=j.tenant_id AND e.attempt_id=a.attempt_id AND e.kind='agent_event' AND e.payload->>'type'='tool.started'
LEFT JOIN evaluation_tool_argument_evidence f ON f.tenant_id=e.tenant_id AND f.run_id=r.id AND f.attempt_id=e.attempt_id
  AND f.event_sequence=e.sequence AND f.call_id=e.payload->>'callId' AND f.tool_name=e.payload->>'name'
  AND f.expires_at>statement_timestamp();

CREATE OR REPLACE VIEW admin_evaluation_selected_run_usage WITH (security_barrier=true) AS
SELECT j.evaluation_run_id,j.case_id,j.tenant_id,r.id AS run_id,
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
JOIN runs r ON r.tenant_id=j.tenant_id AND r.thread_id=j.planned_run_id AND j.run_id IS NOT NULL AND r.origin='evaluation' AND j.run_origin='evaluation'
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

DO $$ DECLARE
  runtime text := current_setting('app.runtime_role');
  evaluation text := CASE WHEN length(runtime)<=52 THEN runtime ELSE left(runtime,43)||'_'||left(md5(runtime),8) END || '_evaluation';
  control_role text := current_setting('app.admin_control_role');
  relation_name text;
  grantee_id oid;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['agent_evaluation_turns','evaluation_turn_runs','evaluation_turn_command',
    'admin_evaluation_case_dialogue','admin_evaluation_turns','admin_evaluation_turn_summary'] LOOP
    FOR grantee_id IN SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid=to_regclass(format('%I.%I',current_schema(),relation_name)) AND acl.grantee<>c.relowner LOOP
      EXECUTE format('REVOKE ALL ON %I FROM %s',relation_name,
        CASE WHEN grantee_id=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee_id)) END);
    END LOOP;
  END LOOP;
  EXECUTE format('GRANT SELECT ON evaluation_turn_command TO %I',evaluation);
  EXECUTE format('GRANT SELECT ON admin_evaluation_case_dialogue,admin_evaluation_turns,admin_evaluation_turn_summary TO %I',control_role);
  EXECUTE format('GRANT INSERT ON agent_evaluation_turns TO %I',control_role);
  EXECUTE format('CREATE POLICY evaluation_turn_projection ON agent_evaluation_turns FOR SELECT TO %I USING(true)',current_user);
  EXECUTE format($policy$CREATE POLICY evaluation_turn_append ON agent_evaluation_turns FOR INSERT TO %I WITH CHECK (
    EXISTS (SELECT 1 FROM admin_evaluation_turns t JOIN admin_evaluation_review_job p USING(evaluation_run_id,case_id)
      WHERE (t.evaluation_run_id,t.case_id,t.tenant_id,t.thread_id,t.turn_number,t.run_id)=
        (agent_evaluation_turns.evaluation_run_id,agent_evaluation_turns.case_id,agent_evaluation_turns.tenant_id,
         agent_evaluation_turns.thread_id,agent_evaluation_turns.turn_number,agent_evaluation_turns.run_id)
        AND t.next_run_id IS NULL AND t.turn_number<t.max_turns
        AND (agent_evaluation_turns.stop_reason='simulation_error' OR EXISTS (
          SELECT 1 FROM agent_evaluation_model_review_attempts a WHERE (a.evaluation_run_id,a.case_id)=(t.evaluation_run_id,t.case_id)
            AND a.claim_token::text=current_setting('app.evaluation_token',true) AND a.assertion_index=t.turn_number+63))))$policy$,control_role);
END $$;

-- 断言下标为 0–63。每次扮演决策从 64 起按轮次独立预留，沿用同一供应商校验和用量账本。
ALTER POLICY evaluation_attempt_reserve ON agent_evaluation_model_review_attempts
  WITH CHECK(EXISTS(
      SELECT 1 FROM agent_evaluation_case_jobs job
      JOIN agent_evaluation_runs batch ON batch.id=job.evaluation_run_id AND batch.tenant_id=job.tenant_id
      JOIN admin_evaluation_review_reservation_actor executor ON executor.user_id=batch.created_by AND executor.tenant_id=job.tenant_id
      JOIN admin_evaluation_review_job projection USING(evaluation_run_id,case_id)
      JOIN admin_control_active_configs active ON active.object_kind='model_provider' AND active.object_key=projection.reviewer_model->>'providerKey'
        AND active.revision=(projection.reviewer_model->>'providerRevision')::bigint
      JOIN admin_control_config_revisions provider ON (provider.object_kind,provider.object_key,provider.revision)=(active.object_kind,active.object_key,active.revision)
      WHERE (job.evaluation_run_id,job.suite_id,job.case_id,job.tenant_id,job.planned_run_id,job.claim_token,job.generation)=
        (agent_evaluation_model_review_attempts.evaluation_run_id,agent_evaluation_model_review_attempts.suite_id,
         agent_evaluation_model_review_attempts.case_id,agent_evaluation_model_review_attempts.tenant_id,agent_evaluation_model_review_attempts.run_id,
         agent_evaluation_model_review_attempts.claim_token,agent_evaluation_model_review_attempts.generation)
        AND job.claim_token::text=current_setting('app.evaluation_token',true) AND job.evaluation_run_id=current_setting('app.evaluation_batch',true)
        AND job.status IN ('starting','running') AND job.lease_until>clock_timestamp()+interval '16 seconds'
        AND batch.status='running' AND batch.cancel_requested_at IS NULL
        AND (projection.assertions->agent_evaluation_model_review_attempts.assertion_index->>'kind'='model_score' OR EXISTS (
          SELECT 1 FROM admin_evaluation_turns t
          WHERE (t.evaluation_run_id,t.case_id)=(job.evaluation_run_id,job.case_id)
            AND t.turn_number+63=agent_evaluation_model_review_attempts.assertion_index
            AND t.turn_number<t.max_turns AND t.next_run_id IS NULL AND t.stop_reason IS NULL))
        AND active.object_key=agent_evaluation_model_review_attempts.provider_key AND active.revision=agent_evaluation_model_review_attempts.provider_revision
        AND provider.configuration_digest=projection.reviewer_model->>'providerDigest' AND provider.configuration_digest=agent_evaluation_model_review_attempts.provider_digest
        AND projection.reviewer_model->>'modelId'=agent_evaluation_model_review_attempts.model_id
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(provider.configuration->'models') m
                    WHERE m->>'id'=agent_evaluation_model_review_attempts.model_id AND m->>'enabled'='true')
        AND provider.configuration->'credential'->>'version'='1' AND provider.configuration->'credential'->>'ciphertext' IS NOT NULL
      FOR SHARE OF job,batch,active));

-- 评测角色的写入范围由下方 evaluation_role_run_insert_guard 统一限定。
DROP POLICY evaluation_run_guard ON runs;

ALTER POLICY evaluation_snapshot_create ON run_agent_snapshots WITH CHECK (
  tenant_id=current_setting('app.tenant_id',true)
  AND CASE WHEN NULLIF(current_setting('app.evaluation_batch',true),'') IS NOT NULL
    THEN (run_id,thread_id,definition_id,revision_id,revision_digest,content) = ANY (ARRAY(
      SELECT ROW(c.run_id,c.planned_run_id,c.definition_id,v.id,v.content_digest,v.content)
        FROM evaluation_turn_command c JOIN agent_revisions v ON v.id=c.revision_id
    )) ELSE false END
);

ALTER POLICY evaluation_run_read ON runs USING (
  origin='evaluation' AND tenant_id=current_setting('app.tenant_id',true) AND EXISTS (
  SELECT 1 FROM evaluation_turn_command c WHERE (c.run_id,c.planned_run_id)=(runs.id,runs.thread_id)));

ALTER POLICY evaluation_role_run_insert_guard ON runs
    WITH CHECK (
      origin='evaluation' AND tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c
        WHERE c.case_snapshot IS NOT NULL AND c.planned_run_id=runs.thread_id AND c.run_id=runs.id)
    );

ALTER POLICY evaluation_role_snapshot_insert_guard ON run_agent_snapshots
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c
        JOIN agent_revisions v ON v.id=c.revision_id
        WHERE c.case_snapshot IS NOT NULL AND c.planned_run_id=run_agent_snapshots.thread_id AND c.run_id=run_agent_snapshots.run_id
          AND c.definition_id=run_agent_snapshots.definition_id
          AND c.revision_id=run_agent_snapshots.revision_id
          AND v.id=run_agent_snapshots.revision_id
          AND v.content_digest=run_agent_snapshots.revision_digest
          AND v.content=run_agent_snapshots.content)
    );

ALTER POLICY evaluation_role_skill_snapshot_insert_guard ON run_skill_snapshots
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND user_id=current_setting('app.user_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c WHERE c.case_snapshot IS NOT NULL
        AND c.run_id=run_skill_snapshots.run_id)
    );

ALTER POLICY evaluation_role_skill_item_insert_guard ON run_skill_snapshot_items
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c WHERE c.case_snapshot IS NOT NULL
        AND c.run_id=run_skill_snapshot_items.run_id)
    );

ALTER POLICY evaluation_role_receipt_insert_guard ON thread_input_receipts
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=thread_input_receipts.thread_id AND c.run_id=thread_input_receipts.queued_run_id)
    );

ALTER POLICY evaluation_role_follow_up_insert_guard ON thread_follow_up_queue
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=thread_follow_up_queue.thread_id AND c.run_id=thread_follow_up_queue.run_id)
    );

ALTER POLICY evaluation_role_receipt_event_insert_guard ON thread_input_receipt_events
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c JOIN runs r
        ON r.tenant_id=thread_input_receipt_events.tenant_id AND r.id=c.run_id
        WHERE c.planned_run_id=thread_input_receipt_events.thread_id AND (
          c.case_snapshot IS NOT NULL OR (r.status='cancelled'
            AND event_kind='disposition_changed' AND disposition='cancelled'
            AND (c.cancel_requested_at IS NOT NULL OR NOT c.member_active
              OR NOT c.account_active OR NOT c.actor_active))))
    );

ALTER POLICY evaluation_role_continuity_metric_insert_guard ON thread_continuity_metric_observations
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=thread_continuity_metric_observations.thread_id AND c.run_id=thread_continuity_metric_observations.run_id)
    );

ALTER POLICY evaluation_role_execution_input_insert_guard ON run_execution_inputs
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND root_run_id=run_id
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=run_execution_inputs.thread_id AND c.run_id=run_execution_inputs.run_id)
    );

ALTER POLICY evaluation_role_dispatch_insert_guard ON run_dispatch_outbox
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND root_run_id=run_id
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=run_dispatch_outbox.thread_id AND c.run_id=run_dispatch_outbox.run_id)
    );

ALTER POLICY evaluation_role_workspace_result_insert_guard ON run_workspace_results
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_turn_command c JOIN runs r
        ON r.tenant_id=run_workspace_results.tenant_id AND r.id=c.run_id
        WHERE c.planned_run_id=run_workspace_results.thread_id AND c.run_id=run_workspace_results.run_id
          AND (c.case_snapshot IS NOT NULL OR (r.status='cancelled'
            AND (c.cancel_requested_at IS NOT NULL OR NOT c.member_active
              OR NOT c.account_active OR NOT c.actor_active))))
    );
