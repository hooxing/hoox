SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  EXECUTE format('CREATE POLICY team_link_rollback_probe ON team_link_invitations FOR SELECT TO %I USING (true)',current_user);
END $$;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM team_link_invitations) THEN
    RAISE EXCEPTION '已生成团队邀请，不能回退此迁移';
  END IF;
END $$;
DROP POLICY team_link_directory_update_guard ON team_member_directory;
DROP POLICY team_link_directory_insert_guard ON team_member_directory;
DROP POLICY team_link_directory_restore ON team_member_directory;
DROP POLICY team_link_directory_insert ON team_member_directory;
DROP POLICY team_link_own_membership_update ON memberships;
DROP POLICY team_link_own_membership_insert ON memberships;
DROP TABLE team_link_invitation_acceptances;
DROP TABLE team_invitation_rate_limits;
DROP VIEW team_link_inviter_display;
DROP VIEW team_link_invitation_join_proof;
DROP TABLE team_link_invitations;
