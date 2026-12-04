SET LOCAL lock_timeout = '5s';

-- 历史导入不获此凭据；普通直传首次被任一对话接受时绑定该对话。
CREATE TABLE thread_attachment_uploads (
  tenant_id text NOT NULL,
  resource_id text NOT NULL,
  version_id text NOT NULL,
  uploaded_by text NOT NULL,
  first_thread_id text,
  PRIMARY KEY (tenant_id,resource_id,version_id),
  FOREIGN KEY (tenant_id,resource_id,version_id)
    REFERENCES resource_versions(tenant_id,resource_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,uploaded_by) REFERENCES memberships(tenant_id,user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,first_thread_id) REFERENCES threads(tenant_id,id) ON DELETE RESTRICT
);
ALTER TABLE thread_attachment_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE thread_attachment_uploads FORCE ROW LEVEL SECURITY;
CREATE POLICY thread_attachment_uploads_select ON thread_attachment_uploads FOR SELECT
  USING (tenant_id=current_setting('app.tenant_id',true));
CREATE POLICY thread_attachment_uploads_insert ON thread_attachment_uploads FOR INSERT
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true)
    AND uploaded_by=current_setting('app.user_id',true) AND first_thread_id IS NULL);
CREATE POLICY thread_attachment_uploads_bind ON thread_attachment_uploads FOR UPDATE
  USING (tenant_id=current_setting('app.tenant_id',true) AND first_thread_id IS NULL)
  WITH CHECK (tenant_id=current_setting('app.tenant_id',true) AND first_thread_id IS NOT NULL);
CREATE INDEX artifact_publications_thread_files_idx ON artifact_publications
  (tenant_id,thread_id,resource_id,resource_version_id) WHERE purpose='deliverable';

DO $$
BEGIN
  EXECUTE format('GRANT SELECT, INSERT ON thread_attachment_uploads TO %I',current_setting('app.runtime_role'));
  EXECUTE format('GRANT UPDATE (first_thread_id) ON thread_attachment_uploads TO %I',current_setting('app.runtime_role'));
END $$;
