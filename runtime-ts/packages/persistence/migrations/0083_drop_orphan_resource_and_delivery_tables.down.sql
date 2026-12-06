-- 回滚仅重建 0001 基线中的空结构，用于 development/test 回滚与重放；历史孤表数据不可恢复。
-- 结构、RLS 与 Runtime 授权均不伪造：授权由随后的 ACL 收敛根据当前 Schema 重新登记。

CREATE TABLE resource_promotion_authorizations (
  tenant_id text NOT NULL,
  authorization_id text NOT NULL CHECK (
    authorization_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$'
  ),
  user_id text NOT NULL,
  agent_thread_id text NOT NULL CHECK (
    agent_thread_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$'
  ),
  thread_id text NOT NULL,
  run_id text NOT NULL,
  workspace_id text NOT NULL,
  revision_id text NOT NULL,
  writer_lease_epoch bigint NOT NULL CHECK (
    writer_lease_epoch > 0 AND writer_lease_epoch <= 9007199254740991
  ),
  relative_path text NOT NULL CHECK (
    length(relative_path) BETWEEN 1 AND 1024
    AND relative_path !~ '[[:cntrl:]\\]'
    AND relative_path !~ '(^/|//|/$)'
  ),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  media_type text NOT NULL CHECK (length(media_type) BETWEEN 1 AND 255),
  size bigint NOT NULL CHECK (size >= 0 AND size <= 9007199254740991),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'consumed', 'revoked')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  consumed_at timestamptz,
  PRIMARY KEY (tenant_id, authorization_id),
  UNIQUE (tenant_id, authorization_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, run_id, thread_id) REFERENCES runs(tenant_id, id, thread_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workspace_id, revision_id, thread_id)
    REFERENCES workspace_revisions(tenant_id, workspace_id, id, thread_id) ON DELETE RESTRICT,
  CONSTRAINT resource_promotion_authorization_state_shape_check CHECK (
    (state = 'consumed' AND consumed_at IS NOT NULL)
    OR (state <> 'consumed' AND consumed_at IS NULL)
  )
);

CREATE TABLE resource_promotion_idempotency (
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  idempotency_key text NOT NULL CHECK (
    idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
  ),
  request_digest text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  authorization_id text NOT NULL,
  resource_id text NOT NULL,
  resource_version_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, user_id, idempotency_key),
  FOREIGN KEY (tenant_id, authorization_id, user_id)
    REFERENCES resource_promotion_authorizations(tenant_id, authorization_id, user_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, resource_id, resource_version_id)
    REFERENCES resource_versions(tenant_id, resource_id, id) ON DELETE RESTRICT
);

ALTER TABLE resource_promotion_authorizations ENABLE ROW LEVEL SECURITY;

ALTER TABLE resource_promotion_authorizations FORCE ROW LEVEL SECURITY;

CREATE POLICY resource_promotion_authorizations_isolation_policy ON resource_promotion_authorizations
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE resource_promotion_idempotency ENABLE ROW LEVEL SECURITY;

ALTER TABLE resource_promotion_idempotency FORCE ROW LEVEL SECURITY;

CREATE POLICY resource_promotion_idempotency_isolation_policy ON resource_promotion_idempotency
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

CREATE TABLE artifact_deliverable_commands (
  tenant_id text NOT NULL,
  attempt_id text NOT NULL,
  run_id text NOT NULL,
  thread_id text NOT NULL,
  workspace_id text NOT NULL,
  root_run_id text NOT NULL,
  idempotency_key text NOT NULL CHECK (octet_length(idempotency_key) BETWEEN 1 AND 512),
  command_digest text NOT NULL CHECK (command_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, attempt_id, idempotency_key),
  UNIQUE (tenant_id, run_id),
  FOREIGN KEY (tenant_id, attempt_id, run_id, thread_id, workspace_id, root_run_id)
    REFERENCES execution_attempts(
      tenant_id, attempt_id, run_id, thread_id, workspace_id, root_run_id
    ) ON DELETE RESTRICT
);

ALTER TABLE artifact_deliverable_commands ENABLE ROW LEVEL SECURITY;

