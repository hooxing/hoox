-- 只撤回列结构；已回填的摘要和已清理的回执不可逆，旧应用须从迁移前备份恢复。
ALTER TABLE external_effect_permits DROP COLUMN legacy_args_digest;
ALTER TABLE runtime_rollout_streams DROP COLUMN legacy_compatibility_digest;
