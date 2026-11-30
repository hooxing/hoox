SET LOCAL lock_timeout = '5s';

-- 参数证据不可从已持久化的事件恢复。先按留存策略排空，再撤除取证结构。
LOCK TABLE evaluation_tool_argument_evidence IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM evaluation_tool_argument_evidence) THEN
    RAISE EXCEPTION '尚有评测工具参数证据，不能撤除结果投影迁移';
  END IF;
END $$;
DROP VIEW admin_evaluation_selected_run_usage;
DROP VIEW admin_evaluation_argument_review,admin_evaluation_cell_events,admin_evaluation_cell_attempts,admin_evaluation_cell_snapshot,admin_evaluation_cell;
DROP VIEW expired_evaluation_argument_evidence;
DROP TABLE evaluation_tool_argument_evidence;
DROP VIEW admin_evaluation_reviewer_differences,admin_evaluation_matrix_cells;
DROP POLICY evaluation_matrix_batches_owner ON agent_evaluation_runs;
DROP POLICY evaluation_matrix_results_owner ON agent_evaluation_results;
