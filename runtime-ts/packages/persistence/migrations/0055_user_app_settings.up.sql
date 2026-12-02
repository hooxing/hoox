SET LOCAL lock_timeout = '5s';

ALTER POLICY agent_definitions_runtime_read ON agent_definitions USING (status='published');
ALTER POLICY agent_revisions_runtime_read ON agent_revisions USING (
  status='published' AND EXISTS (SELECT 1 FROM agent_definitions d WHERE d.id=definition_id AND d.status='published')
);
ALTER POLICY agent_revision_revocations_read ON agent_revision_revocations USING (
  EXISTS (SELECT 1 FROM agent_revisions r JOIN agent_definitions d ON d.id=r.definition_id
    WHERE r.id=revision_id AND d.status='published')
);
ALTER POLICY threads_insert_policy ON threads WITH CHECK (
  NOT is_playground AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND EXISTS (
    SELECT 1 FROM agent_definitions d WHERE d.id=agent_definition_id AND d.status='published'
  )
);

CREATE TABLE user_app_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL,
  agent_definition_id text NOT NULL REFERENCES agent_definitions(id) ON DELETE RESTRICT,
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- 升级时不会替换此前已停用的默认 Agent；重新绑定后可启用。
INSERT INTO user_app_settings(enabled,agent_definition_id)
SELECT EXISTS (SELECT 1 FROM agent_definitions WHERE id='agent_default' AND status='published'), 'agent_default';
CREATE TABLE user_app_settings_audits (
  request_id text PRIMARY KEY,
  actor_user_id text NOT NULL,
  expected_generation integer NOT NULL,
  generation integer NOT NULL,
  previous_agent_definition_id text NOT NULL,
  agent_definition_id text NOT NULL,
  enabled boolean NOT NULL,
  response jsonb NOT NULL CHECK (jsonb_typeof(response)='object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE user_app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_app_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE user_app_settings_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_app_settings_audits FORCE ROW LEVEL SECURITY;

-- 投影只包含展示字段；私有 Revision 正文不能通过公共配置面读取。
CREATE VIEW public_user_app_settings WITH (security_barrier=true) AS
SELECT s.enabled, s.agent_definition_id,
       CASE WHEN r.id IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object(
         'id',d.id,'displayName',r.content->'displayName','description',r.content->'description',
         'avatarRef',r.content->'avatarRef','welcomeMessage',r.content->'welcomeMessage',
         'suggestedQuestions',r.content->'suggestedQuestions')) END AS agent
  FROM user_app_settings s
  LEFT JOIN agent_definitions d ON s.enabled AND d.id=s.agent_definition_id AND d.status='published'
  LEFT JOIN agent_revisions r ON r.id=d.current_revision_id AND r.definition_id=d.id AND r.status='published'
    AND NOT EXISTS (SELECT 1 FROM agent_revision_revocations revoked WHERE revoked.revision_id=r.id);

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
        runtime_role text := current_setting('app.runtime_role');
        manager text := $policy$EXISTS (
          SELECT 1 FROM platform_control_operators WHERE user_id=NULLIF(current_setting('app.user_id',true),'')
            AND role IN ('admin','operator') AND status='active'
        )$policy$;
BEGIN
  EXECUTE format('CREATE POLICY user_app_owner_read ON user_app_settings FOR SELECT TO %I USING (true)',current_user);
  EXECUTE format('CREATE POLICY user_app_control ON user_app_settings TO %I USING (%s) WITH CHECK (%s)',control_role,manager,manager);
  EXECUTE format('CREATE POLICY user_app_audit_control ON user_app_settings_audits TO %I USING (%s) WITH CHECK (%s)',control_role,manager,manager);
  EXECUTE format('GRANT SELECT ON public_user_app_settings TO %I',runtime_role);
  EXECUTE format('GRANT SELECT ON user_app_settings TO %I',control_role);
  EXECUTE format('GRANT UPDATE(enabled,agent_definition_id,generation,updated_by,updated_at) ON user_app_settings TO %I',control_role);
  EXECUTE format('GRANT SELECT,INSERT ON user_app_settings_audits TO %I',control_role);
END $$;

-- 候选 Run 在转入队列前没有 runs 行。非 Thread 初始 Agent 的快照必须取开启的当前绑定。
ALTER TABLE run_agent_snapshots ADD COLUMN user_app boolean NOT NULL DEFAULT false;
ALTER POLICY run_agent_snapshots_insert ON run_agent_snapshots WITH CHECK (
  NOT user_app AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND EXISTS (
    SELECT 1 FROM threads t
    JOIN agent_definitions d ON d.id=t.agent_definition_id AND d.status='published'
    JOIN agent_revisions r ON r.definition_id=d.id AND r.id=d.current_revision_id
    WHERE NOT t.is_playground AND t.tenant_id=run_agent_snapshots.tenant_id AND t.id=run_agent_snapshots.thread_id
      AND d.id=run_agent_snapshots.definition_id AND r.id=run_agent_snapshots.revision_id AND r.status='published'
      AND r.content_digest=run_agent_snapshots.revision_digest AND r.content=run_agent_snapshots.content
  )
);
DO $$
DECLARE runtime text := current_setting('app.runtime_role');
        evaluation text := CASE WHEN length(runtime)<=52 THEN runtime||'_evaluation'
          ELSE left(runtime,43)||'_'||left(md5(runtime),8)||'_evaluation' END;
BEGIN
  EXECUTE format($policy$CREATE POLICY user_app_snapshot_insert ON run_agent_snapshots FOR INSERT TO %I WITH CHECK (
    user_app AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'') AND EXISTS (
      SELECT 1 FROM public_user_app_settings s
      JOIN agent_definitions d ON d.id=s.agent_definition_id AND d.status='published'
      JOIN agent_revisions r ON r.definition_id=d.id AND r.id=d.current_revision_id
      WHERE s.enabled AND s.agent IS NOT NULL AND d.id=run_agent_snapshots.definition_id
        AND r.id=run_agent_snapshots.revision_id AND r.status='published'
        AND r.content_digest=run_agent_snapshots.revision_digest AND r.content=run_agent_snapshots.content
    )
  )$policy$,runtime);
  EXECUTE format($policy$CREATE POLICY user_app_snapshot_thread_guard ON run_agent_snapshots
    AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (NOT user_app OR EXISTS (
      SELECT 1 FROM threads t WHERE t.tenant_id=run_agent_snapshots.tenant_id AND t.id=run_agent_snapshots.thread_id
        AND NOT t.is_playground AND NOT t.is_evaluation
        AND NOT EXISTS (SELECT 1 FROM runs x WHERE x.tenant_id=t.tenant_id
          AND x.id=run_agent_snapshots.run_id AND x.origin<>'normal')
    ))$policy$,runtime);
  EXECUTE format('CREATE POLICY user_app_evaluation_snapshot_guard ON run_agent_snapshots AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (NOT user_app)',evaluation);
END $$;

-- 旧数据仅供 down 恢复，应用角色没有权限，也不参与任何授权决策。
CREATE TABLE migration_0055_rollback_payload (
  kind text NOT NULL CHECK (kind IN ('definition','scope')),
  payload jsonb NOT NULL
);
ALTER TABLE agent_definitions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_definition_tenants NO FORCE ROW LEVEL SECURITY;
INSERT INTO migration_0055_rollback_payload(kind,payload)
SELECT 'definition',jsonb_build_object('id',id,'mode',availability_mode) FROM agent_definitions
UNION ALL
SELECT 'scope',to_jsonb(s) FROM agent_definition_tenants s;
ALTER TABLE agent_definitions FORCE ROW LEVEL SECURITY;
DROP TABLE agent_definition_tenants;
ALTER TABLE agent_definitions DROP COLUMN availability_mode;
