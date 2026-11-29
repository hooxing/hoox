-- 评测集真实 Thread 导入、受保护附件副本（API 受控代理）、批次不可变钉选与暂存物化跟踪
ALTER TABLE agent_evaluation_cases
  ADD COLUMN source_origin text CHECK (source_origin IS NULL OR source_origin IN ('normal', 'api')),
  ADD COLUMN source_tenant_id text,
  ADD COLUMN source_thread_id text,
  ADD COLUMN source_run_id text,
  ADD COLUMN imported_by_user_id text REFERENCES app_users(id) ON DELETE RESTRICT,
  ADD COLUMN imported_at timestamptz,
  ADD COLUMN import_audit_id text,
  ADD CONSTRAINT agent_evaluation_cases_source_shape_check CHECK (
    (source_origin IS NULL AND source_tenant_id IS NULL AND source_thread_id IS NULL
      AND source_run_id IS NULL AND imported_by_user_id IS NULL
      AND imported_at IS NULL AND import_audit_id IS NULL)
    OR
    (source_origin IS NOT NULL AND source_tenant_id IS NOT NULL AND source_thread_id IS NOT NULL
      AND source_run_id IS NOT NULL AND imported_by_user_id IS NOT NULL
      AND imported_at IS NOT NULL AND import_audit_id IS NOT NULL)
  );

ALTER TABLE agent_evaluation_case_jobs
  ADD COLUMN is_imported boolean NOT NULL DEFAULT false,
  ADD COLUMN import_source jsonb,
  ADD CONSTRAINT agent_evaluation_case_jobs_import_source_check CHECK (
    (NOT is_imported AND import_source IS NULL) OR (is_imported AND import_source IS NOT NULL
      AND jsonb_typeof(import_source)='object'
      AND import_source ?& ARRAY['tenantId','threadId','runId'])
  );

UPDATE agent_evaluation_case_jobs job
   SET is_imported = true,
       import_source = jsonb_build_object(
         'tenantId',test_case.source_tenant_id,'threadId',test_case.source_thread_id,'runId',test_case.source_run_id,
         'importAuditId',test_case.import_audit_id
       )
  FROM agent_evaluation_cases test_case
 WHERE test_case.suite_id = job.suite_id
   AND test_case.id = job.case_id
   AND test_case.source_run_id IS NOT NULL;

-- 导入用例的名称与断言同样视为受保护敏感内容；未持有正文权限且账号非 active 的操作者仅见脱敏值。
CREATE OR REPLACE VIEW admin_evaluation_case_projection WITH (security_barrier=true) AS
SELECT
  test_case.id,
  test_case.suite_id,
  CASE WHEN test_case.source_run_id IS NULL OR EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.name ELSE '[已脱敏导入用例]' END AS name,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.input_text ELSE '' END AS input_text,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.attachments ELSE '[]'::jsonb END AS attachments,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.assertions ELSE '[]'::jsonb END AS assertions,
  test_case.created_at,
  test_case.updated_at,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_origin ELSE NULL END AS source_origin,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_tenant_id ELSE NULL END AS source_tenant_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_thread_id ELSE NULL END AS source_thread_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.source_run_id ELSE NULL END AS source_run_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.imported_by_user_id ELSE NULL END AS imported_by_user_id,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.imported_at ELSE NULL END AS imported_at,
  CASE WHEN EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  ) THEN test_case.import_audit_id ELSE NULL END AS import_audit_id,
  (test_case.source_run_id IS NOT NULL) AS is_imported
FROM agent_evaluation_cases test_case
WHERE EXISTS (
  SELECT 1
    FROM platform_control_operators actor
   WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
     AND actor.status = 'active'
     AND actor.role IN ('admin', 'operator')
);

-- 执行投影只返回经授权的完整用例，不能把展示脱敏值当作执行快照。
CREATE VIEW admin_evaluation_execution_case WITH (security_barrier=true) AS
SELECT test_case.id, test_case.suite_id, test_case.name, test_case.input_text,
       test_case.attachments, test_case.assertions, test_case.source_run_id IS NOT NULL AS is_imported,
       CASE WHEN test_case.source_run_id IS NOT NULL THEN jsonb_build_object(
         'tenantId',test_case.source_tenant_id,'runId',test_case.source_run_id,'threadId',test_case.source_thread_id,
         'importAuditId',test_case.import_audit_id
       ) END AS source
FROM agent_evaluation_cases test_case
WHERE EXISTS (
    SELECT 1 FROM platform_control_operators actor
    JOIN user_accounts account ON account.user_id=actor.user_id AND account.status='active'
    WHERE actor.user_id=NULLIF(current_setting('app.user_id', true), '')
      AND actor.status='active' AND actor.role='admin'
  )
  AND (test_case.source_run_id IS NULL OR EXISTS (
    SELECT 1 FROM admin_run_content_access_audits audit
    WHERE audit.actor_user_id=NULLIF(current_setting('app.user_id', true), '')
      AND audit.access_transaction=pg_current_xact_id_if_assigned()
      AND audit.tenant_id=test_case.source_tenant_id AND audit.run_id=test_case.source_run_id
      AND audit.query_summary ->> 'threadId'=test_case.source_thread_id
      AND audit.query_summary ->> 'suiteId'=test_case.suite_id
    AND audit.query_summary ->> 'importAuditId'=test_case.import_audit_id
      AND audit.query_summary ->> 'reason'='评测重放'
  ));

CREATE VIEW admin_evaluation_job_projection WITH (security_barrier=true) AS
SELECT job.evaluation_run_id,job.suite_id,job.case_id,job.status,job.tenant_id,
       job.run_id,job.run_origin,job.planned_run_id,
       CASE WHEN NOT job.is_imported OR access.body_allowed THEN job.case_name
            ELSE '[已脱敏导入用例]' END AS case_name,
       CASE WHEN actor.body_allowed THEN job.import_source END AS source,
       job.is_imported,job.claim_token,job.generation,job.lease_until,job.next_poll_at,job.updated_at,
       access.body_allowed AS body_access,
       actor.body_allowed AS actor_content_access
  FROM agent_evaluation_case_jobs job
 CROSS JOIN LATERAL (
   SELECT operator.role='admin' AND EXISTS (
     SELECT 1 FROM user_accounts account WHERE account.user_id=operator.user_id AND account.status='active'
   ) AS body_allowed
   FROM platform_control_operators operator
   WHERE operator.user_id=NULLIF(current_setting('app.user_id',true),'') AND operator.status='active'
     AND operator.role IN ('admin','operator')
 ) actor
 CROSS JOIN LATERAL (
   SELECT actor.body_allowed AND (NOT job.is_imported OR EXISTS (
     SELECT 1 FROM admin_run_content_access_audits audit
      WHERE audit.actor_user_id=NULLIF(current_setting('app.user_id',true),'')
        AND audit.access_transaction=pg_current_xact_id_if_assigned()
        AND audit.tenant_id=job.import_source->>'tenantId' AND audit.run_id=job.import_source->>'runId'
        AND audit.query_summary->>'threadId'=job.import_source->>'threadId'
        AND audit.query_summary->>'importAuditId'=job.import_source->>'importAuditId'
        AND audit.query_summary->>'suiteId'=job.suite_id
        AND audit.query_summary->>'reason'='评测正文读取'
        AND audit.query_summary->>'evaluationRunId'=job.evaluation_run_id
   )) AS body_allowed
 ) access;

