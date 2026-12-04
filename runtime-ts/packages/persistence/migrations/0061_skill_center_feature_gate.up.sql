SET LOCAL lock_timeout = '5s';

-- 业务连接不获得设置行的 UPDATE。涉及已建立的 SERIALIZABLE 快照时，
-- 行锁让 PostgreSQL 拒绝过时版本，而不是把 advisory lock 误当成快照刷新。
CREATE VIEW user_app_skill_center_write_gate WITH (security_barrier=true) AS
SELECT skill_center AS enabled FROM user_app_feature_settings FOR SHARE;

DO $$
DECLARE runtime_role text := current_setting('app.runtime_role');
        evaluation_role text := CASE WHEN length(runtime_role)<=52 THEN runtime_role
          ELSE left(runtime_role,43)||'_'||left(md5(runtime_role),8) END || '_evaluation';
BEGIN
  EXECUTE format('CREATE POLICY feature_settings_view_lock ON user_app_feature_settings FOR UPDATE TO %I USING (true) WITH CHECK (false)',current_user);
  EXECUTE format('GRANT SELECT ON user_app_skill_center_write_gate TO %I,%I',runtime_role,evaluation_role);
END $$;
