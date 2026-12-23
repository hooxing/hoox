SET LOCAL lock_timeout = '5s';
ALTER TABLE agent_definition_audits
  DROP CONSTRAINT agent_definition_audits_action_check,
  ADD CONSTRAINT agent_definition_audits_action_check CHECK (
    action IN ('created','published','disabled','revoked','restored','availability_changed','imported','exported','evaluation_gates_changed','not_published'));
ALTER TABLE agent_cli_publish_requests
  ADD COLUMN publication_reason text CHECK (octet_length(publication_reason) BETWEEN 1 AND 500);
