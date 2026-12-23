SET LOCAL lock_timeout = '5s';
ALTER TABLE agent_evaluation_runs ADD COLUMN sample_group_id text;
CREATE INDEX agent_evaluation_runs_sample_group_idx
  ON agent_evaluation_runs(suite_id,sample_group_id)
  WHERE sample_group_id IS NOT NULL;
