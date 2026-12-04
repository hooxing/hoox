SET LOCAL lock_timeout = '5s';

DROP TABLE sandbox_resource_volumes;
ALTER TABLE thread_sandbox_sessions DROP COLUMN resource_policy_key;
DROP VIEW user_app_sandbox_resource_gate;
ALTER TABLE user_app_feature_settings DROP COLUMN sandbox_resource_generation;
