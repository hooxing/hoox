SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_evaluation_cases NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_case_jobs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_review_configs NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM agent_evaluation_cases c CROSS JOIN LATERAL jsonb_array_elements(c.assertions) a
      WHERE a->>'kind'='model_check' OR a ?| ARRAY['weight','required'])
    OR EXISTS (SELECT 1 FROM agent_evaluation_case_jobs j CROSS JOIN LATERAL jsonb_array_elements(j.assertions_snapshot) a
      WHERE a->>'kind'='model_check' OR a ?| ARRAY['weight','required'])
    OR EXISTS (SELECT 1 FROM agent_evaluation_case_jobs WHERE reviewer_include_tool_results)
    OR EXISTS (SELECT 1 FROM agent_evaluation_review_configs WHERE include_tool_results) THEN
    RAISE EXCEPTION '加权评测、裁判判断或工具结果配置不能无损回退';
  END IF;
END $$;
ALTER TABLE agent_evaluation_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_case_jobs FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_review_configs FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = on;

ALTER POLICY local_grader_runtime_write ON evaluation_local_grader_evidence WITH CHECK (
  tenant_id=current_setting('app.tenant_id',true) AND EXISTS (
    SELECT 1 FROM external_effect_permits permit JOIN execution_attempts attempt USING(tenant_id,attempt_id)
    JOIN runtime_evaluation_local_grader_runs opt_in USING(tenant_id,run_id)
    WHERE (permit.tenant_id,permit.attempt_id,permit.call_id)=
      (evaluation_local_grader_evidence.tenant_id,evaluation_local_grader_evidence.attempt_id,evaluation_local_grader_evidence.call_id)
      AND permit.effect='tool_execution' AND permit.tool_version_id IS NOT NULL AND permit.consumed_at IS NOT NULL));
DROP VIEW runtime_evaluation_tool_evidence_runs;
DROP VIEW admin_evaluation_reviewer_tool_results;
DROP VIEW admin_evaluation_reviewer_tool_opt_in;
DROP VIEW admin_evaluation_sample_group_cases;

CREATE OR REPLACE VIEW admin_evaluation_reviewer_differences WITH (security_barrier=true) AS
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

ALTER TABLE agent_evaluation_case_jobs DROP COLUMN reviewer_include_tool_results;
ALTER TABLE agent_evaluation_review_configs DROP COLUMN include_tool_results;
ALTER TABLE agent_evaluation_model_review_results ALTER COLUMN minimum_score SET NOT NULL;
ALTER TABLE agent_evaluation_results DROP CONSTRAINT agent_evaluation_results_outcome_check,
  ADD CONSTRAINT agent_evaluation_results_outcome_check CHECK (outcome IN ('passed','failed','unknown','cancelled'));
