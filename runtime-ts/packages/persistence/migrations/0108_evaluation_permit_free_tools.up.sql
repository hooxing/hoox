-- 这些平台内置工具不消费副作用许可，按 0044 的写入策略无法留存参数；缺少参数记录不代表证据缺失。
-- 只收敛完整性判定，不改变参数的写入与读取权限。CREATE OR REPLACE 保留视图既有授权。
CREATE OR REPLACE VIEW admin_evaluation_cell_attempts WITH (security_barrier=true) AS
SELECT a.attempt_id,a.created_at,a.next_event_sequence,c.body_access,
  EXISTS(SELECT 1 FROM run_events e WHERE e.tenant_id=c.tenant_id AND e.attempt_id=a.attempt_id) AS has_events,
  EXISTS(SELECT 1 FROM run_events e LEFT JOIN evaluation_tool_argument_evidence f
     ON f.tenant_id=e.tenant_id AND f.attempt_id=e.attempt_id AND f.event_sequence=e.sequence
      AND f.call_id=e.payload->>'callId' AND f.tool_name=e.payload->>'name' AND f.expires_at>statement_timestamp()
    WHERE e.tenant_id=c.tenant_id AND e.attempt_id=a.attempt_id AND e.kind='agent_event'
      AND e.payload->>'type'='tool.started'
      AND e.payload->>'name' NOT IN (
        'skill','todo_write','collapse_process_for_final_answer','run_code','spawn_agent','send_message','followup_task','wait_agent','interrupt_agent','list_agents') AND f.capture_status IS DISTINCT FROM 'available') AS missing_args
FROM admin_evaluation_cell c JOIN execution_attempts a ON a.tenant_id=c.tenant_id AND a.run_id=c.run_id
JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id AND r.origin='evaluation';
