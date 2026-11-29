-- 必须在维护窗口停发新命令并排空；持锁复核，防止检查后又产生 D5 持有者。
LOCK TABLE agent_evaluation_suites, agent_evaluation_runs, agent_evaluation_cases,
  agent_evaluation_case_jobs, agent_evaluation_case_attachments, agent_evaluation_batch_attachments,
  agent_evaluation_released_blobs, agent_evaluation_attachment_commands,
  agent_evaluation_materialization_staging IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_evaluation_case_attachments)
     OR EXISTS (SELECT 1 FROM agent_evaluation_batch_attachments)
     OR EXISTS (SELECT 1 FROM agent_evaluation_case_jobs WHERE is_imported)
     OR EXISTS (SELECT 1 FROM agent_evaluation_released_blobs)
     OR EXISTS (
       SELECT 1 FROM agent_evaluation_attachment_commands
        WHERE (action='copy_from_source' AND status NOT IN ('reclaimed','fenced'))
           OR (action<>'copy_from_source' AND status IN ('issued','executing','unknown'))
     )
     OR EXISTS (
       SELECT 1 FROM agent_evaluation_materialization_staging
        WHERE state IN ('preparing','staged','release_pending')
     )
     OR EXISTS (
       SELECT 1
         FROM agent_evaluation_cases
        WHERE source_run_id IS NOT NULL
           OR EXISTS (
             SELECT 1
               FROM jsonb_array_elements(attachments) AS item
              WHERE item ->> 'kind' = 'protected_copy'
           )
     ) THEN
    RAISE EXCEPTION '存在真实对话导入评测用例、受保护附件副本或待回收台账，拒绝直接回滚 D5 结构；请先删除导入用例与相关评测历史并等待回收完成后再执行 down 迁移';
  END IF;
END $$;

DROP VIEW IF EXISTS evaluation_staging_cleanup_candidates_view;
DROP VIEW IF EXISTS evaluation_attachment_command_view;
DROP VIEW IF EXISTS evaluation_released_attachment_candidates;
DROP VIEW IF EXISTS evaluation_approved_attachment_copies;
DROP VIEW IF EXISTS admin_run_import_attachments;
DROP VIEW IF EXISTS admin_run_import_event_content;
DROP VIEW IF EXISTS admin_run_import_input_content;
DROP VIEW IF EXISTS admin_evaluation_execution_case;
-- 恢复 0039 的定义和 RLS；不删除评审对象，也不改变该层的视图 ACL。
CREATE OR REPLACE VIEW admin_evaluation_review_job WITH (security_barrier=true) AS
SELECT job.evaluation_run_id,job.case_id,job.case_snapshot->>'inputText' AS input_text,
       job.assertions_snapshot AS assertions,job.reviewer_model,job.reviewer_rubric
  FROM agent_evaluation_case_jobs job JOIN agent_evaluation_runs batch ON batch.id=job.evaluation_run_id
  JOIN admin_evaluation_review_executor executor ON executor.user_id=batch.created_by AND executor.tenant_id=job.tenant_id
 WHERE batch.id=current_setting('app.evaluation_batch',true) AND batch.cancel_requested_at IS NULL
   AND job.claim_token::text=current_setting('app.evaluation_token',true)
   AND job.lease_until>clock_timestamp() AND job.status IN ('starting','running');

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format($policy$ALTER POLICY evaluation_result_body ON agent_evaluation_model_review_results TO %I
    USING(EXISTS(SELECT 1 FROM admin_evaluation_executor_scope scope
      JOIN platform_control_operators actor USING(user_id) WHERE actor.role='admin'))$policy$,control_role);
END $$;
DROP VIEW IF EXISTS admin_evaluation_job_projection;

DROP POLICY IF EXISTS resource_versions_eval_insert_policy ON resource_versions;
DROP POLICY IF EXISTS resources_eval_update_policy ON resources;
DROP POLICY IF EXISTS resources_eval_insert_policy ON resources;
DROP POLICY IF EXISTS user_accounts_evaluation_attachment_proxy_read ON user_accounts;
DROP POLICY IF EXISTS threads_evaluation_attachment_proxy_read ON threads;
DROP POLICY IF EXISTS runs_evaluation_attachment_proxy_read ON runs;
DROP POLICY IF EXISTS artifact_publications_admin_import_projection_read ON artifact_publications;
DROP POLICY IF EXISTS resources_admin_import_projection_read ON resources;
DROP POLICY IF EXISTS resource_versions_admin_import_projection_read ON resource_versions;
DROP POLICY IF EXISTS blob_references_admin_import_projection_read ON blob_references;
DROP POLICY IF EXISTS thread_input_receipts_admin_import_projection_read ON thread_input_receipts;

DO $$
DECLARE
  runtime_role text := NULLIF(current_setting('app.runtime_role', true), '');
  eval_role text;
BEGIN
  IF runtime_role IS NOT NULL THEN
    eval_role := CASE WHEN length(runtime_role) <= 52 THEN runtime_role
      ELSE left(runtime_role, 43) || '_' || left(md5(runtime_role), 8) END || '_evaluation';
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = eval_role) THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE resources, resource_versions FROM %I', eval_role);
      EXECUTE format('GRANT SELECT ON TABLE resources, resource_versions TO %I', eval_role);
    END IF;
  END IF;
END $$;

DROP TABLE IF EXISTS agent_evaluation_materialization_staging;
DROP TABLE IF EXISTS agent_evaluation_attachment_commands;
DROP TABLE IF EXISTS agent_evaluation_released_blobs;
DROP TABLE IF EXISTS agent_evaluation_batch_attachments;
DROP TABLE IF EXISTS agent_evaluation_case_attachments;
DROP VIEW IF EXISTS admin_evaluation_case_projection;

ALTER TABLE agent_evaluation_case_jobs
  DROP COLUMN IF EXISTS is_imported,
  DROP COLUMN IF EXISTS import_source;

ALTER TABLE agent_evaluation_cases
  DROP CONSTRAINT IF EXISTS agent_evaluation_cases_source_shape_check,
  DROP COLUMN IF EXISTS source_origin,
  DROP COLUMN IF EXISTS source_tenant_id,
  DROP COLUMN IF EXISTS source_thread_id,
  DROP COLUMN IF EXISTS source_run_id,
  DROP COLUMN IF EXISTS imported_by_user_id,
  DROP COLUMN IF EXISTS imported_at,
  DROP COLUMN IF EXISTS import_audit_id;

CREATE VIEW admin_evaluation_case_projection WITH (security_barrier=true) AS
SELECT
  test_case.id,
  test_case.suite_id,
  test_case.name,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account ON account.user_id = actor.user_id AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.input_text ELSE '' END AS input_text,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account ON account.user_id = actor.user_id AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.attachments ELSE '[]'::jsonb END AS attachments,
  test_case.assertions,
  test_case.created_at,
  test_case.updated_at
FROM agent_evaluation_cases test_case
WHERE EXISTS (
  SELECT 1
    FROM platform_control_operators actor
   WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
     AND actor.status = 'active'
     AND actor.role IN ('admin', 'operator')
);

DO $$
DECLARE
  control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format(
    'GRANT SELECT(id, suite_id, name, assertions, created_at, updated_at) ON TABLE agent_evaluation_cases TO %I',
    control_role
  );
  EXECUTE format(
    'GRANT SELECT(case_name, assertions_snapshot) ON TABLE agent_evaluation_case_jobs TO %I',
    control_role
  );
  EXECUTE format(
    'GRANT SELECT ON TABLE admin_evaluation_case_projection TO %I',
    control_role
  );
END $$;
