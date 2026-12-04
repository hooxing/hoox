SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE VIEW team_link_scope_proof WITH (security_barrier=true) AS
SELECT invite.tenant_id,invite.inviter_user_id
  FROM team_link_invitations invite
 WHERE current_setting('app.team_link_mode',true) IN ('preview','accept','ignore')
   AND invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'');

CREATE OR REPLACE VIEW team_link_inviter_display WITH (security_barrier=true) AS
SELECT invite.id,account.display_name,
  (account.status IS DISTINCT FROM 'disabled' AND NOT EXISTS (
    SELECT 1 FROM admin_user_account_audits audit WHERE audit.target_user_id=invite.inviter_user_id
      AND audit.status='disabled' AND audit.created_at>=invite.created_at
  )) AS inviter_eligible
  FROM team_link_invitations invite
  LEFT JOIN LATERAL (
    SELECT actor.display_name,actor.status FROM user_accounts actor
     WHERE actor.user_id=invite.inviter_user_id FOR SHARE
  ) account ON true
 WHERE current_setting('app.team_link_mode',true) IN ('preview','accept','ignore')
   AND invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'');

ALTER POLICY team_link_invitation_view_proof ON team_link_invitations USING (
    (current_setting('app.team_link_mode',true) IN ('lookup','preview','accept','ignore')
      AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
      AND CASE WHEN kind='link' THEN token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')
        ELSE email_scope_digest=decode(NULLIF(current_setting('app.team_email_scope_digest',true),''),'hex') END)
    OR (kind='email' AND NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
      AND tenant_id=NULLIF(current_setting('app.tenant_id',true),''))
  );
DROP POLICY team_mail_invitation_delivery_digest ON team_link_invitations;
DROP POLICY team_mail_invitation_delivery_read ON team_link_invitations;
DROP POLICY team_mail_outbox_delivery_update ON team_invitation_mail_outbox;
DROP POLICY team_mail_outbox_delivery_scan ON team_invitation_mail_outbox;
DROP POLICY team_mail_outbox_delivery_projection ON team_invitation_mail_outbox;
DROP VIEW team_invitation_mail_owned_lease;
DROP VIEW team_invitation_mail_delivery_scope;
DROP VIEW team_invitation_mail_delivery_queue;
DO $$
BEGIN
  EXECUTE format('REVOKE UPDATE(status,lease_id,lease_until) ON team_invitation_mail_outbox FROM %I',current_setting('app.team_coordinator_role'));
  EXECUTE format('REVOKE UPDATE(token_digest) ON team_link_invitations FROM %I',current_setting('app.team_coordinator_role'));
END $$;
