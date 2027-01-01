SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_evaluation_results DROP CONSTRAINT agent_evaluation_results_outcome_check,
  ADD CONSTRAINT agent_evaluation_results_outcome_check
  CHECK (outcome IN ('passed','failed','unknown','scored','cancelled'));
ALTER TABLE agent_evaluation_model_review_results ALTER COLUMN minimum_score DROP NOT NULL;
ALTER TABLE agent_evaluation_review_configs ADD COLUMN include_tool_results boolean NOT NULL DEFAULT false;
ALTER TABLE agent_evaluation_case_jobs ADD COLUMN reviewer_include_tool_results boolean NOT NULL DEFAULT false;

CREATE VIEW runtime_evaluation_tool_evidence_runs WITH (security_barrier=true) AS
SELECT tenant_id,run_id FROM runtime_evaluation_local_grader_runs
UNION
SELECT job.tenant_id,t.run_id
FROM agent_evaluation_case_jobs job JOIN evaluation_turn_runs t USING(evaluation_run_id,case_id,tenant_id)
WHERE job.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NULL
  AND job.reviewer_include_tool_results AND job.reviewer_model IS NOT NULL
  AND (job.assertions_snapshot @> '[{"kind":"model_check"}]'::jsonb
    OR job.assertions_snapshot @> '[{"kind":"model_score"}]'::jsonb);

ALTER POLICY local_grader_runtime_write ON evaluation_local_grader_evidence WITH CHECK (
  tenant_id=current_setting('app.tenant_id',true) AND EXISTS (
    SELECT 1 FROM external_effect_permits permit JOIN execution_attempts attempt USING(tenant_id,attempt_id)
    JOIN runtime_evaluation_tool_evidence_runs opt_in USING(tenant_id,run_id)
    WHERE (permit.tenant_id,permit.attempt_id,permit.call_id)=
      (evaluation_local_grader_evidence.tenant_id,evaluation_local_grader_evidence.attempt_id,evaluation_local_grader_evidence.call_id)
      AND permit.effect='tool_execution' AND permit.tool_version_id IS NOT NULL AND permit.consumed_at IS NOT NULL));

CREATE VIEW admin_evaluation_reviewer_tool_opt_in WITH (security_barrier=true) AS
SELECT p.evaluation_run_id,p.case_id
FROM admin_evaluation_review_job p JOIN agent_evaluation_case_jobs j USING(evaluation_run_id,case_id)
WHERE j.reviewer_include_tool_results AND j.reviewer_model IS NOT NULL;

-- 只读同次结算已经审计的 Run/Attempt，不向 Admin Control 开放材料表。
CREATE VIEW admin_evaluation_reviewer_tool_results WITH (security_barrier=true) AS
WITH scope AS (
  SELECT j.tenant_id,r.id AS run_id,a.attempt_id,j.case_snapshot->'toolResponses' AS configured
  FROM admin_evaluation_reviewer_tool_opt_in p JOIN agent_evaluation_case_jobs j USING(evaluation_run_id,case_id)
  JOIN admin_run_content_access_audits audit ON audit.audit_id=current_setting('app.run_content_audit_id',true)
    AND audit.access_transaction=pg_current_xact_id_if_assigned()
    AND audit.actor_user_id=current_setting('app.user_id',true) AND audit.tenant_id=j.tenant_id
    AND audit.query_summary @> jsonb_build_object('reason','评测结算','evidenceCategory','reviewer_tools',
      'evaluationRunId',j.evaluation_run_id,'caseId',j.case_id)
  JOIN runs r ON (r.tenant_id,r.id,r.thread_id)=(j.tenant_id,audit.run_id,j.planned_run_id)
    AND r.origin='evaluation' AND r.status='succeeded'
  JOIN evaluation_turn_runs t ON (t.evaluation_run_id,t.case_id,t.tenant_id,t.run_id)=
    (j.evaluation_run_id,j.case_id,j.tenant_id,r.id)
  JOIN LATERAL (SELECT attempt_id,status FROM execution_attempts
    WHERE tenant_id=r.tenant_id AND run_id=r.id ORDER BY created_at DESC,attempt_id DESC LIMIT 1) a
    ON a.attempt_id=audit.attempt_id AND a.status='succeeded'
  WHERE t.attempt_id IS NULL OR t.attempt_id=a.attempt_id
)
SELECT permit.consumed_at AS occurred_at,permit.call_id,evidence.evidence_json
FROM scope s JOIN external_effect_permits permit ON (permit.tenant_id,permit.attempt_id)=(s.tenant_id,s.attempt_id)
  AND permit.effect='tool_execution' AND permit.tool_version_id IS NOT NULL AND permit.consumed_at IS NOT NULL
LEFT JOIN evaluation_local_grader_evidence evidence
  ON (evidence.tenant_id,evidence.attempt_id,evidence.call_id)=(permit.tenant_id,permit.attempt_id,permit.call_id)
  AND evidence.expires_at>statement_timestamp()
