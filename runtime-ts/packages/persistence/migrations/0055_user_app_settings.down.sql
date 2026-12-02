SET LOCAL lock_timeout = '5s';

-- 只恢复旧库留下的范围；升级后新增 Agent 保持拒绝访问。
-- 用户端已写入设置或快照时，不允许静默丢弃绑定事实。
ALTER TABLE user_app_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE run_agent_snapshots NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_app_settings WHERE generation<>0)
    OR EXISTS (SELECT 1 FROM run_agent_snapshots WHERE user_app) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='用户端已写入设置或快照；只能从迁移前备份恢复';
  END IF;
END $$;
ALTER TABLE run_agent_snapshots FORCE ROW LEVEL SECURITY;

ALTER TABLE agent_definitions ADD COLUMN availability_mode text NOT NULL DEFAULT 'selected_tenants' CHECK (availability_mode IN ('all_tenants','selected_tenants'));
ALTER TABLE agent_definitions ALTER COLUMN availability_mode DROP DEFAULT;
ALTER TABLE agent_definitions NO FORCE ROW LEVEL SECURITY;
UPDATE agent_definitions d SET availability_mode=prior.mode
  FROM migration_0055_rollback_payload m
  CROSS JOIN LATERAL jsonb_to_record(m.payload) AS prior(id text,mode text)
  WHERE m.kind='definition' AND d.id=prior.id;
SET CONSTRAINTS ALL IMMEDIATE;

CREATE TABLE agent_definition_tenants (
  definition_id text NOT NULL REFERENCES agent_definitions(id) ON DELETE CASCADE,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  available boolean NOT NULL DEFAULT false,
  PRIMARY KEY (definition_id,tenant_id)
);

ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;
INSERT INTO agent_definition_tenants(definition_id,tenant_id,available)
SELECT scope.definition_id,scope.tenant_id,scope.available
  FROM migration_0055_rollback_payload m
  CROSS JOIN LATERAL jsonb_to_record(m.payload) AS scope(definition_id text,tenant_id text,available boolean)
  JOIN agent_definitions d ON d.id=scope.definition_id
  JOIN tenants t ON t.id=scope.tenant_id
  WHERE m.kind='scope';
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_definitions FORCE ROW LEVEL SECURITY;
DROP TABLE migration_0055_rollback_payload;

