SET LOCAL lock_timeout = '5s';

CREATE VIEW runtime_evaluation_local_grader_runs WITH (security_barrier=true) AS
SELECT job.tenant_id,job.planned_run_id AS run_id
FROM agent_evaluation_case_jobs job
WHERE job.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
  AND NULLIF(current_setting('app.user_id',true),'') IS NULL
  AND job.assertions_snapshot @> '[{"kind":"local_grader"}]'::jsonb;

-- 以文本存储序列化材料，保留 HTTP 正文与 MCP 业务结果的表示。
CREATE TABLE evaluation_local_grader_evidence (
  tenant_id text NOT NULL,
  attempt_id text NOT NULL,
  call_id text NOT NULL,
  evidence_json text CHECK (octet_length(evidence_json)<=131072),
  evidence_bytes integer GENERATED ALWAYS AS (coalesce(octet_length(evidence_json),0)) STORED,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,attempt_id,call_id)
);
CREATE INDEX evaluation_local_grader_expiration ON evaluation_local_grader_evidence(expires_at);
ALTER TABLE evaluation_local_grader_evidence ENABLE ROW LEVEL SECURITY;

CREATE VIEW expired_evaluation_local_grader_evidence WITH (security_barrier=true) AS
SELECT tenant_id,attempt_id,call_id,expires_at FROM evaluation_local_grader_evidence
WHERE expires_at<=statement_timestamp();

CREATE VIEW admin_evaluation_local_grader_evidence WITH (security_barrier=true) AS
SELECT permit.call_id,permit.permit_id,permit.consumed_at,evidence.evidence_json
FROM admin_evaluation_cell cell
JOIN admin_run_content_access_audits audit
  ON audit.audit_id=current_setting('app.evaluation_cell_audit',true)
  AND audit.attempt_id=current_setting('app.evaluation_cell_attempt',true)
  AND audit.query_summary->>'evidenceCategory'='local_grader'
JOIN execution_attempts attempt ON (attempt.tenant_id,attempt.run_id,attempt.attempt_id)=
  (cell.tenant_id,cell.run_id,audit.attempt_id)
JOIN agent_evaluation_results result ON
  (result.suite_id,result.evaluation_run_id,result.case_id,result.tenant_id,result.run_id,result.evidence_attempt_id)=
  (cell.suite_id,cell.evaluation_run_id,cell.case_id,cell.tenant_id,cell.run_id,attempt.attempt_id)
JOIN external_effect_permits permit ON (permit.tenant_id,permit.attempt_id)=(attempt.tenant_id,attempt.attempt_id)
  AND permit.effect='tool_execution' AND permit.tool_version_id IS NOT NULL AND permit.consumed_at IS NOT NULL
LEFT JOIN evaluation_local_grader_evidence evidence
  ON (evidence.tenant_id,evidence.attempt_id,evidence.call_id)=(permit.tenant_id,permit.attempt_id,permit.call_id)
  AND evidence.expires_at>statement_timestamp()
WHERE cell.body_access AND 'local_grader'=ANY(cell.assertion_kinds);

DO $$ DECLARE
  runtime_role text := current_setting('app.runtime_role');
  control_role text := current_setting('app.admin_control_role');
  relation_name text;
  grantee_id oid;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['runtime_evaluation_local_grader_runs',
    'evaluation_local_grader_evidence','expired_evaluation_local_grader_evidence',
    'admin_evaluation_local_grader_evidence'] LOOP
    FOR grantee_id IN
      SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
      WHERE c.oid=to_regclass(format('%I.%I',current_schema(),relation_name)) AND acl.grantee<>c.relowner
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %s',current_schema(),relation_name,
        CASE WHEN grantee_id=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee_id)) END);
    END LOOP;
  END LOOP;

  EXECUTE format($policy$CREATE POLICY local_grader_runtime_budget ON evaluation_local_grader_evidence
    FOR SELECT TO %I USING (tenant_id=current_setting('app.tenant_id',true))$policy$,runtime_role);
  EXECUTE format($policy$CREATE POLICY local_grader_runtime_write ON evaluation_local_grader_evidence
    FOR INSERT TO %I WITH CHECK (
      tenant_id=current_setting('app.tenant_id',true)
      AND EXISTS (
        SELECT 1 FROM external_effect_permits permit
        JOIN execution_attempts attempt USING (tenant_id,attempt_id)
        JOIN runtime_evaluation_local_grader_runs opt_in USING (tenant_id,run_id)
        WHERE permit.tenant_id=evaluation_local_grader_evidence.tenant_id
          AND permit.attempt_id=evaluation_local_grader_evidence.attempt_id
          AND permit.call_id=evaluation_local_grader_evidence.call_id
          AND permit.effect='tool_execution' AND permit.tool_version_id IS NOT NULL
          AND permit.consumed_at IS NOT NULL
      )
    )$policy$,runtime_role);
  EXECUTE format('GRANT SELECT ON runtime_evaluation_local_grader_runs TO %I',runtime_role);
  EXECUTE format('GRANT INSERT,SELECT(tenant_id,attempt_id,evidence_bytes) ON evaluation_local_grader_evidence TO %I',runtime_role);
  EXECUTE format('GRANT SELECT ON admin_evaluation_local_grader_evidence TO %I',control_role);
  EXECUTE format('GRANT SELECT,DELETE ON expired_evaluation_local_grader_evidence TO %I',control_role);
END $$;
