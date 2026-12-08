ALTER TABLE sandbox_provider_profiles
  DROP CONSTRAINT IF EXISTS sandbox_provider_profiles_browser_template_check;

ALTER TABLE sandbox_profile_probes
  DROP COLUMN IF EXISTS failure_code,
  DROP COLUMN IF EXISTS browser_memory_mb,
  DROP COLUMN IF EXISTS browser_ready;