-- 领取只更新结构列。结算和 0039 的持锁出站预留共用此投影；导入来源须属于该次已审计的重放。
CREATE OR REPLACE VIEW admin_evaluation_review_job WITH (security_barrier=true) AS
SELECT job.evaluation_run_id,job.case_id,job.case_snapshot->>'inputText' AS input_text,
       job.assertions_snapshot AS assertions,job.reviewer_model,job.reviewer_rubric
  FROM agent_evaluation_case_jobs job JOIN agent_evaluation_runs batch ON batch.id=job.evaluation_run_id AND batch.tenant_id=job.tenant_id
  JOIN admin_evaluation_review_executor executor ON executor.user_id=batch.created_by AND executor.tenant_id=job.tenant_id
 WHERE batch.id=current_setting('app.evaluation_batch',true) AND batch.cancel_requested_at IS NULL
   AND job.claim_token::text=current_setting('app.evaluation_token',true)
   AND job.lease_until>clock_timestamp() AND job.status IN ('starting','running')
   AND jsonb_typeof(job.case_snapshot->'inputText')='string'
   AND (NOT job.is_imported OR EXISTS (
     SELECT 1 FROM admin_run_content_access_audits audit
      WHERE audit.actor_user_id=batch.created_by
        AND audit.tenant_id=job.import_source->>'tenantId' AND audit.run_id=job.import_source->>'runId'
        AND audit.query_summary->>'threadId'=job.import_source->>'threadId'
        AND audit.query_summary->>'importAuditId'=job.import_source->>'importAuditId'
        AND audit.query_summary->>'suiteId'=job.suite_id
        AND audit.query_summary->>'definitionId'=batch.definition_id
        AND audit.query_summary->>'reason'='评测重放'
        AND audit.query_summary->>'evaluationRunId'=batch.id
   ));

CREATE TABLE agent_evaluation_case_attachments (
  copy_id text PRIMARY KEY CHECK (octet_length(copy_id) BETWEEN 1 AND 128),
  suite_id text NOT NULL,
  case_id text NOT NULL,
  source_tenant_id text NOT NULL CHECK (octet_length(source_tenant_id) BETWEEN 1 AND 128),
  source_thread_id text NOT NULL CHECK (octet_length(source_thread_id) BETWEEN 1 AND 128),
  source_run_id text NOT NULL CHECK (octet_length(source_run_id) BETWEEN 1 AND 128),
  source_resource_id text NOT NULL CHECK (octet_length(source_resource_id) BETWEEN 1 AND 128),
  source_version_id text NOT NULL CHECK (octet_length(source_version_id) BETWEEN 1 AND 128),
  name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 255),
  media_type text NOT NULL CHECK (octet_length(media_type) BETWEEN 1 AND 255),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 0 AND 9007199254740991),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  incarnation_id uuid NOT NULL,
  physical_object_key text NOT NULL CHECK (octet_length(physical_object_key) BETWEEN 1 AND 512),
  imported_by_user_id text NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  import_audit_id text NOT NULL CHECK (octet_length(import_audit_id) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (suite_id, case_id) REFERENCES agent_evaluation_cases(suite_id, id) ON DELETE RESTRICT
);

CREATE INDEX agent_evaluation_case_attachments_case_idx
  ON agent_evaluation_case_attachments(suite_id, case_id);
CREATE UNIQUE INDEX agent_evaluation_case_attachments_object_key_idx
  ON agent_evaluation_case_attachments(physical_object_key);

-- 评测批次在 startRun 时对受保护副本建立不可变钉选，避免后续修改/删除用例导致在途批次丢附件。
CREATE TABLE agent_evaluation_batch_attachments (
  evaluation_run_id text NOT NULL REFERENCES agent_evaluation_runs(id) ON DELETE CASCADE,
  case_id text NOT NULL,
  copy_id text NOT NULL CHECK (octet_length(copy_id) BETWEEN 1 AND 128),
  name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 255),
  media_type text NOT NULL CHECK (octet_length(media_type) BETWEEN 1 AND 255),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 0 AND 9007199254740991),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  incarnation_id uuid NOT NULL,
  physical_object_key text NOT NULL CHECK (octet_length(physical_object_key) BETWEEN 1 AND 512),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (evaluation_run_id, case_id, copy_id)
);

CREATE INDEX agent_evaluation_batch_attachments_copy_idx
  ON agent_evaluation_batch_attachments(copy_id);
CREATE INDEX agent_evaluation_batch_attachments_object_key_idx
  ON agent_evaluation_batch_attachments(physical_object_key);

