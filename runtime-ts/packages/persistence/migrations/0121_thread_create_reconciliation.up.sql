ALTER TABLE sandbox_lifecycle_effects
  ADD COLUMN create_request_id uuid,
  ADD COLUMN create_registry_id text,
  ADD COLUMN create_version text,
  ADD CONSTRAINT sandbox_create_identity CHECK (
    (create_request_id IS NULL AND create_registry_id IS NULL AND create_version IS NULL)
    OR (effect_kind='create' AND attempt_id IS NOT NULL AND create_request_id IS NOT NULL
        AND create_registry_id IS NOT NULL AND create_version IS NOT NULL)),
  DROP CONSTRAINT sandbox_lifecycle_effects_state_check,
  ADD CONSTRAINT sandbox_lifecycle_effects_state_check CHECK (state IN (
    'pending','started','succeeded','failed_not_applied','unknown',
    'cleanup_confirmed','cleanup_multiple','cleanup_identity','cleanup_configuration',
    'cleanup_authentication','cleanup_in_use','cleanup_exhausted','cleanup_deadline')),
  DROP CONSTRAINT sandbox_lifecycle_effect_state_shape_check,
  ADD CONSTRAINT sandbox_lifecycle_effect_state_shape_check CHECK (
    (state='pending' AND remote_call_started_at IS NULL AND completed_at IS NULL)
    OR (state='started' AND completed_at IS NULL)
    OR (state IN ('succeeded','failed_not_applied','unknown') AND completed_at IS NOT NULL)
    OR (create_request_id IS NOT NULL AND completed_at IS NOT NULL AND state IN (
      'cleanup_confirmed','cleanup_multiple','cleanup_identity','cleanup_configuration',
      'cleanup_authentication','cleanup_in_use','cleanup_exhausted','cleanup_deadline')));

CREATE UNIQUE INDEX sandbox_create_request_idx ON sandbox_lifecycle_effects(create_request_id)
  WHERE create_request_id IS NOT NULL;
CREATE INDEX sandbox_create_pending_idx ON sandbox_lifecycle_effects(tenant_id,created_at)
  WHERE create_request_id IS NOT NULL AND state IN ('started','unknown');
