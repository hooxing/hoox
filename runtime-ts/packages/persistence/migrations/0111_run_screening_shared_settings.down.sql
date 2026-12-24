-- 只能在共用密钥仍是升级时搬运的原密文（或未配置密钥）时回退：旧代码按空间绑定解密，
-- 升级后在后台重新保存的密钥无法还原到任何空间，须先删除共用密钥。回退后跨空间分组与
-- 自动筛查的「全部空间」范围丢失。
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM run_screening_shared_settings shared WHERE shared.credential IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM run_screening_settings settings
      WHERE shared.credential_binding='run-screening:'||settings.tenant_id)) THEN
    RAISE EXCEPTION 'RUN_SCREENING_ROLLBACK_REQUIRES_KEY_REMOVAL';
  END IF;
END $$;

ALTER TABLE run_screening_settings
  ADD COLUMN credential jsonb CHECK (credential IS NULL OR jsonb_typeof(credential) = 'object'),
  ADD COLUMN profiles jsonb CHECK (profiles IS NULL OR jsonb_typeof(profiles) = 'object'),
  ADD COLUMN rate_scope text CHECK (rate_scope IS NULL OR rate_scope ~ '^[a-f0-9]{64}$'),
  ADD COLUMN agent_definition_ids text[] NOT NULL DEFAULT '{}';

ALTER TABLE run_screening_settings NO FORCE ROW LEVEL SECURITY;
UPDATE run_screening_settings settings
  SET credential=shared.credential, profiles=shared.profiles, rate_scope=shared.rate_scope,
      agent_definition_ids=shared.agent_definition_ids
  FROM run_screening_shared_settings shared
  WHERE shared.credential_binding='run-screening:'||settings.tenant_id;
UPDATE run_screening_settings SET enabled_since=NULL WHERE credential IS NULL;
ALTER TABLE run_screening_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE run_screening_settings
  ADD CONSTRAINT run_screening_settings_check CHECK (enabled_since IS NULL OR credential IS NOT NULL);

CREATE OR REPLACE VIEW admin_run_screening_auto WITH (security_barrier=true) AS
SELECT settings.tenant_id, settings.actor_user_id, settings.polled_at
  FROM run_screening_settings settings
  JOIN platform_control_operators actor ON actor.user_id = settings.actor_user_id
  JOIN user_accounts account ON account.user_id = actor.user_id
 WHERE settings.enabled_since IS NOT NULL AND actor.role='admin'
   AND actor.status='active' AND account.status='active';
DROP POLICY screening_auto_tenants ON tenants;

CREATE OR REPLACE VIEW admin_run_screening_pending WITH (security_barrier=true) AS
SELECT result.tenant_id, result.run_id, actor.user_id AS actor_user_id, result.updated_at
FROM run_screening_results result
LEFT JOIN run_screening_settings settings USING (tenant_id)
LEFT JOIN run_screening_key_rate quota ON quota.scope=settings.rate_scope
JOIN platform_control_operators actor ON actor.user_id=CASE WHEN result.automatic_since=settings.enabled_since
  THEN settings.actor_user_id ELSE result.actor_user_id END
JOIN user_accounts account ON account.user_id=actor.user_id
WHERE actor.role='admin' AND actor.status='active' AND account.status='active'
  AND ((result.state='processing' AND result.lease_until<=statement_timestamp())
    OR (result.state='queued'
      AND (settings.credential IS NULL OR quota.available_at IS NULL OR quota.available_at<=statement_timestamp())
      AND (result.automatic_since=settings.enabled_since OR EXISTS (
        SELECT 1 FROM run_screening_batch_runs item JOIN run_screening_batches batch
          ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
        WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id AND batch.cancelled_at IS NULL
            AND COALESCE(item.evaluation_generation,0)=result.evaluation_generation
      ))));

DROP VIEW admin_run_screening_groups;
DROP INDEX run_screening_batches_group;
ALTER TABLE run_screening_batches
  DROP CONSTRAINT run_screening_batches_group_request,
  DROP COLUMN group_request,
  DROP COLUMN group_id;
ALTER TABLE run_screening_batch_runs DROP COLUMN decision_allowed;
DROP TABLE run_screening_shared_settings;
