CREATE TABLE web_tools_configuration (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  search_provider text CHECK (search_provider IN ('deepseek', 'baidu', 'tavily')),
  fetch_provider text CHECK (fetch_provider IN ('deepseek', 'tavily')),
  default_result_count integer NOT NULL DEFAULT 5 CHECK (default_result_count BETWEEN 1 AND 10),
  credentials jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(credentials) = 'object'
    AND credentials - ARRAY['deepseek', 'baidu', 'tavily'] = '{}'::jsonb
    AND NOT jsonb_path_exists(credentials, '$.* ? (
      @.type() != "object" || @.version != 1 || !exists(@.version) ||
      @.nonce.type() != "string" || !exists(@.nonce) ||
      @.ciphertext.type() != "string" || !exists(@.ciphertext) ||
      @.authTag.type() != "string" || !exists(@.authTag)
    )')
  ),
  updated_by text,
  CHECK (NOT enabled OR search_provider IS NULL OR credentials ? search_provider),
  CHECK (NOT enabled OR fetch_provider IS NULL OR credentials ? fetch_provider)
);

INSERT INTO web_tools_configuration DEFAULT VALUES;
REVOKE ALL ON web_tools_configuration FROM PUBLIC;
ALTER TABLE web_tools_configuration ENABLE ROW LEVEL SECURITY;
ALTER TABLE web_tools_configuration FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  control_role text := current_setting('app.admin_control_role');
  runtime_role text := current_setting('app.runtime_role');
  admin_predicate text := $predicate$ EXISTS (
    SELECT 1 FROM platform_control_operators actor
    WHERE actor.user_id = NULLIF(current_setting('app.user_id', true), '')
      AND actor.status = 'active' AND actor.role = 'admin'
  ) $predicate$;
BEGIN
  EXECUTE format('GRANT SELECT, UPDATE ON web_tools_configuration TO %I', control_role);
  EXECUTE format('CREATE POLICY web_tools_admin_read ON web_tools_configuration FOR SELECT TO %I USING (%s)', control_role, admin_predicate);
  EXECUTE format('CREATE POLICY web_tools_admin_update ON web_tools_configuration FOR UPDATE TO %I USING (%s) WITH CHECK (%s AND updated_by = current_setting(''app.user_id'', true))', control_role, admin_predicate, admin_predicate);
  EXECUTE format('GRANT SELECT ON web_tools_configuration TO %I', runtime_role);
  EXECUTE format('CREATE POLICY web_tools_runtime_read ON web_tools_configuration FOR SELECT TO %I USING (true)', runtime_role);
END $$;
