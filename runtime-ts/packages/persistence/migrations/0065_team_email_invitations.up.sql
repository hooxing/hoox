SET LOCAL lock_timeout = '5s';

ALTER TABLE team_link_invitations
  ALTER COLUMN token_digest DROP NOT NULL,
  ADD COLUMN kind text NOT NULL DEFAULT 'link',
  ADD COLUMN recipient_email text,
  ADD COLUMN email_scope_digest bytea,
  ADD COLUMN replaces_id text,
  ADD COLUMN accepted_user_id text,
  ADD COLUMN ignored_at timestamptz,
  ADD CONSTRAINT team_invitation_kind_shape CHECK (
    (kind='link' AND token_digest IS NOT NULL AND recipient_email IS NULL AND email_scope_digest IS NULL AND replaces_id IS NULL
      AND accepted_user_id IS NULL AND ignored_at IS NULL)
    OR (kind='email' AND recipient_email IS NOT NULL AND recipient_email=lower(recipient_email)
      AND email_scope_digest IS NOT NULL AND octet_length(email_scope_digest)=32
      AND char_length(recipient_email) BETWEEN 3 AND 254 AND num_nonnulls(revoked_at,accepted_user_id,ignored_at)<=1)
  ),
  ADD FOREIGN KEY (tenant_id,replaces_id) REFERENCES team_link_invitations(tenant_id,id),
  ADD FOREIGN KEY (tenant_id,accepted_user_id) REFERENCES memberships(tenant_id,user_id);
CREATE UNIQUE INDEX team_email_invitation_scope_digests ON team_link_invitations(email_scope_digest) WHERE kind='email';
CREATE INDEX team_invitation_inviter_suspensions ON admin_user_account_audits(target_user_id,created_at) WHERE status='disabled';
CREATE UNIQUE INDEX team_email_invitation_ids ON team_link_invitations(id) WHERE kind='email';
CREATE UNIQUE INDEX team_email_invitation_replacements ON team_link_invitations(tenant_id,replaces_id) WHERE replaces_id IS NOT NULL;
CREATE INDEX team_email_invitation_inbox ON team_link_invitations(recipient_email,created_at DESC,id DESC) WHERE kind='email';

CREATE TABLE team_invitation_mail_outbox (
  tenant_id text NOT NULL,
  invitation_id text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','unknown')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  lease_id uuid,
  lease_until timestamptz,
  PRIMARY KEY (tenant_id,invitation_id),
  FOREIGN KEY (tenant_id,invitation_id) REFERENCES team_link_invitations(tenant_id,id) ON DELETE RESTRICT,
  CHECK ((status='sending' AND lease_id IS NOT NULL AND lease_until IS NOT NULL)
    OR (status<>'sending' AND lease_id IS NULL AND lease_until IS NULL))
);
CREATE INDEX team_invitation_mail_queued ON team_invitation_mail_outbox(created_at,tenant_id,invitation_id) WHERE status='queued';
CREATE INDEX team_invitation_mail_sending ON team_invitation_mail_outbox(lease_until) WHERE status='sending';

-- 邮箱限流键为规范地址摘要，不用是否已注册作为限流条件。
CREATE TABLE team_invitation_mail_limits (
  operation text NOT NULL CHECK (operation IN ('team','recipient')),
  scope_key text NOT NULL,
  bucket timestamptz NOT NULL,
  hits smallint NOT NULL CHECK (hits>0),
  PRIMARY KEY (operation,scope_key)
);
ALTER TABLE team_invitation_mail_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_invitation_mail_outbox FORCE ROW LEVEL SECURITY;
ALTER TABLE team_invitation_mail_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_invitation_mail_limits FORCE ROW LEVEL SECURITY;

-- 收到邮件的令牌只可证明本次邀请；当前登录账号仍须与邮件绑定的邮箱一致。
CREATE VIEW team_invitation_actor_mailbox WITH (security_barrier=true) AS
SELECT account.normalized_email
  FROM user_accounts account
  JOIN better_auth_users identity ON identity.id=account.better_auth_user_id
 WHERE account.user_id=NULLIF(current_setting('app.user_id',true),'') AND account.status='active'
   AND account.normalized_email=lower(identity.email)
 FOR SHARE OF account,identity;

CREATE VIEW team_invitation_email_pending_count WITH (security_barrier=true) AS
SELECT count(*)::integer AS active_count FROM team_link_invitations invite
 WHERE invite.kind='email' AND invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND num_nonnulls(invite.revoked_at,invite.accepted_user_id,invite.ignored_at)=0
   AND invite.expires_at>statement_timestamp()
HAVING NULLIF(current_setting('app.team_link_mode',true),'') IS NULL AND EXISTS (
   SELECT 1 FROM memberships actor WHERE actor.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
     AND actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'
     AND actor.role IN ('owner','admin')
);

