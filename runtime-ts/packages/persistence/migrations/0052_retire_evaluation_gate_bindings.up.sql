SET LOCAL lock_timeout = '5s';

-- 只清理活动引用；不改写发布审计、评测批次或结果。
ALTER TABLE agent_evaluation_gates NO FORCE ROW LEVEL SECURITY;
DELETE FROM agent_evaluation_gates;
ALTER TABLE agent_evaluation_gates FORCE ROW LEVEL SECURITY;

-- 保留空表供旧客户端查询；约束同时钉住不能重新绑定的不变量。
ALTER TABLE agent_evaluation_gates ADD CONSTRAINT agent_evaluation_gates_retired CHECK (false);
DO $$ BEGIN
  EXECUTE format('REVOKE INSERT,DELETE ON agent_evaluation_gates FROM %I',current_setting('app.admin_control_role'));
END $$;