CREATE TABLE agent_evaluation_released_blobs (
  copy_id text PRIMARY KEY CHECK (octet_length(copy_id) BETWEEN 1 AND 128),
  physical_object_key text NOT NULL CHECK (octet_length(physical_object_key) BETWEEN 1 AND 512),
  write_uncertain boolean NOT NULL DEFAULT false,
  released_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX agent_evaluation_released_blobs_released_at_idx
  ON agent_evaluation_released_blobs(released_at, copy_id);

-- Admin Control -> API 内部受保护附件租约命令与 pre-PUT 台账；Control 不直接持有源租户/副本 S3 凭据。
CREATE TABLE agent_evaluation_attachment_commands (
  command_id text PRIMARY KEY CHECK (command_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'),
  command_token uuid NOT NULL UNIQUE,
  action text NOT NULL CHECK (
    action IN ('copy_from_source', 'read_protected_copy', 'delete_released_copy', 'cleanup_staging')
  ),
  actor_user_id text REFERENCES app_users(id) ON DELETE RESTRICT,
  audit_id text,
  source_tenant_id text,
  source_thread_id text,
  source_run_id text,
  source_resource_id text,
  source_version_id text,
  copy_id text CHECK (copy_id IS NULL OR octet_length(copy_id) BETWEEN 1 AND 128),
  incarnation_id uuid,
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes BETWEEN 0 AND 9007199254740991),
  media_type text CHECK (media_type IS NULL OR octet_length(media_type) BETWEEN 1 AND 255),
  source_physical_object_key text,
  target_physical_object_key text,
  status text NOT NULL DEFAULT 'issued' CHECK (
    status IN ('issued', 'executing', 'completed', 'unknown', 'aborted', 'bound', 'releasing', 'fencing', 'reclaimed', 'fenced')
  ),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT agent_evaluation_attachment_commands_shape_check CHECK (
    (
      action = 'copy_from_source'
      AND actor_user_id IS NOT NULL AND audit_id IS NOT NULL
      AND source_tenant_id IS NOT NULL AND source_thread_id IS NOT NULL
      AND source_run_id IS NOT NULL AND source_resource_id IS NOT NULL
      AND source_version_id IS NOT NULL AND copy_id IS NOT NULL
      AND incarnation_id IS NOT NULL AND sha256 IS NOT NULL
      AND size_bytes IS NOT NULL AND media_type IS NOT NULL
      AND source_physical_object_key IS NOT NULL AND target_physical_object_key IS NOT NULL
    )
    OR (
      action = 'read_protected_copy'
      AND actor_user_id IS NOT NULL AND audit_id IS NOT NULL
      AND source_tenant_id IS NOT NULL AND source_thread_id IS NOT NULL
      AND source_run_id IS NOT NULL AND source_resource_id IS NOT NULL
      AND source_version_id IS NOT NULL AND copy_id IS NOT NULL
      AND incarnation_id IS NOT NULL AND sha256 IS NOT NULL
      AND size_bytes IS NOT NULL AND media_type IS NOT NULL
      AND target_physical_object_key IS NOT NULL
    )
    OR (
      action = 'delete_released_copy'
      AND copy_id IS NOT NULL AND target_physical_object_key IS NOT NULL
    )
    OR (
      action = 'cleanup_staging'
    )
  )
);

CREATE UNIQUE INDEX agent_evaluation_attachment_copy_id_idx
  ON agent_evaluation_attachment_commands(copy_id) WHERE action='copy_from_source';
CREATE UNIQUE INDEX agent_evaluation_attachment_copy_key_idx
  ON agent_evaluation_attachment_commands(target_physical_object_key) WHERE action='copy_from_source';

CREATE INDEX agent_evaluation_attachment_commands_status_idx
  ON agent_evaluation_attachment_commands(status, expires_at);

-- 执行侧物化暂存：Pass 1.5 只写租户 Blob 与本表暂存记录；Pass 2 最终受理事务才确认创建/开放 Resource。
CREATE TABLE agent_evaluation_materialization_staging (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  evaluation_run_id text NOT NULL,
  planned_run_id text NOT NULL,
  case_id text NOT NULL,
  copy_id text NOT NULL CHECK (octet_length(copy_id) BETWEEN 1 AND 128),
  generation bigint NOT NULL CHECK (generation >= 0),
  claim_token uuid NOT NULL,
  blob_operation_id text NOT NULL CHECK (blob_operation_id ~ '^deliver-eval-[0-9a-f]{64}$'),
  resource_id text CHECK (octet_length(resource_id) BETWEEN 1 AND 128),
  version_id text CHECK (octet_length(version_id) BETWEEN 1 AND 128),
  name text CHECK (octet_length(name) BETWEEN 1 AND 255),
  media_type text CHECK (octet_length(media_type) BETWEEN 1 AND 255),
  blob_reference_id text CHECK (octet_length(blob_reference_id) BETWEEN 1 AND 128),
  blob_lifecycle_id uuid,
  blob_incarnation_id uuid,
  physical_object_key text CHECK (octet_length(physical_object_key) BETWEEN 1 AND 512),
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint CHECK (size_bytes BETWEEN 0 AND 9007199254740991),
  state text NOT NULL DEFAULT 'preparing' CHECK (state IN ('preparing', 'staged', 'committed', 'release_pending', 'released')),
  upload_state text NOT NULL DEFAULT 'not_admitted' CHECK (upload_state IN ('not_admitted', 'admitted', 'rejected', 'confirmed', 'fenced')),
  lease_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (state NOT IN ('staged', 'committed') OR upload_state = 'confirmed'),
  CHECK (state <> 'released' OR upload_state <> 'admitted'),
  PRIMARY KEY (tenant_id, planned_run_id, copy_id, generation, claim_token),
  UNIQUE (tenant_id, blob_operation_id),
  CHECK (state NOT IN ('staged','committed') OR (
    resource_id IS NOT NULL AND version_id IS NOT NULL AND name IS NOT NULL AND media_type IS NOT NULL
    AND blob_reference_id IS NOT NULL AND blob_lifecycle_id IS NOT NULL AND blob_incarnation_id IS NOT NULL
    AND physical_object_key IS NOT NULL AND sha256 IS NOT NULL AND size_bytes IS NOT NULL)),
  FOREIGN KEY (tenant_id, blob_reference_id) REFERENCES blob_references(tenant_id, reference_id) ON DELETE RESTRICT
);

CREATE INDEX agent_evaluation_materialization_staging_cleanup_idx
  ON agent_evaluation_materialization_staging(state, lease_until);

ALTER TABLE agent_evaluation_case_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_case_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_batch_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_batch_attachments FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_released_blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_released_blobs FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_attachment_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_attachment_commands FORCE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_materialization_staging ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_materialization_staging FORCE ROW LEVEL SECURITY;

-- 仅信任绑定 (tenant_id, thread_id, run_id) 的 thread_input_receipts.input_attachments 服务端结构化事实；
-- 绝不从 user_input/input_text 文本路径补授权，同时复用正式 Resource 可见性与 artifact 校验。
-- D5 正文读取专用投影，不复用旧 Run 浏览器的 user_input 列；审计与 active 身份必须属于当前事务。
CREATE VIEW admin_run_import_input_content WITH (security_barrier=true) AS
SELECT
  input.tenant_id,
  input.run_id,
  input.thread_id,
  input.input_text
FROM run_execution_inputs input
JOIN runs source_run
  ON source_run.tenant_id = input.tenant_id
 AND source_run.id = input.run_id
 AND source_run.thread_id = input.thread_id
WHERE source_run.origin IN ('normal', 'api')
  AND EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  )
  AND EXISTS (
    SELECT 1
      FROM admin_run_content_access_audits audit
     WHERE audit.audit_id = NULLIF(current_setting('app.run_content_audit_id', true), '')
       AND audit.actor_user_id = NULLIF(current_setting('app.user_id', true), '')
       AND audit.access_transaction = pg_current_xact_id_if_assigned()
       AND audit.query_summary ->> 'reason' = '评测导入'
       AND audit.created_at >= clock_timestamp() - interval '60 seconds'
       AND (audit.tenant_id = input.tenant_id OR audit.tenant_id = '*')
       AND (audit.run_id = input.run_id OR audit.run_id = '*')
       AND (
         audit.query_summary ->> 'stage' IN ('search_runs_scope', 'preview', 'import')
         OR (audit.query_summary ->> 'stage' = 'list_turns_scope'
             AND audit.query_summary ->> 'threadId' = input.thread_id
             AND (audit.query_summary -> 'runIds') ? input.run_id)
       )
  );

CREATE VIEW admin_run_import_event_content WITH (security_barrier=true) AS
SELECT content.* FROM admin_run_event_content content
WHERE EXISTS (
    SELECT 1 FROM platform_control_operators actor
    JOIN user_accounts account ON account.user_id=actor.user_id AND account.status='active'
    WHERE actor.user_id=NULLIF(current_setting('app.user_id', true), '')
      AND actor.status='active' AND actor.role='admin'
  )
  AND EXISTS (
    SELECT 1 FROM admin_run_content_access_audits audit
    WHERE audit.audit_id=NULLIF(current_setting('app.run_content_audit_id', true), '')
      AND audit.query_summary ->> 'reason'='评测导入'
      AND audit.query_summary ->> 'stage' IN ('preview', 'import')
      AND audit.query_summary ->> 'includeAssistantReply'='true'
  );

