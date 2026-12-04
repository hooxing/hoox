SET LOCAL lock_timeout = '5s';
LOCK TABLE user_app_feature_settings,platform_branding IN SHARE ROW EXCLUSIVE MODE;

-- 已保存的能力策略不能在回退时静默恢复为全开。
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM user_app_feature_settings WHERE generation > 0) THEN
    RAISE EXCEPTION '用户端功能策略已生效，不能回退此迁移';
  END IF;
END $$;
-- 没有后台写入时可将导入的隐项还原，保留旧客户端行为。
UPDATE platform_branding brand
   SET configuration=jsonb_set(brand.configuration,'{hiddenModules}',projected.configuration->'hiddenModules'),
       generation=brand.generation+1,updated_at=statement_timestamp()
  FROM public_branding projected
 WHERE (brand.configuration->'hiddenModules') IS DISTINCT FROM (projected.configuration->'hiddenModules')
   AND EXISTS (SELECT 1 FROM user_app_feature_settings WHERE NOT (teams AND cloud_drive AND skill_center AND scheduled_tasks));

CREATE OR REPLACE VIEW public_branding WITH (security_barrier=true) AS
SELECT jsonb_build_object('productName',configuration->'productName','logoDataUrl',configuration->'logoDataUrl','primaryColor',configuration->'primaryColor','footerLinks',configuration->'footerLinks','hiddenModules',configuration->'hiddenModules') AS configuration FROM platform_branding;

DROP TABLE team_creator_allowlist;
DROP VIEW feature_team_creator_accounts;
DROP POLICY feature_creator_accounts_owner_read ON user_accounts;
DROP VIEW public_user_app_features;
DROP TABLE user_app_feature_settings_audits;
DROP TABLE user_app_feature_settings;
