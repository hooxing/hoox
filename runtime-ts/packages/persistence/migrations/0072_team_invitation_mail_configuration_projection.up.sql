SET LOCAL lock_timeout = '5s';

-- 运营者仅可读取配置是否齐备，不可读取任何身份设置正文或加密凭据。
CREATE VIEW feature_team_invitation_mail_configuration WITH (security_barrier=true) AS
SELECT COALESCE((
  SELECT NULLIF(credential.configuration->>'smtpHost','') IS NOT NULL
     AND NULLIF(credential.configuration->>'smtpUsername','') IS NOT NULL
     AND NULLIF(credential.configuration->>'emailFromAddress','') IS NOT NULL
     AND credential.configuration->'smtpPasswordConfigured' = 'true'::jsonb
    FROM identity_auth_configuration credential WHERE credential.singleton='global'
),false) AS configured
WHERE EXISTS (
  SELECT 1 FROM platform_control_operators actor
   WHERE actor.user_id=NULLIF(current_setting('app.user_id',true),'')
     AND actor.role IN ('admin','operator') AND actor.status='active'
);
DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON feature_team_invitation_mail_configuration TO %I',current_setting('app.admin_control_role'));
END $$;
