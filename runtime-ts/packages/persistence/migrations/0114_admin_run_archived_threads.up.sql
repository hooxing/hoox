SET LOCAL lock_timeout = '5s';

-- 后台角色读不到 threads，只公开已归档对话的标识，供运行列表按需隐藏；不改写既有运行视图。
CREATE VIEW admin_run_archived_threads WITH (security_barrier=true) AS
SELECT thread.tenant_id, thread.id AS thread_id
  FROM threads thread
 WHERE thread.status='archived'
   AND EXISTS (SELECT 1 FROM platform_control_operators actor
     WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active');

REVOKE ALL ON admin_run_archived_threads FROM PUBLIC;

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_archived_threads TO %I', current_setting('app.admin_control_role'));
END $$;
