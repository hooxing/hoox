CREATE OR REPLACE VIEW public_branding WITH (security_barrier=true) AS
SELECT jsonb_build_object('productName',configuration->'productName','logoDataUrl',configuration->'logoDataUrl',
  'primaryColor',configuration->'primaryColor','footerLinks',configuration->'footerLinks',
  'hiddenModules',legacy.hidden || COALESCE((
    SELECT jsonb_agg(mapped.module ORDER BY mapped.ordinal)
      FROM (VALUES (1,'team_spaces',settings.teams),(2,'history_files',settings.cloud_drive),
                   (3,'skills',settings.skill_center),(4,'automations',settings.scheduled_tasks)) mapped(ordinal,module,enabled)
     WHERE NOT mapped.enabled AND NOT (legacy.hidden ? mapped.module)
  ),'[]'::jsonb)) AS configuration
FROM platform_branding CROSS JOIN user_app_feature_settings settings
CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(configuration->'hiddenModules')='array'
  THEN configuration->'hiddenModules' ELSE '[]'::jsonb END AS hidden) legacy;
