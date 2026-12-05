import { describe, expect, it } from "vitest";
import {
  createPersonalTenant,
  createUser,
  DomainError,
  isoTimestamp,
  membershipId,
  rehydrateMembership,
  rehydrateTenant,
  rehydrateThread,
  tenantId,
  threadId,
  userId,
} from "./index.js";

const createdAt = isoTimestamp("2026-08-09T00:00:00.000Z");

describe("团队身份领域", () => {
  it("团队快照规范化名称，并拒绝空名或超过 200 字符的名称", () => {
    const owner = createUser(userId("user_owner"), createdAt);
    const snapshot = {
      id: tenantId("tenant_team"),
      kind: "team",
      displayName: "  产品团队  ",
      createdByUserId: owner.id,
      createdAt,
    };

    expect(rehydrateTenant(snapshot, owner)).toMatchObject({
      kind: "team",
      displayName: "产品团队",
    });
    expect(() => rehydrateTenant({ ...snapshot, displayName: "   " }, owner)).toThrow(DomainError);
    expect(() => rehydrateTenant({ ...snapshot, displayName: "团".repeat(201) }, owner)).toThrow(
      DomainError,
    );
  });

  it("成员快照保留个人租户与集成身份的既有反序列化规则", () => {
    const owner = createUser(userId("user_personal_owner"), createdAt);
    const integration = createUser(userId("user_personal_integration"), createdAt, "integration");
    const { tenant } = createPersonalTenant({
      id: tenantId("tenant_personal_integration"),
      ownerMembershipId: membershipId("membership_personal_owner"),
      owner,
      createdAt,
    });
    const snapshot = {
      id: membershipId("membership_personal_integration"),
      tenantId: tenant.id,
      userId: integration.id,
      role: "member",
      status: "active",
      createdAt,
    };

    expect(rehydrateMembership(snapshot, tenant, integration).role).toBe("member");
    expect(() => rehydrateMembership({ ...snapshot, role: "admin" }, tenant, integration)).toThrow(
      DomainError,
    );
  });

  it("成员退出后仍可反序列化其创建但归团队所有的任务", () => {
    const owner = createUser(userId("user_owner"), createdAt);
    const creator = createUser(userId("user_creator"), createdAt);
    const team = rehydrateTenant(
      {
        id: tenantId("tenant_team"),
        kind: "team",
        displayName: "产品团队",
        createdByUserId: owner.id,
        createdAt,
      },
      owner,
    );
    const revokedCreator = rehydrateMembership(
      {
        id: membershipId("membership_creator"),
        tenantId: team.id,
        userId: creator.id,
        role: "member",
        status: "revoked",
        createdAt,
      },
      team,
      creator,
    );

    const thread = rehydrateThread(
      {
        id: threadId("thread_team_owned"),
        tenantId: team.id,
        createdByUserId: creator.id,
        title: "团队发布计划",
        status: "active",
        createdAt,
        updatedAt: createdAt,
      },
      team,
      creator,
      revokedCreator,
    );

    expect(thread.createdByUserId).toBe(creator.id);
  });
});
