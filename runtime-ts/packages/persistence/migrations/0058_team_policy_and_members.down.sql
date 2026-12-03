DROP VIEW admin_integration_team_admission;
DROP VIEW team_active_member_profiles;
DROP VIEW team_actor_creations;
DROP VIEW team_actor_policy;
DROP VIEW team_actor_personal_tenant;
DROP POLICY team_directory_self_leave ON team_member_directory;
DROP POLICY team_tenant_mutation_actor ON tenants;
DROP POLICY team_user_account_profile_projection ON user_accounts;
DROP POLICY team_tenant_creator_projection ON tenants;
DROP POLICY team_allowlist_actor_projection ON team_creator_allowlist;
DO $$
BEGIN
  EXECUTE format('REVOKE UPDATE(display_name,team_dissolved_at) ON tenants FROM %I',current_setting('app.team_coordinator_role'));
  EXECUTE format('REVOKE UPDATE(display_name) ON team_member_directory FROM %I',current_setting('app.team_coordinator_role'));
END $$;
DROP INDEX tenants_team_creator_active_idx;
ALTER TABLE tenants DROP CONSTRAINT tenants_team_lifecycle_shape,
                    DROP COLUMN team_creation_name,
                    DROP COLUMN team_dissolved_at;
