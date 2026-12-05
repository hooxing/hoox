-- 历史策略与 anchor 数据不可恢复，禁止回滚后伪装成完整旧 Schema。
DO $$ BEGIN
  RAISE EXCEPTION 'MIGRATION_0079_IRREVERSIBLE';
END $$;
