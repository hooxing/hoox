SET LOCAL lock_timeout = '5s';

-- 已保存的能力策略不能在回退时静默恢复为全开。
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM user_app_feature_settings WHERE generation > 0) THEN
    RAISE EXCEPTION '用户端功能策略已生效，不能回退此迁移';
  END IF;
END $$;
DROP TABLE team_creator_allowlist;
DROP VIEW feature_team_creator_accounts;
DROP POLICY feature_creator_accounts_owner_read ON user_accounts;
DROP VIEW public_user_app_features;
DROP TABLE user_app_feature_settings_audits;
DROP TABLE user_app_feature_settings;
