SET LOCAL lock_timeout = '5s';

-- 还存在任何压缩许可时，约束验证会拒绝回退并保留证据。
ALTER TABLE external_effect_permits DROP CONSTRAINT external_effect_permits_effect_check,
  ADD CONSTRAINT external_effect_permits_effect_check CHECK (
    effect IN ('model_start','model_continue','agent_model_start','tool_execution')
  );

DROP VIEW user_app_run_effect_gate;
ALTER TABLE execution_attempts
  DROP CONSTRAINT execution_attempt_feature_snapshot,
  DROP COLUMN feature_resource_generation,
  DROP COLUMN feature_personalization;
