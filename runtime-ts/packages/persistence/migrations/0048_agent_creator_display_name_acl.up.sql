SET LOCAL lock_timeout = '5s';

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  IF to_regclass('agent_definitions') IS NOT NULL THEN
    EXECUTE format('GRANT SELECT(display_name) ON user_accounts TO %I',control_role);
  END IF;
END $$;
