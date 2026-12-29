SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE VIEW admin_user_app_run_origins WITH (security_barrier=true) AS
SELECT tenant_id,run_id FROM run_agent_snapshots WHERE user_app
UNION ALL
SELECT job.tenant_id,t.run_id FROM agent_evaluation_case_jobs job JOIN evaluation_turn_runs t USING(evaluation_run_id,case_id,tenant_id)
 WHERE job.is_imported AND (job.import_source->>'tenantId' IS DISTINCT FROM job.tenant_id OR EXISTS (
   SELECT 1 FROM run_agent_snapshots source
    WHERE source.tenant_id=job.import_source->>'tenantId' AND source.run_id=job.import_source->>'runId'
      AND source.user_app));

CREATE OR REPLACE VIEW runtime_evaluation_local_grader_runs WITH (security_barrier=true) AS
SELECT job.tenant_id,t.run_id
FROM agent_evaluation_case_jobs job JOIN evaluation_turn_runs t USING(evaluation_run_id,case_id,tenant_id)
WHERE job.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NULL
  AND job.assertions_snapshot @> '[{"kind":"local_grader"}]'::jsonb;

CREATE OR REPLACE VIEW admin_evaluation_local_grader_evidence WITH (security_barrier=true) AS
SELECT permit.call_id,permit.permit_id,permit.consumed_at,evidence.evidence_json
FROM admin_evaluation_cell cell
JOIN admin_run_content_access_audits audit
  ON audit.audit_id=current_setting('app.evaluation_cell_audit',true)
  AND audit.attempt_id=current_setting('app.evaluation_cell_attempt',true)
  AND audit.query_summary->>'evidenceCategory'='local_grader'
JOIN execution_attempts attempt ON (attempt.tenant_id,attempt.run_id,attempt.attempt_id)=
  (cell.tenant_id,cell.run_id,audit.attempt_id)
LEFT JOIN agent_evaluation_turns d ON (d.evaluation_run_id,d.case_id,d.tenant_id,d.run_id)=
  (cell.evaluation_run_id,cell.case_id,cell.tenant_id,cell.run_id)
JOIN agent_evaluation_results result ON
  (result.suite_id,result.evaluation_run_id,result.case_id,result.tenant_id)=
  (cell.suite_id,cell.evaluation_run_id,cell.case_id,cell.tenant_id)
  AND ((result.run_id=cell.run_id AND result.evidence_attempt_id=attempt.attempt_id)
    OR (d.next_run_id IS NOT NULL AND d.attempt_id=attempt.attempt_id AND result.evidence_attempt_id<>''))
JOIN external_effect_permits permit ON (permit.tenant_id,permit.attempt_id)=(attempt.tenant_id,attempt.attempt_id)
  AND permit.effect='tool_execution' AND permit.tool_version_id IS NOT NULL AND permit.consumed_at IS NOT NULL
LEFT JOIN evaluation_local_grader_evidence evidence
  ON (evidence.tenant_id,evidence.attempt_id,evidence.call_id)=(permit.tenant_id,permit.attempt_id,permit.call_id)
  AND evidence.expires_at>statement_timestamp()
WHERE cell.body_access AND 'local_grader'=ANY(cell.assertion_kinds);