CREATE VIEW admin_run_import_attachments WITH (security_barrier=true) AS
SELECT
  r.tenant_id,
  r.id AS run_id,
  r.thread_id,
  r.origin,
  rv.resource_id,
  rv.id AS resource_version_id,
  res.name,
  rv.media_type,
  rv.size AS size_bytes,
  rv.digest AS sha256,
  rv.blob_incarnation_id AS incarnation_id,
  rv.physical_object_key,
  ((receipt.input_attachments -> rv.resource_id) ->> rv.id)::integer AS attachment_ordinal
FROM runs r
JOIN threads t
  ON t.tenant_id = r.tenant_id
 AND t.id = r.thread_id
JOIN thread_input_receipts receipt
  ON receipt.tenant_id = r.tenant_id
 AND receipt.thread_id = r.thread_id
 AND receipt.queued_run_id = r.id
JOIN resource_versions rv
  ON rv.tenant_id = r.tenant_id
 AND (receipt.input_attachments -> rv.resource_id) ? rv.id
JOIN resources res
  ON res.tenant_id = rv.tenant_id
 AND res.id = rv.resource_id
JOIN blob_references br
  ON br.tenant_id = rv.tenant_id
 AND br.reference_id = rv.blob_reference_id
 AND br.lifecycle_id = rv.blob_lifecycle_id
 AND br.incarnation_id = rv.blob_incarnation_id
 AND br.physical_object_key = rv.physical_object_key
 AND br.sha256 = rv.digest
 AND br.size = rv.size
 AND br.state = 'stable'
 AND br.purpose = 'resource'
WHERE r.origin IN ('normal', 'api')
  AND NOT t.is_playground
  AND NOT t.is_evaluation
  AND res.visibility = 'searchable'
  AND (
    res.origin <> 'artifact'
    OR EXISTS (
      SELECT 1
        FROM artifact_publications pub
       WHERE pub.tenant_id = res.tenant_id
         AND pub.resource_id = res.id
         AND EXISTS (
           SELECT 1
             FROM runs pub_run
            WHERE pub_run.tenant_id = pub.tenant_id
              AND pub_run.id = pub.run_id
              AND pub_run.origin IN ('normal', 'api')
         )
    )
  )
  AND EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  )
  AND EXISTS (
    SELECT 1
      FROM admin_run_content_access_audits audit
     WHERE audit.audit_id = NULLIF(current_setting('app.run_content_audit_id', true), '')
       AND audit.actor_user_id = NULLIF(current_setting('app.user_id', true), '')
       AND audit.access_transaction = pg_current_xact_id_if_assigned()
       AND audit.tenant_id = r.tenant_id
       AND audit.run_id = r.id
       AND audit.query_summary ->> 'reason' = '评测导入'
       AND audit.created_at >= clock_timestamp() - interval '60 seconds'
  );

-- 执行物化阶段只经批次不可变钉选读取获准保护副本，不随用例编辑或删除丢失。
CREATE VIEW evaluation_approved_attachment_copies WITH (security_barrier=true) AS
SELECT
  cmd.planned_run_id,
  job.evaluation_run_id,
  job.case_id,
  att.copy_id,
  att.name,
  att.media_type,
  att.size_bytes,
  att.sha256,
  att.incarnation_id,
  att.physical_object_key
FROM evaluation_run_command cmd
JOIN agent_evaluation_case_jobs job
  ON job.planned_run_id = cmd.planned_run_id
 AND job.evaluation_run_id = cmd.evaluation_run_id
JOIN agent_evaluation_batch_attachments att
  ON att.evaluation_run_id = cmd.evaluation_run_id
 AND att.case_id = job.case_id
WHERE cmd.case_snapshot IS NOT NULL
  AND EXISTS (
    SELECT 1
      FROM jsonb_array_elements(COALESCE(cmd.case_snapshot -> 'attachments', '[]'::jsonb)) AS item
     WHERE item ->> 'kind' = 'protected_copy'
       AND item ->> 'copyId' = att.copy_id
  );

-- API 内部附件代理通过 _evaluation 只读取经已提交审计、结构化附件事实与精确对象键核验的单一受控命令。
CREATE VIEW evaluation_released_attachment_candidates WITH (security_barrier=true) AS
SELECT released.copy_id, released.physical_object_key, released.write_uncertain, released.released_at
FROM agent_evaluation_released_blobs released
WHERE NOT EXISTS (
  SELECT 1 FROM agent_evaluation_case_attachments att
   WHERE att.copy_id=released.copy_id OR att.physical_object_key=released.physical_object_key
)
AND NOT EXISTS (
  SELECT 1 FROM agent_evaluation_batch_attachments att
  JOIN agent_evaluation_runs batch ON batch.id=att.evaluation_run_id
   WHERE (att.copy_id=released.copy_id OR att.physical_object_key=released.physical_object_key)
     AND batch.status IN ('queued','running')
);

CREATE VIEW evaluation_attachment_command_view WITH (security_barrier=true) AS
SELECT
  cmd.command_id,
  cmd.action,
  cmd.actor_user_id,
  cmd.audit_id,
  cmd.source_tenant_id,
  cmd.source_thread_id,
  cmd.source_run_id,
  cmd.source_resource_id,
  cmd.source_version_id,
  cmd.copy_id,
  cmd.incarnation_id,
  cmd.sha256,
  cmd.size_bytes,
  cmd.media_type,
  cmd.source_physical_object_key,
  cmd.target_physical_object_key,
  COALESCE((SELECT released.write_uncertain
    FROM agent_evaluation_released_blobs released
    WHERE cmd.action='delete_released_copy' AND released.copy_id=cmd.copy_id
      AND released.physical_object_key=cmd.target_physical_object_key), false) AS fence_write
