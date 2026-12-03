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

DO $$
DECLARE coordinator text := current_setting('app.team_coordinator_role');
BEGIN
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
