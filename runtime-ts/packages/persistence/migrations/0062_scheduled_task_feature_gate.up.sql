SET LOCAL lock_timeout = '5s';

ALTER TABLE user_app_feature_settings ADD COLUMN scheduled_tasks_resumed_at timestamptz;

CREATE VIEW user_app_scheduled_tasks_gate WITH (security_barrier=true) AS
SELECT scheduled_tasks AS enabled,scheduled_tasks_resumed_at AS resumed_at
  FROM user_app_feature_settings FOR SHARE;

DO $$
BEGIN
  EXECUTE format('GRANT SELECT ON user_app_scheduled_tasks_gate TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT UPDATE(scheduled_tasks_resumed_at) ON user_app_feature_settings TO %I',current_setting('app.admin_control_role'));
END $$;

CREATE INDEX scheduled_task_occurrences_run_idx ON scheduled_task_occurrences(tenant_id,run_id)
  WHERE run_id IS NOT NULL;
