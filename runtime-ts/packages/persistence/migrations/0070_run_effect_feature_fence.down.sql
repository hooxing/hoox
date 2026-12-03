SET LOCAL lock_timeout = '5s';

DROP VIEW user_app_run_effect_gate;
ALTER TABLE execution_attempts
  DROP CONSTRAINT execution_attempt_feature_snapshot,
  DROP COLUMN feature_resource_generation,
  DROP COLUMN feature_personalization;
