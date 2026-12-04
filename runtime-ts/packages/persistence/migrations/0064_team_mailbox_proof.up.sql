SET LOCAL lock_timeout = '5s';

-- 邮箱免验证码注册曾会将 email_verified 直接置真；不得从旧标志回填证明。
CREATE TABLE better_auth_mailbox_proofs (
  better_auth_user_id text PRIMARY KEY REFERENCES better_auth_users(id) ON DELETE CASCADE,
  -- 身份换邮箱即清空证据，换回原邮箱也不会恢复旧证明。
  verified_email text REFERENCES better_auth_users(email) ON UPDATE SET NULL ON DELETE SET NULL,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE better_auth_mailbox_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE better_auth_mailbox_proofs FORCE ROW LEVEL SECURITY;

-- 行锁保证接受事务完成前，邮箱不能变更或被解绑；调用方使用短读写事务。
CREATE VIEW team_invitation_verified_mailbox WITH (security_barrier=true) AS
SELECT account.normalized_email
  FROM user_accounts account
  JOIN better_auth_users identity ON identity.id=account.better_auth_user_id
  JOIN better_auth_mailbox_proofs proof ON proof.better_auth_user_id=identity.id
   AND proof.verified_email=identity.email
 WHERE account.user_id=NULLIF(current_setting('app.user_id',true),'')
   AND account.status='active' AND identity.email_verified
   AND account.normalized_email=lower(identity.email)
 FOR SHARE OF account,identity;

DO $$
BEGIN
  EXECUTE format('CREATE POLICY auth_mailbox_proofs_migrator_read ON better_auth_mailbox_proofs FOR SELECT TO %I USING (true)',current_user);
  EXECUTE format('CREATE POLICY auth_mailbox_proofs_runtime ON better_auth_mailbox_proofs TO %I USING (true) WITH CHECK (true)',current_setting('app.runtime_role'));
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON better_auth_mailbox_proofs TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT SELECT ON team_invitation_verified_mailbox TO %I',current_setting('app.team_coordinator_role'));
END $$;
