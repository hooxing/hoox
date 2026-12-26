SET LOCAL lock_timeout = '5s';

-- 回退先锁住写入并验证旧约束。存在内联记录时整笔回退失败，禁止静默丢弃正文。
ALTER TABLE run_trajectory_entries
  ADD CONSTRAINT run_trajectory_blob_shape_check CHECK (
    (persistence_status='stored' AND blob_reference_id IS NOT NULL)
    OR (persistence_status IN ('pending','unavailable') AND blob_reference_id IS NULL)
  ),
  DROP CONSTRAINT run_trajectory_storage_check;
DROP VIEW admin_run_trajectory_content;
DROP TABLE run_trajectory_inline_bodies;
