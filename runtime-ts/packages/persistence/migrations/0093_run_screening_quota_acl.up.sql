DO $$ BEGIN
  EXECUTE format('GRANT SELECT, UPDATE ON run_screening_decision_quota TO %I',
    current_setting('app.admin_control_role'));
END $$;
