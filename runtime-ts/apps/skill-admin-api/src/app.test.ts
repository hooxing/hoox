import { isoTimestamp, type UserId, userId } from "@hoox/domain";
import type { AuthContextResolver } from "@hoox/identity/auth";
import {
  type SkillPublicationAuthorizationPort,
  type SkillPublicationCommandResult,
  type SkillPublicationPort,
  type SkillPublicationRole,
  SkillPublicationService,
  type SkillPublicationStatus,
  type SkillPublicationSubmission,
} from "@hoox/skill";
import { createConnection } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerSkillAdminApiRoutes } from "./app.js";

async function sendRepeatedAuthorization(
  app: FastifyInstance,
  path: string,
  method: "GET" | "POST" = "GET",
  body?: string,
) {
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const { port } = new URL(address);
  try {
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(Number(port), "127.0.0.1");
      let response = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        const contentHeaders =
          body === undefined
            ? ""
            : `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n`;
        socket.write(
          `${method} ${path} HTTP/1.1\r\n` +
            "Host: 127.0.0.1\r\n" +
            "Authorization: Bearer admin\r\n" +
            "Authorization: Bearer admin\r\n" +
            "Idempotency-Key: socket-contract-key-0001\r\n" +
            contentHeaders +
            "Connection: close\r\n\r\n" +
            (body ?? ""),
        );
      });
      socket.on("data", (chunk: string) => (response += chunk));
      socket.on("end", () => resolve(response));
      socket.on("error", reject);
      socket.setTimeout(5000, () => socket.destroy(new Error("HTTP socket timeout")));
    });
    const [statusLine, ...rest] = rawResponse.split("\r\n");
    const statusCode = Number(statusLine?.split(" ")[1] ?? 0);
    const rawBody = rest.join("\r\n").split("\r\n\r\n").slice(1).join("\r\n\r\n");
    return { statusCode, body: rawBody };
  } finally {
    await app.close();
  }
}
const publisher = userId("user_publisher");
const reviewer = userId("user_reviewer");
const administrator = userId("user_administrator");

class FakeAuthorization implements SkillPublicationAuthorizationPort {
  readonly roles = new Map<UserId, SkillPublicationRole>([
    [publisher, "publisher"],
    [reviewer, "reviewer"],
    [administrator, "admin"],
  ]);

  async resolveRole(user: UserId) {
    return this.roles.get(user);
  }

  async hasNamespaceAccess() {
    return true;
  }
  async listAccessibleNamespaces() {
    return ["test"];
  }
}

class FakePublicationPort implements SkillPublicationPort {
  current: SkillPublicationSubmission | undefined;
  lastList: Parameters<SkillPublicationPort["list"]>[0] | undefined;

  async listNamespaces() {
    return [];
  }
  async createNamespace() {}
  async grantNamespace() {}
  async revokeNamespace() {}

  async list(input: Parameters<SkillPublicationPort["list"]>[0]) {
    this.lastList = input;
    return { items: this.current === undefined ? [] : [this.current] };
  }

  async get() {
    return this.current;
  }

