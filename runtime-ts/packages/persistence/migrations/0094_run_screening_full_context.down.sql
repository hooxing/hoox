CREATE OR REPLACE VIEW admin_run_screening_pending WITH (security_barrier=true) AS
SELECT result.tenant_id, result.run_id, actor.user_id AS actor_user_id, result.updated_at
  FROM run_screening_results result
  LEFT JOIN run_screening_settings settings USING (tenant_id)
  JOIN platform_control_operators actor ON actor.user_id=CASE WHEN result.automatic_since=settings.enabled_since
    THEN settings.actor_user_id ELSE result.actor_user_id END
  JOIN user_accounts account ON account.user_id = actor.user_id
 WHERE actor.role='admin' AND actor.status='active' AND account.status='active'
   AND ((result.state = 'processing' AND result.lease_until <= statement_timestamp()) OR
        (result.state = 'queued'
          AND (settings.credential IS NULL OR EXISTS (
            SELECT 1 FROM run_screening_decision_quota WHERE available_at <= statement_timestamp()
          ))
          AND (
          result.automatic_since=settings.enabled_since OR EXISTS (
            SELECT 1 FROM run_screening_batch_runs item JOIN run_screening_batches batch
              ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
             WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id AND batch.cancelled_at IS NULL
          )
        )));

DROP VIEW admin_run_screening_list;
ALTER VIEW admin_run_screening_list_base RENAME TO admin_run_screening_list;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_screening_list TO %I',current_setting('app.admin_control_role'));
END $$;
DROP VIEW admin_run_screening_context;
DROP TABLE run_screening_key_rate;
ALTER TABLE run_screening_settings DROP COLUMN profiles, DROP COLUMN rate_scope;
