DO $$
DECLARE control_role text := current_setting('app.admin_control_role');
BEGIN
  EXECUTE format($policy$CREATE POLICY agent_bound_gate_publication ON agent_definition_audits
    AS RESTRICTIVE FOR INSERT TO %I WITH CHECK (action<>'published' OR (
      SELECT CASE WHEN count(*)=0 THEN true
        WHEN evaluation_gate_evidence_version=1 THEN jsonb_array_length(evaluation_gate_details)=count(*)
        ELSE false END
      FROM agent_evaluation_gates g WHERE g.definition_id=agent_definition_audits.definition_id
    ))$policy$,control_role);
END $$;
