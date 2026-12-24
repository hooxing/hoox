SET LOCAL lock_timeout = '5s';

-- PostgreSQL 不能通过 CREATE OR REPLACE 删除视图列。
DROP VIEW admin_evaluation_cell_events,admin_evaluation_cell_attempts;

CREATE VIEW admin_evaluation_cell_attempts WITH (security_barrier=true) AS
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

CREATE VIEW admin_evaluation_cell_events WITH (security_barrier=true) AS
SELECT e.attempt_id,e.sequence,e.occurred_at,e.kind,coalesce(e.payload->>'type',e.kind) AS event_type,
  e.payload->>'callId' AS call_id,gate.allowed AS body_access,
  CASE WHEN gate.allowed THEN e.payload - 'arguments' END AS payload,
  CASE WHEN gate.allowed AND f.capture_status='available' THEN f.arguments END AS arguments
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

DO $$ DECLARE
  relation_name text;
  grantee_id oid;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['admin_evaluation_cell_attempts','admin_evaluation_cell_events'] LOOP
    FOR grantee_id IN
      SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid=to_regclass(format('%I.%I',current_schema(),relation_name)) AND acl.grantee<>c.relowner
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %s',current_schema(),relation_name,
        CASE WHEN grantee_id=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee_id)) END);
    END LOOP;
  END LOOP;
  EXECUTE format('GRANT SELECT ON admin_evaluation_cell_attempts,admin_evaluation_cell_events TO %I',current_setting('app.admin_control_role'));
END $$;
