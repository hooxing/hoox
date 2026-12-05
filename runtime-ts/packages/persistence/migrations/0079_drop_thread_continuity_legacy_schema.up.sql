-- V2 已是唯一连续性路径；只保留回填明细作为历史对账证据。
-- 回填明细不再依赖已删除的 anchor 主表。
ALTER TABLE thread_context_legacy_backfill_items
  DROP CONSTRAINT thread_context_legacy_backfill_items_tenant_id_anchor_id_fkey;

DROP TABLE thread_continuity_profiles;
DROP TABLE thread_context_legacy_anchors;
DROP TABLE tenant_thread_continuity_policies;
