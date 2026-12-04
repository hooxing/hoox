SET LOCAL lock_timeout = '5s';

ALTER TABLE user_app_feature_settings ADD COLUMN sandbox_resource_generation bigint NOT NULL DEFAULT 0
  CHECK (sandbox_resource_generation >= 0);

CREATE VIEW user_app_sandbox_resource_gate WITH (security_barrier=true) AS
SELECT sandbox_resource_generation AS generation,cloud_drive,skill_center FROM user_app_feature_settings;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON user_app_sandbox_resource_gate TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT UPDATE(sandbox_resource_generation) ON user_app_feature_settings TO %I',current_setting('app.admin_control_role'));
END $$;

-- NULL 表示尚未受资源策略约束的存量 generation，不作数据面安全的回填。
ALTER TABLE thread_sandbox_sessions ADD COLUMN resource_policy_key text
  CHECK (resource_policy_key ~ '^snapshot-v1:[01]:[0-9]+(:[0-9a-f]{64})?$');

-- 宿主挂载名不可由请求路径取得授权；只能解析 Worker 注册的精确策略代数与范围。
CREATE TABLE sandbox_resource_volumes (
  name text PRIMARY KEY CHECK (name ~ '^rfs3-[0-9a-f]{64}$'),
  tenant_id text NOT NULL,
  thread_id text NOT NULL,
  run_id text NOT NULL,
  generation bigint NOT NULL CHECK (generation >= 0),
  history_enabled boolean NOT NULL,
  FOREIGN KEY (tenant_id,thread_id) REFERENCES threads(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,run_id) REFERENCES runs(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE sandbox_resource_volumes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sandbox_resource_volumes FORCE ROW LEVEL SECURITY;
CREATE POLICY sandbox_resource_volumes_lookup ON sandbox_resource_volumes FOR SELECT USING (
  tenant_id=current_setting('app.tenant_id',true)
  OR (NULLIF(current_setting('app.tenant_id',true),'') IS NULL
      AND name=current_setting('app.resource_volume_name',true))
);
CREATE POLICY sandbox_resource_volumes_register ON sandbox_resource_volumes FOR INSERT WITH CHECK (
  tenant_id=current_setting('app.tenant_id',true)
);
DO $$ BEGIN
  EXECUTE format('GRANT SELECT,INSERT ON sandbox_resource_volumes TO %I',current_setting('app.runtime_role'));
END $$;
