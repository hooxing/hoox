SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_definition_audits ADD COLUMN evaluation_gate_evidence_version smallint,
  ADD CONSTRAINT agent_definition_audits_evidence_version_check CHECK (
    evaluation_gate_evidence_version IS NULL OR (
      evaluation_gate_evidence_version=1 AND action='published' AND evaluation_gate_details IS NOT NULL));

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  -- 批次的目标、版本和快照规模在入队时固定；结算路径只能更新状态和汇总。
  EXECUTE format('REVOKE UPDATE ON agent_evaluation_runs FROM %I',control_role);
  EXECUTE format('GRANT UPDATE(status,cancel_requested_at,passed_cases,failed_cases,unknown_cases,finished_at,cancelled_at)
    ON agent_evaluation_runs TO %I',control_role);
  -- 旧控制面在同一发布事务中写审计，但不写作业绑定版本；存在规则时拒绝并回滚整次发布。
  EXECUTE format($policy$CREATE POLICY agent_bound_gate_publication ON agent_definition_audits
    AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (action<>'published' OR (
      SELECT CASE WHEN count(*)=0 THEN true
        WHEN evaluation_gate_evidence_version=1 THEN jsonb_array_length(evaluation_gate_details)=count(*)
        ELSE false END
      FROM agent_evaluation_gates g WHERE g.definition_id=agent_definition_audits.definition_id
    ))$policy$,control_role);
END $$;
