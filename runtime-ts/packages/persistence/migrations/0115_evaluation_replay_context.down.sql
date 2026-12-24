DO $$
DECLARE
  runtime text := current_setting('app.runtime_role');
  evaluation text := CASE WHEN length(runtime)<=52 THEN runtime||'_evaluation'
  ELSE left(runtime,43)||'_'||left(md5(runtime),8)||'_evaluation' END;
BEGIN
  EXECUTE format('REVOKE INSERT ON thread_context_streams,thread_context_entries FROM %I',evaluation);
END $$;
DROP POLICY evaluation_role_context_entry_insert_guard ON thread_context_entries;
DROP POLICY evaluation_role_context_stream_insert_guard ON thread_context_streams;

CREATE OR REPLACE VIEW admin_user_app_run_origins WITH (security_barrier=true) AS
SELECT tenant_id,run_id FROM run_agent_snapshots WHERE user_app;

-- 视图不能原地减列：先移除引用评审视图的策略和参数视图，再按原定义重建。
DROP POLICY evaluation_attempt_reserve ON agent_evaluation_model_review_attempts;
DROP VIEW admin_evaluation_argument_review,admin_evaluation_cell_snapshot,admin_evaluation_review_job,admin_evaluation_execution_case,admin_evaluation_case_projection;

ALTER TABLE agent_evaluation_cases
  DROP CONSTRAINT agent_evaluation_cases_judgement_check,
  DROP CONSTRAINT agent_evaluation_cases_prior_turns_check,
  DROP COLUMN judgement,
  DROP COLUMN prior_turns;

CREATE VIEW admin_evaluation_case_projection WITH (security_barrier=true) AS
SELECT
  test_case.id,
  test_case.suite_id,
  CASE WHEN test_case.source_run_id IS NULL OR EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.name ELSE '[已脱敏导入用例]' END AS name,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.input_text ELSE '' END AS input_text,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.attachments ELSE '[]'::jsonb END AS attachments,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.assertions ELSE '[]'::jsonb END AS assertions,
  test_case.created_at,
  test_case.updated_at,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_origin ELSE NULL END AS source_origin,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_tenant_id ELSE NULL END AS source_tenant_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_thread_id ELSE NULL END AS source_thread_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_run_id ELSE NULL END AS source_run_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.imported_by_user_id ELSE NULL END AS imported_by_user_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.imported_at ELSE NULL END AS imported_at,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.import_audit_id ELSE NULL END AS import_audit_id,
  (test_case.source_run_id IS NOT NULL) AS is_imported
FROM agent_evaluation_cases test_case
WHERE EXISTS (
  SELECT 1
    FROM platform_control_operators actor
   WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
     AND actor.status = 'active'
     AND actor.role IN ('admin', 'operator')
);

CREATE VIEW admin_evaluation_execution_case WITH (security_barrier=true) AS
SELECT test_case.id, test_case.suite_id, test_case.name, test_case.input_text,
       test_case.attachments, test_case.assertions, test_case.source_run_id IS NOT NULL AS is_imported,
       CASE WHEN test_case.source_run_id IS NOT NULL THEN jsonb_build_object(
         'tenantId',test_case.source_tenant_id,'runId',test_case.source_run_id,'threadId',test_case.source_thread_id,
         'importAuditId',test_case.import_audit_id
       ) END AS source
FROM agent_evaluation_cases test_case
WHERE EXISTS (
    SELECT 1 FROM platform_control_operators actor
    JOIN user_accounts account ON account.user_id=actor.user_id AND account.status='active'
    WHERE actor.user_id=NULLIF(current_setting('app.user_id', true), '')
      AND actor.status='active' AND actor.role='admin'
  )
  AND (test_case.source_run_id IS NULL OR EXISTS (
    SELECT 1 FROM admin_run_content_access_audits audit
    WHERE audit.actor_user_id=NULLIF(current_setting('app.user_id', true), '')
      AND audit.access_transaction=pg_current_xact_id_if_assigned()
      AND audit.tenant_id=test_case.source_tenant_id AND audit.run_id=test_case.source_run_id
      AND audit.query_summary ->> 'threadId'=test_case.source_thread_id
      AND audit.query_summary ->> 'suiteId'=test_case.suite_id
    AND audit.query_summary ->> 'importAuditId'=test_case.import_audit_id
      AND audit.query_summary ->> 'reason'='评测重放'
  ));

CREATE VIEW admin_evaluation_review_job WITH (security_barrier=true) AS
SELECT job.evaluation_run_id,job.case_id,job.case_snapshot->>'inputText' AS input_text,
       job.assertions_snapshot AS assertions,job.reviewer_model,job.reviewer_rubric
  FROM agent_evaluation_case_jobs job JOIN agent_evaluation_runs batch ON batch.id=job.evaluation_run_id AND batch.tenant_id=job.tenant_id
  JOIN admin_evaluation_review_executor executor ON executor.user_id=batch.created_by AND executor.tenant_id=job.tenant_id
 WHERE batch.id=current_setting('app.evaluation_batch',true) AND batch.cancel_requested_at IS NULL
   AND job.claim_token::text=current_setting('app.evaluation_token',true)
   AND job.lease_until>clock_timestamp() AND job.status IN ('starting','running')
   AND jsonb_typeof(job.case_snapshot->'inputText')='string'
   AND (NOT job.is_imported OR EXISTS (
     SELECT 1 FROM admin_run_content_access_audits audit
      WHERE audit.actor_user_id=batch.created_by
        AND audit.tenant_id=job.import_source->>'tenantId' AND audit.run_id=job.import_source->>'runId'
        AND audit.query_summary->>'threadId'=job.import_source->>'threadId'
        AND audit.query_summary->>'importAuditId'=job.import_source->>'importAuditId'
        AND audit.query_summary->>'suiteId'=job.suite_id
        AND audit.query_summary->>'definitionId'=batch.definition_id
        AND audit.query_summary->>'reason'='评测重放'
        AND audit.query_summary->>'evaluationRunId'=batch.id
   ));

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

DO $$
DECLARE
  control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format($policy$CREATE POLICY evaluation_attempt_reserve ON agent_evaluation_model_review_attempts FOR INSERT TO %I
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
      FOR SHARE OF job,batch,active))$policy$,control_role);
  EXECUTE format('GRANT SELECT ON admin_evaluation_argument_review,admin_evaluation_cell_snapshot,admin_evaluation_review_job,admin_evaluation_execution_case,admin_evaluation_case_projection TO %I',control_role);
END $$;
