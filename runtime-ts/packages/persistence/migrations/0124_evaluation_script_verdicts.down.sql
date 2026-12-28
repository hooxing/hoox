DO $$
BEGIN
  EXECUTE format('REVOKE UPDATE(outcome,score,reason,assertion_results) ON agent_evaluation_results FROM %I',
    current_setting('app.admin_control_role'));
END $$;
DROP POLICY evaluation_script_result_update ON agent_evaluation_results;
DROP TABLE agent_evaluation_script_verdicts;
