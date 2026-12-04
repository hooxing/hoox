CREATE VIEW user_app_personalization_gate WITH (security_barrier=true) AS
SELECT personalization AS enabled FROM user_app_feature_settings;

DO $$
BEGIN
  EXECUTE format('GRANT SELECT ON user_app_personalization_gate TO %I,%I',
    current_setting('app.runtime_role'),current_setting('app.team_coordinator_role'));
END $$;
