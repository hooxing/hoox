SET LOCAL lock_timeout = '5s';

-- 记录评分时实际取证的 Attempt，结果详情按此 ID 取同一 Attempt，不依赖时间边界。
-- 只新增可空列，不改变 ACL；旧结果为 NULL，详情回退到最新 Attempt（与历史行为一致）。
ALTER TABLE agent_evaluation_results ADD COLUMN evidence_attempt_id text;
