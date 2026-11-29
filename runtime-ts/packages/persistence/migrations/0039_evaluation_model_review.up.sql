-- 旧发起路径只绑定 user_id；不能给其 executor_scope 增加 Tenant RLS 依赖。
CREATE VIEW admin_evaluation_review_executor WITH (security_barrier=true) AS
SELECT actor.user_id,account.personal_tenant_id AS tenant_id
  FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
  JOIN memberships member ON member.user_id=actor.user_id AND member.tenant_id=account.personal_tenant_id
 WHERE actor.user_id=current_setting('app.user_id',true) AND account.status='active'
   AND actor.status='active' AND actor.role='admin' AND member.status='active'
   AND member.tenant_id=current_setting('app.tenant_id',true);

-- 普通发起、取证和快照读不等待账号行；只有预留策略会锁住角色、账号、Membership。
CREATE VIEW admin_evaluation_review_reservation_actor WITH (security_barrier=true) AS
SELECT user_id,tenant_id FROM admin_evaluation_review_executor FOR SHARE;

-- 旧镜像不按角色裁剪套件配置。迁移已有配置后封住旧列，旧版写非空正文会被拒绝。
CREATE TABLE agent_evaluation_review_configs (
  suite_id text PRIMARY KEY REFERENCES agent_evaluation_suites(id) ON DELETE RESTRICT,
  reviewer_model jsonb NOT NULL,
  reviewer_rubric text NOT NULL
);
ALTER TABLE agent_evaluation_suites NO FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = off;
INSERT INTO agent_evaluation_review_configs SELECT id,reviewer_model,reviewer_rubric
  FROM agent_evaluation_suites WHERE reviewer_model IS NOT NULL;
UPDATE agent_evaluation_suites SET reviewer_model=NULL,reviewer_rubric=NULL WHERE reviewer_model IS NOT NULL;
ALTER TABLE agent_evaluation_suites ADD CONSTRAINT evaluation_legacy_config_empty
  CHECK (reviewer_model IS NULL AND reviewer_rubric IS NULL);
ALTER TABLE agent_evaluation_suites FORCE ROW LEVEL SECURITY;
SET LOCAL row_security = on;
ALTER TABLE agent_evaluation_review_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_review_configs FORCE ROW LEVEL SECURITY;

ALTER TABLE agent_evaluation_case_jobs ADD COLUMN reviewer_model jsonb;
ALTER TABLE agent_evaluation_case_jobs ADD COLUMN reviewer_rubric text,
  ADD CHECK ((reviewer_model IS NULL)=(reviewer_rubric IS NULL));
ALTER TABLE agent_evaluation_runs
  ADD CONSTRAINT agent_evaluation_runs_id_tenant_key UNIQUE(id,tenant_id);

ALTER TABLE agent_evaluation_case_jobs ADD CONSTRAINT evaluation_job_planned_identity
  UNIQUE(evaluation_run_id,suite_id,case_id,tenant_id,planned_run_id);

-- 仅投影已领取且仍获授权的输入文本，不向 Control 角色开放完整快照或附件。
CREATE VIEW admin_evaluation_review_job WITH (security_barrier=true) AS
SELECT job.evaluation_run_id,job.case_id,job.case_snapshot->>'inputText' AS input_text,
       job.assertions_snapshot AS assertions,job.reviewer_model,job.reviewer_rubric
  FROM agent_evaluation_case_jobs job JOIN agent_evaluation_runs batch ON batch.id=job.evaluation_run_id
  JOIN admin_evaluation_review_executor executor ON executor.user_id=batch.created_by AND executor.tenant_id=job.tenant_id
 WHERE batch.id=current_setting('app.evaluation_batch',true) AND batch.cancel_requested_at IS NULL
   AND job.claim_token::text=current_setting('app.evaluation_token',true)
   AND job.lease_until>clock_timestamp() AND job.status IN ('starting','running');

