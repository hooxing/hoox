SET LOCAL lock_timeout = '5s';

CREATE TABLE agent_evaluation_gates (
  definition_id text NOT NULL REFERENCES agent_definitions(id) ON DELETE RESTRICT,
  suite_id text NOT NULL REFERENCES agent_evaluation_suites(id) ON DELETE RESTRICT,
  minimum_pass_rate_bps integer NOT NULL CHECK (minimum_pass_rate_bps BETWEEN 0 AND 10000),
  mode text NOT NULL CHECK (mode IN ('block','warn')),
  updated_by text NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (definition_id,suite_id)
);
CREATE INDEX agent_evaluation_gates_suite_idx ON agent_evaluation_gates(suite_id,definition_id);
CREATE INDEX agent_evaluation_runs_gate_lookup_idx ON agent_evaluation_runs
  (suite_id,definition_id,revision_id,suite_version,finished_at DESC,id DESC);
ALTER TABLE agent_evaluation_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_evaluation_gates FORCE ROW LEVEL SECURITY;

ALTER TABLE agent_definition_audits
  DROP CONSTRAINT agent_definition_audits_action_check,
  ADD COLUMN evaluation_gate_details jsonb,
  ADD CONSTRAINT agent_definition_audits_action_check CHECK (
    action IN ('created','published','disabled','revoked','availability_changed','imported','exported','evaluation_gates_changed')),
  ADD CONSTRAINT agent_definition_audits_gate_details_check CHECK (
    CASE WHEN action='evaluation_gates_changed' THEN revision_id IS NULL AND evaluation_gate_details IS NOT NULL
           AND jsonb_typeof(evaluation_gate_details)='object' AND evaluation_gate_details ?& ARRAY['before','after']
           AND jsonb_typeof(evaluation_gate_details->'before')='array' AND jsonb_typeof(evaluation_gate_details->'after')='array'
         WHEN action='published' AND evaluation_gate_details IS NOT NULL THEN revision_id IS NOT NULL
           AND jsonb_typeof(evaluation_gate_details)='array'
         ELSE evaluation_gate_details IS NULL END);

DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
  active_admin text := $guard$EXISTS (
    SELECT 1 FROM platform_control_operators actor JOIN user_accounts account USING (user_id)
    WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
      AND actor.role='admin' AND actor.status='active' AND account.status='active'
  )$guard$;
BEGIN
  EXECUTE format('GRANT SELECT,INSERT,DELETE ON agent_evaluation_gates TO %I',control_role);
  EXECUTE format($policy$CREATE POLICY evaluation_gates_read ON agent_evaluation_gates FOR SELECT TO %I USING (
    EXISTS (SELECT 1 FROM platform_control_operators actor WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
      AND actor.status='active' AND actor.role IN ('admin','operator')))$policy$,control_role);
  EXECUTE format('CREATE POLICY evaluation_gates_insert ON agent_evaluation_gates FOR INSERT TO %I WITH CHECK (%s AND updated_by=current_setting(''app.user_id'',true))',control_role,active_admin);
  EXECUTE format('CREATE POLICY evaluation_gates_delete ON agent_evaluation_gates FOR DELETE TO %I USING (%s)',control_role,active_admin);
  EXECUTE format('CREATE POLICY agent_gates_audit_write ON agent_definition_audits AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (action<>''evaluation_gates_changed'' OR (%s AND actor_user_id=current_setting(''app.user_id'',true)))',control_role,active_admin);
END $$;