CREATE INDEX agent_definition_tenants_tenant_idx ON agent_definition_tenants(tenant_id,definition_id);
ALTER TABLE agent_definition_tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_definition_tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_definition_tenants_policy ON agent_definition_tenants TO PUBLIC
  USING ((tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND available) OR EXISTS (SELECT 1 FROM platform_control_operators o WHERE o.user_id=NULLIF(current_setting('app.user_id',true),'') AND o.status='active' AND o.role IN ('operator','admin')))
  WITH CHECK (EXISTS (SELECT 1 FROM platform_control_operators o WHERE o.user_id=NULLIF(current_setting('app.user_id',true),'') AND o.status='active' AND o.role IN ('operator','admin')));

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
ALTER POLICY agent_definition_tenants_policy ON agent_definition_tenants
    USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND available)
    WITH CHECK (false);
  EXECUTE format(
    $policy$CREATE POLICY agent_control_manage ON agent_definition_tenants TO %I
      USING (EXISTS (SELECT 1 FROM platform_control_operators o
        WHERE o.user_id=NULLIF(current_setting('app.user_id',true),'') AND o.status='active' AND o.role IN ('operator','admin')))$policy$,
    control_role
  );
  EXECUTE format('CREATE POLICY agent_control_read ON agent_definition_tenants FOR SELECT TO %I USING (EXISTS (SELECT 1 FROM platform_control_operators o WHERE o.user_id=NULLIF(current_setting(''app.user_id'',true),'''') AND o.status=''active''))',control_role);
  EXECUTE format('GRANT SELECT,INSERT,DELETE ON agent_definition_tenants TO %I',control_role);
  EXECUTE format('GRANT UPDATE(available) ON agent_definition_tenants TO %I',control_role);
  EXECUTE format('GRANT UPDATE(availability_mode) ON agent_definitions TO %I',control_role);
  EXECUTE format('GRANT SELECT ON agent_definition_tenants TO %I',current_setting('app.runtime_role'));
END $$;

DROP POLICY agent_definitions_runtime_read ON agent_definitions;
CREATE POLICY agent_definitions_runtime_read ON agent_definitions TO PUBLIC
  USING (status='published' AND (availability_mode='all_tenants' OR EXISTS(
    SELECT 1 FROM agent_definition_tenants scope WHERE scope.definition_id=id AND scope.tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND scope.available)))
  WITH CHECK (false);

DROP POLICY agent_revisions_runtime_read ON agent_revisions;
CREATE POLICY agent_revisions_runtime_read ON agent_revisions TO PUBLIC
  USING (status='published' AND EXISTS (SELECT 1 FROM agent_definitions d WHERE d.id=definition_id AND d.status='published' AND (d.availability_mode='all_tenants' OR EXISTS (SELECT 1 FROM agent_definition_tenants s WHERE s.definition_id=d.id AND s.tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND s.available))))
  WITH CHECK (false);

DROP POLICY agent_revision_revocations_read ON agent_revision_revocations;
CREATE POLICY agent_revision_revocations_read ON agent_revision_revocations FOR SELECT
  USING (EXISTS (SELECT 1 FROM agent_revisions r JOIN agent_definitions d ON d.id=r.definition_id WHERE r.id=revision_id AND (d.availability_mode='all_tenants' OR EXISTS (SELECT 1 FROM agent_definition_tenants s WHERE s.definition_id=d.id AND s.tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND s.available)))) ;

DROP POLICY threads_insert_policy ON threads;
CREATE POLICY threads_insert_policy ON threads FOR INSERT
  WITH CHECK (NOT is_playground AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND EXISTS (
    SELECT 1 FROM agent_definitions d WHERE d.id=agent_definition_id AND d.status='published'
      AND (d.availability_mode='all_tenants' OR EXISTS (
        SELECT 1 FROM agent_definition_tenants scope WHERE scope.definition_id=d.id
          AND scope.tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND scope.available))
  ));

DROP POLICY run_agent_snapshots_insert ON run_agent_snapshots;
CREATE POLICY run_agent_snapshots_insert ON run_agent_snapshots FOR INSERT
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND EXISTS (
    SELECT 1 FROM threads t
    JOIN agent_definitions d ON d.id=t.agent_definition_id
    JOIN agent_revisions r ON r.definition_id=d.id AND r.id=d.current_revision_id
    WHERE NOT t.is_playground AND t.tenant_id=run_agent_snapshots.tenant_id AND t.id=run_agent_snapshots.thread_id
      AND d.id=run_agent_snapshots.definition_id AND d.status='published'
      AND (d.availability_mode='all_tenants' OR EXISTS (
        SELECT 1 FROM agent_definition_tenants scope
         WHERE scope.definition_id=d.id AND scope.tenant_id=t.tenant_id AND scope.available
      ))
      AND r.id=run_agent_snapshots.revision_id AND r.status='published'
      AND r.content_digest=run_agent_snapshots.revision_digest AND r.content=run_agent_snapshots.content
  ));

DROP POLICY user_app_snapshot_insert ON run_agent_snapshots;
DROP POLICY user_app_snapshot_thread_guard ON run_agent_snapshots;
DROP POLICY user_app_evaluation_snapshot_guard ON run_agent_snapshots;
ALTER TABLE run_agent_snapshots DROP COLUMN user_app;
DROP VIEW public_user_app_settings;
DROP TABLE user_app_settings_audits;
DROP TABLE user_app_settings;
