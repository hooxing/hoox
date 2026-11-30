SET LOCAL lock_timeout = '5s';

-- 有独立写入或已归档事实时旧模型无法无损恢复；失败会回滚整个 DDL 事务。
ALTER TABLE agent_evaluation_suites NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_cases NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_runs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_case_jobs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_commands NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_export_audits NO FORCE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM agent_evaluation_suites suite LEFT JOIN agent_definitions agent ON agent.id=suite.definition_id
             WHERE agent.id IS NULL OR suite.archived_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM agent_evaluation_cases WHERE removed_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM agent_evaluation_commands)
    OR EXISTS (SELECT 1 FROM agent_evaluation_export_audits)
    OR EXISTS (SELECT 1 FROM agent_evaluation_runs run JOIN agent_evaluation_suites suite ON suite.id=run.suite_id
               WHERE run.definition_id IS DISTINCT FROM suite.definition_id) THEN
    RAISE EXCEPTION '独立评测数据不能恢复为 Agent 所有的评测集';
  END IF;
  -- 在所有用例和不可变批次快照中检查旧版仅支持的断言种类，不依赖业务角色的脱敏投影。
  IF EXISTS (
    SELECT 1 FROM (
      SELECT assertions FROM agent_evaluation_cases
      UNION ALL SELECT assertions_snapshot FROM agent_evaluation_case_jobs
      UNION ALL SELECT case_snapshot->'assertions' FROM agent_evaluation_case_jobs
    ) stored
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(stored.assertions,'[]'::jsonb)) AS item(assertion)
    WHERE COALESCE(assertion->>'kind','') NOT IN ('text_contains','text_regex','tool_called','artifact_exists','model_score')
  ) THEN
    RAISE EXCEPTION '评测用例或批次快照包含旧版不支持的断言';
  END IF;
END $$;
DROP VIEW admin_evaluation_review_usage,admin_evaluation_run_usage;
DROP POLICY evaluation_metrics_attempt_owner ON agent_evaluation_model_review_attempts;
DROP POLICY evaluation_metrics_usage_owner ON agent_evaluation_model_usage;
DROP POLICY evaluation_metrics_pricing_owner ON run_model_pricing_snapshots;
DROP TABLE agent_evaluation_commands,agent_evaluation_export_audits;
DROP INDEX agent_evaluation_cases_current_idx,agent_evaluation_suites_listing_idx,agent_evaluation_runs_suite_history_idx;
DROP POLICY evaluation_suite_delete_admin ON agent_evaluation_suites;
DROP POLICY evaluation_case_delete_admin ON agent_evaluation_cases;
ALTER POLICY evaluation_suite_admin ON agent_evaluation_suites WITH CHECK (EXISTS (
  SELECT 1 FROM platform_control_operators WHERE user_id=NULLIF(current_setting('app.user_id',true),'')
    AND status='active' AND role IN ('admin','operator')));
ALTER POLICY evaluation_case_admin ON agent_evaluation_cases WITH CHECK (EXISTS (
  SELECT 1 FROM platform_control_operators WHERE user_id=NULLIF(current_setting('app.user_id',true),'')
    AND status='active' AND role IN ('admin','operator')));
ALTER TABLE agent_evaluation_runs
  DROP CONSTRAINT agent_evaluation_runs_suite_fkey,
  ADD FOREIGN KEY (definition_id,suite_id) REFERENCES agent_evaluation_suites(definition_id,id) ON DELETE RESTRICT;
ALTER TABLE agent_evaluation_cases DROP COLUMN removed_at;
ALTER TABLE agent_evaluation_suites
  DROP COLUMN archived_at,
  ALTER COLUMN definition_id SET NOT NULL,
  ADD FOREIGN KEY(definition_id) REFERENCES agent_definitions(id) ON DELETE CASCADE;
ALTER TABLE agent_evaluation_suites FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_cases FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_case_jobs FORCE ROW LEVEL SECURITY;
