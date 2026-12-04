DO $$
DECLARE relation name;
BEGIN
  FOR relation IN SELECT tablename FROM pg_policies WHERE schemaname=current_schema()
    AND policyname='team_link_business_scope_guard'
  LOOP
    EXECUTE format('DROP POLICY team_link_business_scope_guard ON %I',relation);
  END LOOP;
END $$;

CREATE OR REPLACE VIEW team_actor_personal_tenant WITH (security_barrier=true) AS
SELECT id FROM tenants WHERE kind='personal' AND owner_user_id=NULLIF(current_setting('app.user_id',true),'');

CREATE OR REPLACE VIEW team_actor_creations WITH (security_barrier=true) AS
SELECT id,team_dissolved_at,COALESCE(team_creation_name,display_name) AS original_name
  FROM tenants WHERE kind='team' AND created_by_user_id=NULLIF(current_setting('app.user_id',true),'');

CREATE OR REPLACE VIEW team_active_member_profiles WITH (security_barrier=true) AS
SELECT account.user_id,account.display_name,account.email
  FROM user_accounts account
 WHERE EXISTS (
   SELECT 1 FROM memberships member
    WHERE member.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND member.user_id=account.user_id AND member.status='active'
 ) AND EXISTS (
   SELECT 1 FROM memberships actor JOIN tenants team ON team.id=actor.tenant_id AND team.kind='team'
    WHERE actor.tenant_id=NULLIF(current_setting('app.tenant_id',true),'')
      AND actor.user_id=NULLIF(current_setting('app.user_id',true),'') AND actor.status='active'
 );

DROP POLICY team_link_directory_read_guard ON team_member_directory;
DROP POLICY team_link_membership_read_guard ON memberships;
DROP POLICY team_link_tenant_mutation_guard ON tenants;
DROP POLICY team_link_tenant_read ON tenants;
DROP VIEW team_link_member_totals;
DROP VIEW team_link_scope_proof;
