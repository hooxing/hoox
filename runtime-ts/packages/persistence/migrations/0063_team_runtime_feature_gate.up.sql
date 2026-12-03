SET LOCAL lock_timeout = '5s';

CREATE VIEW user_app_teams_runtime_gate WITH (security_barrier=true) AS
SELECT teams AS enabled FROM user_app_feature_settings FOR SHARE;

DO $$
BEGIN
  EXECUTE format('GRANT SELECT ON user_app_teams_runtime_gate TO %I',current_setting('app.runtime_role'));
END $$;

-- Dispatcher 只获知其订阅中被关停的团队，不读取 Tenant 或设置底表。
DO $$
BEGIN
  EXECUTE format('CREATE POLICY webhook_feature_team_projection ON tenants FOR SELECT TO %I USING (kind=%L)',
    current_user,'team');
  EXECUTE format('CREATE POLICY webhook_feature_subscription_projection ON tenant_webhooks FOR SELECT TO %I USING (true)',current_user);
END $$;
CREATE VIEW webhook_paused_team_tenants WITH (security_barrier=true) AS
SELECT team.id AS tenant_id FROM tenants team CROSS JOIN user_app_teams_runtime_gate feature
 WHERE team.kind='team' AND NOT feature.enabled
   AND EXISTS (SELECT 1 FROM tenant_webhooks subscription WHERE subscription.tenant_id=team.id);
DO $$
DECLARE dispatcher text := NULLIF(current_setting('app.webhook_dispatcher_role'),'');
BEGIN
  IF dispatcher IS NOT NULL THEN
    EXECUTE format('GRANT SELECT ON webhook_paused_team_tenants TO %I',dispatcher);
  END IF;
END $$;
