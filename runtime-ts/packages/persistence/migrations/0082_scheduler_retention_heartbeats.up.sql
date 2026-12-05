-- 部署级心跳只含存储身份摘要和时间，不含任何租户或正文数据。
CREATE TABLE scheduler_retention_heartbeats (
  storage_scope text NOT NULL CHECK (storage_scope ~ '^[a-f0-9]{64}$'),
  job text NOT NULL CHECK (job IN ('tombstone', 'wire')),
  succeeded_at timestamptz NOT NULL,
  PRIMARY KEY (storage_scope, job)
);
REVOKE ALL ON scheduler_retention_heartbeats FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format('GRANT SELECT ON scheduler_retention_heartbeats TO %I', current_setting('app.runtime_role'));
  IF NULLIF(current_setting('app.trajectory_directory_role'), '') IS NOT NULL THEN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON scheduler_retention_heartbeats TO %I', current_setting('app.trajectory_directory_role'));
  END IF;
END $$;
