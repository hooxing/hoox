SET LOCAL lock_timeout = '5s';

-- 为 SERIALIZABLE 写入保留行级复核，避免共享 advisory lock 获得后继续使用旧快照。
CREATE VIEW user_app_cloud_drive_gate WITH (security_barrier=true) AS
SELECT cloud_drive AS enabled FROM user_app_feature_settings FOR SHARE;

DO $$
BEGIN
  EXECUTE format('GRANT SELECT ON user_app_cloud_drive_gate TO %I',current_setting('app.runtime_role'));
END $$;
