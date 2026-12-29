SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM agent_evaluation_turns) OR EXISTS (SELECT 1 FROM agent_evaluation_cases WHERE goal IS NOT NULL)
    OR EXISTS (SELECT 1 FROM agent_evaluation_case_jobs WHERE case_snapshot ? 'goal') THEN
    RAISE EXCEPTION 'cannot remove evaluation dialogues with existing data';
  END IF;
END $$;

CREATE OR REPLACE VIEW evaluation_run_command WITH (security_barrier=true) AS
SELECT j.planned_run_id,j.evaluation_run_id,CASE WHEN m.status='active' AND account.status='active' AND actor.role='admin' AND actor.status='active' AND b.cancel_requested_at IS NULL THEN j.case_snapshot END AS case_snapshot,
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

CREATE OR REPLACE VIEW admin_evaluation_cell WITH (security_barrier=true) AS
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

CREATE OR REPLACE VIEW runtime_evaluation_tool_responses WITH (security_barrier=true) AS
SELECT r.tenant_id,r.id AS run_id,job.case_snapshot->'toolResponses' AS tool_responses
FROM agent_evaluation_case_jobs job JOIN runs r ON (r.tenant_id,r.id)=(job.tenant_id,job.planned_run_id)
WHERE r.origin='evaluation' AND r.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NULL;

CREATE OR REPLACE VIEW admin_evaluation_argument_review WITH (security_barrier=true) AS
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

CREATE OR REPLACE VIEW admin_evaluation_selected_run_usage WITH (security_barrier=true) AS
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
        AND projection.assertions->agent_evaluation_model_review_attempts.assertion_index->>'kind'='model_score'
        AND active.object_key=agent_evaluation_model_review_attempts.provider_key AND active.revision=agent_evaluation_model_review_attempts.provider_revision
        AND provider.configuration_digest=projection.reviewer_model->>'providerDigest' AND provider.configuration_digest=agent_evaluation_model_review_attempts.provider_digest
        AND projection.reviewer_model->>'modelId'=agent_evaluation_model_review_attempts.model_id
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(provider.configuration->'models') m
                    WHERE m->>'id'=agent_evaluation_model_review_attempts.model_id AND m->>'enabled'='true')
        AND provider.configuration->'credential'->>'version'='1' AND provider.configuration->'credential'->>'ciphertext' IS NOT NULL
      FOR SHARE OF job,batch,active));

DO $$ DECLARE
  runtime text := current_setting('app.runtime_role');
  evaluation text := CASE WHEN length(runtime)<=52 THEN runtime ELSE left(runtime,43)||'_'||left(md5(runtime),8) END || '_evaluation';
BEGIN
  EXECUTE format($policy$CREATE POLICY evaluation_run_guard ON runs AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (
    origin<>'evaluation' OR (
      tenant_id=current_setting('app.tenant_id',true) AND thread_id=id
      AND CASE WHEN NULLIF(current_setting('app.evaluation_batch',true),'') IS NOT NULL
        THEN id = ANY (ARRAY(SELECT c.planned_run_id FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL))
        ELSE false END
    )
  )$policy$,evaluation);
END $$;

ALTER POLICY evaluation_snapshot_create ON run_agent_snapshots WITH CHECK (
  tenant_id=current_setting('app.tenant_id',true) AND run_id=thread_id
  AND CASE WHEN NULLIF(current_setting('app.evaluation_batch',true),'') IS NOT NULL
    THEN (run_id,definition_id,revision_id,revision_digest,content) = ANY (ARRAY(
      SELECT ROW(c.planned_run_id,c.definition_id,v.id,v.content_digest,v.content)
        FROM evaluation_run_command c JOIN agent_revisions v ON v.id=c.revision_id
    )) ELSE false END
);

ALTER POLICY evaluation_run_read ON runs USING (
  origin='evaluation' AND tenant_id=current_setting('app.tenant_id',true)
  AND CASE WHEN NULLIF(current_setting('app.evaluation_batch',true),'') IS NOT NULL
    THEN id = ANY (ARRAY(SELECT c.planned_run_id FROM evaluation_run_command c))
    ELSE false END
);

