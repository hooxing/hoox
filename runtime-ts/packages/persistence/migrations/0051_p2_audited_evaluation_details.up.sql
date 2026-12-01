SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE VIEW admin_evaluation_artifact_evidence WITH (security_barrier=true) AS
SELECT p.name,p.media_type FROM artifact_publications p
JOIN artifact_publication_settlements s ON s.tenant_id=p.tenant_id AND s.artifact_id=p.id AND s.target='published'
JOIN admin_run_content_access_audits a ON a.tenant_id=p.tenant_id AND a.run_id=p.run_id AND a.attempt_id=p.attempt_id
JOIN admin_evaluation_executor_scope e ON e.user_id=a.actor_user_id AND e.tenant_id=a.tenant_id
WHERE a.audit_id=current_setting('app.run_content_audit_id',true) AND a.access_transaction=pg_current_xact_id_if_assigned()
  AND a.query_summary->>'reason'='评测结算' AND p.tenant_id=current_setting('app.tenant_id',true)
  AND EXISTS(SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=e.user_id AND actor.status='active' AND actor.role='admin');

-- 详情沿用单格正文权限；结算仍只允许执行者在其执行 Tenant 读取。
CREATE VIEW admin_evaluation_cell_artifacts WITH (security_barrier=true) AS
SELECT published.name,published.media_type
FROM admin_evaluation_cell c
JOIN execution_attempts a ON a.tenant_id=c.tenant_id AND a.run_id=c.run_id
JOIN runs r ON r.tenant_id=c.tenant_id AND r.id=c.run_id AND r.origin='evaluation'
JOIN admin_run_content_access_audits audit ON audit.audit_id=current_setting('app.evaluation_cell_audit',true)
  AND audit.access_transaction=pg_current_xact_id_if_assigned() AND audit.attempt_id=a.attempt_id
LEFT JOIN LATERAL (
  SELECT p.name,p.media_type FROM artifact_publications p
  JOIN artifact_publication_settlements s ON s.tenant_id=p.tenant_id AND s.artifact_id=p.id AND s.target='published'
  WHERE p.tenant_id=c.tenant_id AND p.run_id=c.run_id AND p.attempt_id=a.attempt_id
) published ON true
WHERE c.body_access AND c.tenant_id=current_setting('app.tenant_id',true)
  AND a.finished_at IS NOT NULL AND a.attempt_id=current_setting('app.evaluation_cell_attempt',true);

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_evaluation_cell_artifacts TO %I',current_setting('app.admin_control_role'));
END $$;

-- 裁剪后的参数不是完整的实际参数；评分取证投影不变。
CREATE OR REPLACE VIEW admin_evaluation_cell_events WITH (security_barrier=true) AS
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
