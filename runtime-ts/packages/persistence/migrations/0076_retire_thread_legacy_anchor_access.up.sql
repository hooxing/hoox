-- 回填器已退役；保留历史证据、外键和 RLS，只撤销 Runtime 授权。
DO $$ BEGIN
  EXECUTE format(
    'REVOKE SELECT, INSERT ON TABLE thread_context_legacy_anchors, thread_context_legacy_backfill_items FROM %I',
    current_setting('app.runtime_role')
  );
END $$;
