DO $$ BEGIN
  EXECUTE format('REVOKE SELECT, UPDATE ON run_screening_decision_quota FROM %I',
    current_setting('app.admin_control_role'));
END $$;
