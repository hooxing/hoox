SET LOCAL lock_timeout = '5s';

CREATE VIEW user_app_teams_runtime_gate WITH (security_barrier=true) AS
SELECT teams AS enabled FROM user_app_feature_settings FOR SHARE;

DO $$
BEGIN
  EXECUTE format('GRANT SELECT ON user_app_teams_runtime_gate TO %I',current_setting('app.runtime_role'));
END $$;
