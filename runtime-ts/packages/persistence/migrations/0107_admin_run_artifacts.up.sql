-- 试跑和评测交付只从审计绑定的 Run 读取，普通运行读取沿用现有 RLS。
CREATE VIEW admin_run_artifacts WITH (security_barrier=true) AS
SELECT p.id,p.name,p.size,p.created_at,
       CASE WHEN audit.query_summary->>'artifactId'=p.id THEN p.media_type END AS media_type,
       CASE WHEN audit.query_summary->>'artifactId'=p.id THEN p.digest END AS digest,
       CASE WHEN audit.query_summary->>'artifactId'=p.id THEN p.blob_purpose END AS blob_purpose,
       CASE WHEN audit.query_summary->>'artifactId'=p.id THEN p.blob_incarnation_id END AS blob_incarnation_id,
       CASE WHEN audit.query_summary->>'artifactId'=p.id THEN p.physical_object_key END AS physical_object_key
FROM admin_run_content_access_audits audit
JOIN runs r ON r.tenant_id=audit.tenant_id AND r.id=audit.run_id AND r.origin IN ('playground','evaluation')
JOIN artifact_publications p ON p.tenant_id=r.tenant_id AND p.run_id=r.id AND p.thread_id=r.thread_id
JOIN artifact_publication_settlements s ON s.tenant_id=p.tenant_id AND s.artifact_id=p.id AND s.target='published'
JOIN platform_control_operators actor ON actor.user_id=audit.actor_user_id
WHERE audit.audit_id=NULLIF(current_setting('app.run_content_audit_id',true),'')
  AND audit.actor_user_id=NULLIF(current_setting('app.user_id',true),'')
  AND audit.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
  AND audit.access_transaction=pg_current_xact_id_if_assigned()
  AND audit.query_summary->>'reason'='run_artifacts'
  AND ((audit.query_summary->>'artifactId') IS NULL OR audit.query_summary->>'artifactId'=p.id)
  AND actor.status='active' AND actor.role='admin'
  AND p.purpose='deliverable';

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_artifacts TO %I', current_setting('app.admin_control_role'));
END $$;
