ALTER TABLE run_screening_settings
  ADD COLUMN profiles jsonb CHECK (profiles IS NULL OR jsonb_typeof(profiles) = 'object'),
  ADD COLUMN rate_scope text CHECK (rate_scope IS NULL OR rate_scope ~ '^[a-f0-9]{64}$');

CREATE TABLE run_screening_key_rate (
  scope text PRIMARY KEY CHECK (scope ~ '^[a-f0-9]{64}$'),
  available_at timestamptz NOT NULL DEFAULT '-infinity',
  claim_id uuid,
  consecutive_rejections integer NOT NULL DEFAULT 0 CHECK (consecutive_rejections BETWEEN 0 AND 10)
);
ALTER TABLE run_screening_key_rate ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_screening_key_rate FORCE ROW LEVEL SECURITY;
REVOKE ALL ON run_screening_key_rate FROM PUBLIC;

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON run_screening_key_rate TO %I', control_role);
  EXECUTE format($policy$CREATE POLICY screening_key_claim ON run_screening_key_rate TO %I
    USING (scope = NULLIF(current_setting('app.run_screening_rate_scope', true), ''))
    WITH CHECK (scope = NULLIF(current_setting('app.run_screening_rate_scope', true), ''))$policy$, control_role);
  EXECUTE format('CREATE POLICY screening_key_dispatch ON run_screening_key_rate FOR SELECT TO %I USING (true)', current_user);
END $$;

CREATE OR REPLACE VIEW admin_run_screening_pending WITH (security_barrier=true) AS
SELECT result.tenant_id, result.run_id, actor.user_id AS actor_user_id, result.updated_at
FROM run_screening_results result
LEFT JOIN run_screening_settings settings USING (tenant_id)
LEFT JOIN run_screening_key_rate quota ON quota.scope=settings.rate_scope
JOIN platform_control_operators actor ON actor.user_id=CASE WHEN result.automatic_since=settings.enabled_since
  THEN settings.actor_user_id ELSE result.actor_user_id END
JOIN user_accounts account ON account.user_id=actor.user_id
WHERE actor.role='admin' AND actor.status='active' AND account.status='active'
  AND ((result.state='processing' AND result.lease_until<=statement_timestamp())
    OR (result.state='queued'
      AND (settings.credential IS NULL OR quota.available_at IS NULL OR quota.available_at<=statement_timestamp())
      AND (result.automatic_since=settings.enabled_since OR EXISTS (
        SELECT 1 FROM run_screening_batch_runs item JOIN run_screening_batches batch
          ON batch.tenant_id=item.tenant_id AND batch.id=item.batch_id
        WHERE item.tenant_id=result.tenant_id AND item.run_id=result.run_id AND batch.cancelled_at IS NULL
      ))));

-- 投影跟随本事务中已经记录的 Run 正文访问审计。跨轮查询只限目标 Run 创建前的同一 Thread。
CREATE VIEW admin_run_screening_context WITH (security_barrier=true) AS
WITH target AS MATERIALIZED (
  SELECT run.tenant_id, run.id AS run_id, run.thread_id, run.created_at,
         audit.query_summary->>'mode'='full' AS full_context,
         audit.query_summary->>'includeFiles'='true' AS include_files
  FROM admin_run_content_access_audits audit
  JOIN runs run ON run.tenant_id=audit.tenant_id AND run.id=audit.run_id
  JOIN platform_control_operators actor ON actor.user_id=audit.actor_user_id
  JOIN user_accounts account ON account.user_id=actor.user_id
  WHERE audit.audit_id=NULLIF(current_setting('app.run_content_audit_id', true), '')
    AND audit.actor_user_id=NULLIF(current_setting('app.user_id', true), '')
    AND audit.tenant_id=NULLIF(current_setting('app.run_screening_tenant_id', true), '')
    AND audit.access_transaction=pg_current_xact_id_if_assigned()
    AND audit.query_summary->>'reason'='run_screening'
    AND (audit.query_summary->>'mode'='full' OR audit.query_summary->>'includeFiles'='true')
    AND actor.role='admin' AND actor.status='active' AND account.status='active'
)
SELECT t.tenant_id,t.run_id,'history'::text AS source,c.sequence AS ordinal,
       c.body_size > 262144 AS incomplete,
       jsonb_build_object('kind',c.kind,'tool',c.tool_name,'order',c.sequence,
          'body',CASE WHEN c.body_size<=262144 THEN c.body_inline END,
          'historyBlob',CASE WHEN c.body_inline IS NULL AND c.body_size<=262144 THEN
             jsonb_build_object('sha256',c.body_sha256,'incarnationId',c.body_incarnation_id,
                 'physicalObjectKey',c.body_physical_object_key,'bytes',c.body_size) END) AS body
FROM target t JOIN thread_context_entries c ON c.tenant_id=t.tenant_id AND c.thread_id=t.thread_id
WHERE c.run_id IS DISTINCT FROM t.run_id AND c.occurred_at<t.created_at
  AND t.full_context
  AND c.kind IN ('user_message','assistant_message','tool_call','tool_result')
