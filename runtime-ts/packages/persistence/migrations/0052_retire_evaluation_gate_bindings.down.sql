SET LOCAL lock_timeout = '5s';

-- 仅恢复旧版表结构和写权限，不重建已下线的活动引用。
ALTER TABLE agent_evaluation_gates DROP CONSTRAINT agent_evaluation_gates_retired;
DO $$ BEGIN
  EXECUTE format('GRANT INSERT,DELETE ON agent_evaluation_gates TO %I',current_setting('app.admin_control_role'));
END $$;
