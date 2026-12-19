-- 列表只公开分类摘要，凭据、候选、证据和修改操作继续使用逐租户路径。
CREATE VIEW admin_run_screening_list WITH (security_barrier=true) AS
SELECT result.tenant_id, result.run_id,
       CASE WHEN result.state <> 'done' THEN result.state
            WHEN result.review IS NOT NULL THEN 'completed'
            ELSE COALESCE(result.machine->>'status', 'failed') END AS status,
       COALESCE(result.review->>'category', result.machine->>'category') AS category,
       (CASE WHEN result.review IS NULL THEN result.machine ELSE result.review END)->>'label' AS label,
       CASE WHEN result.review IS NULL THEN result.machine->>'source' ELSE 'manual' END AS source,
       CASE WHEN result.review IS NULL THEN result.machine->'confidence' END AS confidence
  FROM run_screening_results result
 WHERE EXISTS (
   SELECT 1 FROM admin_run_content_access_audits audit
     JOIN platform_control_operators actor ON actor.user_id=audit.actor_user_id
     JOIN user_accounts account ON account.user_id=actor.user_id
    WHERE audit.audit_id=NULLIF(current_setting('app.run_content_audit_id',true),'')
      AND audit.actor_user_id=NULLIF(current_setting('app.user_id',true),'')
      AND audit.access_transaction=pg_current_xact_id_if_assigned()
      AND audit.query_summary->>'type'='run_list_screening_scope' AND audit.run_id='*' AND audit.attempt_id IS NULL
      AND (audit.tenant_id='*' OR audit.tenant_id=result.tenant_id)
      AND actor.role='admin' AND actor.status='active' AND account.status='active'
 );

REVOKE ALL ON admin_run_screening_list FROM PUBLIC;

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_screening_list TO %I', current_setting('app.admin_control_role'));
END $$;
