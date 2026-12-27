SET LOCAL lock_timeout = '5s';

ALTER TABLE external_tool_registration_drafts
  DROP CONSTRAINT external_tool_registration_drafts_source_check,
  ADD COLUMN http_spec jsonb,
  ADD CONSTRAINT external_tool_registration_drafts_source_check CHECK (
    (source='mcp' AND http_spec IS NULL) OR
    (source='http' AND (jsonb_typeof(http_spec)='object' AND http_spec->'format'='1'::jsonb
      AND http_spec->>'method' IN ('GET','POST','PUT','PATCH')
      AND jsonb_typeof(http_spec->'description')='string'
      AND jsonb_typeof(http_spec->'pathTemplate')='string'
      AND jsonb_typeof(http_spec->'parameters')='array'
      AND jsonb_typeof(http_spec->'resultPaths')='array'
      AND (http_spec->'auth' IN ('{"kind":"bearer"}','{"kind":"hmac_v1"}')
        OR (http_spec#>>'{auth,kind}'='header' AND jsonb_typeof(http_spec#>'{auth,name}')='string'
          AND (http_spec->'auth') - 'kind' - 'name'='{}'::jsonb))
      AND http_spec - ARRAY['format','method','description','pathTemplate','parameters','auth','resultPaths']='{}'::jsonb
      AND octet_length(http_spec::text)<=65536
      AND (CASE http_spec->>'method' WHEN 'GET' THEN side_effect='read_only'
           WHEN 'POST' THEN side_effect IN ('read_only','write') ELSE side_effect='write' END)) IS TRUE));

ALTER TABLE external_tool_versions
  DROP CONSTRAINT external_tool_versions_http_method_check,
  ADD COLUMN http_spec jsonb,
  ADD COLUMN result_policy text NOT NULL DEFAULT 'legacy' CHECK (result_policy IN ('legacy','content')),
  ADD CONSTRAINT external_tool_versions_http_method_check CHECK (
    (http_spec IS NULL AND (http_method IS NULL OR http_method IN ('GET','POST'))
      AND (source='mcp' OR result_policy='legacy'))
    OR (source='http' AND result_policy='content' AND credential_configured AND credential_ref IS NOT NULL
      AND http_method IS NOT NULL AND http_method=http_spec->>'method'
      AND description=http_spec->>'description' AND (jsonb_typeof(http_spec)='object' AND http_spec->'format'='1'::jsonb
      AND http_spec->>'method' IN ('GET','POST','PUT','PATCH')
      AND jsonb_typeof(http_spec->'description')='string'
      AND jsonb_typeof(http_spec->'pathTemplate')='string'
      AND jsonb_typeof(http_spec->'parameters')='array'
      AND jsonb_typeof(http_spec->'resultPaths')='array'
      AND (http_spec->'auth' IN ('{"kind":"bearer"}','{"kind":"hmac_v1"}')
        OR (http_spec#>>'{auth,kind}'='header' AND jsonb_typeof(http_spec#>'{auth,name}')='string'
          AND (http_spec->'auth') - 'kind' - 'name'='{}'::jsonb))
      AND http_spec - ARRAY['format','method','description','pathTemplate','parameters','auth','resultPaths']='{}'::jsonb
      AND octet_length(http_spec::text)<=65536
      AND (CASE http_spec->>'method' WHEN 'GET' THEN side_effect='read_only'
           WHEN 'POST' THEN side_effect IN ('read_only','write') ELSE side_effect='write' END)) IS TRUE));

-- 旧批次按序号发布，同一修订可有多批。常量默认值标记存量，新增批次不得自行声明为存量。
ALTER TABLE external_tool_publish_batches ADD COLUMN legacy_batch boolean NOT NULL DEFAULT true;
ALTER TABLE external_tool_publish_batches
  ALTER COLUMN legacy_batch SET DEFAULT false,
  ADD CONSTRAINT external_tool_new_batch_check CHECK (NOT legacy_batch) NOT VALID;
CREATE UNIQUE INDEX external_tool_http_generation_idx ON external_tool_publish_batches(draft_id,draft_generation)
  WHERE source='http' AND NOT legacy_batch;