UNION ALL
SELECT t.tenant_id,t.run_id,'history',0,true,jsonb_build_object('kind','retained_history_missing')
FROM target t WHERE t.full_context AND EXISTS (
  SELECT 1 FROM runs previous WHERE previous.tenant_id=t.tenant_id
    AND previous.thread_id=t.thread_id AND previous.id<>t.run_id AND previous.created_at<t.created_at
    AND previous.origin IN ('normal','api') AND NOT EXISTS (
      SELECT 1 FROM thread_context_entries c WHERE c.tenant_id=t.tenant_id AND c.thread_id=t.thread_id
        AND c.run_id=previous.id AND c.kind='user_message' AND c.occurred_at<t.created_at))
UNION ALL
SELECT t.tenant_id,t.run_id,'instructions',0,false,
       jsonb_strip_nulls(jsonb_build_object('operatorInstructions',s.content->'operatorInstructions',
          'harnessPrompt',s.content->'harnessPrompt','tools',s.content->'tools'))
FROM target t JOIN run_agent_snapshots s ON s.tenant_id=t.tenant_id AND s.run_id=t.run_id
WHERE t.full_context
UNION ALL
SELECT t.tenant_id,t.run_id,'skills',s.ordinal,false,
       jsonb_build_object('name',s.invocation_name,'description',s.description,'version',s.skill_version,
           'loaded',loaded.value,'skillBlob',CASE WHEN loaded.value AND f.blob_ref IS NOT NULL THEN
             jsonb_build_object('blobRef',f.blob_ref,'expectedSizeBytes',f.size_bytes,'expectedDigest',f.content_digest) END)
FROM target t JOIN run_skill_snapshot_items s ON s.tenant_id=t.tenant_id AND s.run_id=t.run_id
JOIN skill_versions v ON v.skill_id=s.skill_id AND v.version=s.skill_version
LEFT JOIN skill_version_files f ON f.skill_id=s.skill_id AND f.skill_version=s.skill_version
  AND f.normalized_path=v.entrypoint_path AND f.content_digest=s.entrypoint_digest
CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM skill_invocations i
  WHERE i.tenant_id=t.tenant_id AND i.run_id=t.run_id AND i.invocation_name=s.invocation_name AND i.status='loaded') AS value) loaded
WHERE t.full_context
UNION ALL
SELECT t.tenant_id,t.run_id,'feedback',0,false,jsonb_build_object('rating',f.rating,'text',f.comment)
FROM target t JOIN run_feedback f ON f.tenant_id=t.tenant_id AND f.run_id=t.run_id
WHERE t.full_context
UNION ALL
SELECT t.tenant_id,t.run_id,'files',0,false,
       jsonb_build_object('role','deliverable','publication',s.target,'mediaType',p.media_type,'bytes',p.size,
          'blob',CASE WHEN t.include_files AND s.target='published' THEN
             jsonb_build_object('sha256',p.digest,'incarnationId',p.blob_incarnation_id,'physicalObjectKey',p.physical_object_key) END)
FROM target t JOIN artifact_publications p ON p.tenant_id=t.tenant_id AND p.run_id=t.run_id
  AND p.purpose='deliverable'
JOIN artifact_publication_settlements s ON s.tenant_id=p.tenant_id AND s.artifact_id=p.id
UNION ALL
SELECT t.tenant_id,t.run_id,'files',1,false,
       jsonb_build_object('role','attachment','mediaType',v.media_type,'bytes',v.size,
          'blob',CASE WHEN t.include_files THEN
             jsonb_build_object('sha256',v.digest,'incarnationId',v.blob_incarnation_id,'physicalObjectKey',v.physical_object_key) END)
FROM target t JOIN thread_input_receipts receipt ON receipt.tenant_id=t.tenant_id
  AND receipt.thread_id=t.thread_id AND receipt.queued_run_id=t.run_id
CROSS JOIN LATERAL jsonb_each(receipt.input_attachments) attachment
CROSS JOIN LATERAL jsonb_object_keys(attachment.value) version(version_id)
JOIN resource_versions v ON v.tenant_id=t.tenant_id AND v.resource_id=attachment.key AND v.id=version.version_id;

REVOKE ALL ON admin_run_screening_context FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_screening_context TO %I',current_setting('app.admin_control_role'));
END $$;

-- 保留原列表审计门槛，给指标筛选投影布尔事实。
ALTER VIEW admin_run_screening_list RENAME TO admin_run_screening_list_base;
CREATE VIEW admin_run_screening_list WITH (security_barrier=true) AS
SELECT base.*, ARRAY_REMOVE(ARRAY[
  CASE WHEN r.machine #>> '{metrics,completed}'='false' THEN 'incomplete' END,
  CASE WHEN r.machine #>> '{metrics,constraints}' IN ('history','current','agent') THEN 'constraint_violation' END,
  CASE WHEN r.machine #>> '{metrics,facts}'='conflict' THEN 'fact_conflict' END,
  CASE WHEN r.machine #>> '{metrics,improvement,kind}' IS NOT NULL THEN 'better_path' END
],NULL) AS metric_flags
FROM admin_run_screening_list_base base JOIN run_screening_results r USING (tenant_id,run_id)
WHERE r.state='done'
UNION ALL
SELECT base.*,ARRAY[]::text[]
FROM admin_run_screening_list_base base JOIN run_screening_results r USING (tenant_id,run_id)
WHERE r.state<>'done';
REVOKE ALL ON admin_run_screening_list FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('REVOKE SELECT ON admin_run_screening_list_base FROM %I',current_setting('app.admin_control_role'));
  EXECUTE format('GRANT SELECT ON admin_run_screening_list TO %I',current_setting('app.admin_control_role'));
END $$;