ALTER TABLE artifact_deliverable_commands FORCE ROW LEVEL SECURITY;

CREATE POLICY artifact_deliverable_commands_tenant_policy ON artifact_deliverable_commands
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

CREATE TABLE workspace_artifact_publication_intents (
  tenant_id text NOT NULL,
  attempt_id text NOT NULL,
  run_id text NOT NULL,
  thread_id text NOT NULL,
  workspace_id text NOT NULL,
  root_run_id text NOT NULL,
  call_id text NOT NULL CHECK (octet_length(call_id) BETWEEN 1 AND 256),
  permit_id text NOT NULL CHECK (octet_length(permit_id) BETWEEN 1 AND 256),
  effect text GENERATED ALWAYS AS ('tool_execution'::text) STORED,
  tool_name text GENERATED ALWAYS AS ('publish_artifact'::text) STORED,
  permit_consumed_at timestamptz NOT NULL,
  idempotency_key text NOT NULL CHECK (octet_length(idempotency_key) BETWEEN 1 AND 512),
  command_digest text NOT NULL CHECK (command_digest ~ '^[0-9a-f]{64}$'),
  tool_args_digest text NOT NULL CHECK (tool_args_digest ~ '^[0-9a-f]{64}$'),
  requested_artifact_id text NOT NULL,
  artifact_id text NOT NULL,
  resource_id text NOT NULL,
  resource_version_id text NOT NULL,
  blob_reference_id text NOT NULL,
  blob_operation_id text NOT NULL CHECK (
    blob_operation_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'
  ),
  replaces_artifact_id text,
  name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 255),
  purpose text NOT NULL CHECK (purpose IN ('deliverable','diagnostic','trace')),
  deliverable_key text,
  normalized_deliverable_key text GENERATED ALWAYS AS (coalesce(deliverable_key,'')) STORED,
  source_relative_path text NOT NULL CHECK (
    length(source_relative_path) BETWEEN 1 AND 4096
    AND source_relative_path !~ '(^/|\\|(^|/)\.\.?(/|$)|[[:cntrl:]])'
  ),
  resource_name text NOT NULL CHECK (octet_length(resource_name) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,attempt_id,idempotency_key),
  UNIQUE (tenant_id,attempt_id,call_id),
  UNIQUE (tenant_id,attempt_id,requested_artifact_id),
  UNIQUE (tenant_id,artifact_id),
  UNIQUE (tenant_id,resource_id),
  UNIQUE (tenant_id,resource_version_id),
  UNIQUE (tenant_id,blob_reference_id),
  UNIQUE (tenant_id,blob_operation_id),
  FOREIGN KEY (tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id)
    REFERENCES execution_attempts(
      tenant_id,attempt_id,run_id,thread_id,workspace_id,root_run_id
    ) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,attempt_id,call_id,tool_name)
    REFERENCES effect_invocations(tenant_id,attempt_id,call_id,tool_name)
    ON DELETE RESTRICT,
  FOREIGN KEY (
    tenant_id,attempt_id,permit_id,effect,call_id,tool_name,
    tool_args_digest,permit_consumed_at
  ) REFERENCES external_effect_permits(
    tenant_id,attempt_id,permit_id,effect,call_id,tool_name,args_digest,consumed_at
  ) MATCH FULL ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,run_id,deliverable_key)
    REFERENCES artifact_deliverable_declarations(tenant_id,run_id,deliverable_key)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,replaces_artifact_id)
    REFERENCES artifact_publications(tenant_id,id) ON DELETE RESTRICT,
  CONSTRAINT workspace_artifact_intent_deliverable_shape CHECK (
    (purpose='deliverable' AND deliverable_key IS NOT NULL)
    OR (purpose<>'deliverable' AND deliverable_key IS NULL)
  )
);

ALTER TABLE workspace_artifact_publication_intents ENABLE ROW LEVEL SECURITY;

ALTER TABLE workspace_artifact_publication_intents FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_artifact_publication_intents_tenant_policy
  ON workspace_artifact_publication_intents
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON workspace_artifact_publication_intents FROM PUBLIC;
