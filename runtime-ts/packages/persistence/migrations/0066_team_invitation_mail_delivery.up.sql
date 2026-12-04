SET LOCAL lock_timeout = '5s';

-- 投递扫描只见 Outbox 键和状态；读取模板必须定位到本次准备或结算的确切行。
CREATE VIEW team_invitation_mail_delivery_queue WITH (security_barrier=true) AS
SELECT tenant_id,invitation_id,created_at FROM team_invitation_mail_outbox
 WHERE current_setting('app.team_link_mode',true)='mail_scan'
   AND (status='queued' OR (status='sending' AND lease_until<=statement_timestamp()));

CREATE VIEW team_invitation_mail_delivery_scope WITH (security_barrier=true) AS
SELECT encode(invite.email_scope_digest,'hex') AS proof_digest
  FROM team_invitation_mail_outbox job
  JOIN team_link_invitations invite ON invite.tenant_id=job.tenant_id AND invite.id=job.invitation_id AND invite.kind='email'
 WHERE current_setting('app.team_link_mode',true)='mail_send'
   AND job.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND job.invitation_id=NULLIF(current_setting('app.team_mail_delivery_id',true),'')
   AND job.status='sending'
   AND CASE WHEN NULLIF(current_setting('app.team_mail_unpublished_digest',true),'') IS NULL
       THEN job.lease_until>statement_timestamp()
       ELSE invite.token_digest=decode(NULLIF(current_setting('app.team_mail_unpublished_digest',true),''),'hex') END
   AND job.lease_id::text=NULLIF(current_setting('app.team_mail_lease_id',true),'');

CREATE VIEW team_invitation_mail_owned_lease WITH (security_barrier=true) AS
SELECT job.tenant_id,job.invitation_id FROM team_invitation_mail_outbox job
 WHERE current_setting('app.team_link_mode',true)='mail_send'
   AND job.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND job.invitation_id=NULLIF(current_setting('app.team_mail_delivery_id',true),'')
   AND job.status='sending'
   AND job.lease_id::text=NULLIF(current_setting('app.team_mail_lease_id',true),'');

DO $$
DECLARE coordinator text := current_setting('app.team_coordinator_role');
        target text := $p$current_setting('app.team_link_mode',true)='mail_send'
          AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
          AND invitation_id=NULLIF(current_setting('app.team_mail_delivery_id',true),'')$p$;
        writable text := $p$(status='queued' OR (status='sending' AND (lease_until<=statement_timestamp()
          OR lease_id::text=NULLIF(current_setting('app.team_mail_lease_id',true),''))))$p$;
        invitation text := $p$current_setting('app.team_link_mode',true)='mail_send' AND kind='email'
          AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
          AND id=NULLIF(current_setting('app.team_mail_delivery_id',true),'')
          AND email_scope_digest=decode(NULLIF(current_setting('app.team_email_scope_digest',true),''),'hex')$p$;
BEGIN
  EXECUTE format($p$CREATE POLICY team_mail_outbox_delivery_projection ON team_invitation_mail_outbox FOR SELECT TO %I
    USING (current_setting('app.team_link_mode',true)='mail_scan' OR (%s))$p$,current_user,target);
  EXECUTE format($p$CREATE POLICY team_mail_outbox_delivery_scan ON team_invitation_mail_outbox FOR SELECT TO %I
    USING ((%s) AND ((%s) OR status NOT IN ('queued','sending')))$p$,coordinator,target,writable);
  EXECUTE format($p$CREATE POLICY team_mail_outbox_delivery_update ON team_invitation_mail_outbox FOR UPDATE TO %I
    USING ((%s) AND (%s) AND (NULLIF(current_setting('app.team_mail_unpublished_digest',true),'') IS NULL
      OR (status='sending' AND lease_id::text=NULLIF(current_setting('app.team_mail_lease_id',true),''))))
    WITH CHECK ((%s) AND (status<>'queued' OR NULLIF(current_setting('app.team_mail_unpublished_digest',true),'') IS NOT NULL)
      AND (status<>'sending' OR lease_id::text=NULLIF(current_setting('app.team_mail_lease_id',true),'')))$p$,coordinator,target,writable,target);
  EXECUTE format('CREATE POLICY team_mail_invitation_delivery_read ON team_link_invitations FOR SELECT TO %I USING (%s)',coordinator,invitation);
  EXECUTE format($p$CREATE POLICY team_mail_invitation_delivery_digest ON team_link_invitations FOR UPDATE TO %I
    USING ((%s) AND num_nonnulls(revoked_at,accepted_user_id,ignored_at)=0
      AND expires_at>statement_timestamp() AND (
        token_digest IS NULL OR (
          token_digest=decode(NULLIF(current_setting('app.team_mail_unpublished_digest',true),''),'hex')
          AND EXISTS (SELECT 1 FROM team_invitation_mail_owned_lease lease
            WHERE lease.tenant_id=team_link_invitations.tenant_id AND lease.invitation_id=team_link_invitations.id)
        )))
    WITH CHECK ((%s) AND num_nonnulls(revoked_at,accepted_user_id,ignored_at)=0 AND (
      (token_digest IS NOT NULL AND NULLIF(current_setting('app.team_mail_unpublished_digest',true),'') IS NULL)
      OR (token_digest IS NULL AND NULLIF(current_setting('app.team_mail_unpublished_digest',true),'') IS NOT NULL)
    ))$p$,coordinator,invitation,invitation);
  EXECUTE format('GRANT UPDATE(status,lease_id,lease_until) ON team_invitation_mail_outbox TO %I',coordinator);
  EXECUTE format('GRANT UPDATE(token_digest) ON team_link_invitations TO %I',coordinator);
  EXECUTE format('GRANT SELECT ON team_invitation_mail_delivery_scope,team_invitation_mail_delivery_queue,team_invitation_mail_owned_lease TO %I',coordinator);
END $$;

ALTER POLICY team_link_invitation_view_proof ON team_link_invitations USING (
    (current_setting('app.team_link_mode',true) IN ('lookup','preview','accept','ignore')
      AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
      AND CASE WHEN kind='link' THEN token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')
        ELSE email_scope_digest=decode(NULLIF(current_setting('app.team_email_scope_digest',true),''),'hex') END)
    OR (kind='email' AND NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
      AND tenant_id=NULLIF(current_setting('app.tenant_id',true),''))
    OR (kind='email' AND current_setting('app.team_link_mode',true)='mail_send'
      AND tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND id=NULLIF(current_setting('app.team_mail_delivery_id',true),''))
  );

CREATE OR REPLACE VIEW team_link_scope_proof WITH (security_barrier=true) AS
SELECT invite.tenant_id,invite.inviter_user_id
  FROM team_link_invitations invite
 WHERE current_setting('app.team_link_mode',true) IN ('preview','accept','ignore','mail_send')
   AND invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   -- Membership RLS 不能通过 Outbox 反向查询邀请。投递先用租约取得精确行证明，再用该摘要读取关联资料。
   AND (current_setting('app.team_link_mode',true)<>'mail_send'
     OR invite.email_scope_digest=decode(NULLIF(current_setting('app.team_email_scope_digest',true),''),'hex'));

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
 WHERE current_setting('app.team_link_mode',true) IN ('preview','accept','ignore','mail_send')
   AND invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   -- Membership RLS 不能通过 Outbox 反向查询邀请。投递先用租约取得精确行证明，再用该摘要读取关联资料。
   AND (current_setting('app.team_link_mode',true)<>'mail_send'
     OR invite.email_scope_digest=decode(NULLIF(current_setting('app.team_email_scope_digest',true),''),'hex'));