DO $$
DECLARE coordinator text := current_setting('app.team_coordinator_role');
        exact text := $p$NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
          AND current_setting('app.team_link_mode',true) IN ('lookup','preview','accept','ignore')
          AND CASE
            WHEN NULLIF(current_setting('app.team_link_digest',true),'') IS NOT NULL THEN
              token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')
              AND (kind='link' OR recipient_email=(SELECT normalized_email FROM team_invitation_actor_mailbox))
            ELSE kind='email' AND id=NULLIF(current_setting('app.team_email_invitation_id',true),'')
              AND recipient_email=(SELECT normalized_email FROM team_invitation_verified_mailbox)
          END$p$;
        pending text := $p$current_setting('app.team_link_mode',true)='pending' AND kind='email'
          AND recipient_email=(SELECT normalized_email FROM team_invitation_verified_mailbox)$p$;
        manager_outbox text := $p$NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
          AND EXISTS (SELECT 1 FROM team_link_invitations invite WHERE invite.kind='email'
            AND invite.tenant_id=team_invitation_mail_outbox.tenant_id AND invite.id=team_invitation_mail_outbox.invitation_id)$p$;
        mail_limit text := $p$NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
          AND ((operation='team' AND scope_key=NULLIF(current_setting('app.tenant_id',true),''))
            OR (operation='recipient' AND scope_key=NULLIF(current_setting('app.team_email_recipient_key',true),'')
              AND scope_key ~ '^[a-f0-9]{64}$'))$p$;
BEGIN
  -- 此策略也在 Membership RLS 中执行，不能再访问有成员策略的账号表。
  -- 邮件先在协调角色下精确查验邮箱，再装入服务端未公开的行证明摘要。
  ALTER POLICY team_link_invitation_view_proof ON team_link_invitations USING (
    (current_setting('app.team_link_mode',true) IN ('lookup','preview','accept','ignore')
      AND NULLIF(current_setting('app.user_id',true),'') IS NOT NULL
      AND CASE WHEN kind='link' THEN token_digest=decode(NULLIF(current_setting('app.team_link_digest',true),''),'hex')
        ELSE email_scope_digest=decode(NULLIF(current_setting('app.team_email_scope_digest',true),''),'hex') END)
    OR (kind='email' AND NULLIF(current_setting('app.team_link_mode',true),'') IS NULL
      AND tenant_id=NULLIF(current_setting('app.tenant_id',true),''))
  );
  EXECUTE format('ALTER POLICY team_link_invitation_exact_read ON team_link_invitations USING ((%s) OR (%s))',exact,pending);
  EXECUTE format($p$ALTER POLICY team_link_invitation_exact_lock ON team_link_invitations
    USING (current_setting('app.team_link_mode',true) IN ('accept','ignore') AND %s)
    WITH CHECK (kind='email' AND %s AND CASE current_setting('app.team_link_mode',true)
      WHEN 'accept' THEN accepted_user_id=NULLIF(current_setting('app.user_id',true),'') AND ignored_at IS NULL
      WHEN 'ignore' THEN ignored_at IS NOT NULL AND accepted_user_id IS NULL
      ELSE false END)$p$,exact,exact);
  EXECUTE format('CREATE POLICY team_invitation_outbox_read ON team_invitation_mail_outbox FOR SELECT TO %I USING (%s)',coordinator,manager_outbox);
  EXECUTE format($p$CREATE POLICY team_invitation_outbox_queue ON team_invitation_mail_outbox FOR INSERT TO %I
    WITH CHECK (%s AND status='queued' AND EXISTS (SELECT 1 FROM team_link_invitations invite
      WHERE invite.tenant_id=team_invitation_mail_outbox.tenant_id AND invite.id=team_invitation_mail_outbox.invitation_id
        AND invite.inviter_user_id=NULLIF(current_setting('app.user_id',true),'') AND invite.token_digest IS NULL))$p$,coordinator,manager_outbox);
  EXECUTE format('CREATE POLICY team_invitation_mail_quota ON team_invitation_mail_limits TO %I USING (%s) WITH CHECK (%s)',coordinator,mail_limit,mail_limit);
  EXECUTE format('GRANT SELECT ON team_invitation_actor_mailbox,team_invitation_email_pending_count TO %I',coordinator);
  EXECUTE format('GRANT SELECT,INSERT ON team_invitation_mail_outbox,team_invitation_mail_limits TO %I',coordinator);
  EXECUTE format('GRANT UPDATE(bucket,hits) ON team_invitation_mail_limits TO %I',coordinator);
  EXECUTE format('GRANT UPDATE(accepted_user_id,ignored_at) ON team_link_invitations TO %I',coordinator);
END $$;

-- 这些窄投影只对命中上方精确 RLS 谓词的邀请开放，不依赖客户端指定的团队。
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

CREATE OR REPLACE VIEW team_link_invitation_join_proof WITH (security_barrier=true) AS
SELECT invite.tenant_id,invite.id,invite.role FROM team_link_invitations invite
 WHERE invite.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND current_setting('app.team_link_mode',true)='accept'
   AND num_nonnulls(invite.revoked_at,invite.accepted_user_id,invite.ignored_at)=0
   AND invite.expires_at>NULLIF(current_setting('app.team_link_validated_at',true),'')::timestamptz;
