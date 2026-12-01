CREATE OR REPLACE VIEW admin_evaluation_artifact_evidence WITH (security_barrier=true) AS
SELECT p.name,p.media_type FROM artifact_publications p
JOIN artifact_publication_settlements s ON s.tenant_id=p.tenant_id AND s.artifact_id=p.id AND s.target='published'
JOIN admin_run_content_access_audits a ON a.tenant_id=p.tenant_id AND a.run_id=p.run_id AND a.attempt_id=p.attempt_id
JOIN admin_evaluation_executor_scope e ON e.user_id=a.actor_user_id AND e.tenant_id=a.tenant_id
WHERE a.audit_id=current_setting('app.run_content_audit_id',true) AND a.access_transaction=pg_current_xact_id_if_assigned()
  AND a.query_summary->>'reason' IN ('评测结算','评测结果详情') AND p.tenant_id=current_setting('app.tenant_id',true)
  AND EXISTS(SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=e.user_id AND actor.status='active' AND actor.role='admin');
