SET LOCAL lock_timeout = '5s';

-- 已有 stored 行都具备 Blob 引用。NOT VALID 免扫历史表，新写和更新仍强制检查。
ALTER TABLE run_trajectory_entries
  DROP CONSTRAINT run_trajectory_blob_shape_check,
  ADD CONSTRAINT run_trajectory_storage_check CHECK (
    (persistence_status='stored' AND (blob_reference_id IS NOT NULL OR size BETWEEN 1 AND 65536))
    OR (persistence_status IN ('pending','unavailable') AND blob_reference_id IS NULL)
  ) NOT VALID;

CREATE TABLE run_trajectory_inline_bodies (
  tenant_id text NOT NULL,
  attempt_id text NOT NULL,
  agent_thread_id text NOT NULL,
  agent_turn_id text NOT NULL,
  sequence bigint NOT NULL,
  -- 格式字节、12 字节随机数与 16 字节认证标签共占 29 字节。
  ciphertext bytea NOT NULL CHECK (
    octet_length(ciphertext) BETWEEN 30 AND 65565 AND get_byte(ciphertext,0) IN (0,1)
  ),
  PRIMARY KEY (tenant_id,attempt_id,agent_thread_id,agent_turn_id,sequence),
  FOREIGN KEY (tenant_id,attempt_id,agent_thread_id,agent_turn_id,sequence)
    REFERENCES run_trajectory_entries ON DELETE CASCADE
);
ALTER TABLE run_trajectory_inline_bodies ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_trajectory_inline_bodies FORCE ROW LEVEL SECURITY;
REVOKE ALL ON run_trajectory_inline_bodies FROM PUBLIC;

DO $$ BEGIN
  EXECUTE format($policy$
    CREATE POLICY trajectory_inline_writer ON run_trajectory_inline_bodies FOR INSERT TO %I
    WITH CHECK (
      tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND EXISTS (
        SELECT FROM run_trajectory_entries e
         WHERE e.tenant_id=run_trajectory_inline_bodies.tenant_id
           AND e.attempt_id=run_trajectory_inline_bodies.attempt_id
           AND e.agent_thread_id=run_trajectory_inline_bodies.agent_thread_id
           AND e.agent_turn_id=run_trajectory_inline_bodies.agent_turn_id
           AND e.sequence=run_trajectory_inline_bodies.sequence
           AND e.persistence_status='stored' AND e.blob_reference_id IS NULL
           AND e.size BETWEEN 1 AND 65536
           AND (
             (get_byte(ciphertext,0)=0 AND e.size=octet_length(ciphertext)-29)
             OR (get_byte(ciphertext,0)=1 AND e.size>octet_length(ciphertext)-29)
           )
      )
    )
  $policy$,current_setting('app.runtime_role'));
  EXECUTE format('GRANT INSERT ON run_trajectory_inline_bodies TO %I',current_setting('app.runtime_role'));

  -- 视图所有者也受 FORCE RLS 限制，旧审计号不能用于新事务。
  EXECUTE format($policy$
    CREATE POLICY trajectory_inline_audited_read ON run_trajectory_inline_bodies FOR SELECT TO %I
    USING (
      tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND EXISTS (
        SELECT FROM admin_run_content_access_audits a
        JOIN platform_control_operators op ON op.user_id=a.actor_user_id
        JOIN run_trajectory_entries e ON e.tenant_id=a.tenant_id AND e.run_id=a.run_id AND e.attempt_id=a.attempt_id
         WHERE a.audit_id=NULLIF(current_setting('app.run_content_audit_id',true),'')
           AND a.actor_user_id=NULLIF(current_setting('app.user_id',true),'')
           AND a.access_transaction=pg_current_xact_id_if_assigned()
           AND a.query_summary->>'type'='run_trajectory_page'
           AND op.status='active' AND op.role='admin'
           AND e.tenant_id=run_trajectory_inline_bodies.tenant_id
           AND e.attempt_id=run_trajectory_inline_bodies.attempt_id
           AND e.agent_thread_id=run_trajectory_inline_bodies.agent_thread_id
           AND e.agent_turn_id=run_trajectory_inline_bodies.agent_turn_id
           AND e.sequence=run_trajectory_inline_bodies.sequence
           AND e.expires_at>statement_timestamp()
      )
    )
  $policy$,current_user);
END $$;

-- 对象行仍由原目录核验引用、生命周期和当前 incarnation。
CREATE VIEW admin_run_trajectory_content WITH (security_barrier=true) AS
SELECT d.*,NULL::bytea AS ciphertext FROM admin_run_trajectory_directory d
UNION ALL
SELECT e.tenant_id,e.thread_id,e.run_id,e.attempt_id,e.agent_thread_id,e.agent_turn_id,e.sequence,
       e.source,e.event_type,e.occurred_at,e.monotonic_offset_ms,e.sha256,e.size,e.persistence_status,
       e.blob_reference_id,NULL,NULL,NULL,NULL,NULL,NULL,e.expires_at,b.ciphertext
  FROM run_trajectory_entries e
  JOIN run_trajectory_inline_bodies b USING (tenant_id,attempt_id,agent_thread_id,agent_turn_id,sequence)
 WHERE e.persistence_status='stored' AND e.blob_reference_id IS NULL AND e.expires_at>clock_timestamp();
REVOKE ALL ON admin_run_trajectory_content FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON admin_run_trajectory_content TO %I',current_setting('app.admin_control_role'));
END $$;
