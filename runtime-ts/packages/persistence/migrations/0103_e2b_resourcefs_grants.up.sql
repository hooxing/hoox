SET LOCAL lock_timeout = '5s';

CREATE TABLE e2b_resourcefs_grants (
  name text PRIMARY KEY CHECK (name ~ '^rfs4-[0-9a-f]{64}$'),
  tenant_id text NOT NULL,
  session_id text NOT NULL,
  provider_sandbox_id text NOT NULL,
  authorized_user_id text,
  generation bigint NOT NULL CHECK (generation >= 0),
  history_enabled boolean NOT NULL,
  revoked_at timestamptz,
  UNIQUE (tenant_id,session_id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES thread_sandbox_sessions(tenant_id,session_id) ON DELETE CASCADE
);
ALTER TABLE e2b_resourcefs_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE e2b_resourcefs_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY e2b_resourcefs_grants_read ON e2b_resourcefs_grants FOR SELECT USING (
  tenant_id=current_setting('app.tenant_id',true)
  OR (NULLIF(current_setting('app.tenant_id',true),'') IS NULL
      AND name=current_setting('app.e2b_resourcefs_grant_name',true))
);
CREATE POLICY e2b_resourcefs_grants_insert ON e2b_resourcefs_grants FOR INSERT WITH CHECK (
  tenant_id=current_setting('app.tenant_id',true)
);
CREATE POLICY e2b_resourcefs_grants_revoke ON e2b_resourcefs_grants FOR UPDATE USING (
  tenant_id=current_setting('app.tenant_id',true)
) WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
DO $$ BEGIN
  EXECUTE format('GRANT SELECT, INSERT ON e2b_resourcefs_grants TO %I', current_setting('app.runtime_role'));
  EXECUTE format('GRANT UPDATE (revoked_at) ON e2b_resourcefs_grants TO %I', current_setting('app.runtime_role'));
END $$;
