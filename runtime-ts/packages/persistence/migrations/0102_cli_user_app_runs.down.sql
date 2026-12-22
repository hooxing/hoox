SET LOCAL lock_timeout = '5s';

DROP VIEW admin_cli_user_app_runs;
DROP VIEW admin_user_app_run_origins;
DROP INDEX run_agent_snapshots_user_app_definition_idx;
ALTER TABLE run_screening_batches DROP COLUMN cli_user_app_only;
