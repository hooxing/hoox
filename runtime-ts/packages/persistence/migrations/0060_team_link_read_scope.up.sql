SET LOCAL lock_timeout = '5s';

-- 精确命中后只允许读取邀请指定的团队、邀请人和当前账号；席位校验只取聚合值。
CREATE VIEW team_link_scope_proof WITH (security_barrier=true) AS
SELECT invite.tenant_id,invite.inviter_user_id
  FROM team_link_invitations invite
 WHERE current_setting('app.team_link_mode',true) IN ('preview','accept')
   AND invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND invite.token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex');

CREATE VIEW team_link_member_totals WITH (security_barrier=true) AS
SELECT proof.tenant_id,(SELECT count(*)::integer FROM memberships member
   WHERE member.tenant_id=proof.tenant_id AND member.status='active') AS member_count
  FROM team_link_scope_proof proof;

CREATE OR REPLACE VIEW team_actor_personal_tenant WITH (security_barrier=true) AS
SELECT id FROM tenants WHERE NULLIF(current_setting('app.team_link_mode',true),'') IS NULL AND kind='personal' AND owner_user_id=NULLIF(current_setting('app.user_id',true),'');

CREATE OR REPLACE VIEW team_actor_creations WITH (security_barrier=true) AS
SELECT id,team_dissolved_at,COALESCE(team_creation_name,display_name) AS original_name
  FROM tenants WHERE NULLIF(current_setting('app.team_link_mode',true),'') IS NULL AND kind='team' AND created_by_user_id=NULLIF(current_setting('app.user_id',true),'');

CREATE OR REPLACE VIEW team_active_member_profiles WITH (security_barrier=true) AS
SELECT account.user_id,account.display_name,account.email
  FROM user_accounts account
 WHERE NULLIF(current_setting('app.team_link_mode',true),'') IS NULL AND EXISTS (
   SELECT 1 FROM memberships member
    WHERE member.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND member.user_id=account.user_id AND member.status='active'
 ) AND EXISTS (
   SELECT 1 FROM memberships actor JOIN tenants team ON team.id=actor.tenant_id AND team.kind='team'
    WHERE actor.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'
 );

DO $$
DECLARE coordinator text := current_setting('app.team_coordinator_role');
        relation name;
BEGIN
  -- 有效摘要只打开邀请作用域，不把切换后的 Tenant 当作业务授权。
  FOR relation IN
    SELECT relname FROM pg_class WHERE relnamespace=current_schema()::regnamespace
      AND relkind IN ('r','p') AND relrowsecurity
      AND relname NOT IN ('tenants','memberships','team_member_directory',
        'team_link_invitations','team_link_invitation_acceptances','team_invitation_rate_limits')
  LOOP
    EXECUTE format($p$CREATE POLICY team_link_business_scope_guard ON %I AS RESTRICTIVE TO %I
      USING (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL)
      WITH CHECK (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL)$p$,relation,coordinator);
  END LOOP;
  EXECUTE format($p$CREATE POLICY team_link_tenant_read ON tenants AS RESTRICTIVE FOR SELECT TO %I
    USING (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL OR EXISTS (
      SELECT 1 FROM team_link_scope_proof proof WHERE proof.tenant_id=tenants.id
    ))$p$,coordinator);
  EXECUTE format($p$CREATE POLICY team_link_tenant_mutation_guard ON tenants AS RESTRICTIVE FOR UPDATE TO %I
    USING (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL)
    WITH CHECK (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL)$p$,coordinator);
  EXECUTE format($p$CREATE POLICY team_link_membership_read_guard ON memberships AS RESTRICTIVE FOR SELECT TO %I
    USING (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL OR EXISTS (
      SELECT 1 FROM team_link_scope_proof proof WHERE proof.tenant_id=memberships.tenant_id
        AND memberships.user_id IN (proof.inviter_user_id,NULLIF(current_setting('app.user_id',true),''))
    ))$p$,coordinator);
  EXECUTE format($p$CREATE POLICY team_link_directory_read_guard ON team_member_directory AS RESTRICTIVE FOR SELECT TO %I
    USING (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL OR (
      user_id=NULLIF(current_setting('app.user_id',true),'') AND EXISTS (
        SELECT 1 FROM team_link_scope_proof proof WHERE proof.tenant_id=team_member_directory.team_id
      )
    ))$p$,coordinator);
  EXECUTE format('GRANT SELECT ON team_link_scope_proof,team_link_member_totals TO %I',coordinator);
END $$;
