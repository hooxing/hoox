DO $$
BEGIN
  EXECUTE format(
    $policy$CREATE POLICY skills_admin_statistics_read_policy ON skills FOR SELECT TO %I
      USING (EXISTS (SELECT 1 FROM platform_control_operators actor
        WHERE actor.user_id=NULLIF(current_setting(%L,true),%L)
          AND actor.status=%L))$policy$,
    current_user, 'app.user_id', '', 'active'
  );
END $$;