ALTER POLICY evaluation_role_run_insert_guard ON runs
    WITH CHECK (
      origin='evaluation' AND tenant_id=current_setting('app.tenant_id',true)
      AND thread_id=id AND EXISTS (SELECT 1 FROM evaluation_run_command c
        WHERE c.case_snapshot IS NOT NULL AND c.planned_run_id=runs.id)
    );

ALTER POLICY evaluation_role_snapshot_insert_guard ON run_agent_snapshots
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND run_id=thread_id
      AND EXISTS (SELECT 1 FROM evaluation_run_command c
        JOIN agent_revisions v ON v.id=c.revision_id
        WHERE c.case_snapshot IS NOT NULL AND c.planned_run_id=run_agent_snapshots.run_id
          AND c.definition_id=run_agent_snapshots.definition_id
          AND c.revision_id=run_agent_snapshots.revision_id
          AND v.id=run_agent_snapshots.revision_id
          AND v.content_digest=run_agent_snapshots.revision_digest
          AND v.content=run_agent_snapshots.content)
    );

ALTER POLICY evaluation_role_skill_snapshot_insert_guard ON run_skill_snapshots
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND user_id=current_setting('app.user_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=run_skill_snapshots.run_id)
    );

ALTER POLICY evaluation_role_skill_item_insert_guard ON run_skill_snapshot_items
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=run_skill_snapshot_items.run_id)
    );

ALTER POLICY evaluation_role_receipt_insert_guard ON thread_input_receipts
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND thread_id=queued_run_id
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=thread_input_receipts.thread_id)
    );

ALTER POLICY evaluation_role_follow_up_insert_guard ON thread_follow_up_queue
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND thread_id=run_id
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=thread_follow_up_queue.run_id)
    );

ALTER POLICY evaluation_role_receipt_event_insert_guard ON thread_input_receipt_events
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_run_command c JOIN runs r
        ON r.tenant_id=thread_input_receipt_events.tenant_id AND r.id=c.planned_run_id
        WHERE c.planned_run_id=thread_input_receipt_events.thread_id AND (
          c.case_snapshot IS NOT NULL OR (r.status='cancelled'
            AND event_kind='disposition_changed' AND disposition='cancelled'
            AND (c.cancel_requested_at IS NOT NULL OR NOT c.member_active
              OR NOT c.account_active OR NOT c.actor_active))))
    );

ALTER POLICY evaluation_role_continuity_metric_insert_guard ON thread_continuity_metric_observations
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND run_id=thread_id
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=thread_continuity_metric_observations.run_id)
    );

ALTER POLICY evaluation_role_execution_input_insert_guard ON run_execution_inputs
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND run_id=thread_id AND root_run_id=run_id
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=run_execution_inputs.run_id)
    );

ALTER POLICY evaluation_role_dispatch_insert_guard ON run_dispatch_outbox
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND run_id=thread_id AND root_run_id=run_id
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot IS NOT NULL
        AND c.planned_run_id=run_dispatch_outbox.run_id)
    );

ALTER POLICY evaluation_role_workspace_result_insert_guard ON run_workspace_results
    WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true) AND run_id=thread_id
      AND EXISTS (SELECT 1 FROM evaluation_run_command c JOIN runs r
        ON r.tenant_id=run_workspace_results.tenant_id AND r.id=c.planned_run_id
        WHERE c.planned_run_id=run_workspace_results.run_id
          AND (c.case_snapshot IS NOT NULL OR (r.status='cancelled'
            AND (c.cancel_requested_at IS NOT NULL OR NOT c.member_active
              OR NOT c.account_active OR NOT c.actor_active))))
    );

DROP VIEW evaluation_turn_command,admin_evaluation_turn_summary;
DROP POLICY evaluation_turn_append ON agent_evaluation_turns;
DROP VIEW admin_evaluation_turns,evaluation_turn_runs,admin_evaluation_case_dialogue;
DROP TABLE agent_evaluation_turns;
ALTER TABLE agent_evaluation_case_jobs DROP CONSTRAINT evaluation_job_thread,
  ADD CONSTRAINT agent_evaluation_case_jobs_check CHECK (run_id IS NULL OR run_id=planned_run_id);
ALTER TABLE agent_evaluation_cases DROP COLUMN goal,DROP COLUMN max_turns;