ALTER TABLE external_tool_admin_audits
  DROP CONSTRAINT external_tool_admin_audits_action_check,
  ADD CONSTRAINT external_tool_admin_audits_action_check CHECK (
    action IN ('draft_saved','credential_changed','probed','published','revoked','test_started','test_finished'));

DO $$ BEGIN
  EXECUTE format('GRANT UPDATE(http_spec) ON external_tool_registration_drafts TO %I', current_setting('app.admin_control_role'));
END $$;

-- 旧 Worker 在方法为空时拒绝加载，避免忽略路径与鉴权绑定后误发请求。
CREATE OR REPLACE VIEW worker_run_external_tool_snapshots WITH (security_barrier = true) AS
SELECT snapshot.tenant_id,snapshot.run_id,attempt.thread_id,attempt.workspace_id,attempt.root_run_id,
       attempt.base_revision_id,version.tool_version_id,version.source,version.endpoint,
       version.model_tool_name,version.remote_tool_name,version.description,version.input_schema,
       version.input_schema_digest,version.timeout_ms,version.max_response_bytes,version.side_effect,
       version.idempotent,version.credential_ref,version.credential_configured,CASE WHEN version.http_spec IS NULL THEN version.http_method END AS http_method,
       revoked.tool_version_id IS NOT NULL AS revoked,
       credential.cipher_version,credential.nonce,credential.ciphertext,credential.auth_tag,
       version.http_method AS bound_http_method,version.http_spec,version.result_policy
  FROM run_agent_snapshots snapshot
  JOIN runs r ON r.tenant_id=snapshot.tenant_id AND r.id=snapshot.run_id AND r.status='running'
  JOIN execution_attempts attempt ON attempt.tenant_id=r.tenant_id AND attempt.run_id=r.id
   AND attempt.thread_id=snapshot.thread_id AND attempt.status IN ('claimed','running','finalizing')
  JOIN run_claims claim ON claim.tenant_id=attempt.tenant_id AND claim.attempt_id=attempt.attempt_id
   AND claim.claim_token=current_setting('app.external_claim_token',true)
   AND claim.claim_epoch::text=current_setting('app.external_claim_epoch',true)
   AND claim.released_at IS NULL AND claim.expires_at>clock_timestamp()
  JOIN execution_workspace_fences fence ON fence.tenant_id=attempt.tenant_id AND fence.attempt_id=attempt.attempt_id
   AND fence.lease_epoch=claim.workspace_lease_epoch
  JOIN workspace_write_leases lease ON lease.tenant_id=attempt.tenant_id AND lease.workspace_id=attempt.workspace_id
   AND lease.root_run_id=attempt.root_run_id AND lease.epoch=fence.lease_epoch
   AND lease.epoch::text=current_setting('app.external_lease_epoch',true) AND lease.expires_at>clock_timestamp()
  LEFT JOIN thread_follow_up_queue queue ON queue.tenant_id=r.tenant_id AND queue.thread_id=attempt.thread_id AND queue.run_id=r.id
  LEFT JOIN thread_execution_heads head ON head.tenant_id=r.tenant_id AND head.thread_id=attempt.thread_id
  CROSS JOIN LATERAL jsonb_array_elements(snapshot.content #> '{tools,externalTools}') AS authorized(item)
  JOIN external_tool_versions version ON version.tool_version_id=authorized.item->>'versionId' AND version.source=authorized.item->>'kind'
  LEFT JOIN external_tool_revocations revoked ON revoked.tool_version_id=version.tool_version_id
  LEFT JOIN external_tool_credentials credential ON credential.tool_version_id=version.tool_version_id AND revoked.tool_version_id IS NULL
 WHERE snapshot.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
   AND (queue.run_id IS NULL OR (queue.state='active' AND queue.claim_owner=claim.worker_id AND queue.claim_token=claim.claim_token
     AND queue.claim_epoch=claim.claim_epoch AND queue.claim_expires_at>clock_timestamp() AND head.active_run_id=r.id
     AND head.writer_owner=claim.worker_id AND head.writer_token=claim.claim_token AND head.writer_epoch=claim.claim_epoch
     AND head.writer_expires_at>clock_timestamp()));
