-- run_screening：在此编写向前迁移。
-- 已合并或执行的迁移不可修改；新变化必须追加迁移。
CREATE TABLE run_screening_settings (
  tenant_id text PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  credential jsonb CHECK (credential IS NULL OR jsonb_typeof(credential) = 'object'),
  enabled_since timestamptz,
  agent_definition_ids text[] NOT NULL DEFAULT '{}',
  actor_user_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  polled_at timestamptz NOT NULL DEFAULT '-infinity',
  CHECK (enabled_since IS NULL OR credential IS NOT NULL)
);

CREATE TABLE run_screening_batches (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  id text NOT NULL,
  actor_user_id text NOT NULL,
  idempotency_key text NOT NULL,
  scope jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE run_screening_results (
  tenant_id text NOT NULL,
  run_id text NOT NULL,
  actor_user_id text NOT NULL,
  automatic_since timestamptz,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'processing', 'done', 'cancelled')),
  lease_until timestamptz,
  claim_id uuid,
  machine jsonb,
  review jsonb,
  reviewed_by text,
  reviewed_at timestamptz,
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((state = 'processing') = (claim_id IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK (state <> 'done' OR machine IS NOT NULL OR review IS NOT NULL),
  CHECK ((review IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL)
      OR (review IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  PRIMARY KEY (tenant_id, run_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES runs(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE run_screening_batch_runs (
  tenant_id text NOT NULL,
  batch_id text NOT NULL,
  run_id text NOT NULL,
  PRIMARY KEY (tenant_id, batch_id, run_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES run_screening_batches(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, run_id) REFERENCES run_screening_results(tenant_id, run_id) ON DELETE CASCADE
);

CREATE INDEX run_screening_batches_history ON run_screening_batches(tenant_id, created_at DESC, id DESC);
CREATE INDEX run_screening_batch_runs_result ON run_screening_batch_runs(tenant_id, run_id);
CREATE INDEX run_screening_pending ON run_screening_results(updated_at, tenant_id, run_id) WHERE state IN ('queued','processing');
CREATE INDEX run_screening_category ON run_screening_results(tenant_id, (COALESCE(review->>'category', machine->>'category')));
CREATE INDEX run_screening_label ON run_screening_results(tenant_id, ((CASE WHEN review IS NULL THEN machine ELSE review END)->>'label'));

DO $$
DECLARE
  table_name text;
  control_role text := current_setting('app.admin_control_role');
  actor_allowed text := $predicate$ EXISTS (
    SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
     WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
       AND actor.status = 'active' AND actor.role = 'admin' AND account.status = 'active'
  ) $predicate$;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['run_screening_settings', 'run_screening_batches', 'run_screening_results', 'run_screening_batch_runs'] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC', table_name);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO %I', table_name, control_role);
    EXECUTE format('CREATE POLICY screening_tenant_actor ON %I TO %I USING (tenant_id = NULLIF(current_setting(''app.run_screening_tenant_id'',true),'''') AND %s)', table_name, control_role, actor_allowed);
    EXECUTE format('CREATE POLICY screening_dispatch_projection ON %I FOR SELECT TO %I USING (true)', table_name, current_user);
  END LOOP;
  EXECUTE format($policy$CREATE POLICY run_screening_dispatch_account ON user_accounts FOR SELECT TO %I USING (
    current_setting('app.run_screening_dispatch',true)='true' AND status='active'
    AND EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=user_accounts.user_id
      AND actor.role='admin' AND actor.status='active')
  )$policy$, current_user);
END $$;

-- 协调器只读取待办的身份与租户，领取、正文读取和结算随后以该身份逐租户进行。
CREATE VIEW admin_run_screening_pending WITH (security_barrier=true) AS
SELECT result.tenant_id, result.run_id, actor.user_id AS actor_user_id, result.updated_at
  FROM run_screening_results result
  LEFT JOIN run_screening_settings settings USING (tenant_id)
  JOIN platform_control_operators actor ON actor.user_id=CASE WHEN result.automatic_since=settings.enabled_since
    THEN settings.actor_user_id ELSE result.actor_user_id END
  JOIN user_accounts account ON account.user_id = actor.user_id
 WHERE actor.role='admin' AND actor.status='active' AND account.status='active'
   AND ((result.state = 'processing' AND result.lease_until <= statement_timestamp()) OR
        (result.state = 'queued' AND (
          result.automatic_since=settings.enabled_since OR EXISTS (
            SELECT 1 FROM run_screening_batch_runs item JOIN run_screening_batches batch
              ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
             WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id AND batch.cancelled_at IS NULL
          )
        )));

CREATE VIEW admin_run_screening_auto WITH (security_barrier=true) AS
SELECT settings.tenant_id, settings.actor_user_id, settings.polled_at
  FROM run_screening_settings settings
  JOIN platform_control_operators actor ON actor.user_id = settings.actor_user_id
  JOIN user_accounts account ON account.user_id = actor.user_id
 WHERE settings.enabled_since IS NOT NULL AND actor.role='admin'
   AND actor.status='active' AND account.status='active';

CREATE VIEW admin_run_screening_negative_feedback WITH (security_barrier=true) AS
SELECT DISTINCT feedback.tenant_id, feedback.run_id FROM run_feedback feedback
 WHERE feedback.rating='down'
   AND feedback.tenant_id = NULLIF(current_setting('app.run_screening_tenant_id',true),'')
   AND EXISTS (SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
      WHERE actor.user_id = NULLIF(current_setting('app.user_id',true),'')
        AND actor.role='admin' AND actor.status='active' AND account.status='active');

CREATE VIEW admin_run_screening_inputs WITH (security_barrier=true) AS
SELECT input.tenant_id, input.run_id, input.input_text
  FROM run_execution_inputs input
  JOIN admin_run_content_access_audits audit ON audit.tenant_id=input.tenant_id AND audit.run_id=input.run_id
  JOIN platform_control_operators actor ON actor.user_id=audit.actor_user_id
  JOIN user_accounts account ON account.user_id=actor.user_id
 WHERE input.tenant_id=NULLIF(current_setting('app.run_screening_tenant_id',true),'')
   AND audit.audit_id=NULLIF(current_setting('app.run_content_audit_id',true),'')
   AND audit.actor_user_id=NULLIF(current_setting('app.user_id',true),'')
   AND audit.access_transaction=pg_current_xact_id_if_assigned()
   AND audit.query_summary->>'reason'='run_screening'
   AND actor.role='admin' AND actor.status='active' AND account.status='active';

CREATE VIEW admin_run_screening_terminal_runs WITH (security_barrier=true) AS
SELECT run.tenant_id,run.id AS run_id,run.origin,run.status,run.created_at,run.updated_at,
       snapshot.definition_id AS agent_definition_id,snapshot.revision_id AS agent_revision_id
  FROM runs run LEFT JOIN run_agent_snapshots snapshot ON snapshot.tenant_id=run.tenant_id AND snapshot.run_id=run.id
 WHERE run.tenant_id=NULLIF(current_setting('app.run_screening_tenant_id',true),'')
   AND run.origin IN ('normal','api') AND run.status IN ('succeeded','failed','cancelled')
   AND EXISTS (SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
      WHERE actor.user_id = NULLIF(current_setting('app.user_id',true),'')
        AND actor.role='admin' AND actor.status='active' AND account.status='active');

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_screening_pending, admin_run_screening_auto, admin_run_screening_negative_feedback, admin_run_screening_inputs, admin_run_screening_terminal_runs TO %I',current_setting('app.admin_control_role'));
END $$;
