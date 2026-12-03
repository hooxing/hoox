import { tenantId, userId } from "@hoox/domain";
import type { TeamInvitationPort } from "@hoox/persistence/postgres";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerHttpMiddleware } from "../http-middleware.js";
import type { AuthenticateSelectedTenant } from "../request-auth.js";
import { ApiFailure } from "../service.js";
import { registerTeamInvitationRoutes } from "./team-invitations.js";

const actorId = userId("user_team_inviter");
const teamId = tenantId("tenant_team_invitation");
const token = Buffer.alloc(32, 42).toString("base64url");

function fixture() {
  const invite = {
    id: "invitation_creative",
    kind: "link",
    status: "active",
    role: "member",
    createdAt: "2099-07-26T08:00:00.000Z",
    expiresAt: "2099-08-02T08:00:00.000Z",
  } as const;
  const app = Fastify({
    serializerOpts: { ajv: { formats: { "hoox-iso-utc-timestamp-v1": true } } },
  });
  registerHttpMiddleware(app);
  const repository = {
    createLink: vi
      .fn<TeamInvitationPort["createLink"]>()
      .mockResolvedValueOnce({ outcome: "succeeded", value: { invitation: invite, token } })
      .mockResolvedValueOnce({ outcome: "replayed", value: { invitation: invite, token: null } }),
    list: vi
      .fn<TeamInvitationPort["list"]>()
      .mockResolvedValue({ outcome: "succeeded", value: { items: [invite], nextCursor: null } }),
    revoke: vi
      .fn<TeamInvitationPort["revoke"]>()
      .mockResolvedValue({ outcome: "succeeded", value: { revoked: true } }),
    preview: vi
      .fn<TeamInvitationPort["preview"]>()
      .mockResolvedValue({ outcome: "team_invitation_expired" }),
    accept: vi.fn<TeamInvitationPort["accept"]>().mockResolvedValue({ outcome: "not_found" }),
  };
  const auth = vi.fn<AuthenticateSelectedTenant>().mockResolvedValue({
    principal: { userId: actorId },
    scope: { tenantId: teamId, userId: actorId },
    tenant: { tenant: { kind: "team", id: teamId } },
  } as Awaited<ReturnType<AuthenticateSelectedTenant>>);
  registerTeamInvitationRoutes(app, repository, auth, async (request) => {
    if (request.headers.authorization !== "Bearer invited-account")
      throw new ApiFailure("unauthorized");
    return actorId;
  });
  return { app, auth, repository };
}

describe("团队共享邀请 HTTP 边界", () => {
  it("首次生成返回 201 与令牌，幂等重放返回 200，列表和缓存不暴露令牌", async () => {
    const { app, auth, repository } = fixture();
    try {
      const input = {
        method: "POST",
        url: `/v1/teams/${teamId}/invitations`,
        headers: { "idempotency-key": "invite_command_01" },
        payload: { role: "member" },
      } as const;
      const created = await app.inject(input);
      expect(created.statusCode).toBe(201);
      expect(created.headers["cache-control"]).toBe("no-store");
      expect(created.headers["referrer-policy"]).toBe("no-referrer");
      expect(created.json().data.token).toBe(token);
      expect(auth).toHaveBeenCalledWith(expect.anything(), teamId);
      expect(repository.createLink).toHaveBeenCalledWith({
        scope: { tenantId: teamId, userId: actorId },
        role: "member",
        commandId: "invite_command_01",
      });
      const replay = await app.inject(input);
      expect(replay.statusCode).toBe(200);
      expect(replay.json().data.token).toBeNull();
      const list = await app.inject({ method: "GET", url: input.url });
      expect(list.json().data).toMatchObject({
        items: [{ id: "invitation_creative" }],
        nextCursor: null,
      });
      expect(list.body).not.toContain(token);
    } finally {
      await app.close();
    }
  });

  it("登录后按令牌预览与接受，不使用选中的团队，不回显证明或混淆不存在与过期", async () => {
    const { app, auth, repository } = fixture();
    try {
      const preview = {
        method: "POST",
        url: "/v1/team-invitations/preview",
        payload: { token },
      } as const;
      const noIdentity = await app.inject(preview);
      expect(noIdentity.statusCode).toBe(401);
      expect(repository.preview).not.toHaveBeenCalled();
      const headers = { authorization: "Bearer invited-account", "x-tenant-id": "another_tenant" };
      const expired = await app.inject({ ...preview, headers });
      expect(expired.statusCode).toBe(410);
      expect(expired.json().error.code).toBe("TEAM_INVITATION_EXPIRED");
      expect(expired.headers["cache-control"]).toBe("no-store");
      expect(expired.body).not.toContain(token);
      expect(repository.preview).toHaveBeenCalledWith({ actorUserId: actorId, proof: { token } });
      const absent = await app.inject({ ...preview, url: "/v1/team-invitations/accept", headers });
      expect(absent.statusCode).toBe(404);
      expect(absent.json().error.code).toBe("NOT_FOUND");
      expect(auth).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
