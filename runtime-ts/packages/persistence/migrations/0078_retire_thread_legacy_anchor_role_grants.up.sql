-- Team Coordinator 曾沿用 Runtime 表白名单。0076 未处理旧库已授出的 Team ACL；在白名单校验前收回。
DO $$
DECLARE
  runtime text := current_setting('app.runtime_role');
  evaluation text := CASE WHEN length(runtime) <= 52 THEN runtime || '_evaluation'
    ELSE left(runtime, 43) || '_' || left(md5(runtime), 8) || '_evaluation' END;
  grantees text;
BEGIN
  SELECT string_agg(format('%I', role_name), ', ') INTO grantees
  FROM unnest(ARRAY[
    runtime, evaluation,
    current_setting('app.team_coordinator_role'),
    current_setting('app.worker_coordinator_role'),
    current_setting('app.admin_control_role'),
    current_setting('app.skill_publisher_role'),
    current_setting('app.webhook_dispatcher_role'),
    current_setting('app.trajectory_directory_role')
  ]) AS roles(role_name)
  WHERE role_name <> '';

  EXECUTE format(
    'REVOKE ALL PRIVILEGES ON TABLE thread_context_legacy_anchors, thread_context_legacy_backfill_items FROM PUBLIC, %s CASCADE',
    grantees
  );
END $$;
