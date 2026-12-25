SET LOCAL lock_timeout = '5s';

-- 每个 Attempt 至多一行，只记最终让它停下的模型调用失败；内容在写入前已脱敏限长，随 Attempt 一起删除。
CREATE TABLE run_model_call_failures (
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  attempt_id text NOT NULL,
  category text NOT NULL CHECK (category IN (
    'quota_exhausted','invalid_credentials','rate_limited',
    'provider_unavailable','timeout','request_rejected'
  )),
  http_status smallint CHECK (http_status BETWEEN 400 AND 599),
  provider_code text CHECK (provider_code ~ '^[A-Za-z0-9_.-]{1,64}$'),
  provider_message text CHECK (char_length(provider_message) BETWEEN 1 AND 160),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,attempt_id),
  FOREIGN KEY (tenant_id,run_id,attempt_id)
    REFERENCES execution_attempts(tenant_id,run_id,attempt_id) ON DELETE CASCADE,
  -- 其他类别的供应商原文可能回显请求内容，不得保存。
  CHECK (provider_message IS NULL
    OR category IN ('quota_exhausted','invalid_credentials','rate_limited'))
);
CREATE INDEX run_model_call_failures_run_idx ON run_model_call_failures(tenant_id,run_id,attempt_id);

ALTER TABLE run_model_call_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_model_call_failures FORCE ROW LEVEL SECURITY;
CREATE POLICY run_model_call_failures_tenant_policy ON run_model_call_failures
  USING (tenant_id=NULLIF(current_setting('app.tenant_id',true),''))
  WITH CHECK (tenant_id=NULLIF(current_setting('app.tenant_id',true),''));

-- 供应商错误码与说明只给能看正文的 admin；其他有效控制面角色只看到类别和状态码。
CREATE VIEW admin_run_model_call_failures WITH (security_barrier=true) AS
SELECT failure.tenant_id,failure.run_id,failure.attempt_id,failure.category,failure.http_status,
  CASE WHEN actor.role='admin' THEN failure.provider_code END AS provider_code,
  CASE WHEN actor.role='admin' THEN failure.provider_message END AS provider_message
FROM run_model_call_failures failure
JOIN platform_control_operators actor
  ON actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active';

REVOKE ALL ON run_model_call_failures,admin_run_model_call_failures FROM PUBLIC;

DO $$ BEGIN
  -- 视图由无 BYPASSRLS 的 Migrator 持有；只在有效控制面身份下可跨空间投影。
  EXECUTE format($policy$CREATE POLICY run_model_call_failures_admin_projection ON run_model_call_failures
    FOR SELECT TO %I USING (EXISTS (SELECT 1 FROM platform_control_operators actor
      WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'))$policy$,current_user);
  -- Worker 与公开 API 共用 Runtime 角色：只授予写入，公开接口因此读不到这张表。
  EXECUTE format('GRANT INSERT ON run_model_call_failures TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT SELECT ON admin_run_model_call_failures TO %I',current_setting('app.admin_control_role'));
END $$;