FROM agent_evaluation_attachment_commands cmd
WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
  AND cmd.status IN ('issued', 'executing')
  AND cmd.expires_at > statement_timestamp()
  AND (
    (
      cmd.action = 'copy_from_source'
      AND cmd.target_physical_object_key = (
        'agent-worker/stable/evaluation_catalog/evaluation/sha256/' || cmd.sha256 || '/incarnations/' || cmd.incarnation_id::text
      )
      AND EXISTS (
        SELECT 1
          FROM platform_control_operators actor
          JOIN user_accounts account
            ON account.user_id = actor.user_id
           AND account.status = 'active'
         WHERE actor.user_id = cmd.actor_user_id
           AND actor.status = 'active'
           AND actor.role = 'admin'
      )
      AND EXISTS (
        SELECT 1
          FROM admin_run_content_access_audits audit
         WHERE audit.audit_id = cmd.audit_id
           AND audit.actor_user_id = cmd.actor_user_id
           AND audit.tenant_id = cmd.source_tenant_id
           AND audit.run_id = cmd.source_run_id
           AND audit.query_summary ->> 'reason' = '评测导入'
           AND audit.access_transaction IS DISTINCT FROM pg_current_xact_id_if_assigned()
           AND audit.created_at >= clock_timestamp() - interval '120 seconds'
      )
      AND EXISTS (
        SELECT 1
          FROM runs r
          JOIN threads t
            ON t.tenant_id = r.tenant_id
           AND t.id = r.thread_id
          JOIN thread_input_receipts receipt
            ON receipt.tenant_id = r.tenant_id
           AND receipt.thread_id = r.thread_id
           AND receipt.queued_run_id = r.id
          JOIN resource_versions rv
            ON rv.tenant_id = r.tenant_id
           AND rv.resource_id = cmd.source_resource_id
           AND rv.id = cmd.source_version_id
          JOIN resources res
            ON res.tenant_id = rv.tenant_id
           AND res.id = rv.resource_id
          JOIN blob_references br
            ON br.tenant_id = rv.tenant_id
           AND br.reference_id = rv.blob_reference_id
           AND br.lifecycle_id = rv.blob_lifecycle_id
           AND br.incarnation_id = rv.blob_incarnation_id
           AND br.physical_object_key = rv.physical_object_key
           AND br.sha256 = rv.digest
           AND br.size = rv.size
         WHERE r.tenant_id = cmd.source_tenant_id
           AND r.thread_id = cmd.source_thread_id
           AND r.id = cmd.source_run_id
           AND r.origin IN ('normal', 'api')
           AND NOT t.is_playground
           AND NOT t.is_evaluation
           AND (receipt.input_attachments -> rv.resource_id) ? rv.id
           AND res.visibility = 'searchable'
           AND (
             res.origin <> 'artifact'
             OR EXISTS (
               SELECT 1
                 FROM artifact_publications pub
                 JOIN runs pub_run
                   ON pub_run.tenant_id = pub.tenant_id
                  AND pub_run.id = pub.run_id
                WHERE pub.tenant_id = res.tenant_id
                  AND pub.resource_id = res.id
                  AND pub_run.origin IN ('normal', 'api')
             )
           )
           AND br.state = 'stable'
           AND br.purpose = 'resource'
           AND rv.digest = cmd.sha256
           AND rv.size = cmd.size_bytes
           AND rv.media_type = cmd.media_type
           AND rv.physical_object_key = cmd.source_physical_object_key
      )
    )
    OR (
      cmd.action = 'read_protected_copy'
      AND cmd.target_physical_object_key = (
        'agent-worker/stable/evaluation_catalog/evaluation/sha256/' || cmd.sha256 || '/incarnations/' || cmd.incarnation_id::text
      )
      AND EXISTS (
        SELECT 1
          FROM platform_control_operators actor
          JOIN user_accounts account
            ON account.user_id = actor.user_id
           AND account.status = 'active'
         WHERE actor.user_id = cmd.actor_user_id
           AND actor.status = 'active'
           AND actor.role = 'admin'
      )
      AND EXISTS (
        SELECT 1
          FROM admin_run_content_access_audits audit
         WHERE audit.audit_id = cmd.audit_id
           AND audit.actor_user_id = cmd.actor_user_id
           AND audit.tenant_id = cmd.source_tenant_id
           AND audit.run_id = cmd.source_run_id
           AND audit.query_summary ->> 'reason' = '评测附件读取'
           AND audit.access_transaction IS DISTINCT FROM pg_current_xact_id_if_assigned()
           AND audit.created_at >= clock_timestamp() - interval '120 seconds'
      )
      AND EXISTS (
        SELECT 1
          FROM agent_evaluation_case_attachments att
         WHERE att.copy_id = cmd.copy_id
           AND att.source_tenant_id = cmd.source_tenant_id
           AND att.source_thread_id = cmd.source_thread_id
           AND att.source_run_id = cmd.source_run_id
           AND att.source_resource_id = cmd.source_resource_id
           AND att.source_version_id = cmd.source_version_id
           AND att.sha256 = cmd.sha256
           AND att.size_bytes = cmd.size_bytes
           AND att.media_type = cmd.media_type
           AND att.incarnation_id = cmd.incarnation_id
           AND att.physical_object_key = cmd.target_physical_object_key
      )
    )
    OR (
      cmd.action = 'delete_released_copy'
      AND EXISTS (
        SELECT 1 FROM evaluation_released_attachment_candidates released
         WHERE released.copy_id=cmd.copy_id AND released.physical_object_key=cmd.target_physical_object_key
      )
    )
    OR cmd.action = 'cleanup_staging'
  );

-- 后台清理暂存物化失败/过期租约的只读候选视图（仅在有效 cleanup_staging 命令下可读，不依赖发起人账号仍 active）。
CREATE VIEW evaluation_staging_cleanup_candidates_view WITH (security_barrier=true) AS
SELECT
  stg.tenant_id,
  stg.blob_operation_id,
  stg.updated_at
FROM agent_evaluation_materialization_staging stg
LEFT JOIN agent_evaluation_runs batch
  ON batch.id = stg.evaluation_run_id
LEFT JOIN agent_evaluation_case_jobs job
  ON job.evaluation_run_id = stg.evaluation_run_id
 AND job.case_id = stg.case_id
WHERE (stg.state = 'release_pending' OR (stg.state IN ('preparing','staged') AND (
    stg.lease_until <= statement_timestamp()
    OR batch.id IS NULL
    OR batch.status IN ('cancelled', 'failed', 'completed')
    OR job.case_id IS NULL
    OR job.generation > stg.generation
    OR job.status IN ('cancelled', 'failed', 'completed', 'unknown')
  )))
  AND EXISTS (
    SELECT 1
      FROM agent_evaluation_attachment_commands cmd
     WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
       AND cmd.action = 'cleanup_staging'
       AND cmd.status IN ('issued', 'executing')
       AND cmd.expires_at > statement_timestamp()
  );

DO $$
DECLARE
  control_role text := current_setting('app.admin_control_role');
  runtime_role text := NULLIF(current_setting('app.runtime_role', true), '');
  schema_name text := current_schema();
  eval_role text;
  active_admin_expr text := $expr$EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  )$expr$;
  active_audit_expr text := $expr$EXISTS (
    SELECT 1
      FROM platform_control_operators actor
      JOIN user_accounts account
        ON account.user_id = actor.user_id
       AND account.status = 'active'
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active'
       AND actor.role = 'admin'
  )$expr$;
