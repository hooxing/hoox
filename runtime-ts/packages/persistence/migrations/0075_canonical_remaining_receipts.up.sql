SET LOCAL lock_timeout = '5s';

-- 身份配置使用同一控制面请求原像；保留配置和审计，只清理命令回执。
TRUNCATE identity_auth_commands;

-- steer 与拒绝输入没有 queued_run_id；旧摘要仍属于 API 重放缓存，不是正文或顺序事实。
ALTER TABLE thread_input_receipts NO FORCE ROW LEVEL SECURITY;
UPDATE thread_input_receipts SET legacy_request_digest=true
WHERE queued_run_id IS NULL AND NOT legacy_request_digest;
ALTER TABLE thread_input_receipts FORCE ROW LEVEL SECURITY;
