SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_revisions ADD COLUMN created_by_display_name text NOT NULL DEFAULT '';

-- FORCE RLS 下临时允许迁移角色只完成这次历史回填；策略随同一事务删除，不扩展运行时访问。
DO $$
DECLARE migration_role text := current_user;
BEGIN
  EXECUTE format('CREATE POLICY agent_revision_creator_backfill_read ON agent_revisions FOR SELECT TO %I USING (true)',migration_role);
  EXECUTE format('CREATE POLICY agent_revision_creator_backfill_update ON agent_revisions FOR UPDATE TO %I USING (true) WITH CHECK (true)',migration_role);
  EXECUTE format('CREATE POLICY user_account_creator_backfill_read ON user_accounts FOR SELECT TO %I USING (true)',migration_role);
END $$;

UPDATE agent_revisions revision
   SET created_by_display_name=COALESCE((
     SELECT account.display_name FROM user_accounts account WHERE account.user_id=revision.created_by
   ),'');

DROP POLICY user_account_creator_backfill_read ON user_accounts;
DROP POLICY agent_revision_creator_backfill_update ON agent_revisions;
DROP POLICY agent_revision_creator_backfill_read ON agent_revisions;
