SET LOCAL lock_timeout = '5s';

ALTER TABLE user_app_feature_settings ADD COLUMN sandbox_resource_generation bigint NOT NULL DEFAULT 0
  CHECK (sandbox_resource_generation >= 0);

CREATE VIEW user_app_sandbox_resource_gate WITH (security_barrier=true) AS
SELECT sandbox_resource_generation AS generation,cloud_drive,skill_center FROM user_app_feature_settings;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON user_app_sandbox_resource_gate TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT UPDATE(sandbox_resource_generation) ON user_app_feature_settings TO %I',current_setting('app.admin_control_role'));
END $$;

-- NULL 表示尚未受资源策略约束的存量 generation，不作数据面安全的回填。
ALTER TABLE thread_sandbox_sessions ADD COLUMN resource_policy_key text
  CHECK (resource_policy_key ~ '^snapshot-v1:[01]:[0-9]+(:[0-9a-f]{64})?$');
