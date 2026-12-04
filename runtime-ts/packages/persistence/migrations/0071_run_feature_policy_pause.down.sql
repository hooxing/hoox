SET LOCAL lock_timeout = '5s';

ALTER TABLE execution_attempts DROP COLUMN feature_pause_reason;
