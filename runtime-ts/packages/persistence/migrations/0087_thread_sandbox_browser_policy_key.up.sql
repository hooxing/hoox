-- 放行 thread_sandbox_sessions.resource_policy_key 的可选 :browser=1 后缀，
-- 使启用沙箱浏览器能力的 Agent 在开启会话复用时能够持久化并隔离到浏览器模板代次。
SET LOCAL lock_timeout = '5s';

ALTER TABLE thread_sandbox_sessions
  DROP CONSTRAINT IF EXISTS thread_sandbox_sessions_resource_policy_key_check;
ALTER TABLE thread_sandbox_sessions
  ADD CONSTRAINT thread_sandbox_sessions_resource_policy_key_check CHECK (
    resource_policy_key ~ '^snapshot-v1:[01]:[0-9]+(:[0-9a-f]{64})?(:browser=1)?$'
  );
