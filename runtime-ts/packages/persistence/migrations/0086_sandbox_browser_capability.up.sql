-- 为沙箱模板探活记录增加浏览器能力与实测内存结果，并校验可选 browserTemplateId 字段。

ALTER TABLE sandbox_profile_probes
  ADD COLUMN browser_ready boolean NOT NULL DEFAULT false,
  ADD COLUMN browser_memory_mb integer CHECK (
    browser_memory_mb IS NULL OR browser_memory_mb BETWEEN 0 AND 1048576
  ),
  ADD COLUMN failure_code text CHECK (
    failure_code IS NULL
    OR failure_code IN ('BROWSER_MEMORY_INSUFFICIENT', 'BROWSER_RUNTIME_UNAVAILABLE')
  );

ALTER TABLE sandbox_provider_profiles
  ADD CONSTRAINT sandbox_provider_profiles_browser_template_check CHECK (
    NOT (configuration->'policy' ? 'browserTemplateId') OR (
      jsonb_typeof(configuration->'policy'->'browserTemplateId') = 'string'
      AND length(btrim(configuration->'policy'->>'browserTemplateId')) BETWEEN 1 AND 255
    )
  );
