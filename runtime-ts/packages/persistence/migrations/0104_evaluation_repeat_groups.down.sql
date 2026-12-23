SET LOCAL lock_timeout = '5s';
ALTER TABLE agent_evaluation_runs ADD CONSTRAINT evaluation_samples_down_empty CHECK (sample_group_id IS NULL);
ALTER TABLE agent_evaluation_runs DROP COLUMN sample_group_id;
