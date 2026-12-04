CREATE OR REPLACE VIEW public_branding WITH (security_barrier=true) AS
SELECT jsonb_build_object('productName',configuration->'productName','logoDataUrl',configuration->'logoDataUrl',
  'primaryColor',configuration->'primaryColor','footerLinks',configuration->'footerLinks',
  'hiddenModules',configuration->'hiddenModules') AS configuration
FROM platform_branding;
