LOCK TABLE agent_evaluation_review_configs,agent_evaluation_case_jobs,agent_evaluation_model_review_attempts,
           agent_evaluation_model_usage,
           agent_evaluation_model_review_results IN ACCESS EXCLUSIVE MODE;
ALTER TABLE agent_evaluation_model_review_attempts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_model_usage NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_model_review_results NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_review_configs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_case_jobs NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM agent_evaluation_model_review_attempts LIMIT 1)
     OR EXISTS (SELECT 1 FROM agent_evaluation_model_usage LIMIT 1)
     OR EXISTS (SELECT 1 FROM agent_evaluation_model_review_results LIMIT 1) THEN
    RAISE EXCEPTION 'cannot roll back evaluation review after review facts exist';
  END IF;
  IF EXISTS (SELECT 1 FROM agent_evaluation_review_configs)
     OR EXISTS (SELECT 1 FROM agent_evaluation_case_jobs WHERE reviewer_model IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot roll back evaluation review while protected configurations or snapshots exist';
  END IF;
END $$;
SET LOCAL row_security = on;
ALTER TABLE agent_evaluation_case_jobs FORCE ROW LEVEL SECURITY;
DROP TABLE agent_evaluation_review_configs;
ALTER TABLE agent_evaluation_suites DROP CONSTRAINT evaluation_legacy_config_empty;
DROP TABLE agent_evaluation_model_review_results;
DROP TABLE agent_evaluation_model_usage;
DROP TABLE agent_evaluation_model_review_attempts;
ALTER TABLE agent_evaluation_runs DROP CONSTRAINT agent_evaluation_runs_id_tenant_key;
DROP VIEW admin_evaluation_review_job;
DROP VIEW admin_evaluation_review_reservation_actor;
DROP VIEW admin_evaluation_review_executor;
ALTER TABLE agent_evaluation_case_jobs DROP CONSTRAINT evaluation_job_planned_identity;
ALTER TABLE agent_evaluation_case_jobs DROP COLUMN reviewer_model,DROP COLUMN reviewer_rubric;
