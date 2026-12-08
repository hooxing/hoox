-- 回退时使用 NOT VALID 恢复旧约束，避免存量 :browser=1 会话记录阻断回退且不改写历史隔离键。
SET LOCAL lock_timeout = '5s';

ALTER TABLE thread_sandbox_sessions
  DROP CONSTRAINT IF EXISTS thread_sandbox_sessions_resource_policy_key_check;
ALTER TABLE thread_sandbox_sessions
  ADD CONSTRAINT thread_sandbox_sessions_resource_policy_key_check CHECK (
    resource_policy_key ~ '^snapshot-v1:[01]:[0-9]+(:[0-9a-f]{64})?$'
  ) NOT VALID;
