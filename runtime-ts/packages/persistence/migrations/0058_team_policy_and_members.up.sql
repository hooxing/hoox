SET LOCAL lock_timeout = '5s';

ALTER TABLE tenants ADD COLUMN team_dissolved_at timestamptz,
                    ADD COLUMN team_creation_name text,
                    ADD CONSTRAINT tenants_team_lifecycle_shape CHECK (
                      kind='team' OR (team_dissolved_at IS NULL AND team_creation_name IS NULL)
                    );

-- 旧版解散撤销所有成员，但不删除 Tenant；离队的创建者不等于已解散。
DO $$
BEGIN
  EXECUTE format('CREATE POLICY team_lifecycle_backfill_tenants ON tenants TO %I USING (true) WITH CHECK (true)',current_user);
  EXECUTE format('CREATE POLICY team_lifecycle_backfill_memberships ON memberships FOR SELECT TO %I USING (true)',current_user);
END $$;
LOCK TABLE memberships IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM tenants team WHERE team.kind='team'
      AND EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id=team.id AND m.status='active')
      AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id=team.id AND m.status='active' AND m.role='owner')
  ) THEN
    RAISE check_violation USING MESSAGE='存在有活跃成员却没有活跃负责人的旧团队；请核对并修复数据后重试';
  END IF;
END $$;
UPDATE tenants team SET team_creation_name=display_name,
  team_dissolved_at=CASE WHEN NOT EXISTS (
   SELECT 1 FROM memberships active WHERE active.tenant_id=team.id AND active.status='active'
  ) THEN statement_timestamp() END
 WHERE kind='team';
DROP POLICY team_lifecycle_backfill_tenants ON tenants;
DROP POLICY team_lifecycle_backfill_memberships ON memberships;
CREATE INDEX tenants_team_creator_active_idx ON tenants(created_by_user_id)
 WHERE kind='team' AND team_dissolved_at IS NULL;

CREATE VIEW team_actor_policy WITH (security_barrier=true) AS
SELECT settings.teams AS enabled,settings.creation_mode,settings.max_teams_per_creator,settings.max_members_per_team,
       EXISTS (SELECT 1 FROM team_creator_allowlist WHERE user_id=NULLIF(current_setting('app.user_id',true),'')) AS allowlisted
  FROM user_app_feature_settings settings;

CREATE VIEW team_actor_personal_tenant WITH (security_barrier=true) AS
SELECT id FROM tenants WHERE kind='personal' AND owner_user_id=NULLIF(current_setting('app.user_id',true),'');

CREATE VIEW team_actor_creations WITH (security_barrier=true) AS
SELECT id,team_dissolved_at,COALESCE(team_creation_name,display_name) AS original_name
  FROM tenants WHERE kind='team' AND created_by_user_id=NULLIF(current_setting('app.user_id',true),'');

CREATE VIEW team_active_member_profiles WITH (security_barrier=true) AS
SELECT account.user_id,account.display_name,account.email
  FROM user_accounts account
 WHERE EXISTS (
   SELECT 1 FROM memberships member
    WHERE member.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND member.user_id=account.user_id AND member.status='active'
 ) AND EXISTS (
   SELECT 1 FROM memberships actor JOIN tenants team ON team.id=actor.tenant_id AND team.kind='team'
    WHERE actor.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'
 );

-- 集成主体占用同一成员限额；控制面只能看到当前目标是否还有席位，不新增成员底表权限。
CREATE VIEW admin_integration_team_admission WITH (security_barrier=true) AS
SELECT tenant.kind,tenant.team_dissolved_at IS NOT NULL AS dissolved,settings.teams AS enabled,
       CASE WHEN tenant.kind='team' AND settings.max_members_per_team IS NOT NULL THEN
         (SELECT count(*) FROM memberships member WHERE member.tenant_id=tenant.id AND member.status='active')
           < settings.max_members_per_team
         ELSE true END AS has_slot
  FROM tenants tenant CROSS JOIN user_app_feature_settings settings
 WHERE tenant.id=NULLIF(current_setting('app.tenant_id',true),'')
   AND EXISTS (SELECT 1 FROM platform_control_operators actor
     WHERE actor.user_id=NULLIF(current_setting('app.integration_admin_user_id',true),'')
       AND actor.user_id=NULLIF(current_setting('app.user_id',true),'')
       AND actor.status='active' AND actor.role='admin');

DO $$
DECLARE coordinator text := current_setting('app.team_coordinator_role');
BEGIN
  EXECUTE format($p$CREATE POLICY team_allowlist_actor_projection ON team_creator_allowlist FOR SELECT TO %I
    USING (user_id=NULLIF(current_setting('app.user_id',true),''))$p$,current_user);
  EXECUTE format($p$CREATE POLICY team_tenant_creator_projection ON tenants FOR SELECT TO %I
    USING ((kind='team' AND created_by_user_id=NULLIF(current_setting('app.user_id',true),''))
        OR (kind='personal' AND owner_user_id=NULLIF(current_setting('app.user_id',true),'')))$p$,current_user);
  EXECUTE format($p$CREATE POLICY team_user_account_profile_projection ON user_accounts FOR SELECT TO %I
    USING (EXISTS (
      SELECT 1 FROM memberships member
       WHERE member.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
         AND member.user_id=user_accounts.user_id AND member.status='active'
    ))$p$,current_user);
  EXECUTE format($p$CREATE POLICY team_tenant_mutation_actor ON tenants AS RESTRICTIVE FOR UPDATE TO %I
    USING (kind='team' AND team_dissolved_at IS NULL AND EXISTS (
      SELECT 1 FROM memberships actor WHERE actor.tenant_id=tenants.id AND actor.status='active'
       AND actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.role IN ('owner','admin')
    )) WITH CHECK (kind='team' AND EXISTS (
      SELECT 1 FROM memberships actor WHERE actor.tenant_id=tenants.id AND actor.status='active'
       AND actor.user_id=NULLIF(current_setting('app.user_id',true),'')
       AND (actor.role='owner' OR (actor.role='admin' AND tenants.team_dissolved_at IS NULL))
    ))$p$,coordinator);
  EXECUTE format($p$CREATE POLICY team_directory_self_leave ON team_member_directory FOR UPDATE TO %I
    USING (team_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND user_id=NULLIF(current_setting('app.user_id',true),'') AND status='active')
    WITH CHECK (team_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND user_id=NULLIF(current_setting('app.user_id',true),'') AND status='revoked')$p$,coordinator);
  EXECUTE format('GRANT SELECT ON admin_integration_team_admission TO %I',current_setting('app.admin_control_role'));
  EXECUTE format('GRANT SELECT ON team_actor_policy,team_actor_personal_tenant,team_actor_creations,team_active_member_profiles TO %I',coordinator);
  EXECUTE format('GRANT UPDATE(display_name,team_dissolved_at) ON tenants TO %I',coordinator);
  EXECUTE format('GRANT UPDATE(display_name) ON team_member_directory TO %I',coordinator);
END $$;
