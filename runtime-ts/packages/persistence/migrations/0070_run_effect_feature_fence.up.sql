SET LOCAL lock_timeout = '5s';

ALTER TABLE execution_attempts
  ADD COLUMN feature_resource_generation bigint CHECK (feature_resource_generation >= 0),
  ADD COLUMN feature_personalization boolean,
  ADD CONSTRAINT execution_attempt_feature_snapshot CHECK (
    (feature_resource_generation IS NULL) = (feature_personalization IS NULL)
  );

-- 在 SERIALIZABLE 的旧快照里不允许读取已经被替换的策略行来签发新许可。
CREATE VIEW user_app_run_effect_gate WITH (security_barrier=true) AS
SELECT teams,personalization,scheduled_tasks,skill_center,sandbox_resource_generation
  FROM user_app_feature_settings FOR SHARE;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON user_app_run_effect_gate TO %I',current_setting('app.runtime_role'));
END $$;

ALTER TABLE external_effect_permits DROP CONSTRAINT external_effect_permits_effect_check,
  ADD CONSTRAINT external_effect_permits_effect_check CHECK (
    effect IN ('model_start','model_continue','agent_model_start','context_compaction','tool_execution')
  );
