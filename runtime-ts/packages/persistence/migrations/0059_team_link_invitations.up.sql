SET LOCAL lock_timeout = '5s';

CREATE TABLE team_link_invitations (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  id text NOT NULL,
  inviter_user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','member')),
  token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest)=32),
  command_id text NOT NULL CHECK (command_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at=created_at+interval '168 hours'),
  revoked_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,inviter_user_id,command_id),
  FOREIGN KEY (tenant_id,inviter_user_id) REFERENCES memberships(tenant_id,user_id) ON DELETE RESTRICT
);
CREATE INDEX team_link_invitations_pages ON team_link_invitations(tenant_id,created_at DESC,id DESC);

CREATE TABLE team_link_invitation_acceptances (
  tenant_id text NOT NULL,
  invitation_id text NOT NULL,
  user_id text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,invitation_id,user_id),
  FOREIGN KEY (tenant_id,invitation_id) REFERENCES team_link_invitations(tenant_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,user_id) REFERENCES memberships(tenant_id,user_id) ON DELETE RESTRICT
);

-- 固定窗口每个账号、每类操作只有一条有界状态；不保存来源 IP、令牌或收件邮箱。
CREATE TABLE team_invitation_rate_limits (
  user_id text NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (operation IN ('generate','redeem')),
  bucket timestamptz NOT NULL,
  hits smallint NOT NULL CHECK (hits > 0),
  PRIMARY KEY (user_id,operation)
);

ALTER TABLE team_link_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_link_invitations FORCE ROW LEVEL SECURITY;
ALTER TABLE team_link_invitation_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_link_invitation_acceptances FORCE ROW LEVEL SECURITY;
ALTER TABLE team_invitation_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_invitation_rate_limits FORCE ROW LEVEL SECURITY;

-- Membership 通过独立视图验证邀请证据，避免与管理侧的成员角色策略形成 RLS 递归。
CREATE VIEW team_link_invitation_join_proof WITH (security_barrier=true) AS
SELECT tenant_id,id,role FROM team_link_invitations
 WHERE tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND current_setting('app.team_link_mode',true)='accept'
   AND token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')
   AND revoked_at IS NULL
   AND expires_at>NULLIF(current_setting('app.team_link_validated_at',true),'')::timestamptz;

CREATE VIEW team_link_inviter_display WITH (security_barrier=true) AS
SELECT invite.id,account.display_name
  FROM team_link_invitations invite
  LEFT JOIN user_accounts account ON account.user_id=invite.inviter_user_id
 WHERE invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND invite.token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex');

DO $$
DECLARE coordinator text := current_setting('app.team_coordinator_role');
        precise text := $p$current_setting('app.team_link_mode',true) IN ('lookup','preview','accept')
          AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
          AND token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')$p$;
        membership text := $p$NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
          AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
          AND EXISTS (SELECT 1 FROM memberships actor WHERE actor.tenant_id=team_link_invitations.tenant_id
            AND actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'
            AND (actor.role='owner' OR (actor.role='admin' AND team_link_invitations.role='member'
              AND inviter_user_id=actor.user_id)))$p$;
        bound_member text := $p$user_id=NULLIF(current_setting('app.user_id',true),'') AND status='active'
          AND EXISTS (SELECT 1 FROM team_link_invitation_join_proof proof
            WHERE proof.tenant_id=memberships.tenant_id AND proof.role=memberships.role)$p$;
        bound_directory text := $p$user_id=NULLIF(current_setting('app.user_id',true),'') AND status='active'
          AND EXISTS (SELECT 1 FROM team_link_invitation_join_proof proof JOIN tenants team ON team.id=proof.tenant_id
            WHERE proof.tenant_id=team_member_directory.team_id AND proof.role=team_member_directory.role
              AND team.display_name=team_member_directory.display_name AND team.team_dissolved_at IS NULL)$p$;
