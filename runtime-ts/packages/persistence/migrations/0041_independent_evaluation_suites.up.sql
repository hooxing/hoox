-- DDL 与权限变更同事务；锁预算内失败则原样退出。
SET LOCAL lock_timeout = '5s';
-- 旧数据的 FK 验证由拥有表的 Migrator 读取全表，DDL 排他锁阻止并发读写。
ALTER TABLE agent_evaluation_suites NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_runs NO FORCE ROW LEVEL SECURITY;
-- 保留旧入口所需的路径标签到同版切换；不再由 Agent 所有权限制评测集或批次。
ALTER TABLE agent_evaluation_suites
  ALTER COLUMN definition_id DROP NOT NULL,
  DROP CONSTRAINT agent_evaluation_suites_definition_id_fkey,
  ADD COLUMN archived_at timestamptz;
ALTER TABLE agent_evaluation_cases ADD COLUMN removed_at timestamptz;
ALTER TABLE agent_evaluation_runs
  DROP CONSTRAINT agent_evaluation_runs_definition_id_suite_id_fkey,
  ADD CONSTRAINT agent_evaluation_runs_suite_fkey FOREIGN KEY (suite_id)
    REFERENCES agent_evaluation_suites(id) ON DELETE RESTRICT;
ALTER TABLE agent_evaluation_suites FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_runs FORCE ROW LEVEL SECURITY;
CREATE INDEX agent_evaluation_cases_current_idx ON agent_evaluation_cases(suite_id,id) WHERE removed_at IS NULL;
CREATE INDEX agent_evaluation_suites_listing_idx ON agent_evaluation_suites(created_at DESC,id DESC);
CREATE INDEX agent_evaluation_runs_suite_history_idx ON agent_evaluation_runs(suite_id,created_at DESC,id DESC);

CREATE TABLE agent_evaluation_commands (
  actor_user_id text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('launch_batches','import_case_file')),
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'),
  request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
  response jsonb NOT NULL CHECK (jsonb_typeof(response) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_user_id,operation,idempotency_key)
);
ALTER TABLE agent_evaluation_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_commands FORCE ROW LEVEL SECURITY;

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
  active_admin text := $guard$EXISTS (
    SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
    WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
      AND actor.role='admin' AND actor.status='active' AND account.status='active'
  )$guard$;
BEGIN
  EXECUTE format('GRANT SELECT(removed_at) ON TABLE agent_evaluation_cases TO %I',control_role);
  EXECUTE format('GRANT SELECT,INSERT ON TABLE agent_evaluation_commands TO %I',control_role);
  EXECUTE format('CREATE POLICY evaluation_actor_commands ON agent_evaluation_commands TO %I USING (%s AND actor_user_id=current_setting(''app.user_id'',true)) WITH CHECK (%s AND actor_user_id=current_setting(''app.user_id'',true))',control_role,active_admin,active_admin);
  EXECUTE format('ALTER POLICY evaluation_suite_admin ON agent_evaluation_suites WITH CHECK (%s)',active_admin);
  EXECUTE format('ALTER POLICY evaluation_case_admin ON agent_evaluation_cases WITH CHECK (%s)',active_admin);
  EXECUTE format('CREATE POLICY evaluation_suite_delete_admin ON agent_evaluation_suites AS RESTRICTIVE FOR DELETE TO %I USING (%s)',control_role,active_admin);
  EXECUTE format('CREATE POLICY evaluation_case_delete_admin ON agent_evaluation_cases AS RESTRICTIVE FOR DELETE TO %I USING (%s)',control_role,active_admin);
END $$;