  async create(input: Parameters<SkillPublicationPort["create"]>[0]) {
    const timestamp = isoTimestamp("2099-08-05T00:00:00.000Z");
    this.current = Object.freeze({
      submissionId: input.submissionId,
      ...input.package.metadata,
      status: "draft" as const,
      securityStatus: "restricted" as const,
      packageDigest: input.package.packageDigest,
      entrypointDigest: input.package.entrypointDigest,
      entrypointMarkdown: input.package.entrypointMarkdown,
      fileCount: input.package.files.length,
      totalBytes: input.package.totalBytes,
      versionToken: 0,
      createdBy: input.actorUserId,
      files: input.package.files.map((file) => ({
        path: file.path,
        mediaType: file.mediaType,
        sizeBytes: file.sizeBytes,
        contentDigest: file.contentDigest,
      })),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    return { outcome: "created" as const, submission: this.current };
  }

  async submit(input: Parameters<SkillPublicationPort["submit"]>[0]) {
    return this.move(input, "draft", "submitted");
  }

  async review(input: Parameters<SkillPublicationPort["review"]>[0]) {
    return this.move(input, "submitted", input.decision === "approve" ? "approved" : "rejected", {
      reviewedBy: input.actorUserId,
      ...(input.reason === undefined ? {} : { rejectionReason: input.reason }),
    });
  }

  async publish(input: Parameters<SkillPublicationPort["publish"]>[0]) {
    return this.move(input, ["draft", "submitted", "approved"], "published");
  }

  async revoke(input: Parameters<SkillPublicationPort["revoke"]>[0]) {
    return this.move(input, "published", "revoked");
  }

  private async move(
    input: Parameters<SkillPublicationPort["submit"]>[0],
    from: SkillPublicationStatus | readonly SkillPublicationStatus[],
    to: SkillPublicationStatus,
    changes: Partial<SkillPublicationSubmission> = {},
  ): Promise<SkillPublicationCommandResult> {
    const current = this.current;
    if (current === undefined) return { outcome: "not_found" };
    if (current.versionToken !== input.expectedVersionToken) {
      return { outcome: "version_conflict" };
    }
    if (!(Array.isArray(from) ? from.includes(current.status) : current.status === from)) {
      return { outcome: "state_conflict" };
    }
    this.current = Object.freeze({
      ...current,
      ...changes,
      status: to,
      versionToken: current.versionToken + 1,
    });
    return { outcome: "updated", submission: this.current };
  }
}

function createRouteTestApp(
  dependencies: Parameters<typeof registerSkillAdminApiRoutes>[1],
  options: Parameters<typeof registerSkillAdminApiRoutes>[2] = {},
) {
  const app = Fastify({
    requestIdHeader: false,
    ajv: {
      customOptions: { removeAdditional: false },
      onCreate: (ajv) => ajv.addFormat("hoox-iso-utc-timestamp-v1", true),
    },
    serializerOpts: { ajv: { formats: { "hoox-iso-utc-timestamp-v1": true } } },
  });
  registerSkillAdminApiRoutes(app, dependencies, options);
  return app;
}

function fixture() {
  const port = new FakePublicationPort();
  const tokens = new Map([
    ["Bearer publisher", publisher],
    ["Bearer reviewer", reviewer],
    ["Bearer admin", administrator],
  ]);
  const auth: AuthContextResolver = {
    async resolve(input) {
      const resolved = tokens.get(input.authorization ?? "");
      return resolved === undefined ? undefined : { userId: resolved };
    },
  };
  const app = createRouteTestApp({
    auth,
    publications: new SkillPublicationService(new FakeAuthorization(), port),
    submissionId: () => "submission_http_test",
  });
  return { app, port };
}

const createPayload = {
  canonicalKey: "test.code-review",
  displayName: "代码审阅",
  publisher: "Cube",
  version: "1.2.3",
  description: "按照团队检查清单审阅代码变更",
  compatibility: "runtime >= 1",
  sourceUrl: "https://example.invalid/repo",
  sourceRevision: "commit-123",
  licenseSpdx: "Apache-2.0",
  files: [
    {
      path: "SKILL.md",
      mediaType: "text/markdown; charset=utf-8",
      contentBase64: Buffer.from("# Review\n").toString("base64"),
    },
  ],
};

describe("Skill 管理 API", () => {
  it("列表显式支持按技能聚合和游标，旧请求保持历史模式", async () => {
    const { app, port } = fixture();
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/skill-submissions?latestOnly=true&limit=2&cursor=submission_cursor",
      headers: { authorization: "Bearer admin" },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(port.lastList).toEqual({
      actorUserId: administrator,
      latestOnly: true,
      limit: 2,
      afterSubmissionId: "submission_cursor",
    });
    await app.inject({
      method: "GET",
      url: "/v1/admin/skill-submissions",
      headers: { authorization: "Bearer admin" },
    });
    expect(port.lastList).not.toHaveProperty("latestOnly");
    await app.close();
  });
  it("对未认证主体隐藏管理能力", async () => {
    const { app } = fixture();
    const response = await app.inject({ method: "GET", url: "/v1/admin/skill-submissions" });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe("NOT_FOUND");
    await app.close();
  });

  it("创建请求只从认证主体取 actor，并返回脱敏发布申请", async () => {
    const { app } = fixture();
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": "skill-admin-create-0001",
      },
      payload: createPayload,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      submissionId: "submission_http_test",
      createdBy: publisher,
      status: "draft",
      securityStatus: "restricted",
    });
    expect(response.body).not.toContain("blobRef");
    await app.close();
  });

