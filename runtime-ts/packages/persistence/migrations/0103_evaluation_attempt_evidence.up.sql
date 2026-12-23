SET LOCAL lock_timeout = '5s';

-- 仅在结算取证的正文审计事务中读取同一个已完成 Attempt 的持久序号上界。
CREATE VIEW admin_evaluation_settlement_attempt WITH (security_barrier=true) AS
SELECT a.next_event_sequence
FROM admin_run_content_access_audits audit
JOIN admin_evaluation_review_executor executor ON executor.user_id=audit.actor_user_id AND executor.tenant_id=audit.tenant_id
JOIN runs r ON r.tenant_id=audit.tenant_id AND r.id=audit.run_id AND r.origin='evaluation' AND r.status='succeeded'
JOIN execution_attempts a ON a.tenant_id=r.tenant_id AND a.run_id=r.id AND a.attempt_id=audit.attempt_id
WHERE audit.audit_id=current_setting('app.run_content_audit_id',true)
  AND audit.access_transaction=pg_current_xact_id_if_assigned()
  AND audit.query_summary->>'reason'='评测结算'
  AND a.status='succeeded';

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_evaluation_settlement_attempt TO %I',current_setting('app.admin_control_role'));
END $$;
