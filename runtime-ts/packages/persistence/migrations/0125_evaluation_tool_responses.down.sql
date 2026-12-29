SET LOCAL lock_timeout = '5s';

DROP VIEW runtime_evaluation_tool_responses,admin_evaluation_cell_tool_responses,admin_evaluation_case_tool_responses;
ALTER TABLE agent_evaluation_cases DROP COLUMN tool_responses;
