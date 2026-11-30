SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_evaluation_results DROP COLUMN evidence_attempt_id;
