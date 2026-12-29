DO $$ DECLARE
  runtime_role text := current_setting('app.runtime_role');
BEGIN
  EXECUTE format($policy$
    CREATE POLICY evaluation_arguments_configured_write ON evaluation_tool_argument_evidence
      FOR INSERT TO %I WITH CHECK (
        EXISTS (SELECT 1 FROM runtime_evaluation_tool_responses config
          WHERE config.tenant_id=evaluation_tool_argument_evidence.tenant_id
            AND config.run_id=evaluation_tool_argument_evidence.run_id
            AND config.tool_responses @> jsonb_build_array(jsonb_build_object('toolName',evaluation_tool_argument_evidence.tool_name)))
        AND EXISTS (SELECT 1 FROM execution_attempts a
          WHERE a.tenant_id=evaluation_tool_argument_evidence.tenant_id
            AND a.run_id=evaluation_tool_argument_evidence.run_id AND a.attempt_id=evaluation_tool_argument_evidence.attempt_id)
        AND EXISTS (SELECT 1 FROM effect_invocations i
          WHERE i.tenant_id=evaluation_tool_argument_evidence.tenant_id AND i.attempt_id=evaluation_tool_argument_evidence.attempt_id
            AND i.call_id=evaluation_tool_argument_evidence.call_id AND i.tool_name=evaluation_tool_argument_evidence.tool_name)
        AND EXISTS (SELECT 1 FROM run_events e
          WHERE e.tenant_id=evaluation_tool_argument_evidence.tenant_id AND e.attempt_id=evaluation_tool_argument_evidence.attempt_id
            AND e.sequence=evaluation_tool_argument_evidence.event_sequence AND e.kind='agent_event' AND e.payload->>'type'='tool.started'
            AND e.payload->>'callId'=evaluation_tool_argument_evidence.call_id AND e.payload->>'name'=evaluation_tool_argument_evidence.tool_name)
      )
  $policy$,runtime_role);
END $$;
