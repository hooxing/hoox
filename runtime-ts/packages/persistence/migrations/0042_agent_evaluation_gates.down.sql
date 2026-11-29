SET LOCAL lock_timeout = '5s';

-- 不丢弃已保存的策略或发布判定；失败时恢复原 RLS 与 DDL。
ALTER TABLE agent_evaluation_gates NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_definition_audits NO FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM agent_evaluation_gates)
    OR EXISTS (SELECT 1 FROM agent_definition_audits WHERE evaluation_gate_details IS NOT NULL) THEN
    RAISE EXCEPTION '已有持久化评测门槛或发布判定，不能无损回退';
  END IF;
END $$;
DROP POLICY agent_gates_audit_write ON agent_definition_audits;
ALTER TABLE agent_definition_audits
  DROP CONSTRAINT agent_definition_audits_gate_details_check,
  DROP CONSTRAINT agent_definition_audits_action_check,
  DROP COLUMN evaluation_gate_details,
  ADD CONSTRAINT agent_definition_audits_action_check CHECK (
    action IN ('created','published','disabled','revoked','availability_changed','imported','exported'));
ALTER TABLE agent_definition_audits FORCE ROW LEVEL SECURITY;
DROP INDEX agent_evaluation_runs_gate_lookup_idx;
DROP TABLE agent_evaluation_gates;
