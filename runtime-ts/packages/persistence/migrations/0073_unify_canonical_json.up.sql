SET LOCAL lock_timeout = '5s';

-- 只有摘要的短期回执失效；不删业务记录。迁移与同事务的 JSON 回填完成前，旧服务须停止写入。
TRUNCATE mutation_receipts, agent_definition_commands, agent_evaluation_commands,
  external_tool_admin_commands, external_tool_admin_publish_claims, thread_context_append_commands,
  runtime_rollout_append_commands, runtime_rollout_checkpoint_commands;

-- 保留已发生的副作用和审计引用，但禁止使用旧许可再次证明授权。
ALTER TABLE external_effect_permits ADD COLUMN legacy_args_digest boolean NOT NULL DEFAULT true;
ALTER TABLE external_effect_permits ALTER COLUMN legacy_args_digest SET DEFAULT false;

-- 完整兼容身份不持久化原文，不能从 Rollout 条目重建。旧流仍可审计，但不能恢复同一 Attempt。
ALTER TABLE runtime_rollout_streams ADD COLUMN legacy_compatibility_digest boolean NOT NULL DEFAULT true;
ALTER TABLE runtime_rollout_streams ALTER COLUMN legacy_compatibility_digest SET DEFAULT false;
