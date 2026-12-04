-- 只撤回结构；回执和配置摘要不可逆。并存的新旧请求键也不能还原旧唯一性，须恢复备份。
ALTER TABLE platform_branding_audits DROP CONSTRAINT platform_branding_audits_pkey;
ALTER TABLE platform_branding_audits ADD PRIMARY KEY (request_id);
ALTER TABLE platform_branding_audits DROP COLUMN legacy_request_digest;
DROP INDEX thread_input_receipts_current_request_idx;
ALTER TABLE thread_input_receipts ADD UNIQUE (tenant_id,thread_id,client_request_id);
ALTER TABLE thread_input_receipts DROP COLUMN legacy_request_digest;
DROP INDEX admin_control_config_digest_idx;
ALTER TABLE admin_control_config_revisions ADD UNIQUE (object_kind,object_key,configuration_digest);
