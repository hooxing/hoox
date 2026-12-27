ALTER TABLE sandbox_lifecycle_effects ADD CONSTRAINT sandbox_create_no_pending CHECK (
  create_request_id IS NULL OR state IN ('succeeded','failed_not_applied'));
ALTER TABLE sandbox_lifecycle_effects
  DROP CONSTRAINT sandbox_lifecycle_effect_state_shape_check,
  DROP CONSTRAINT sandbox_lifecycle_effects_state_check,
  ADD CONSTRAINT sandbox_lifecycle_effects_state_check CHECK (
    state IN ('pending','started','succeeded','failed_not_applied','unknown')),
  ADD CONSTRAINT sandbox_lifecycle_effect_state_shape_check CHECK (
    (state='pending' AND remote_call_started_at IS NULL AND completed_at IS NULL)
    OR (state='started' AND completed_at IS NULL)
    OR (state IN ('succeeded','failed_not_applied','unknown') AND completed_at IS NOT NULL)),
  DROP COLUMN create_request_id, DROP COLUMN create_registry_id, DROP COLUMN create_version;
