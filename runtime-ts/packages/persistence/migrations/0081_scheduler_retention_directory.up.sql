-- 跨租户协调只暴露租户 ID；清扫与原始诊断数据访问仍走 Runtime 的逐租户 RLS。
DO $$
BEGIN
  EXECUTE format(
    'CREATE POLICY scheduler_retention_tenant_projection ON tenants FOR SELECT TO %I USING (true)',
    current_user
  );
END $$;

CREATE VIEW scheduler_retention_tenants WITH (security_barrier=true) AS
SELECT id AS tenant_id FROM tenants;
REVOKE ALL ON scheduler_retention_tenants FROM PUBLIC;
DO $$
BEGIN
  IF NULLIF(current_setting('app.trajectory_directory_role'), '') IS NOT NULL THEN
    EXECUTE format('GRANT SELECT ON scheduler_retention_tenants TO %I', current_setting('app.trajectory_directory_role'));
  END IF;
END $$;
