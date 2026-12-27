-- 保留既有实例身份、版本外键和租户约束。
ALTER TABLE sandbox_registry
  DROP CONSTRAINT sandbox_registry_provider_key_check,
  ADD CONSTRAINT sandbox_registry_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
ALTER TABLE cleanup_outbox
  DROP CONSTRAINT cleanup_outbox_provider_key_check,
  ADD CONSTRAINT cleanup_outbox_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
ALTER TABLE sandbox_lifecycle_unknown
  DROP CONSTRAINT sandbox_lifecycle_unknown_provider_key_check,
  ADD CONSTRAINT sandbox_lifecycle_unknown_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
ALTER TABLE waiting_recovery_checkpoints
  DROP CONSTRAINT waiting_recovery_checkpoints_provider_key_check,
  ADD CONSTRAINT waiting_recovery_checkpoints_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
ALTER TABLE thread_sandbox_sessions
  DROP CONSTRAINT thread_sandbox_sessions_provider_key_check,
  ADD CONSTRAINT thread_sandbox_sessions_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
ALTER TABLE sandbox_lifecycle_effects
  DROP CONSTRAINT sandbox_lifecycle_effects_provider_key_check,
  ADD CONSTRAINT sandbox_lifecycle_effects_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
ALTER TABLE sandbox_provider_profiles
  DROP CONSTRAINT sandbox_provider_profiles_provider_key_check,
  ADD CONSTRAINT sandbox_provider_profiles_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
ALTER TABLE sandbox_control_audits
  DROP CONSTRAINT sandbox_control_audits_provider_key_check,
  ADD CONSTRAINT sandbox_control_audits_provider_key_check CHECK (provider_key IN ('cube','e2b','tencent-ags','aliyun'));
