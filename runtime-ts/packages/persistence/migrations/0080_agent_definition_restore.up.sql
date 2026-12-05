SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_definition_audits
  DROP CONSTRAINT agent_definition_audits_action_check,
  ADD CONSTRAINT agent_definition_audits_action_check CHECK (
    action IN ('created','published','disabled','revoked','restored','availability_changed','imported','exported','evaluation_gates_changed'));