-- 手工用例没有底层 Run，单独记录实际交付的导出页；真实来源仍须写入 D5 Run 审计。
CREATE TABLE agent_evaluation_export_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id text NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  suite_id text NOT NULL REFERENCES agent_evaluation_suites(id) ON DELETE RESTRICT,
  content_version bigint NOT NULL CHECK (content_version > 0),
  case_ids text[] NOT NULL CHECK (cardinality(case_ids) BETWEEN 0 AND 100),
  format text NOT NULL CHECK (format IN ('csv','jsonl')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE agent_evaluation_export_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_export_audits FORCE ROW LEVEL SECURITY;
DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format('GRANT INSERT ON TABLE agent_evaluation_export_audits TO %I',control_role);
  EXECUTE format($policy$CREATE POLICY evaluation_export_actor ON agent_evaluation_export_audits FOR INSERT TO %I
    WITH CHECK (actor_user_id=NULLIF(current_setting('app.user_id',true),'') AND EXISTS (
      SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
       WHERE actor.user_id=agent_evaluation_export_audits.actor_user_id AND actor.role='admin' AND actor.status='active' AND account.status='active'
    ))$policy$,control_role);
END $$;

-- 只授权安全屏障投影，不开放评审尝试、用量表或计价快照的基础列给控制面。
CREATE POLICY evaluation_metrics_attempt_owner ON agent_evaluation_model_review_attempts FOR SELECT TO CURRENT_USER USING (
  evaluation_run_id=ANY(string_to_array(current_setting('app.evaluation_usage_batch_ids',true),',')) AND
  EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
    AND actor.status='active' AND actor.role IN ('admin','operator'))
);
CREATE POLICY evaluation_metrics_usage_owner ON agent_evaluation_model_usage FOR SELECT TO CURRENT_USER USING (
  evaluation_run_id=ANY(string_to_array(current_setting('app.evaluation_usage_batch_ids',true),',')) AND
  EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
    AND actor.status='active' AND actor.role IN ('admin','operator'))
);
CREATE POLICY evaluation_metrics_pricing_owner ON run_model_pricing_snapshots FOR SELECT TO CURRENT_USER USING (
  EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
    AND actor.status='active' AND actor.role IN ('admin','operator'))
);
CREATE VIEW admin_evaluation_review_usage WITH (security_barrier=true) AS
SELECT a.evaluation_run_id,a.case_id,a.assertion_index,u.input_tokens,u.output_tokens,u.currency,u.cost
FROM agent_evaluation_model_review_attempts a
LEFT JOIN agent_evaluation_model_usage u USING(evaluation_run_id,case_id,assertion_index)
WHERE EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
  AND actor.status='active' AND actor.role IN ('admin','operator'));
CREATE VIEW admin_evaluation_run_usage WITH (security_barrier=true) AS
SELECT d.tenant_id,d.run_id,d.model_calls,d.input_tokens::bigint,d.output_tokens::bigint,d.cache_read_tokens::bigint,
  CASE WHEN d.status IN ('succeeded','failed','cancelled')
    AND d.latest_attempt_status IN ('succeeded','failed','cancelled')
    AND d.latest_attempt_finished_at>=d.latest_attempt_started_at
    THEN extract(epoch FROM (d.latest_attempt_finished_at-d.latest_attempt_started_at))*1000 END AS latency_ms,
  CASE WHEN p.currency IS NOT NULL AND d.model_calls>0
    AND (p.input_per_million IS NOT NULL OR p.output_per_million IS NOT NULL OR p.cache_read_per_million IS NOT NULL)
    AND (d.input_tokens::numeric=0 OR p.input_per_million IS NOT NULL)
    AND (d.output_tokens::numeric=0 OR p.output_per_million IS NOT NULL)
    AND (d.cache_read_tokens::numeric=0 OR p.cache_read_per_million IS NOT NULL)
    THEN (coalesce(d.input_tokens::numeric*p.input_per_million,0)+coalesce(d.output_tokens::numeric*p.output_per_million,0)
      +coalesce(d.cache_read_tokens::numeric*p.cache_read_per_million,0))/1000000 END AS cost,p.currency
FROM admin_run_directory d LEFT JOIN run_model_pricing_snapshots p ON p.tenant_id=d.tenant_id AND p.run_id=d.run_id
WHERE d.origin='evaluation' AND EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=current_setting('app.user_id',true)
  AND actor.status='active' AND actor.role IN ('admin','operator'));
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_evaluation_review_usage,admin_evaluation_run_usage TO %I',current_setting('app.admin_control_role'));
END $$;