CREATE TABLE agent_evaluation_model_review_attempts (
  evaluation_run_id text NOT NULL,
  suite_id text NOT NULL,
  case_id text NOT NULL,
  assertion_index integer NOT NULL CHECK(assertion_index >= 0),
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  run_origin text NOT NULL DEFAULT 'evaluation' CHECK(run_origin='evaluation'),
  claim_token uuid NOT NULL,
  provider_key text NOT NULL,
  provider_revision bigint NOT NULL CHECK(provider_revision > 0),
  provider_digest text NOT NULL,
  model_id text NOT NULL,
  generation bigint NOT NULL CHECK(generation > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(evaluation_run_id,case_id,assertion_index),
  UNIQUE(evaluation_run_id,case_id,assertion_index,generation,tenant_id,run_id,run_origin),
  UNIQUE(evaluation_run_id,case_id,assertion_index,provider_key,provider_revision,model_id),
  FOREIGN KEY(evaluation_run_id,suite_id,case_id,tenant_id,run_id)
    REFERENCES agent_evaluation_case_jobs(evaluation_run_id,suite_id,case_id,tenant_id,planned_run_id) ON DELETE RESTRICT,
  FOREIGN KEY(evaluation_run_id,suite_id) REFERENCES agent_evaluation_runs(id,suite_id) ON DELETE CASCADE,
  FOREIGN KEY(suite_id,case_id) REFERENCES agent_evaluation_cases(suite_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(evaluation_run_id,tenant_id) REFERENCES agent_evaluation_runs(id,tenant_id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,run_id,run_origin) REFERENCES runs(tenant_id,id,origin) ON DELETE RESTRICT
);
ALTER TABLE agent_evaluation_model_review_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_model_review_attempts FORCE ROW LEVEL SECURITY;

CREATE TABLE agent_evaluation_model_usage (
  evaluation_run_id text NOT NULL,
  suite_id text NOT NULL,
  case_id text NOT NULL,
  assertion_index integer NOT NULL CHECK(assertion_index >= 0),
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  run_origin text NOT NULL DEFAULT 'evaluation' CHECK(run_origin='evaluation'),
  generation bigint NOT NULL CHECK(generation > 0),
  provider_key text NOT NULL,
  provider_revision bigint NOT NULL CHECK(provider_revision > 0),
  model_id text NOT NULL,
  input_tokens bigint NOT NULL CHECK(input_tokens >= 0),
  output_tokens bigint NOT NULL CHECK(output_tokens >= 0),
  currency text CHECK(currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  input_per_million numeric(18,6) CHECK(input_per_million IS NULL OR input_per_million >= 0),
  output_per_million numeric(18,6) CHECK(output_per_million IS NULL OR output_per_million >= 0),
  cost numeric(24,12),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(evaluation_run_id,case_id,assertion_index),
  FOREIGN KEY(evaluation_run_id,case_id,assertion_index,provider_key,provider_revision,model_id)
    REFERENCES agent_evaluation_model_review_attempts(evaluation_run_id,case_id,assertion_index,provider_key,provider_revision,model_id),
  FOREIGN KEY(evaluation_run_id,suite_id) REFERENCES agent_evaluation_runs(id,suite_id) ON DELETE CASCADE,
  FOREIGN KEY(suite_id,case_id) REFERENCES agent_evaluation_cases(suite_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(evaluation_run_id,case_id,assertion_index,generation,tenant_id,run_id,run_origin)
    REFERENCES agent_evaluation_model_review_attempts(
      evaluation_run_id,case_id,assertion_index,generation,tenant_id,run_id,run_origin
    ) ON DELETE RESTRICT
);
ALTER TABLE agent_evaluation_model_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_model_usage FORCE ROW LEVEL SECURITY;

CREATE TABLE agent_evaluation_model_review_results (
  evaluation_run_id text NOT NULL,
  suite_id text NOT NULL,
  case_id text NOT NULL,
  assertion_index integer NOT NULL CHECK(assertion_index >= 0),
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  run_origin text NOT NULL DEFAULT 'evaluation' CHECK(run_origin='evaluation'),
  generation bigint NOT NULL CHECK(generation > 0),
  minimum_score numeric(18,12) NOT NULL CHECK(minimum_score BETWEEN 0 AND 1),
  score numeric(18,12) CHECK(score IS NULL OR score BETWEEN 0 AND 1),
  passed boolean NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(evaluation_run_id,case_id,generation,assertion_index),
  FOREIGN KEY(evaluation_run_id,suite_id) REFERENCES agent_evaluation_runs(id,suite_id) ON DELETE CASCADE,
  FOREIGN KEY(suite_id,case_id) REFERENCES agent_evaluation_cases(suite_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(evaluation_run_id,case_id,assertion_index,generation,tenant_id,run_id,run_origin)
    REFERENCES agent_evaluation_model_review_attempts(
      evaluation_run_id,case_id,assertion_index,generation,tenant_id,run_id,run_origin
    ) ON DELETE RESTRICT
);
ALTER TABLE agent_evaluation_model_review_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_model_review_results FORCE ROW LEVEL SECURITY;

DO $$
DECLARE control_role text := current_setting('app.admin_control_role'); fact text;
  body_access text := $guard$EXISTS(SELECT 1 FROM admin_evaluation_executor_scope scope
    JOIN platform_control_operators actor USING(user_id) WHERE actor.role='admin')$guard$;
BEGIN
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON agent_evaluation_review_configs TO %I',control_role);
  EXECUTE format('CREATE POLICY evaluation_config_body ON agent_evaluation_review_configs TO %I USING(%s) WITH CHECK(%s)',control_role,body_access,body_access);
  EXECUTE format('GRANT SELECT ON agent_evaluation_model_review_results TO %I',control_role);
  EXECUTE format('CREATE POLICY evaluation_result_body ON agent_evaluation_model_review_results FOR SELECT TO %I USING(%s)',control_role,body_access);
  EXECUTE format('GRANT SELECT,INSERT ON agent_evaluation_model_review_attempts TO %I',control_role);
  EXECUTE format('GRANT INSERT ON agent_evaluation_model_usage,agent_evaluation_model_review_results TO %I',control_role);
  EXECUTE format('GRANT SELECT ON admin_evaluation_review_executor,admin_evaluation_review_reservation_actor,admin_evaluation_review_job TO %I',control_role);
  EXECUTE format($policy$CREATE POLICY evaluation_attempt_identity ON agent_evaluation_model_review_attempts FOR SELECT TO %I
    USING(evaluation_run_id=current_setting('app.evaluation_batch',true) AND claim_token::text=current_setting('app.evaluation_token',true))$policy$,control_role);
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
  FOREACH fact IN ARRAY ARRAY['agent_evaluation_model_usage','agent_evaluation_model_review_results'] LOOP
    EXECUTE format($policy$CREATE POLICY evaluation_attempt_append ON %1$I FOR INSERT TO %2$I WITH CHECK(EXISTS(
      SELECT 1 FROM agent_evaluation_model_review_attempts a WHERE (a.evaluation_run_id,a.case_id,a.assertion_index,a.generation)=
        (%1$I.evaluation_run_id,%1$I.case_id,%1$I.assertion_index,%1$I.generation)))$policy$,fact,control_role);
  END LOOP;
END $$;
