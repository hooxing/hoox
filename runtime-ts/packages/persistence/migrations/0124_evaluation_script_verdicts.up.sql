SET LOCAL lock_timeout = '5s';

CREATE TABLE agent_evaluation_script_verdicts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  evaluation_run_id text NOT NULL,
  case_id text NOT NULL,
  attempt_id text NOT NULL CHECK (attempt_id<>''),
  assertion_index integer NOT NULL CHECK (assertion_index BETWEEN 0 AND 63),
  actor_user_id text NOT NULL,
  passed boolean NOT NULL,
  score numeric CHECK (score BETWEEN 0 AND 1),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (evaluation_run_id,case_id)
    REFERENCES agent_evaluation_results(evaluation_run_id,case_id) ON DELETE CASCADE
);
CREATE INDEX evaluation_script_verdict_latest
  ON agent_evaluation_script_verdicts(evaluation_run_id,case_id,id DESC);
ALTER TABLE agent_evaluation_script_verdicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_script_verdicts FORCE ROW LEVEL SECURITY;

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
  grantee_id oid;
BEGIN
  FOR grantee_id IN
    SELECT DISTINCT acl.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) acl
    WHERE c.oid='agent_evaluation_script_verdicts'::regclass AND acl.grantee<>c.relowner
  LOOP
    EXECUTE format('REVOKE ALL ON agent_evaluation_script_verdicts FROM %s',
      CASE WHEN grantee_id=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee_id)) END);
  END LOOP;
  EXECUTE format('GRANT UPDATE(outcome,score,reason,assertion_results) ON agent_evaluation_results TO %I',control_role);
  EXECUTE format('GRANT SELECT,INSERT ON agent_evaluation_script_verdicts TO %I',control_role);
  EXECUTE format($policy$CREATE POLICY evaluation_script_result_update ON agent_evaluation_results
    AS RESTRICTIVE FOR UPDATE TO %I USING (
      evidence_attempt_id<>''
      AND evaluation_run_id=current_setting('app.evaluation_cell_batch',true)
      AND case_id=current_setting('app.evaluation_cell_case',true)
      AND EXISTS (
        SELECT 1 FROM admin_evaluation_cell c JOIN agent_evaluation_runs b ON b.id=c.evaluation_run_id
        WHERE c.evaluation_run_id=agent_evaluation_results.evaluation_run_id
          AND c.case_id=agent_evaluation_results.case_id
          AND b.created_by=current_setting('app.user_id',true)
          AND b.status IN ('completed','cancelled') AND c.status IN ('completed','failed','unknown')
          AND 'local_grader'=ANY(c.assertion_kinds)
      )
  )$policy$,control_role);
  EXECUTE format($policy$CREATE POLICY evaluation_script_verdict_append ON agent_evaluation_script_verdicts
    FOR INSERT TO %I WITH CHECK (
      actor_user_id=current_setting('app.user_id',true)
      AND EXISTS (
        SELECT 1 FROM admin_evaluation_cell c JOIN agent_evaluation_runs b ON b.id=c.evaluation_run_id
        JOIN agent_evaluation_results r ON (r.evaluation_run_id,r.case_id)=(c.evaluation_run_id,c.case_id)
        WHERE c.evaluation_run_id=agent_evaluation_script_verdicts.evaluation_run_id
          AND c.case_id=agent_evaluation_script_verdicts.case_id
          AND b.created_by=agent_evaluation_script_verdicts.actor_user_id
          AND r.evidence_attempt_id=agent_evaluation_script_verdicts.attempt_id
          AND c.assertion_kinds[agent_evaluation_script_verdicts.assertion_index+1]='local_grader'
      )
  )$policy$,control_role);
  EXECUTE format($policy$CREATE POLICY evaluation_script_verdict_body ON agent_evaluation_script_verdicts
    FOR SELECT TO %I USING (EXISTS (
      SELECT 1 FROM admin_evaluation_cell c
      WHERE c.body_access AND c.evaluation_run_id=agent_evaluation_script_verdicts.evaluation_run_id
        AND c.case_id=agent_evaluation_script_verdicts.case_id
  ))$policy$,control_role);
END $$;