BEGIN
  EXECUTE format('CREATE POLICY team_link_invitation_view_proof ON team_link_invitations FOR SELECT TO %I USING (%s)',current_user,precise);
  EXECUTE format('CREATE POLICY team_link_invitation_exact_read ON team_link_invitations FOR SELECT TO %I USING (%s)',coordinator,precise);
  EXECUTE format($p$CREATE POLICY team_link_invitation_exact_lock ON team_link_invitations FOR UPDATE TO %I
    USING (current_setting('app.team_link_mode',true)='accept' AND %s) WITH CHECK (false)$p$,coordinator,precise);
  EXECUTE format('CREATE POLICY team_link_invitation_manager_read ON team_link_invitations FOR SELECT TO %I USING (%s)',coordinator,membership);
  EXECUTE format($p$CREATE POLICY team_link_invitation_manager_insert ON team_link_invitations FOR INSERT TO %I
    WITH CHECK (%s AND inviter_user_id=NULLIF(current_setting('app.user_id',true),'') AND revoked_at IS NULL)$p$,coordinator,membership);
  EXECUTE format('CREATE POLICY team_link_invitation_manager_revoke ON team_link_invitations FOR UPDATE TO %I USING (%s) WITH CHECK (%s AND revoked_at IS NOT NULL)',coordinator,membership,membership);
  EXECUTE format($p$CREATE POLICY team_link_invitation_own_acceptance ON team_link_invitation_acceptances TO %I
    USING (user_id=NULLIF(current_setting('app.user_id',true),'')
      AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND current_setting('app.team_link_mode',true) IN ('preview','accept'))
    WITH CHECK (user_id=NULLIF(current_setting('app.user_id',true),'') AND EXISTS (
      SELECT 1 FROM team_link_invitation_join_proof proof
       WHERE proof.tenant_id=team_link_invitation_acceptances.tenant_id AND proof.id=team_link_invitation_acceptances.invitation_id
    ))$p$,coordinator);
  EXECUTE format($p$CREATE POLICY team_invitation_own_rate_limits ON team_invitation_rate_limits TO %I
    USING (user_id=NULLIF(current_setting('app.user_id',true),''))
    WITH CHECK (user_id=NULLIF(current_setting('app.user_id',true),''))$p$,coordinator);
  EXECUTE format($p$CREATE POLICY team_link_own_membership_insert ON memberships AS RESTRICTIVE FOR INSERT TO %I
    WITH CHECK (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL OR (%s))$p$,coordinator,bound_member);
  EXECUTE format($p$CREATE POLICY team_link_own_membership_update ON memberships AS RESTRICTIVE FOR UPDATE TO %I
    USING (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
      OR (user_id=NULLIF(current_setting('app.user_id',true),'') AND status='revoked'))
    WITH CHECK (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL OR (%s))$p$,coordinator,bound_member);
  EXECUTE format($p$CREATE POLICY team_link_directory_insert ON team_member_directory FOR INSERT TO %I
    WITH CHECK (%s)$p$,coordinator,bound_directory);
  EXECUTE format($p$CREATE POLICY team_link_directory_restore ON team_member_directory FOR UPDATE TO %I
    USING (current_setting('app.team_link_mode',true)='accept' AND team_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND user_id=NULLIF(current_setting('app.user_id',true),'') AND status='revoked') WITH CHECK (%s)$p$,coordinator,bound_directory);
  EXECUTE format($p$CREATE POLICY team_link_directory_insert_guard ON team_member_directory AS RESTRICTIVE FOR INSERT TO %I
    WITH CHECK (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL OR (%s))$p$,coordinator,bound_directory);
  EXECUTE format($p$CREATE POLICY team_link_directory_update_guard ON team_member_directory AS RESTRICTIVE FOR UPDATE TO %I
    USING (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
      OR (team_id=NULLIF(current_setting('app.tenant_id',true),'') AND user_id=NULLIF(current_setting('app.user_id',true),'') AND status='revoked'))
    WITH CHECK (NULLIF(current_setting('app.team_link_mode',true),'') IS NULL OR (%s))$p$,coordinator,bound_directory);
  EXECUTE format('GRANT SELECT,INSERT ON team_link_invitations,team_link_invitation_acceptances,team_invitation_rate_limits TO %I',coordinator);
  EXECUTE format('GRANT UPDATE(revoked_at) ON team_link_invitations TO %I',coordinator);
  EXECUTE format('GRANT UPDATE(bucket,hits) ON team_invitation_rate_limits TO %I',coordinator);
  EXECUTE format('GRANT SELECT ON team_link_invitation_join_proof,team_link_inviter_display TO %I',coordinator);
END $$;
