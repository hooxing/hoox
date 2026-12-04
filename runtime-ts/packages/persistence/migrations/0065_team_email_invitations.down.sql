SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  EXECUTE format('CREATE POLICY team_invitation_email_down_check ON team_link_invitations FOR SELECT TO %I USING (kind=''email'')',current_user);
  IF EXISTS (SELECT 1 FROM team_link_invitations WHERE kind='email') THEN
    RAISE EXCEPTION '已有团队邮箱邀请，不能回退到仅支持共享链接的版本' USING ERRCODE='P0001';
  END IF;
  DROP POLICY team_invitation_email_down_check ON team_link_invitations;
END $$;

DO $$
DECLARE exact text := $p$current_setting('app.team_link_mode',true) IN ('lookup','preview','accept')
          AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
          AND token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')$p$;
BEGIN
  EXECUTE format('ALTER POLICY team_link_invitation_view_proof ON team_link_invitations USING (%s)',exact);
  EXECUTE format('ALTER POLICY team_link_invitation_exact_read ON team_link_invitations USING (%s)',exact);
  EXECUTE format($p$ALTER POLICY team_link_invitation_exact_lock ON team_link_invitations
    USING (current_setting('app.team_link_mode',true)='accept' AND %s) WITH CHECK (false)$p$,exact);
END $$;

CREATE OR REPLACE VIEW team_link_invitation_join_proof WITH (security_barrier=true) AS
SELECT tenant_id,id,role FROM team_link_invitations
 WHERE tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND current_setting('app.team_link_mode',true)='accept'
   AND token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')
   AND revoked_at IS NULL
   AND expires_at>NULLIF(current_setting('app.team_link_validated_at',true),'')::timestamptz;

DROP VIEW team_link_inviter_display;
CREATE VIEW team_link_inviter_display WITH (security_barrier=true) AS
SELECT invite.id,account.display_name
  FROM team_link_invitations invite
  LEFT JOIN user_accounts account ON account.user_id=invite.inviter_user_id
 WHERE invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND invite.token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex');

CREATE OR REPLACE VIEW team_link_scope_proof WITH (security_barrier=true) AS
SELECT invite.tenant_id,invite.inviter_user_id
  FROM team_link_invitations invite
 WHERE current_setting('app.team_link_mode',true) IN ('preview','accept')
   AND invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND invite.token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex');

DROP INDEX team_invitation_inviter_suspensions;
DROP VIEW team_invitation_actor_mailbox;
DROP VIEW team_invitation_email_pending_count;
DROP TABLE team_invitation_mail_limits;
DROP TABLE team_invitation_mail_outbox;
ALTER TABLE team_link_invitations
  DROP COLUMN ignored_at,
  DROP COLUMN accepted_user_id,
  DROP COLUMN replaces_id,
  DROP COLUMN recipient_email,
  DROP COLUMN email_scope_digest,
  DROP COLUMN kind,
  ALTER COLUMN token_digest SET NOT NULL;
