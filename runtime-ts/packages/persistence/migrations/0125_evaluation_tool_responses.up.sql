SET LOCAL lock_timeout = '5s';

ALTER TABLE agent_evaluation_cases ADD COLUMN tool_responses jsonb
  CHECK (jsonb_typeof(tool_responses)='array' AND jsonb_array_length(tool_responses)<=64);

CREATE VIEW admin_evaluation_case_tool_responses WITH (security_barrier=true) AS
SELECT test_case.suite_id,test_case.id,test_case.tool_responses
FROM agent_evaluation_cases test_case
WHERE test_case.tool_responses <> '[]'::jsonb AND EXISTS (
  SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
  WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
    AND actor.status='active' AND actor.role='admin' AND account.status='active'
);

CREATE VIEW admin_evaluation_cell_tool_responses WITH (security_barrier=true) AS
SELECT job.case_snapshot->'toolResponses' AS tool_responses
FROM admin_evaluation_cell cell JOIN agent_evaluation_case_jobs job
  USING (tenant_id,suite_id,evaluation_run_id,case_id)
WHERE cell.body_access;

CREATE VIEW runtime_evaluation_tool_responses WITH (security_barrier=true) AS
SELECT r.tenant_id,r.id AS run_id,job.case_snapshot->'toolResponses' AS tool_responses
FROM agent_evaluation_case_jobs job JOIN runs r ON (r.tenant_id,r.id)=(job.tenant_id,job.planned_run_id)
WHERE r.origin='evaluation' AND r.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NULL;

DO $$ DECLARE
  runtime_role text := current_setting('app.runtime_role');
  control_role text := current_setting('app.admin_control_role');
  relation_name text;
  grantee_id oid;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['admin_evaluation_case_tool_responses',
    'admin_evaluation_cell_tool_responses','runtime_evaluation_tool_responses'] LOOP
    FOR grantee_id IN
      SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid=to_regclass(format('%I.%I',current_schema(),relation_name)) AND acl.grantee<>c.relowner
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %s',current_schema(),relation_name,
        CASE WHEN grantee_id=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee_id)) END);
    END LOOP;
  END LOOP;
  EXECUTE format('GRANT SELECT ON admin_evaluation_case_tool_responses,admin_evaluation_cell_tool_responses TO %I',control_role);
  EXECUTE format('GRANT SELECT ON runtime_evaluation_tool_responses TO %I',runtime_role);
END $$;
