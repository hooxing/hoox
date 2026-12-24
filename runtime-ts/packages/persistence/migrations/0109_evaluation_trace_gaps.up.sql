SET LOCAL lock_timeout = '5s';

-- 缺失事件以持久序号上界和实际事件数核对。参数状态沿用正文审计门。
CREATE OR REPLACE VIEW admin_evaluation_cell_attempts WITH (security_barrier=true) AS
SELECT a.attempt_id,a.created_at,a.next_event_sequence,c.body_access,
  EXISTS(SELECT 1 FROM run_events e WHERE e.tenant_id=c.tenant_id AND e.attempt_id=a.attempt_id) AS has_events,
  EXISTS(SELECT 1 FROM run_events e LEFT JOIN evaluation_tool_argument_evidence f
     ON f.tenant_id=e.tenant_id AND f.attempt_id=e.attempt_id AND f.event_sequence=e.sequence
      AND f.call_id=e.payload->>'callId' AND f.tool_name=e.payload->>'name' AND f.expires_at>statement_timestamp()
    WHERE e.tenant_id=c.tenant_id AND e.attempt_id=a.attempt_id AND e.kind='agent_event'
      AND e.payload->>'type'='tool.started'
      AND e.payload->>'name' NOT IN (
        'skill','todo_write','collapse_process_for_final_answer','run_code','spawn_agent','send_message','followup_task','wait_agent','interrupt_agent','list_agents') AND f.capture_status IS DISTINCT FROM 'available') AS missing_args,
  GREATEST(a.next_event_sequence - (SELECT count(*) FROM run_events e
    WHERE e.tenant_id=c.tenant_id AND e.attempt_id=a.attempt_id AND e.sequence<a.next_event_sequence),0) AS missing_events
FROM admin_evaluation_cell c JOIN execution_attempts a ON a.tenant_id=c.tenant_id AND a.run_id=c.run_id
JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id AND r.origin='evaluation';

CREATE OR REPLACE VIEW admin_evaluation_cell_events WITH (security_barrier=true) AS
SELECT e.attempt_id,e.sequence,e.occurred_at,e.kind,coalesce(e.payload->>'type',e.kind) AS event_type,
  e.payload->>'callId' AS call_id,gate.allowed AS body_access,
  CASE WHEN gate.allowed THEN e.payload - 'arguments' END AS payload,
  CASE WHEN gate.allowed AND f.capture_status='available' THEN f.arguments END AS arguments,
  CASE WHEN gate.allowed AND e.kind='agent_event' AND e.payload->>'type'='tool.started'
    THEN CASE
      WHEN e.payload->>'name' IN (
        'skill','todo_write','collapse_process_for_final_answer','run_code','spawn_agent','send_message','followup_task','wait_agent','interrupt_agent','list_agents') THEN 'not_retained'
      ELSE COALESCE(f.capture_status,'not_recorded')
    END
  END AS argument_status
FROM admin_evaluation_cell c JOIN execution_attempts a ON a.tenant_id=c.tenant_id AND a.run_id=c.run_id
JOIN runs r ON r.tenant_id=a.tenant_id AND r.id=a.run_id AND r.origin='evaluation'
JOIN run_events e ON e.tenant_id=a.tenant_id AND e.attempt_id=a.attempt_id
LEFT JOIN evaluation_tool_argument_evidence f ON f.tenant_id=e.tenant_id AND f.attempt_id=e.attempt_id
  AND f.run_id=c.run_id AND f.event_sequence=e.sequence AND f.call_id=e.payload->>'callId' AND f.tool_name=e.payload->>'name'
  AND f.expires_at>statement_timestamp()
CROSS JOIN LATERAL (SELECT c.body_access AND EXISTS (
  SELECT 1 FROM admin_run_content_access_audits audit
  WHERE audit.audit_id=current_setting('app.evaluation_cell_audit',true) AND audit.attempt_id=a.attempt_id
    AND audit.access_transaction=pg_current_xact_id_if_assigned()
) AS allowed) gate
WHERE a.attempt_id=current_setting('app.evaluation_cell_attempt',true);
