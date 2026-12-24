SET LOCAL lock_timeout = '5s';

-- 前文是真实对话正文，来源判断只含分类、指标和证据位置；基础列不授予 Admin Control 读取，统一经下方受限视图读取。
ALTER TABLE agent_evaluation_cases
  ADD COLUMN prior_turns jsonb,
  ADD COLUMN judgement jsonb,
  ADD CONSTRAINT agent_evaluation_cases_prior_turns_check CHECK (
    prior_turns IS NULL OR (source_run_id IS NOT NULL AND jsonb_typeof(prior_turns)='array'
      AND jsonb_array_length(prior_turns) BETWEEN 1 AND 10 AND octet_length(prior_turns::text)<=1048576)
  ),
  ADD CONSTRAINT agent_evaluation_cases_judgement_check CHECK (
    judgement IS NULL OR (source_run_id IS NOT NULL AND jsonb_typeof(judgement)='object'
      AND octet_length(judgement::text)<=4096)
  );

CREATE OR REPLACE VIEW admin_evaluation_case_projection WITH (security_barrier=true) AS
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
  (test_case.source_run_id IS NOT NULL) AS is_imported,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.prior_turns ELSE NULL END AS prior_turns,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.judgement ELSE NULL END AS judgement
FROM agent_evaluation_cases test_case
WHERE EXISTS (
  SELECT 1
    FROM platform_control_operators actor
   WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
     AND actor.status = 'active'
     AND actor.role IN ('admin', 'operator')
);

CREATE OR REPLACE VIEW admin_evaluation_execution_case WITH (security_barrier=true) AS
SELECT test_case.id, test_case.suite_id, test_case.name, test_case.input_text,
       test_case.attachments, test_case.assertions, test_case.source_run_id IS NOT NULL AS is_imported,
       CASE WHEN test_case.source_run_id IS NOT NULL THEN jsonb_build_object(
         'tenantId',test_case.source_tenant_id,'runId',test_case.source_run_id,'threadId',test_case.source_thread_id,
         'importAuditId',test_case.import_audit_id
       ) END AS source,
       test_case.prior_turns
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

CREATE OR REPLACE VIEW admin_evaluation_review_job WITH (security_barrier=true) AS
SELECT job.evaluation_run_id,job.case_id,job.case_snapshot->>'inputText' AS input_text,
       job.assertions_snapshot AS assertions,job.reviewer_model,job.reviewer_rubric,
       job.case_snapshot->'priorTurns' AS prior_turns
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

CREATE OR REPLACE VIEW admin_evaluation_cell_snapshot WITH (security_barrier=true) AS
SELECT p.case_name,CASE WHEN formal.id IS NOT NULL THEN p.source||jsonb_build_object(
         'origin',formal.origin,'importedByUserId',src.actor_user_id,
         'importedAt',to_char(src.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS source,
       j.case_snapshot->>'inputText' AS input_text,
       coalesce(j.case_snapshot->'attachments','[]'::jsonb) AS attachments,j.assertions_snapshot AS assertions,
       j.case_snapshot->'priorTurns' AS prior_turns
FROM admin_evaluation_cell p JOIN agent_evaluation_case_jobs j USING(evaluation_run_id,suite_id,case_id)
LEFT JOIN admin_run_content_access_audits src ON src.audit_id=p.source->>'importAuditId'
LEFT JOIN runs formal ON formal.tenant_id=src.tenant_id AND formal.id=src.run_id
  AND formal.thread_id=p.source->>'threadId' AND formal.origin IN ('normal','api')
WHERE p.body_access;

-- 重放他人对话的评测运行落在管理员空间，但输入仍是他人的正文。
-- 命令行凭据按来源判断归属，不能因为换了空间就用普通运行权限读取。
CREATE OR REPLACE VIEW admin_user_app_run_origins WITH (security_barrier=true) AS
SELECT tenant_id,run_id FROM run_agent_snapshots WHERE user_app
UNION ALL
SELECT job.tenant_id,job.planned_run_id FROM agent_evaluation_case_jobs job
 WHERE job.is_imported AND (job.import_source->>'tenantId' IS DISTINCT FROM job.tenant_id OR EXISTS (
   SELECT 1 FROM run_agent_snapshots source
    WHERE source.tenant_id=job.import_source->>'tenantId' AND source.run_id=job.import_source->>'runId'
      AND source.user_app));

-- 评测角色只能在本次命令预留的对话里写入前文，不能读取或修改既有历史。
DO $$
DECLARE
  runtime text := current_setting('app.runtime_role');
  evaluation text := CASE WHEN length(runtime)<=52 THEN runtime||'_evaluation'
  ELSE left(runtime,43)||'_'||left(md5(runtime),8)||'_evaluation' END;
BEGIN
  EXECUTE format($policy$CREATE POLICY evaluation_role_context_stream_insert_guard ON thread_context_streams
    AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot->'priorTurns' IS NOT NULL
        AND c.planned_run_id=thread_context_streams.thread_id)
    )$policy$,evaluation);
  EXECUTE format($policy$CREATE POLICY evaluation_role_context_entry_insert_guard ON thread_context_entries
    AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND run_id IS NULL AND attempt_id IS NULL AND kind IN ('user_message','assistant_message')
      AND EXISTS (SELECT 1 FROM evaluation_run_command c WHERE c.case_snapshot->'priorTurns' IS NOT NULL
        AND c.planned_run_id=thread_context_entries.thread_id)
    )$policy$,evaluation);
  EXECUTE format('GRANT INSERT ON thread_context_streams,thread_context_entries TO %I',evaluation);
END $$;
