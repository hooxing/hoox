import { userId } from "@hoox/domain";
import type { AuthContextResolver } from "@hoox/identity/auth";
import {
  PgSkillPublicationAuthorization,
  PgSkillPublicationRepository,
} from "@hoox/persistence/admin";
import { SkillPublicationService, SkillServiceError } from "@hoox/skill";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerSkillNamespaceRoutes } from "./skill-namespace-routes.js";

const actorId = userId("user_skill_admin");

function fixture(names?: Parameters<typeof registerSkillNamespaceRoutes>[1]["names"]) {
  const auth: AuthContextResolver = {
    async resolve({ authorization }) {
      return authorization === "Bearer valid" ? { userId: actorId } : undefined;
    },
  };
  const publications = {
    publicationAccess: vi.fn(async () => ({
      role: "publisher" as const,
      namespaces: ["team-tools"],
    })),
    listNamespaces: vi.fn(async () => []),
    createNamespace: vi.fn(async () => undefined),
    grantNamespace: vi.fn(async () => undefined),
    revokeNamespace: vi.fn(async () => undefined),
  };
  const app = Fastify();
  registerSkillNamespaceRoutes(app, { auth, publications, ...(names ? { names } : {}) });
  return { app, publications };
}

describe("Skill 命名空间管理路由", () => {
  it("返回发布者权限且命名空间管理写操作由领域服务授权", async () => {
    const { app, publications } = fixture();
    const access = await app.inject({
      method: "GET",
      url: "/v1/admin/control/skill-publication-access",
      headers: { authorization: "Bearer valid" },
    });
    expect(access.statusCode).toBe(200);
    expect(access.json().data).toEqual({ role: "publisher", namespaces: ["team-tools"] });

    const grant = await app.inject({
      method: "POST",
      url: "/v1/admin/control/skill-namespaces/team-tools/publishers",
      headers: { authorization: "Bearer valid" },
      payload: { userId: "user_publisher" },
    });
    expect(grant.statusCode).toBe(200);
    expect(publications.grantNamespace).toHaveBeenCalledWith(
      actorId,
      "team-tools",
      userId("user_publisher"),
    );
    await app.close();
  });

  it("命名空间列表按后台读取的数组格式返回", async () => {
    const { app, publications } = fixture();
    const namespace = {
      namespace: "team-tools",
      createdBy: actorId,
      createdAt: "2026-12-01T00:00:00.000Z",
      publishers: [
        {
          userId: userId("user_publisher"),
          grantedBy: actorId,
          grantedAt: "2026-12-02T00:00:00.000Z",
        },
      ],
    };
    for (const listed of [[], [namespace]]) {
      publications.listNamespaces.mockResolvedValueOnce(listed as never);
      const response = await app.inject({
        method: "GET",
        url: "/v1/admin/control/skill-namespaces",
        headers: { authorization: "Bearer valid" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data).toEqual(listed);
    }
    await app.close();
  });

  it("发布者姓名按访问者身份读取，读不到姓名的发布者不带该字段", async () => {
    const resolveDisplayNames = vi.fn(async () => new Map([["user_named", "欧阳慕容若曦"]]));
    const { app, publications } = fixture({ resolveDisplayNames });
    const grant = (id: string) => ({
      userId: userId(id),
      grantedBy: actorId,
      grantedAt: "2026-12-02T00:00:00.000Z",
    });
    const namespace = (name: string, publishers: string[]) => ({
      namespace: name,
      createdBy: actorId,
      createdAt: "2026-12-01T00:00:00.000Z",
      publishers: publishers.map(grant),
    });
    publications.listNamespaces.mockResolvedValueOnce([
      namespace("docs-tools", ["user_named"]),
      namespace("team-tools", ["user_named", "user_hidden"]),
    ] as never);
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid" },
    });
    expect(resolveDisplayNames).toHaveBeenCalledWith(actorId, ["user_named", "user_hidden"]);
    const named = { ...grant("user_named"), displayName: "欧阳慕容若曦" };
    expect(response.json().data).toEqual([
      { ...namespace("docs-tools", []), publishers: [named] },
      { ...namespace("team-tools", []), publishers: [named, grant("user_hidden")] },
    ]);
    await app.close();
  });

  it("未认证和越权主体不会泄露命名空间资源", async () => {
    const { app, publications } = fixture();
    const missingAuth = await app.inject({
      method: "GET",
      url: "/v1/admin/control/skill-namespaces",
    });
    expect(missingAuth.statusCode).toBe(401);
    publications.listNamespaces.mockRejectedValueOnce(new SkillServiceError("NOT_FOUND", "hidden"));
    const denied = await app.inject({
      method: "GET",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid" },
    });
    expect(denied.statusCode).toBe(404);
    expect(denied.json().error.message).toBe("请求的资源不存在");
    await app.close();
  });

  it("依赖不可用返回可重试的 503，且不暴露底层错误文本", async () => {
    const { app, publications } = fixture();
    publications.listNamespaces.mockRejectedValueOnce(
      new SkillServiceError("DEPENDENCY_UNAVAILABLE", "postgres://user:secret@db/hoox"),
    );
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toEqual({
      code: "DEPENDENCY_UNAVAILABLE",
      message: "依赖服务暂时不可用",
      retryable: true,
    });
    expect(response.body).not.toContain("secret");
    await app.close();
  });

  it("创建命名空间的写事务 COMMIT 断开时返回不可重试的 500", async () => {
    let wroteNamespace = false;
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("FROM platform_skill_operators"))
        return { rows: [{ role: "admin" }], rowCount: 1 };
      if (sql.startsWith("INSERT INTO skill_namespaces")) wroteNamespace = true;
      if (sql === "COMMIT" && wroteNamespace) {
        throw Object.assign(new Error("内部连接诊断"), { code: "ECONNRESET" });
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = { connect: async () => ({ query, release: vi.fn() }) } as never;
    const repository = new PgSkillPublicationRepository(pool, {
      read: vi.fn(),
      publishPackage: vi.fn(),
    });
    const app = Fastify();
    registerSkillNamespaceRoutes(app, {
      auth: { resolve: async () => ({ userId: actorId }) },
      publications: new SkillPublicationService(
        new PgSkillPublicationAuthorization(pool),
        repository,
      ),
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/admin/control/skill-namespaces",
        headers: { authorization: "Bearer valid" },
        payload: { namespace: "team-tools" },
      });
      expect(response.statusCode).toBe(500);
      expect(response.json().error).toMatchObject({
        code: "TRANSACTION_OUTCOME_UNKNOWN",
        retryable: false,
      });
      expect(response.body).not.toContain("内部连接诊断");
      expect(wroteNamespace).toBe(true);
      expect(query.mock.calls.at(-1)).toEqual(["COMMIT"]);
    } finally {
      await app.close();
    }
  });

  it("不支持的请求媒体类型返回 415，不进入领域服务", async () => {
    const { app, publications } = fixture();
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid", "content-type": "application/xml" },
      payload: "<namespace>team-tools</namespace>",
    });
    expect(response.statusCode).toBe(415);
    expect(response.json().error).toEqual({
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "不支持的媒体类型",
      retryable: false,
    });
    expect(publications.createNamespace).not.toHaveBeenCalled();
    await app.close();
  });

  it("Content-Length 与正文不一致返回 400，而不是 500", async () => {
    const { app, publications } = fixture();
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/control/skill-namespaces",
      headers: {
        authorization: "Bearer valid",
        "content-type": "application/json",
        "content-length": "3",
      },
      payload: JSON.stringify({ namespace: "team-tools" }),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("INVALID_REQUEST");
    expect(publications.createNamespace).not.toHaveBeenCalled();
    await app.close();
  });

  it("非法 JSON、字段校验失败与超大正文返回 400，而不是 500", async () => {
    const { app, publications } = fixture();
    const malformed = await app.inject({
      method: "POST",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid", "content-type": "application/json" },
      payload: "{not-json",
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe("INVALID_REQUEST");

    const invalidField = await app.inject({
      method: "POST",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid" },
      payload: { namespace: "" },
    });
    expect(invalidField.statusCode).toBe(400);
    expect(invalidField.json().error.code).toBe("INVALID_REQUEST");

    const oversized = await app.inject({
      method: "POST",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid", "content-type": "application/json" },
      payload: JSON.stringify({ namespace: "x".repeat(2 * 1024 * 1024) }),
    });
    expect(oversized.statusCode).toBe(400);
    expect(oversized.json().error.code).toBe("INVALID_REQUEST");
    expect(publications.createNamespace).not.toHaveBeenCalled();
    await app.close();
  });

  it("未知内部错误仍返回不可重试的 500 且不泄露原始消息", async () => {
    const { app, publications } = fixture();
    publications.listNamespaces.mockRejectedValueOnce(new Error("secret-canary internal detail"));
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/control/skill-namespaces",
      headers: { authorization: "Bearer valid" },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json().error).toEqual({
      code: "INTERNAL",
      message: expect.any(String),
      retryable: false,
    });
    expect(response.body).not.toContain("secret-canary");
    await app.close();
  });
});
