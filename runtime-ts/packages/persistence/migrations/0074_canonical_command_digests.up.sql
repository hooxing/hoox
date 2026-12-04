SET LOCAL lock_timeout = '5s';

-- 仅删除命令回执；业务行、Run 和定时触发记录不变。
TRUNCATE admin_control_commands, api_idempotency_records, api_thread_idempotency_records,
  scheduled_task_commands;

-- Thread 输入回执既参与业务队列又缓存 API 重放，不能删除。只淘汰旧 API 的重放键，
-- 内部 Run（以 Run ID 为请求键）及调度收据的摘要不受 API 请求编码变更影响。
ALTER TABLE thread_input_receipts ADD COLUMN legacy_request_digest boolean NOT NULL DEFAULT false;
ALTER TABLE thread_input_receipts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE scheduled_task_occurrences NO FORCE ROW LEVEL SECURITY;
UPDATE thread_input_receipts receipt SET legacy_request_digest=true
WHERE receipt.client_request_id <> receipt.queued_run_id
  AND NOT EXISTS (
    SELECT 1 FROM scheduled_task_occurrences occurrence
    WHERE occurrence.tenant_id=receipt.tenant_id AND occurrence.receipt_id=receipt.receipt_id
      AND receipt.client_request_id='automation.' || occurrence.id
  );
ALTER TABLE scheduled_task_occurrences FORCE ROW LEVEL SECURITY;
ALTER TABLE thread_input_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE thread_input_receipts DROP CONSTRAINT thread_input_receipts_tenant_id_thread_id_client_request_id_key;
CREATE UNIQUE INDEX thread_input_receipts_current_request_idx
  ON thread_input_receipts(tenant_id,thread_id,client_request_id) WHERE NOT legacy_request_digest;

-- 品牌操作审计保留；只有本次及之后的记录可以重放。
ALTER TABLE platform_branding_audits ADD COLUMN legacy_request_digest boolean NOT NULL DEFAULT true;
ALTER TABLE platform_branding_audits ALTER COLUMN legacy_request_digest SET DEFAULT false;
ALTER TABLE platform_branding_audits DROP CONSTRAINT platform_branding_audits_pkey;
ALTER TABLE platform_branding_audits ADD PRIMARY KEY (request_id,legacy_request_digest);

-- 等值 JSON 可能在旧编码下拥有不同摘要。保留每个修订及其引用；控制面在持有同一配置的事务锁时去重。
DO $$
DECLARE digest_constraint text;
BEGIN
  SELECT conname INTO STRICT digest_constraint FROM pg_constraint
  WHERE conrelid='admin_control_config_revisions'::regclass AND contype='u'
    AND pg_get_constraintdef(oid)='UNIQUE (object_kind, object_key, configuration_digest)';
  EXECUTE format('ALTER TABLE admin_control_config_revisions DROP CONSTRAINT %I',digest_constraint);
END $$;
CREATE INDEX admin_control_config_digest_idx
  ON admin_control_config_revisions (object_kind,object_key,configuration_digest,revision DESC);
