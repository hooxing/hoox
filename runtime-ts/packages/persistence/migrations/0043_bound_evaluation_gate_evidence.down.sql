SET LOCAL lock_timeout = '5s';

-- 不能在保留规则或新版发布证据的同时撤掉切换围栏。
ALTER TABLE agent_evaluation_gates NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_definition_audits NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM agent_evaluation_gates)
    OR EXISTS (SELECT 1 FROM agent_definition_audits WHERE evaluation_gate_evidence_version IS NOT NULL) THEN
    RAISE EXCEPTION '已有评测策略或作业绑定发布证据，不能移除发布围栏';
  END IF;
END $$;
DROP POLICY agent_bound_gate_publication ON agent_definition_audits;
ALTER TABLE agent_definition_audits DROP CONSTRAINT agent_definition_audits_evidence_version_check,
  DROP COLUMN evaluation_gate_evidence_version;
ALTER TABLE agent_definition_audits FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_gates FORCE ROW LEVEL SECURITY;

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format('REVOKE UPDATE(status,cancel_requested_at,passed_cases,failed_cases,unknown_cases,finished_at,cancelled_at)
    ON agent_evaluation_runs FROM %I',control_role);
  EXECUTE format('GRANT UPDATE ON agent_evaluation_runs TO %I',control_role);
END $$;
