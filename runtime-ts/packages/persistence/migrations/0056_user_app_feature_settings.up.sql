SET LOCAL lock_timeout = '5s';

CREATE TABLE user_app_feature_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  teams boolean NOT NULL DEFAULT true,
  personalization boolean NOT NULL DEFAULT true,
  cloud_drive boolean NOT NULL DEFAULT true,
  scheduled_tasks boolean NOT NULL DEFAULT true,
  skill_center boolean NOT NULL DEFAULT true,
  creation_mode text NOT NULL DEFAULT 'all' CHECK (creation_mode IN ('all','allowlist')),
  max_teams_per_creator integer NOT NULL DEFAULT 3 CHECK (max_teams_per_creator BETWEEN 0 AND 100),
  max_members_per_team integer CHECK (max_members_per_team BETWEEN 1 AND 10000),
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  updated_by text REFERENCES app_users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- 品牌显隐随数据库切换一次性转入功能策略，不能和旧品牌保存交错。
LOCK TABLE platform_branding IN SHARE ROW EXCLUSIVE MODE;
WITH legacy AS (
  SELECT COALESCE((SELECT configuration->'hiddenModules' FROM platform_branding
                    WHERE jsonb_typeof(configuration->'hiddenModules')='array'),'[]'::jsonb) AS hidden
)
INSERT INTO user_app_feature_settings(teams,cloud_drive,skill_center,scheduled_tasks)
SELECT NOT (hidden ? 'team_spaces'),NOT (hidden ? 'history_files'),
       NOT (hidden ? 'skills'),NOT (hidden ? 'automations') FROM legacy;

UPDATE platform_branding
   SET configuration=jsonb_set(configuration,'{hiddenModules}',
         (configuration->'hiddenModules') - ARRAY['team_spaces','history_files','skills','automations']),
       generation=generation+1,updated_at=statement_timestamp()
 WHERE jsonb_typeof(configuration->'hiddenModules')='array'
   AND (configuration->'hiddenModules') ?| ARRAY['team_spaces','history_files','skills','automations'];

CREATE TABLE team_creator_allowlist (
  user_id text PRIMARY KEY REFERENCES user_accounts(user_id) ON DELETE CASCADE
);

CREATE TABLE user_app_feature_settings_audits (
  request_id text PRIMARY KEY CHECK (request_id ~ '^[A-Za-z0-9_-]{8,128}$'),
  actor_user_id text NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  request_digest bytea NOT NULL CHECK (octet_length(request_digest)=32),
  generation integer NOT NULL UNIQUE CHECK (generation > 0),
  response jsonb NOT NULL CHECK (jsonb_typeof(response)='object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE user_app_feature_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_app_feature_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE team_creator_allowlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_creator_allowlist FORCE ROW LEVEL SECURITY;
ALTER TABLE user_app_feature_settings_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_app_feature_settings_audits FORCE ROW LEVEL SECURITY;

CREATE VIEW public_user_app_features WITH (security_barrier=true) AS
SELECT teams,personalization,cloud_drive,scheduled_tasks,skill_center
  FROM user_app_feature_settings;

-- 旧客户端在本层部署后仍读品牌投影，不能因清理存量字段而重新显示隐藏入口。
CREATE OR REPLACE VIEW public_branding WITH (security_barrier=true) AS
SELECT jsonb_build_object('productName',configuration->'productName','logoDataUrl',configuration->'logoDataUrl',
  'primaryColor',configuration->'primaryColor','footerLinks',configuration->'footerLinks',
  'hiddenModules',legacy.hidden || COALESCE((
    SELECT jsonb_agg(mapped.module ORDER BY mapped.ordinal)
      FROM (VALUES (1,'team_spaces',settings.teams),(2,'history_files',settings.cloud_drive),
                   (3,'skills',settings.skill_center),(4,'automations',settings.scheduled_tasks)) mapped(ordinal,module,enabled)
     WHERE NOT mapped.enabled AND NOT (legacy.hidden ? mapped.module)
  ),'[]'::jsonb)) AS configuration
FROM platform_branding CROSS JOIN user_app_feature_settings settings
CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(configuration->'hiddenModules')='array'
  THEN configuration->'hiddenModules' ELSE '[]'::jsonb END AS hidden) legacy;

-- 后台选人只需要核实账号状态，不扩大 Control 对身份表的列权限。
CREATE VIEW feature_team_creator_accounts WITH (security_barrier=true) AS
SELECT account.user_id,account.display_name,account.email FROM user_accounts account
WHERE account.status='active' AND EXISTS (
  SELECT 1 FROM platform_control_operators actor
  WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
    AND actor.status='active' AND actor.role IN ('admin','operator')
);

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
        runtime_role text := current_setting('app.runtime_role');
        manager text := $policy$EXISTS (
          SELECT 1 FROM platform_control_operators actor
          WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
            AND actor.status='active' AND actor.role IN ('admin','operator')
        )$policy$;
BEGIN
  EXECUTE format('CREATE POLICY feature_settings_owner_read ON user_app_feature_settings FOR SELECT TO %I USING (true)',current_user);
  EXECUTE format('CREATE POLICY feature_creator_accounts_owner_read ON user_accounts FOR SELECT TO %I USING (status=''active'' AND %s)',current_user,manager);
  EXECUTE format('CREATE POLICY feature_settings_control_read ON user_app_feature_settings FOR SELECT TO %I USING (%s)',control_role,manager);
  EXECUTE format($p$CREATE POLICY feature_settings_control_update ON user_app_feature_settings FOR UPDATE TO %I
    USING (%s) WITH CHECK (%s AND updated_by=NULLIF(current_setting('app.user_id',true),''))$p$,control_role,manager,manager);
  EXECUTE format('CREATE POLICY feature_allowlist_control_read ON team_creator_allowlist FOR SELECT TO %I USING (%s)',control_role,manager);
  EXECUTE format('CREATE POLICY feature_allowlist_control_delete ON team_creator_allowlist FOR DELETE TO %I USING (%s)',control_role,manager);
  EXECUTE format($p$CREATE POLICY feature_allowlist_control_insert ON team_creator_allowlist FOR INSERT TO %I
    WITH CHECK (%s AND EXISTS (SELECT 1 FROM feature_team_creator_accounts eligible WHERE eligible.user_id=team_creator_allowlist.user_id))$p$,control_role,manager);
  EXECUTE format('CREATE POLICY feature_audits_control_read ON user_app_feature_settings_audits FOR SELECT TO %I USING (%s)',control_role,manager);
  EXECUTE format($p$CREATE POLICY feature_audits_control_insert ON user_app_feature_settings_audits FOR INSERT TO %I
    WITH CHECK (%s AND actor_user_id=NULLIF(current_setting('app.user_id',true),''))$p$,control_role,manager);
  EXECUTE format('GRANT SELECT ON public_user_app_features TO %I',runtime_role);
  EXECUTE format('GRANT SELECT ON user_app_feature_settings,feature_team_creator_accounts TO %I',control_role);
  EXECUTE format('GRANT UPDATE(teams,personalization,cloud_drive,scheduled_tasks,skill_center,creation_mode,max_teams_per_creator,max_members_per_team,generation,updated_by,updated_at) ON user_app_feature_settings TO %I',control_role);
  EXECUTE format('GRANT SELECT,INSERT,DELETE ON team_creator_allowlist TO %I',control_role);
  EXECUTE format('GRANT SELECT,INSERT ON user_app_feature_settings_audits TO %I',control_role);
END $$;
