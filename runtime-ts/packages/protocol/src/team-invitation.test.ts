import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import { createErrorEnvelope } from "./envelopes.js";
import {
  CreateTeamLinkInvitationRequestSchema,
  CreateTeamLinkInvitationResultSchema,
  TeamInvitationDtoSchema,
  TeamInvitationProofSchema,
  TeamInvitationTokenSchema,
} from "./team-invitation.js";
import { TeamCapabilitiesSchema, TeamMemberDtoSchema } from "./team.js";
import {
  AdminUserAppFeatureSettingsSchema,
  SaveUserAppFeatureSettingsRequestSchema,
  UserAppFeaturesSchema,
} from "./user-app.js";

const features = {
  teams: true,
  personalization: true,
  cloudDrive: true,
  scheduledTasks: true,
  skillCenter: true,
};
const policy = {
  creationMode: "all",
  creatorUserIds: [],
  maxTeamsPerCreator: 3,
  maxMembersPerTeam: null,
};
const invitation = {
  id: "invite_sales",
  kind: "link",
  role: "member",
  status: "active",
  createdAt: "2026-12-02T14:00:00Z",
  expiresAt: "2026-12-09T14:00:00Z",
};

describe("团队联调契约", () => {
  it("公开开关和个人能力只接受窄投影，拒绝管理策略和 SMTP 参数", () => {
    expect(Value.Check(UserAppFeaturesSchema, features)).toBe(true);
    expect(Value.Check(UserAppFeaturesSchema, { ...features, team: policy })).toBe(false);
    const capabilities = {
      creation: { canCreate: false, reason: "TEAM_CREATION_LIMIT_REACHED" },
      limits: { maxTeamsPerCreator: 0, maxMembersPerTeam: null },
      emailInvitesAvailable: false,
    };
    expect(Value.Check(TeamCapabilitiesSchema, capabilities)).toBe(true);
    expect(Value.Check(TeamCapabilitiesSchema, { ...capabilities, limits: policy })).toBe(false);
    expect(
      Value.Check(TeamCapabilitiesSchema, { ...capabilities, creation: { canCreate: false } }),
    ).toBe(false);
    const adminSettings = {
      generation: 0,
      features,
      team: policy,
      mail: { configured: false, configurationPath: "/user-app?tab=auth" },
    };
    expect(Value.Check(AdminUserAppFeatureSettingsSchema, adminSettings)).toBe(true);
    expect(
      Value.Check(AdminUserAppFeatureSettingsSchema, {
        ...adminSettings,
        mail: { ...adminSettings.mail, smtpHost: "example.invalid" },
      }),
    ).toBe(false);
  });

  it("策略更新检查代数、名单重复及配额边界", () => {
    const request = {
      requestId: "update_policy_01",
      expectedGeneration: 0,
      features,
      team: policy,
    };
    expect(Value.Check(SaveUserAppFeatureSettingsRequestSchema, request)).toBe(true);
    for (const patch of [
      { creatorUserIds: ["user_nora", "user_nora"] },
      { creationMode: "admin_only" },
      { maxTeamsPerCreator: -1 },
      { maxTeamsPerCreator: 101 },
      { maxMembersPerTeam: 0 },
      { maxMembersPerTeam: 1.5 },
      { maxMembersPerTeam: 10001 },
    ]) {
      expect(
        Value.Check(SaveUserAppFeatureSettingsRequestSchema, {
          ...request,
          team: { ...policy, ...patch },
        }),
      ).toBe(false);
    }
    expect(
      Value.Check(SaveUserAppFeatureSettingsRequestSchema, {
        ...request,
        expectedGeneration: 2147483647,
      }),
    ).toBe(false);
  });

  it("普通链接的接受不改变邀请状态，列表不能含 token，邮件列表不能含未脱敏邮箱字段", () => {
    const token = "A".repeat(43);
    expect(Value.Check(TeamInvitationDtoSchema, invitation)).toBe(true);
    expect(Value.Check(TeamInvitationDtoSchema, { ...invitation, status: "accepted" })).toBe(false);
    expect(Value.Check(TeamInvitationDtoSchema, { ...invitation, token })).toBe(false);
    const email = {
      ...invitation,
      kind: "email",
      status: "accepted",
      maskedEmail: "n***@example.invalid",
      deliveryStatus: "sent",
    };
    expect(Value.Check(TeamInvitationDtoSchema, email)).toBe(true);
    expect(Value.Check(TeamInvitationDtoSchema, { ...email, email: "nora@example.invalid" })).toBe(
      false,
    );
    expect(Value.Check(CreateTeamLinkInvitationResultSchema, { invitation, token })).toBe(true);
    expect(Value.Check(CreateTeamLinkInvitationResultSchema, { invitation, token: null })).toBe(
      true,
    );
  });

  it("邀请凭证互斥，不能传入目标租户或修改角色和期限", () => {
    const token = "A".repeat(43);
    expect(Value.Check(TeamInvitationProofSchema, { token })).toBe(true);
    expect(Value.Check(TeamInvitationProofSchema, { inviteId: invitation.id })).toBe(true);
    expect(Value.Check(TeamInvitationProofSchema, { token, inviteId: invitation.id })).toBe(false);
    expect(Value.Check(TeamInvitationProofSchema, { token, teamId: "team_sales" })).toBe(false);
    expect(Value.Check(TeamInvitationTokenSchema, `${"A".repeat(42)}B`)).toBe(false);
    expect(Value.Check(CreateTeamLinkInvitationRequestSchema, { role: "owner" })).toBe(false);
    expect(
      Value.Check(CreateTeamLinkInvitationRequestSchema, {
        role: "member",
        expiresAt: invitation.expiresAt,
      }),
    ).toBe(false);
  });

  it("成员资料兼容旧投影并支持缺失资料，失败保持稳定错误码", () => {
    const member = {
      membershipId: "membership_01",
      userId: "user_nora",
      role: "member",
      joinedAt: invitation.createdAt,
    };
    expect(Value.Check(TeamMemberDtoSchema, member)).toBe(true);
    expect(
      Value.Check(TeamMemberDtoSchema, {
        ...member,
        displayName: "诺拉",
        email: "nora@example.invalid",
        avatarRef: null,
      }),
    ).toBe(true);
    expect(Value.Check(TeamMemberDtoSchema, { ...member, emailVerified: true })).toBe(false);
    expect(
      createErrorEnvelope("request_01", { kind: "team_invitation_revoked" }).error,
    ).toMatchObject({ code: "TEAM_INVITATION_REVOKED", retryable: false });
  });
});