UNION ALL
SELECT started.occurred_at,started.payload->>'callId',jsonb_build_object('tool',response.value->>'toolName',
  'request',CASE WHEN args.capture_status='available' THEN jsonb_build_object('arguments',args.arguments)
    ELSE '"未提供"'::jsonb END,
  'response',jsonb_build_object('status',response.value->'status','body',response.value->'body'))::text
FROM scope s JOIN run_events started ON (started.tenant_id,started.attempt_id)=(s.tenant_id,s.attempt_id)
  AND started.kind='agent_event' AND started.payload->>'type'='tool.started'
JOIN LATERAL jsonb_array_elements(s.configured) AS response(value) ON response.value->>'toolName'=started.payload->>'name'
LEFT JOIN evaluation_tool_argument_evidence args ON (args.tenant_id,args.run_id,args.attempt_id,args.event_sequence)=
  (s.tenant_id,s.run_id,s.attempt_id,started.sequence) AND args.expires_at>statement_timestamp()
  AND (args.call_id,args.tool_name)=(started.payload->>'callId',started.payload->>'name')
WHERE EXISTS (SELECT 1 FROM run_events done WHERE (done.tenant_id,done.attempt_id)=(s.tenant_id,s.attempt_id)
  AND done.kind='agent_event' AND done.payload @> '{"type":"tool.completed","configured":true}'::jsonb
  AND done.payload->>'callId'=started.payload->>'callId');

CREATE VIEW admin_evaluation_sample_group_cases WITH (security_barrier=true) AS
SELECT b.suite_id,b.sample_group_id,j.case_id,
  EXISTS (SELECT 1 FROM jsonb_array_elements(j.assertions_snapshot) item
    WHERE item->'required' IS DISTINCT FROM 'false'::jsonb) AS required,
  r.outcome
FROM agent_evaluation_runs b JOIN agent_evaluation_case_jobs j
 ON (j.evaluation_run_id,j.suite_id,j.tenant_id)=(b.id,b.suite_id,b.tenant_id)
LEFT JOIN agent_evaluation_results r
 ON (r.evaluation_run_id,r.suite_id,r.case_id,r.tenant_id,r.run_id)=(b.id,b.suite_id,j.case_id,b.tenant_id,j.run_id)
WHERE b.sample_group_id IS NOT NULL AND EXISTS (SELECT 1 FROM platform_control_operators actor
  WHERE actor.user_id=current_setting('app.user_id',true) AND actor.status='active' AND actor.role IN ('admin','operator'));

CREATE OR REPLACE VIEW admin_evaluation_reviewer_differences WITH (security_barrier=true) AS
SELECT selected.id AS batch_id,
  (job.reviewer_model,job.reviewer_rubric,job.reviewer_include_tool_results)
    IS DISTINCT FROM (baseline.reviewer_model,baseline.reviewer_rubric,baseline.reviewer_include_tool_results) AS differs
FROM agent_evaluation_runs selected
JOIN agent_evaluation_runs base ON base.suite_id=selected.suite_id AND base.id=current_setting('app.evaluation_matrix_baseline',true)
LEFT JOIN LATERAL (SELECT j.reviewer_model,j.reviewer_rubric,j.reviewer_include_tool_results FROM agent_evaluation_case_jobs j
  WHERE j.evaluation_run_id=selected.id AND j.suite_id=selected.suite_id AND j.tenant_id=selected.tenant_id ORDER BY j.case_id LIMIT 1) job ON true
LEFT JOIN LATERAL (SELECT j.reviewer_model,j.reviewer_rubric,j.reviewer_include_tool_results FROM agent_evaluation_case_jobs j
  WHERE j.evaluation_run_id=base.id AND j.suite_id=base.suite_id AND j.tenant_id=base.tenant_id ORDER BY j.case_id LIMIT 1) baseline ON true
WHERE selected.id=ANY(string_to_array(current_setting('app.evaluation_matrix_columns',true),','))
 AND EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
  AND actor.status='active' AND actor.role IN ('admin','operator'));

DO $$ DECLARE
  relation_name text;
  grantee_id oid;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['runtime_evaluation_tool_evidence_runs','admin_evaluation_reviewer_tool_opt_in',
    'admin_evaluation_reviewer_tool_results','admin_evaluation_sample_group_cases'] LOOP
    FOR grantee_id IN
      SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid=to_regclass(format('%I.%I',current_schema(),relation_name)) AND acl.grantee<>c.relowner
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %s',current_schema(),relation_name,
        CASE WHEN grantee_id=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee_id)) END);
    END LOOP;
    EXECUTE format('GRANT SELECT ON %I TO %I',relation_name,
      current_setting(CASE WHEN relation_name='runtime_evaluation_tool_evidence_runs'
        THEN 'app.runtime_role' ELSE 'app.admin_control_role' END));
  END LOOP;
END $$;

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
        AND (projection.assertions->agent_evaluation_model_review_attempts.assertion_index->>'kind' IN ('model_score','model_check') OR EXISTS (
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
