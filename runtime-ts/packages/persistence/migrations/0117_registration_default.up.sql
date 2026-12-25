SET LOCAL lock_timeout = '5s';

-- 后台从未保存过身份设置时「开放注册」的默认值。全新安装为关闭；升级时已在使用的部署保持开放。
ALTER TABLE installation_state
  ADD COLUMN registration_default_enabled boolean NOT NULL DEFAULT false;

-- 完成过首次设置、授权过管理员或已有账号（网页账号、个人或团队空间）都算已在使用。
UPDATE installation_state SET registration_default_enabled = true
WHERE singleton AND (
  administrator_user_id IS NOT NULL
  OR EXISTS (SELECT 1 FROM platform_control_operators)
  OR EXISTS (SELECT 1 FROM platform_skill_operators)
  OR EXISTS (SELECT 1 FROM better_auth_users)
  OR EXISTS (SELECT 1 FROM tenants)
);

-- 只投影这一个布尔值，运行时与控制面角色不因此获得 installation_state 的其他读取权限。
CREATE VIEW identity_registration_default WITH (security_barrier=true) AS
SELECT registration_default_enabled FROM installation_state WHERE singleton;

REVOKE ALL ON identity_registration_default FROM PUBLIC;

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON identity_registration_default TO %I, %I',
    current_setting('app.runtime_role'), current_setting('app.admin_control_role'));
END $$;
