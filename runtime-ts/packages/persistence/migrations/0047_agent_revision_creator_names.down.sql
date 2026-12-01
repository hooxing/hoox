SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_revisions DROP COLUMN created_by_display_name;