  it("本地上传由系统补充格式兼容性并允许不声明上游来源", async () => {
    const { app } = fixture();
    const {
      version: _version,
      compatibility: _compatibility,
      sourceUrl: _sourceUrl,
      sourceRevision: _sourceRevision,
      ...localPayload
    } = createPayload;
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": "skill-admin-create-local-0001",
      },
      payload: localPayload,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().data.version).toMatch(/^upload-[0-9a-f]{32}$/u);
    expect(response.json().data).toMatchObject({
      compatibility: "Agent Skills 标准格式",
      sourceUrl: "",
      sourceRevision: "",
    });
    await app.close();
  });

  it("兼容已有发布者提交、审核者批准、管理员发布闭环", async () => {
    const { app } = fixture();
    const created = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": "skill-admin-create-0002",
      },
      payload: createPayload,
    });
    let token = created.json().data.versionToken as number;

    for (const action of [
      { name: "submit", authorization: "Bearer publisher", body: {} },
      { name: "review", authorization: "Bearer reviewer", body: { decision: "approve" } },
      { name: "publish", authorization: "Bearer admin", body: { recommended: true } },
      { name: "revoke", authorization: "Bearer admin", body: { reason: "供应链撤销" } },
    ]) {
      const response = await app.inject({
        method: "POST",
        url: `/v1/admin/skill-submissions/submission_http_test/${action.name}`,
        headers: {
          authorization: action.authorization,
          "content-type": "application/json",
          "idempotency-key": `skill-admin-${action.name}-0001`,
        },
        payload: { expectedVersionToken: token, ...action.body },
      });
      expect(response.statusCode, response.body).toBe(200);
      token = response.json().data.versionToken as number;
    }
    const detail = await app.inject({
      method: "GET",
      url: "/v1/admin/skill-submissions/submission_http_test",
      headers: { authorization: "Bearer admin" },
    });
    expect(detail.json().data.status).toBe("revoked");
    await app.close();
  });

  it("命名空间发布者可以发布，管理员可继续无原因下架", async () => {
    const { app } = fixture();
    const { version: _version, ...payload } = createPayload;
    const created = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: { authorization: "Bearer admin", "idempotency-key": "skill-direct-create-0001" },
      payload,
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.version).toMatch(/^upload-[0-9a-f]{32}$/u);
    const published = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions/submission_http_test/publish",
      headers: {
        authorization: "Bearer publisher",
        "idempotency-key": "skill-direct-forbidden-0001",
      },
      payload: { expectedVersionToken: 0, recommended: true },
    });
    expect(published.statusCode, published.body).toBe(200);
    expect(published.json().data).toMatchObject({ status: "published", versionToken: 1 });
    expect(published.json().data).not.toHaveProperty("reviewedBy");
    const revoked = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions/submission_http_test/revoke",
      headers: { authorization: "Bearer admin", "idempotency-key": "skill-direct-revoke-0001" },
      payload: { expectedVersionToken: 1 },
    });
    expect(revoked.statusCode, revoked.body).toBe(200);
    expect(revoked.json().data.status).toBe("revoked");
    await app.close();
  });

  it("拒绝畸形包、缺少幂等键和越权创建", async () => {
    const { app } = fixture();
    const malformed = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": "skill-admin-create-0003",
      },
      payload: {
        ...createPayload,
        files: [{ ...createPayload.files[0], contentBase64: "not-base64" }],
      },
    });
    expect(malformed.statusCode).toBe(400);

    const missingKey = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: { authorization: "Bearer publisher", "content-type": "application/json" },
      payload: createPayload,
    });
    expect(missingKey.statusCode).toBe(400);
    expect(missingKey.json().error.code).toBe("INVALID_REQUEST");
    for (const headers of [
      {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": "bad",
      },
      {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": ["skill-admin-contract-0001", "skill-admin-contract-0002"],
      },
      {
        authorization: "Bearer publisher, Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": "skill-admin-contract-0001",
      },
    ]) {
      const rejected = await app.inject({
        method: "POST",
        url: "/v1/admin/skill-submissions",
        headers,
        payload: createPayload,
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe("INVALID_REQUEST");
    }

    const forbidden = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: {
        authorization: "Bearer reviewer",
        "content-type": "application/json",
        "idempotency-key": "skill-admin-create-0004",
      },
      payload: createPayload,
    });
    expect(forbidden.statusCode).toBe(404);
    await app.close();
  });

  it("创建发布申请经领域服务保留提交结果未知，且不返回内部消息", async () => {
    const { app, port } = fixture();
    const create = vi.spyOn(port, "create").mockRejectedValueOnce(
      Object.assign(new Error("内部持久化诊断"), {
        name: "PersistenceError",
        code: "OUTCOME_UNKNOWN",
      }),
    );
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/admin/skill-submissions",
        headers: { authorization: "Bearer admin", "idempotency-key": "skill-admin-create-unknown" },
        payload: createPayload,
      });
      expect(response.statusCode).toBe(500);
      expect(response.json().error).toMatchObject({
        code: "TRANSACTION_OUTCOME_UNKNOWN",
        retryable: false,
      });
      expect(response.body).not.toContain("内部持久化诊断");
      expect(create).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("拒绝重复幂等头和超限正文，且不返回内部错误", async () => {
    const { app } = fixture();
    const duplicateIdempotency = await app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": ["skill-admin-duplicate-0001", "skill-admin-duplicate-0001"],
      },
      payload: createPayload,
    });
    expect(duplicateIdempotency.statusCode).toBe(400);

    const constrained = createRouteTestApp(
      {
        auth: {
          async resolve() {
            return { userId: publisher };
          },
        },
        publications: new SkillPublicationService(
          new FakeAuthorization(),
          new FakePublicationPort(),
        ),
      },
      { bodyLimitBytes: 64 },
    );
    const oversized = await constrained.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers: {
        authorization: "Bearer publisher",
        "content-type": "application/json",
        "idempotency-key": "skill-admin-oversized-0001",
      },
      payload: createPayload,
    });
    expect(oversized.statusCode).toBe(400);
    expect(oversized.json().error.code).toBe("INVALID_REQUEST");

    await constrained.close();
    await app.close();
  });
});

describe("请求头真实路由契约", () => {
  it("真实 HTTP 重复 Authorization 原始头统一返回 400 INVALID_REQUEST", async () => {
    const { app } = fixture();
    const response = await sendRepeatedAuthorization(
      app,
      "/v1/admin/skill-submissions",
      "POST",
      JSON.stringify(createPayload),
    );
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code, response.body).toBe("INVALID_REQUEST");
  });

  it("Skill Admin API 真实路由拒绝逗号连接的单个 Authorization 头", async () => {
    const { app } = fixture();
    try {
      for (const authorization of [
        ["Bearer publisher", "Bearer publisher"],
        "Bearer publisher, Bearer publisher",
      ]) {
        const response = await app.inject({
          method: "GET",
          url: "/v1/admin/skill-submissions",
          headers: { authorization: authorization as unknown as string },
        });
        expect(response.statusCode).toBe(400);
        expect(response.json().error.code).toBe("INVALID_REQUEST");
      }
    } finally {
      await app.close();
    }
  });
});