BEGIN
  EXECUTE format(
    'REVOKE SELECT(name, assertions) ON TABLE agent_evaluation_cases FROM %I',
    control_role
  );
  EXECUTE format(
    'REVOKE SELECT(case_name, assertions_snapshot, case_snapshot, reviewer_model, reviewer_rubric) ON TABLE agent_evaluation_case_jobs FROM %I',
    control_role
  );

  -- 理由可能复述导入正文；受限事实直读也必须经过同一来源审计。
  EXECUTE format($policy$ALTER POLICY evaluation_result_body ON agent_evaluation_model_review_results TO %I
    USING (EXISTS (
      SELECT 1 FROM admin_evaluation_job_projection job
       WHERE job.evaluation_run_id=agent_evaluation_model_review_results.evaluation_run_id
         AND job.case_id=agent_evaluation_model_review_results.case_id AND job.body_access
    ))$policy$, control_role);

  -- Control 表与视图基础策略（Migrator）
  EXECUTE format(
    'CREATE POLICY agent_evaluation_case_attachments_migrator_policy ON agent_evaluation_case_attachments FOR ALL TO %I USING (true) WITH CHECK (true)',
    current_user
  );
  EXECUTE format(
    'CREATE POLICY agent_evaluation_case_attachments_control_policy ON agent_evaluation_case_attachments FOR ALL TO %I USING (%s) WITH CHECK (%s)',
    control_role, active_admin_expr, active_admin_expr
  );

  EXECUTE format(
    'CREATE POLICY agent_evaluation_batch_attachments_migrator_policy ON agent_evaluation_batch_attachments FOR ALL TO %I USING (true) WITH CHECK (true)',
    current_user
  );
  EXECUTE format(
    'CREATE POLICY agent_evaluation_batch_attachments_control_policy ON agent_evaluation_batch_attachments FOR ALL TO %I USING (%s) WITH CHECK (%s)',
    control_role, active_admin_expr, active_admin_expr
  );

  EXECUTE format(
    'CREATE POLICY agent_evaluation_released_blobs_migrator_policy ON agent_evaluation_released_blobs FOR ALL TO %I USING (true) WITH CHECK (true)',
    current_user
  );
  EXECUTE format(
    'CREATE POLICY agent_evaluation_released_blobs_control_policy ON agent_evaluation_released_blobs FOR ALL TO %I USING (NULLIF(current_setting(''app.user_id'', true), '''') IS NULL OR %s) WITH CHECK (NULLIF(current_setting(''app.user_id'', true), '''') IS NULL OR %s)',
    control_role, active_admin_expr, active_admin_expr
  );

  EXECUTE format(
    'CREATE POLICY agent_evaluation_attachment_commands_migrator_policy ON agent_evaluation_attachment_commands FOR ALL TO %I USING (true) WITH CHECK (true)',
    current_user
  );
  EXECUTE format(
    $p$CREATE POLICY agent_evaluation_attachment_commands_control_policy ON agent_evaluation_attachment_commands FOR ALL TO %I
       USING (
         (
           NULLIF(current_setting('app.user_id', true), '') IS NULL
           AND (
             action IN ('delete_released_copy', 'cleanup_staging')
             OR (action = 'read_protected_copy' AND expires_at <= statement_timestamp())
             OR (action = 'copy_from_source' AND (
               status IN ('bound', 'releasing', 'fencing', 'reclaimed', 'fenced')
               OR expires_at <= statement_timestamp() - interval '60 seconds'
             ))
           )
         )
         OR (%s AND (actor_user_id = NULLIF(current_setting('app.user_id', true), '') OR action IN ('delete_released_copy', 'cleanup_staging')))
       )
       WITH CHECK (
         (
           NULLIF(current_setting('app.user_id', true), '') IS NULL
           AND (
             (actor_user_id IS NULL AND action IN ('delete_released_copy', 'cleanup_staging'))
             OR (action <> 'copy_from_source' AND status='aborted' AND expires_at <= statement_timestamp())
             OR (action = 'copy_from_source' AND status IN ('releasing', 'fencing', 'reclaimed', 'fenced'))
           )
         )
         OR (
           %s
           AND (
             (
               action IN ('copy_from_source', 'read_protected_copy')
               AND actor_user_id = NULLIF(current_setting('app.user_id', true), '')
               AND EXISTS (
                 SELECT 1
                   FROM admin_run_content_access_audits audit
                  WHERE audit.audit_id = agent_evaluation_attachment_commands.audit_id
                    AND audit.actor_user_id = agent_evaluation_attachment_commands.actor_user_id
                    AND audit.tenant_id = agent_evaluation_attachment_commands.source_tenant_id
                    AND audit.run_id = agent_evaluation_attachment_commands.source_run_id
                    AND audit.query_summary ->> 'reason' = CASE WHEN action = 'copy_from_source' THEN '评测导入' ELSE '评测附件读取' END
               )
             )
             OR action IN ('delete_released_copy', 'cleanup_staging')
           )
         )
       )$p$,
    control_role, active_admin_expr, active_admin_expr
  );

  EXECUTE format(
    'CREATE POLICY agent_evaluation_materialization_staging_migrator_policy ON agent_evaluation_materialization_staging FOR ALL TO %I USING (true) WITH CHECK (true)',
    current_user
  );

  -- 逐行关联当前审计或已签发单次命令租约的 Migrator 读策略（无环依赖且无通配跨租户放行）
  EXECUTE format(
    $p$CREATE POLICY thread_input_receipts_admin_import_projection_read ON thread_input_receipts FOR SELECT TO %I
       USING (
         (
           %s
           AND EXISTS (
             SELECT 1
               FROM admin_run_content_access_audits audit
              WHERE audit.audit_id = NULLIF(current_setting('app.run_content_audit_id', true), '')
                AND audit.actor_user_id = NULLIF(current_setting('app.user_id', true), '')
                AND audit.access_transaction = pg_current_xact_id_if_assigned()
                AND audit.query_summary ->> 'reason' = '评测导入'
                AND audit.created_at >= clock_timestamp() - interval '60 seconds'
                AND audit.tenant_id = thread_input_receipts.tenant_id
                AND audit.run_id = thread_input_receipts.queued_run_id
           )
         )
         OR EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action = 'copy_from_source'
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.source_tenant_id = thread_input_receipts.tenant_id
              AND cmd.source_thread_id = thread_input_receipts.thread_id
              AND cmd.source_run_id = thread_input_receipts.queued_run_id
         )
       )$p$,
    current_user, active_audit_expr
  );

  EXECUTE format(
    $p$CREATE POLICY resource_versions_admin_import_projection_read ON resource_versions FOR SELECT TO %I
       USING (
         (
           %s
           AND EXISTS (
             SELECT 1
               FROM admin_run_content_access_audits audit
               JOIN thread_input_receipts receipt
                 ON receipt.tenant_id = audit.tenant_id
                AND receipt.queued_run_id = audit.run_id
              WHERE audit.audit_id = NULLIF(current_setting('app.run_content_audit_id', true), '')
                AND audit.actor_user_id = NULLIF(current_setting('app.user_id', true), '')
                AND audit.access_transaction = pg_current_xact_id_if_assigned()
                AND audit.query_summary ->> 'reason' = '评测导入'
                AND audit.created_at >= clock_timestamp() - interval '60 seconds'
                AND resource_versions.tenant_id = receipt.tenant_id
                AND (receipt.input_attachments -> resource_versions.resource_id) ? resource_versions.id
           )
         )
         OR EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action = 'copy_from_source'
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.source_tenant_id = resource_versions.tenant_id
              AND cmd.source_resource_id = resource_versions.resource_id
              AND cmd.source_version_id = resource_versions.id
              AND cmd.source_physical_object_key = resource_versions.physical_object_key
         )
       )$p$,
    current_user, active_audit_expr
  );

  EXECUTE format(
    $p$CREATE POLICY resources_admin_import_projection_read ON resources FOR SELECT TO %I
       USING (
         (
           %s
           AND EXISTS (
             SELECT 1
               FROM admin_run_content_access_audits audit
               JOIN thread_input_receipts receipt
                 ON receipt.tenant_id = audit.tenant_id
                AND receipt.queued_run_id = audit.run_id
              WHERE audit.audit_id = NULLIF(current_setting('app.run_content_audit_id', true), '')
                AND audit.actor_user_id = NULLIF(current_setting('app.user_id', true), '')
                AND audit.access_transaction = pg_current_xact_id_if_assigned()
                AND audit.query_summary ->> 'reason' = '评测导入'
                AND audit.created_at >= clock_timestamp() - interval '60 seconds'
                AND resources.tenant_id = receipt.tenant_id
                AND receipt.input_attachments ? resources.id
           )
         )
         OR EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action = 'copy_from_source'
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.source_tenant_id = resources.tenant_id
              AND cmd.source_resource_id = resources.id
         )
       )$p$,
    current_user, active_audit_expr
  );

  EXECUTE format(
    $p$CREATE POLICY blob_references_admin_import_projection_read ON blob_references FOR SELECT TO %I
       USING (
         (
           %s
           AND EXISTS (
             SELECT 1
               FROM admin_run_content_access_audits audit
               JOIN thread_input_receipts receipt
                 ON receipt.tenant_id = audit.tenant_id
                AND receipt.queued_run_id = audit.run_id
               JOIN resource_versions rv
                 ON rv.tenant_id = receipt.tenant_id
                AND (receipt.input_attachments -> rv.resource_id) ? rv.id
              WHERE audit.audit_id = NULLIF(current_setting('app.run_content_audit_id', true), '')
                AND audit.actor_user_id = NULLIF(current_setting('app.user_id', true), '')
                AND audit.access_transaction = pg_current_xact_id_if_assigned()
                AND audit.query_summary ->> 'reason' = '评测导入'
                AND audit.created_at >= clock_timestamp() - interval '60 seconds'
                AND blob_references.tenant_id = rv.tenant_id
                AND blob_references.reference_id = rv.blob_reference_id
                AND blob_references.lifecycle_id = rv.blob_lifecycle_id
                AND blob_references.incarnation_id = rv.blob_incarnation_id
                AND blob_references.physical_object_key = rv.physical_object_key
           )
         )
         OR EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action = 'copy_from_source'
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.source_tenant_id = blob_references.tenant_id
              AND cmd.source_physical_object_key = blob_references.physical_object_key
              AND cmd.sha256 = blob_references.sha256
              AND cmd.size_bytes = blob_references.size
              AND blob_references.state = 'stable'
              AND blob_references.purpose = 'resource'
         )
       )$p$,
    current_user, active_audit_expr
  );

  EXECUTE format(
    $p$CREATE POLICY artifact_publications_admin_import_projection_read ON artifact_publications FOR SELECT TO %I
       USING (
         (
           %s
           AND EXISTS (
             SELECT 1
               FROM admin_run_content_access_audits audit
               JOIN thread_input_receipts receipt
                 ON receipt.tenant_id = audit.tenant_id
                AND receipt.queued_run_id = audit.run_id
              WHERE audit.audit_id = NULLIF(current_setting('app.run_content_audit_id', true), '')
                AND audit.actor_user_id = NULLIF(current_setting('app.user_id', true), '')
                AND audit.access_transaction = pg_current_xact_id_if_assigned()
                AND audit.query_summary ->> 'reason' = '评测导入'
                AND audit.created_at >= clock_timestamp() - interval '60 seconds'
                AND artifact_publications.tenant_id = audit.tenant_id
                AND receipt.input_attachments ? artifact_publications.resource_id
           )
         )
         OR EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action = 'copy_from_source'
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.source_tenant_id = artifact_publications.tenant_id
              AND cmd.source_resource_id = artifact_publications.resource_id
         )
       )$p$,
    current_user, active_audit_expr
  );

  EXECUTE format(
    $p$CREATE POLICY runs_evaluation_attachment_proxy_read ON runs FOR SELECT TO %I
       USING (
         EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action = 'copy_from_source'
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.source_tenant_id = runs.tenant_id
              AND (
                (cmd.source_run_id = runs.id AND cmd.source_thread_id = runs.thread_id)
                OR EXISTS (
                  SELECT 1
                    FROM artifact_publications pub
                   WHERE pub.tenant_id = cmd.source_tenant_id
                     AND pub.resource_id = cmd.source_resource_id
                     AND pub.run_id = runs.id
                )
              )
         )
       )$p$,
    current_user
  );

  EXECUTE format(
    $p$CREATE POLICY threads_evaluation_attachment_proxy_read ON threads FOR SELECT TO %I
       USING (
         EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action = 'copy_from_source'
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.source_tenant_id = threads.tenant_id
              AND cmd.source_thread_id = threads.id
         )
       )$p$,
    current_user
  );

  EXECUTE format(
    $p$CREATE POLICY user_accounts_evaluation_attachment_proxy_read ON user_accounts FOR SELECT TO %I
       USING (
         EXISTS (
           SELECT 1
             FROM agent_evaluation_attachment_commands cmd
            WHERE cmd.command_token::text = NULLIF(current_setting('app.evaluation_attachment_token', true), '')
              AND cmd.action IN ('copy_from_source', 'read_protected_copy')
              AND cmd.status IN ('issued', 'executing')
              AND cmd.expires_at > statement_timestamp()
              AND cmd.actor_user_id = user_accounts.user_id
         )
       )$p$,
    current_user
  );

  -- Control 仅拿最小必要表/列与脱敏投影视图
  EXECUTE format(
    'GRANT SELECT, INSERT, DELETE ON TABLE agent_evaluation_case_attachments, agent_evaluation_released_blobs TO %I',
    control_role
  );
  EXECUTE format(
    'GRANT SELECT, INSERT ON TABLE agent_evaluation_batch_attachments, agent_evaluation_attachment_commands TO %I',
    control_role
  );
  EXECUTE format(
    'GRANT UPDATE(status, updated_at) ON TABLE agent_evaluation_attachment_commands TO %I',
    control_role
  );
  EXECUTE format(
    'GRANT SELECT ON TABLE admin_run_import_input_content, admin_run_import_event_content, admin_run_import_attachments, admin_evaluation_case_projection, admin_evaluation_execution_case, evaluation_released_attachment_candidates, admin_evaluation_job_projection TO %I',
    control_role
  );

  IF runtime_role IS NOT NULL THEN
    EXECUTE format(
      'CREATE POLICY agent_evaluation_materialization_staging_runtime_policy ON agent_evaluation_materialization_staging FOR ALL TO %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      runtime_role
    );
    EXECUTE format(
      'GRANT SELECT, INSERT ON TABLE agent_evaluation_materialization_staging TO %I',
      runtime_role
    );
    EXECUTE format(
      'GRANT UPDATE(state, upload_state, updated_at, resource_id, version_id, name, media_type, blob_reference_id, blob_lifecycle_id, blob_incarnation_id, physical_object_key, sha256, size_bytes) ON TABLE agent_evaluation_materialization_staging TO %I',
      runtime_role
    );

    eval_role := CASE WHEN length(runtime_role) <= 52 THEN runtime_role
      ELSE left(runtime_role, 43) || '_' || left(md5(runtime_role), 8) END || '_evaluation';
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = eval_role) THEN
      EXECUTE format(
        'CREATE POLICY agent_evaluation_attachment_commands_eval_select_policy ON agent_evaluation_attachment_commands FOR SELECT TO %I USING (command_token::text = NULLIF(current_setting(''app.evaluation_attachment_token'', true), '''') AND (status IN (''completed'', ''unknown'', ''aborted'') OR (status IN (''issued'', ''executing'') AND (status = ''executing'' OR expires_at > statement_timestamp()))))',
        eval_role
      );
      EXECUTE format(
        'CREATE POLICY agent_evaluation_attachment_commands_eval_update_policy ON agent_evaluation_attachment_commands FOR UPDATE TO %I USING (command_token::text = NULLIF(current_setting(''app.evaluation_attachment_token'', true), '''') AND status IN (''issued'', ''executing'') AND (status = ''executing'' OR expires_at > statement_timestamp())) WITH CHECK (command_token::text = NULLIF(current_setting(''app.evaluation_attachment_token'', true), '''') AND status IN (''executing'', ''completed'', ''unknown'', ''aborted''))',
        eval_role
      );
      EXECUTE format(
        'CREATE POLICY agent_evaluation_materialization_staging_eval_select_policy ON agent_evaluation_materialization_staging FOR SELECT TO %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
        eval_role
      );
      EXECUTE format(
        $p$CREATE POLICY agent_evaluation_materialization_staging_eval_update_policy ON agent_evaluation_materialization_staging FOR UPDATE TO %I
           USING (
             tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
             AND state = 'staged'
             AND EXISTS (
               SELECT 1
                 FROM evaluation_run_command cmd
                WHERE cmd.case_snapshot IS NOT NULL
                  AND cmd.planned_run_id = agent_evaluation_materialization_staging.planned_run_id
                  AND cmd.evaluation_run_id = agent_evaluation_materialization_staging.evaluation_run_id
                  AND agent_evaluation_materialization_staging.generation::text = NULLIF(current_setting('app.evaluation_generation', true), '')
                  AND agent_evaluation_materialization_staging.claim_token::text = NULLIF(current_setting('app.evaluation_token', true), '')
             )
           )
           WITH CHECK (
             tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
             AND state = 'committed'
           )$p$,
        eval_role
      );
      EXECUTE format(
        $p$CREATE POLICY resources_eval_insert_policy ON resources AS RESTRICTIVE FOR INSERT TO %I
           WITH CHECK (
             tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
             AND origin = 'upload'
             AND visibility = 'pending_explicit_commit'
             AND latest_version_number = 0
             AND latest_version_id IS NULL
             AND EXISTS (
               SELECT 1
                 FROM evaluation_run_command cmd
                 JOIN agent_evaluation_materialization_staging stg
                   ON stg.tenant_id = resources.tenant_id
                  AND stg.planned_run_id = cmd.planned_run_id
                  AND stg.evaluation_run_id = cmd.evaluation_run_id
                  AND stg.generation::text = NULLIF(current_setting('app.evaluation_generation', true), '')
                  AND stg.claim_token::text = NULLIF(current_setting('app.evaluation_token', true), '')
                  AND stg.resource_id = resources.id
                  AND stg.state = 'staged'
                WHERE cmd.case_snapshot IS NOT NULL
             )
           )$p$,
        eval_role
      );
      EXECUTE format(
        $p$CREATE POLICY resources_eval_update_policy ON resources AS RESTRICTIVE FOR UPDATE TO %I
           USING (
             tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
             AND origin = 'upload'
             AND visibility = 'pending_explicit_commit'
             AND EXISTS (
               SELECT 1
                 FROM evaluation_run_command cmd
                 JOIN agent_evaluation_materialization_staging stg
                   ON stg.tenant_id = resources.tenant_id
                  AND stg.planned_run_id = cmd.planned_run_id
                  AND stg.evaluation_run_id = cmd.evaluation_run_id
                  AND stg.generation::text = NULLIF(current_setting('app.evaluation_generation', true), '')
                  AND stg.claim_token::text = NULLIF(current_setting('app.evaluation_token', true), '')
                  AND stg.resource_id = resources.id
                  AND stg.state = 'staged'
                WHERE cmd.case_snapshot IS NOT NULL
             )
           )
           WITH CHECK (
             tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
             AND origin = 'upload'
             AND visibility = 'searchable'
             AND latest_version_number = 1
             AND latest_version_id IS NOT NULL
           )$p$,
        eval_role
      );
      EXECUTE format(
        $p$CREATE POLICY resource_versions_eval_insert_policy ON resource_versions AS RESTRICTIVE FOR INSERT TO %I
           WITH CHECK (
             tenant_id = NULLIF(current_setting('app.tenant_id', true), '')
             AND version_number = 1
             AND parent_version_id IS NULL
             AND EXISTS (
               SELECT 1
                 FROM evaluation_run_command cmd
                 JOIN agent_evaluation_materialization_staging stg
                   ON stg.tenant_id = resource_versions.tenant_id
                  AND stg.planned_run_id = cmd.planned_run_id
                  AND stg.evaluation_run_id = cmd.evaluation_run_id
                  AND stg.generation::text = NULLIF(current_setting('app.evaluation_generation', true), '')
                  AND stg.claim_token::text = NULLIF(current_setting('app.evaluation_token', true), '')
                  AND stg.resource_id = resource_versions.resource_id
                  AND stg.version_id = resource_versions.id
                  AND stg.blob_reference_id = resource_versions.blob_reference_id
                  AND stg.blob_lifecycle_id = resource_versions.blob_lifecycle_id
                  AND stg.blob_incarnation_id = resource_versions.blob_incarnation_id
                  AND stg.physical_object_key = resource_versions.physical_object_key
                  AND stg.sha256 = resource_versions.digest
                  AND stg.size_bytes = resource_versions.size
                  AND stg.media_type = resource_versions.media_type
                  AND stg.state = 'staged'
                WHERE cmd.case_snapshot IS NOT NULL
             )
           )$p$,
        eval_role
      );
      EXECUTE format(
        'GRANT SELECT ON TABLE evaluation_approved_attachment_copies, evaluation_attachment_command_view, evaluation_staging_cleanup_candidates_view, agent_evaluation_materialization_staging TO %I',
        eval_role
      );
      EXECUTE format(
        'GRANT SELECT(command_id, command_token, status, expires_at) ON TABLE agent_evaluation_attachment_commands TO %I',
        eval_role
      );
      EXECUTE format(
        'GRANT UPDATE(status, updated_at) ON TABLE agent_evaluation_attachment_commands TO %I',
        eval_role
      );
      EXECUTE format(
        'GRANT UPDATE(state, updated_at) ON TABLE agent_evaluation_materialization_staging TO %I',
        eval_role
      );
      EXECUTE format(
        'GRANT INSERT ON TABLE resources, resource_versions TO %I',
        eval_role
      );
      EXECUTE format(
        'GRANT UPDATE(visibility, latest_version_number, latest_version_id, updated_at) ON TABLE resources TO %I',
        eval_role
      );
    END IF;
  END IF;
END $$;
