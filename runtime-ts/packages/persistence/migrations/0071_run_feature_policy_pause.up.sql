SET LOCAL lock_timeout = '5s';

ALTER TABLE execution_attempts ADD COLUMN feature_pause_reason text
  CHECK (feature_pause_reason IS NULL OR
    (status = 'abandoned' AND stage = 'finished' AND feature_pause_reason IN ('teams', 'scheduled_tasks', 'context_policy_changed')));
DO $$ BEGIN
  EXECUTE format('GRANT UPDATE(feature_pause_reason) ON execution_attempts TO %I',current_setting('app.runtime_role'));
END $$;
