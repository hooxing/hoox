SET LOCAL lock_timeout = '5s';

-- 存在恢复审计时重新添加旧约束会失败，不能丢弃或改写审计。
ALTER TABLE agent_definition_audits
  DROP CONSTRAINT agent_definition_audits_action_check,
  ADD CONSTRAINT agent_definition_audits_action_check CHECK (
    action IN ('created','published','disabled','revoked','availability_changed','imported','exported','evaluation_gates_changed'));
