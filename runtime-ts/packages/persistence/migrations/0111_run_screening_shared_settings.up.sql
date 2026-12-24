-- 一把密钥供所有空间共用。整个迁移在同一事务内执行，任一步失败时数据与 RLS 设置一并回滚。
-- 删除旧列后，尚未升级的后台实例在筛查接口和轮询上报错并回滚事务，不会用旧密钥外发。
DO $$ BEGIN
  IF (SELECT count(*) FROM run_screening_settings WHERE credential IS NOT NULL) > 1 THEN
    RAISE EXCEPTION 'RUN_SCREENING_MULTIPLE_LEGACY_CREDENTIALS';
  END IF;
END $$;

CREATE TABLE run_screening_shared_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  credential jsonb CHECK (credential IS NULL OR jsonb_typeof(credential)='object'),
  credential_binding text,
  rate_scope text CHECK (rate_scope IS NULL OR rate_scope ~ '^[a-f0-9]{64}$'),
  profiles jsonb CHECK (profiles IS NULL OR jsonb_typeof(profiles)='object'),
  enabled_since timestamptz,
  agent_definition_ids text[] NOT NULL DEFAULT '{}',
  automatic_all_spaces boolean NOT NULL DEFAULT false,
  actor_user_id text,
  revision bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((credential IS NULL)=(credential_binding IS NULL)),
  CHECK (enabled_since IS NULL OR (credential IS NOT NULL AND actor_user_id IS NOT NULL)),
  CHECK (NOT automatic_all_spaces OR enabled_since IS NOT NULL)
);

-- 保留 AES-GCM 的原绑定，升级过程只搬运密文。
INSERT INTO run_screening_shared_settings(
  credential,credential_binding,rate_scope,profiles,enabled_since,agent_definition_ids,actor_user_id,updated_at
)
SELECT credential,'run-screening:'||tenant_id,rate_scope,profiles,enabled_since,agent_definition_ids,actor_user_id,updated_at
FROM run_screening_settings WHERE credential IS NOT NULL;
INSERT INTO run_screening_shared_settings DEFAULT VALUES ON CONFLICT DO NOTHING;

-- 升级前排队的记录沿用原用途：原空间没有密钥的只做规则筛查。
ALTER TABLE run_screening_batch_runs ADD COLUMN decision_allowed boolean NOT NULL DEFAULT true;
ALTER TABLE run_screening_batch_runs NO FORCE ROW LEVEL SECURITY;
UPDATE run_screening_batch_runs item SET decision_allowed=false
WHERE NOT EXISTS (SELECT 1 FROM run_screening_settings settings
  WHERE settings.tenant_id=item.tenant_id AND settings.credential IS NOT NULL);
ALTER TABLE run_screening_batch_runs FORCE ROW LEVEL SECURITY;

-- 跨空间发起仍是每个空间一个批次，以组标识聚合；group_request 用于幂等重放核对。
ALTER TABLE run_screening_batches
  ADD COLUMN group_id text,
  ADD COLUMN group_request jsonb CHECK (group_request IS NULL OR jsonb_typeof(group_request)='object'),
  ADD CONSTRAINT run_screening_batches_group_request CHECK ((group_id IS NULL)=(group_request IS NULL));
CREATE UNIQUE INDEX run_screening_batches_group ON run_screening_batches(group_id,tenant_id) WHERE group_id IS NOT NULL;

ALTER TABLE run_screening_shared_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_screening_shared_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON run_screening_shared_settings FROM PUBLIC;
DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format('GRANT SELECT, UPDATE ON run_screening_shared_settings TO %I',control_role);
  EXECUTE format($policy$CREATE POLICY screening_shared_actor ON run_screening_shared_settings TO %I
    USING (EXISTS (SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
      WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
        AND actor.role='admin' AND actor.status='active' AND account.status='active'))$policy$,control_role);
  EXECUTE format('CREATE POLICY screening_shared_projection ON run_screening_shared_settings FOR SELECT TO %I USING (true)',current_user);
  EXECUTE format($policy$CREATE POLICY screening_auto_tenants ON tenants FOR SELECT TO %I
    USING (current_setting('app.run_screening_dispatch',true)='true')$policy$,current_user);
END $$;

CREATE OR REPLACE VIEW admin_run_screening_auto WITH (security_barrier=true) AS
SELECT tenant.id AS tenant_id, shared.actor_user_id, COALESCE(schedule.polled_at,'-infinity') AS polled_at
FROM tenants tenant
CROSS JOIN run_screening_shared_settings shared
LEFT JOIN run_screening_settings schedule ON schedule.tenant_id=tenant.id
JOIN platform_control_operators actor ON actor.user_id=shared.actor_user_id
JOIN user_accounts account ON account.user_id=actor.user_id
WHERE current_setting('app.run_screening_dispatch',true)='true'
  AND shared.enabled_since IS NOT NULL AND (shared.automatic_all_spaces OR schedule.enabled_since=shared.enabled_since)
  AND actor.role='admin' AND actor.status='active' AND account.status='active';

CREATE OR REPLACE VIEW admin_run_screening_pending WITH (security_barrier=true) AS
SELECT result.tenant_id,result.run_id,actor.user_id AS actor_user_id,result.updated_at
FROM run_screening_results result
CROSS JOIN run_screening_shared_settings shared
LEFT JOIN run_screening_settings schedule USING (tenant_id)
LEFT JOIN run_screening_key_rate quota ON quota.scope=shared.rate_scope
CROSS JOIN LATERAL (
  SELECT result.automatic_since=shared.enabled_since
    AND (shared.automatic_all_spaces OR schedule.enabled_since=shared.enabled_since) AS automatic
) policy
CROSS JOIN LATERAL (
  SELECT count(*)>0 AS manual,COALESCE(bool_or(item.decision_allowed),false) AS decision
  FROM run_screening_batch_runs item JOIN run_screening_batches batch
    ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
  WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id AND batch.cancelled_at IS NULL
    AND COALESCE(item.evaluation_generation,0)=result.evaluation_generation
) membership
JOIN platform_control_operators actor ON actor.user_id=CASE WHEN policy.automatic
  THEN shared.actor_user_id ELSE result.actor_user_id END
JOIN user_accounts account ON account.user_id=actor.user_id
WHERE actor.role='admin' AND actor.status='active' AND account.status='active'
  AND ((result.state='processing' AND result.lease_until<=statement_timestamp())
    OR (result.state='queued' AND (policy.automatic OR membership.manual)
      AND (shared.credential IS NULL OR NOT COALESCE(policy.automatic OR membership.decision,false)
        OR quota.available_at IS NULL OR quota.available_at<=statement_timestamp())));

CREATE VIEW admin_run_screening_groups WITH (security_barrier=true) AS
SELECT batch.group_id,batch.id,batch.tenant_id,batch.actor_user_id,batch.idempotency_key,batch.created_at
FROM run_screening_batches batch
JOIN admin_integration_tenant_directory tenant USING (tenant_id)
JOIN platform_control_operators actor ON actor.user_id=NULLIF(current_setting('app.user_id',true),'')
JOIN user_accounts account ON account.user_id=actor.user_id
WHERE batch.group_id IS NOT NULL AND actor.role='admin' AND actor.status='active' AND account.status='active';
REVOKE ALL ON admin_run_screening_groups FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_screening_groups TO %I',current_setting('app.admin_control_role'));
END $$;

ALTER TABLE run_screening_settings
  DROP COLUMN credential,
  DROP COLUMN rate_scope,
  DROP COLUMN profiles,
  DROP COLUMN agent_definition_ids;
