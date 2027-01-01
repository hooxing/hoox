import {
  ExternalToolAdminError,
  type ExternalToolAdminRepositoryPort,
  ExternalToolAdminService,
  type HttpToolAdminRepository,
  HttpToolAdminService,
} from "@hoox/admin-control";
import { userId } from "@hoox/domain";
import type { AdminCreateHttpDraft } from "@hoox/protocol";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type AdminControlApiDependencies, createAdminControlApiApp } from "./app.js";

const base = "/v1/admin/control/external-tools";
const headers = { authorization: "Bearer test-token", "idempotency-key": "command-1" };
const cliAuthorization = `Bearer hoox_at_${"a".repeat(43)}`;
const grantedAuthorization = `Bearer hoox_at_${"b".repeat(43)}`;
const ungrantedAuthorization = `Bearer hoox_at_${"c".repeat(43)}`;
const browserHeaders = { ...headers, authorization: "Bearer hoox_session_placeholder" };
const actorUserId = "user_admin";
const settings = {
  serverName: "srv",
  displayName: "目录",
  endpoint: "https://example.invalid/mcp",
  timeoutMs: 1000,
  maxResponseBytes: 4096,
  sideEffect: "read_only",
  idempotent: true,
} as const;
const httpSettings = {
  displayName: "查询货运进度",
  serverName: "shipments",
  endpoint: "https://logistics.example.invalid",
  timeoutMs: 10000,
  maxResponseBytes: 65536,
  sideEffect: "read_only" as const,
  httpSpec: {
    format: 1 as const,
    method: "GET" as const,
    description: "按单号查询货运状态",
    pathTemplate: "/shipments/{id}",
    parameters: [
      {
        name: "id",
        location: "path" as const,
        source: "model" as const,
        type: "string" as const,
        required: true,
      },
    ],
    auth: { kind: "bearer" as const },
    resultPaths: [],
  },
};
const draft = {
  ...settings,
  source: "mcp" as const,
  draftId: "draft_one",
  generation: 1,
  credentialConfigured: true,
  publishedBatchCount: 0,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
};
const batch = {
  batchId: "batch_one",
  draftId: draft.draftId,
  sequence: 1,
  displayName: settings.displayName,
  source: "mcp" as const,
  serverName: settings.serverName,
  endpoint: settings.endpoint,
  draftGeneration: 1,
  createdAt: draft.createdAt,
  createdBy: actorUserId,
  revoked: false,
  tools: [],
};
let activeExternalToolRepository: ExternalToolAdminRepositoryPort | undefined;
let sharedExternalToolApp: FastifyInstance | undefined;
let lastHandlerTimeout = 0;
const checkHttpAddress = vi.fn();

afterAll(async () => {
  await sharedExternalToolApp?.close();
  sharedExternalToolApp = undefined;
  activeExternalToolRepository = undefined;
});

function fixture() {
  const repository = {
    httpOverview: vi.fn(async () => ({ drafts: [], batches: [] })),
    saveHttpDraft: vi.fn(async (input: AdminCreateHttpDraft) => ({
      ...input.settings,
      draftId: input.draftId,
      candidateVersionId: "version_one",
      generation: 1,
      credentialConfigured: false,
    })),
    prepareHttpPublish: vi.fn<HttpToolAdminRepository["prepareHttpPublish"]>(async () => ({
      ...batch,
      source: "http",
    })),
    publishHttpBatch: vi.fn(),
    prepareHttpTrial: vi.fn<HttpToolAdminRepository["prepareHttpTrial"]>(async () => ({
      replay: { status: "success" as const, durationMs: 1, replayed: true },
    })),
    overview: vi.fn<ExternalToolAdminRepositoryPort["overview"]>(async () => ({
      drafts: [draft],
      batches: [],
    })),
    requireAdmin: vi.fn(),
    createMcpDraft: vi.fn(async () => ({ ...draft, credential: "write-only-test" })),
    updateMcpDraft: vi.fn(async () => draft),
    setDraftCredential: vi.fn(async () => ({ ...draft, credentialConfigured: false })),
    loadDraftForProbe: vi.fn(async () => ({ draft })),
    replayPublish: vi.fn(),
    withPublishClaim: vi.fn<ExternalToolAdminRepositoryPort["withPublishClaim"]>(
      async (_input, execute) => execute("test-lease-owner"),
    ),
    recordProbeAudit: vi.fn(),
    publishMcpBatch: vi.fn(async () => batch),
    revokeBatch: vi.fn(async () => ({ ...batch, revoked: true })),
  } satisfies ExternalToolAdminRepositoryPort & Partial<HttpToolAdminRepository>;
  const inputSchema = { type: "object", additionalProperties: false, properties: {} };
  const preview = {
    modelToolName: "http__lookup",
    description: "",
    endpoint: settings.endpoint,
    method: "POST" as const,
    inputSchema,
    inputSchemaDigest: "a".repeat(64),
    timeoutMs: 1000,
    maxResponseBytes: 4096,
    sideEffect: "write" as const,
    idempotent: false,
    publishable: false as const,
  };
  if (sharedExternalToolApp === undefined) {
    const delegated = new Proxy({} as ExternalToolAdminRepositoryPort, {
      get(_target, property) {
        return (...args: unknown[]) => {
          if (activeExternalToolRepository === undefined) {
            throw new Error("共享外部工具测试实例在活跃 inject 之外访问了仓储");
          }
          const method = Reflect.get(
            activeExternalToolRepository,
            property,
            activeExternalToolRepository,
          );
          if (typeof method !== "function") {
            throw new TypeError(`共享外部工具仓储缺少方法：${String(property)}`);
          }
          return Reflect.apply(method, activeExternalToolRepository, args);
        };
      },
    });
    const service = new ExternalToolAdminService(
      delegated,
      async () => [
        {
          accepted: true,
          remoteToolName: "lookup",
          modelToolName: "mcp__srv__lookup",
          description: "",
          inputSchema,
          inputSchemaDigest: "b".repeat(64),
        },
      ],
      () => preview,
    );
    sharedExternalToolApp = createAdminControlApiApp({
      externalTools: service,
      httpTools: new HttpToolAdminService(delegated as unknown as HttpToolAdminRepository, {
        trial: vi.fn(),
        check: checkHttpAddress,
      }),
      auth: {
        resolve: async ({ authorization, route }) => {
          const id = userId(actorUserId);
          if (authorization === browserHeaders.authorization)
            return { userId: id, adminSession: true };
          if (authorization === grantedAuthorization || authorization === ungrantedAuthorization)
            return {
              userId: id,
              adminAccessToken: {
                id: "token_fixture",
                workspaceId: "tenant_fixture",
                scopes: ["agent-config:write"],
                delegatedScopes:
                  authorization === grantedAuthorization ? ["external-tools:write"] : [],
                auditId: "audit_fixture",
                route: `${route?.method} ${route?.path}`,
              },
            };
          if (authorization === headers.authorization || authorization === cliAuthorization)
            return { userId: id };
          return undefined;
        },
      },
      accessTokens: {
        allowsWorkflowObjects: async () => true,
        finishUse: async () => true,
      } as never,
      controlAccess: { resolveRole: async () => "admin" },
      adminWebUrl: "https://web.example.invalid/",
      control: {} as AdminControlApiDependencies["control"],
      identity: {} as AdminControlApiDependencies["identity"],
      modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
      skills: {} as AdminControlApiDependencies["skills"],
      readiness: { probe: async () => {} },
    });
    sharedExternalToolApp.addHook("onResponse", async (request) => {
      lastHandlerTimeout = request.routeOptions.handlerTimeout;
    });
  }
  const instance = sharedExternalToolApp;
  const app = {
    async inject(options: InjectOptions | string) {
      lastHandlerTimeout = 0;
      activeExternalToolRepository = repository;
      try {
        return await instance.inject(options);
      } finally {
        activeExternalToolRepository = undefined;
      }
    },
    async close() {
      if (activeExternalToolRepository === repository) activeExternalToolRepository = undefined;
    },
  };
  return { app, repository, preview, lastHandlerTimeout: () => lastHandlerTimeout };
}

describe("统一后台外部工具 API", () => {
  it("发布 HTTP 草稿时把目标检查失败归到地址字段", async () => {
    const { app, repository } = fixture();
    const { endpoint, timeoutMs } = httpSettings;
    repository.prepareHttpPublish.mockResolvedValueOnce({
      ...httpSettings,
      draftId: draft.draftId,
      candidateVersionId: "version_one",
      generation: 0,
      credentialConfigured: false,
    });
    checkHttpAddress.mockRejectedValueOnce(new Error(`ENOTFOUND ${endpoint}`));

    const response = await app.inject({
      method: "POST",
      url: `${base}/http-drafts/draft_one/publish`,
      headers: browserHeaders,
      payload: { expectedGeneration: 0 },
    });

    expect(checkHttpAddress).toHaveBeenCalledWith(endpoint, timeoutMs);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "INVALID_REQUEST" },
      validationErrors: [{ path: "/settings/endpoint", code: "PUBLISH_REJECTED" }],
    });
    expect(response.body).not.toContain(endpoint);
    expect(repository.publishHttpBatch).not.toHaveBeenCalled();
  });

  it("已有发布授权只委托 HTTP 草稿的创建、更新和发布", async () => {
    const { app, repository } = fixture();
    const path = `${base}/http-drafts/draft_one`;
    const draftOperations = [
      {
        method: "POST" as const,
        url: `${base}/http-drafts`,
        payload: { draftId: "draft_one", expectedGeneration: 0, settings: httpSettings },
      },
      {
        method: "PUT" as const,
        url: path,
        payload: { expectedGeneration: 0, settings: httpSettings },
      },
      { method: "POST" as const, url: `${path}/publish`, payload: { expectedGeneration: 0 } },
    ];
    for (const input of draftOperations) {
      for (const authorization of [
        cliAuthorization,
        ungrantedAuthorization,
        headers.authorization,
      ]) {
        const response = await app.inject({ ...input, headers: { ...headers, authorization } });
        expect([401, 403], `${input.method} ${input.url}`).toContain(response.statusCode);
      }
    }
    expect(repository.saveHttpDraft).not.toHaveBeenCalled();
    expect(repository.prepareHttpPublish).not.toHaveBeenCalled();
    const grantedHeaders = { ...headers, authorization: grantedAuthorization };
    for (const authHeaders of [grantedHeaders, browserHeaders]) {
      const [created, updated, published] = draftOperations;
      if (!created || !updated || !published) throw new Error("缺少 HTTP 草稿操作");
      const createdResult = await app.inject({ ...created, headers: authHeaders });
      const updatedResult = await app.inject({ ...updated, headers: authHeaders });
      expect(createdResult.statusCode).toBe(201);
      expect(updatedResult.statusCode).toBe(200);
      for (const result of [createdResult, updatedResult]) {
        expect(result.json().data.credentialSetupUrl).toBe(
          authHeaders === grantedHeaders
            ? "https://web.example.invalid/external-tools/http?draft=draft_one"
            : undefined,
        );
      }
      const publishedResult = await app.inject({ ...published, headers: authHeaders });
      expect(publishedResult.statusCode).toBe(201);
      expect(publishedResult.json().data.source).toBe("http");
    }
    expect(repository.saveHttpDraft).toHaveBeenCalledTimes(4);
    expect(repository.prepareHttpPublish).toHaveBeenCalledTimes(2);
    const poisoned = await app.inject({
      method: "POST",
      url: `${base}/http-drafts`,
      payload: {
        draftId: "draft_one",
        expectedGeneration: 0,
        settings: httpSettings,
        credential: "secret-test-placeholder",
      },
      headers: grantedHeaders,
    });
    expect(poisoned.statusCode).toBe(400);
    expect(poisoned.body).not.toContain("secret-test-placeholder");
    expect(repository.saveHttpDraft).toHaveBeenCalledTimes(4);

    for (const input of [
      { method: "GET" as const, url: `${base}/http` },
      {
        method: "PUT" as const,
        url: `${path}/credential`,
        payload: { expectedGeneration: 0, credential: "placeholder" },
      },
      {
        method: "POST" as const,
        url: `${path}/test`,
        payload: { expectedGeneration: 0, arguments: {}, confirmWrite: true },
      },
    ]) {
      for (const authorization of [
        grantedAuthorization,
        cliAuthorization,
        ungrantedAuthorization,
        headers.authorization,
      ]) {
        const result = await app.inject({ ...input, headers: { ...headers, authorization } });
        expect([401, 403], `${input.method} ${input.url}`).toContain(result.statusCode);
        expect(result.body).not.toContain("placeholder");
      }
    }
    expect(repository.httpOverview).not.toHaveBeenCalled();
    expect(repository.prepareHttpTrial).not.toHaveBeenCalled();
    expect((await app.inject({ url: `${base}/http`, headers: browserHeaders })).statusCode).toBe(
      200,
    );
    for (const auth of [headers, browserHeaders]) {
      const access = await app.inject({ url: "/v1/admin/control/access", headers: auth });
      expect(!!access.json().data.canManageHttpTools).toBe(auth === browserHeaders);
      const revoked = await app.inject({
        method: "POST",
        url: `${base}/batches/batch_one/revoke`,
        headers: auth,
        payload: { reason: "停用" },
      });
      expect(revoked.statusCode).toBe(200);
      expect(repository.revokeBatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ adminSession: auth === browserHeaders }),
      );
    }
    const cliCatalog = await app.inject({
      method: "GET",
      url: base,
      headers: { ...headers, authorization: cliAuthorization },
    });
    expect(cliCatalog.statusCode).toBe(200);
    expect(repository.overview).toHaveBeenCalledWith(actorUserId, true);
  });
  it("CLI 目录列出 HTTP 草稿的当前代数和密钥状态", async () => {
    const { app, repository } = fixture();
    const configured = {
      draftId: "draft_authenticated",
      displayName: "私有工单",
      generation: 2,
      credentialConfigured: true,
    };
    const unconfigured = {
      draftId: "draft_open",
      displayName: "公开工单",
      generation: 0,
      credentialConfigured: false,
    };
    const unconfiguredWithSpec = { ...unconfigured, httpSpec: { parameters: [] } };
    for (const authorization of [grantedAuthorization, ungrantedAuthorization]) {
      repository.overview.mockResolvedValueOnce({
        drafts: [draft],
        httpDrafts: [configured, unconfiguredWithSpec],
        batches: [],
      });
      const response = await app.inject({ url: base, headers: { ...headers, authorization } });
      expect(response.statusCode).toBe(200);
      expect(response.json().data).toEqual({
        drafts: [draft],
        httpDrafts: [
          configured,
          {
            ...unconfigured,
            credentialSetupUrl: "https://web.example.invalid/external-tools/http?draft=draft_open",
          },
        ],
        batches: [],
      });
    }
    expect(repository.overview).toHaveBeenCalledWith(actorUserId, true);
    expect(repository.httpOverview).not.toHaveBeenCalled();
  });

  it("试用保留失败分类与状态码，参数错误通过 400 字段错误表达", async () => {
    const { app, repository } = fixture();
    const command = {
      method: "POST" as const,
      url: `${base}/http-drafts/draft_one/test`,
      headers: browserHeaders,
      payload: { expectedGeneration: 1, arguments: {} },
    };
    const replay = {
      status: "rejected" as const,
      durationMs: 80,
      replayed: true,
      failure: { code: "EXTERNAL_TOOL_REJECTED" as const, httpStatus: 422 },
    };
    repository.prepareHttpTrial.mockResolvedValueOnce({ replay }).mockRejectedValueOnce(
      new ExternalToolAdminError("INVALID", "请检查试用参数", {
        path: "arguments",
        code: "EXTERNAL_TOOL_INVALID_ARGUMENTS",
      }),
    );
    expect((await app.inject(command)).json().data).toEqual(replay);
    const rejected = await app.inject(command);
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().validationErrors).toMatchObject([
      { path: "arguments", code: "EXTERNAL_TOOL_INVALID_ARGUMENTS" },
    ]);
  });
  it("HTTP 新建、编辑和试用保留标量类型与嵌套结构，修订号禁止隐式转换", async () => {
    const { app, repository } = fixture();
    const values = { code: "003", count: 3, ratio: 0.5, enabled: false };
    const parameters = Object.entries(values).map(([name, value]) => ({
      name,
      value,
      type: name === "count" ? "integer" : typeof value,
      location: "body",
      source: "fixed",
    }));
    const settings = {
      displayName: "更新条目",
      serverName: "records",
      endpoint: "https://records.example.invalid",
      timeoutMs: 1000,
      maxResponseBytes: 4096,
      sideEffect: "write",
      httpSpec: {
        format: 1,
        method: "POST",
        description: "更新记录",
        pathTemplate: "/records",
        parameters: [
          ...parameters,
          {
            name: "data",
            type: "object",
            location: "body",
            source: "model",
            required: true,
            fields: [
              { name: "amount", required: true, shape: { type: "integer" } },
              {
                name: "applicants",
                required: true,
                shape: {
                  type: "array",
                  items: {
                    type: "object",
                    fields: [
                      {
                        name: "country",
                        required: true,
                        shape: { type: "string", description: "居住国家" },
                      },
                    ],
                  },
                },
              },
            ],
          },
          {
            name: "flags",
            type: "array",
            location: "body",
            source: "model",
            required: false,
            items: { type: "boolean" },
          },
        ],
        auth: { kind: "bearer" },
        resultPaths: [],
      },
    };
    const url = `${base}/http-drafts`;
    for (const method of ["POST", "PUT"] as const) {
      const create = method === "POST";
      const saved = await app.inject({
        method,
        url: create ? url : `${url}/draft_one`,
        headers: browserHeaders,
        payload: { ...(create ? { draftId: "draft_one" } : {}), settings, expectedGeneration: 0 },
      });
      expect(saved.statusCode).toBe(create ? 201 : 200);
      expect(saved.json().data.httpSpec.parameters).toEqual(settings.httpSpec.parameters);
      expect(repository.saveHttpDraft).toHaveBeenLastCalledWith(
        expect.objectContaining({ settings }),
        create,
      );
    }
    const args = {
      ...values,
      data: { amount: 100000, applicants: [{ country: "CN" }] },
      flags: [true, false],
    };
    for (const expectedGeneration of [1, "1"]) {
      const result = await app.inject({
        method: "POST",
        url: `${url}/draft_one/test`,
        headers: browserHeaders,
        payload: { expectedGeneration, arguments: args, confirmWrite: true },
      });
      expect(result.statusCode).toBe(expectedGeneration === 1 ? 200 : 400);
    }
    expect(repository.prepareHttpTrial).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ arguments: args }),
    );
  });
  it("命令行只创建无凭据草稿并返回后台填写地址", async () => {
    const { app, repository } = fixture();
    const payload = { settings, draftId: draft.draftId, expectedGeneration: 0 };
    const input = {
      method: "POST" as const,
      url: `${base}/mcp-drafts`,
      headers: { ...headers, authorization: cliAuthorization },
    };
    const secret = "external-placeholder-never-print";
    const rejected = await app.inject({ ...input, payload: { ...payload, credential: secret } });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body.includes(secret)).toBe(false);
    expect(repository.createMcpDraft).not.toHaveBeenCalled();
    repository.createMcpDraft.mockResolvedValueOnce({
      ...draft,
      credentialConfigured: false,
      credential: "write-only-test",
    });
    const created = await app.inject({ ...input, payload });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.credentialConfigured).toBe(false);
    expect(created.json().data).not.toHaveProperty("credentialStatus");
    expect(created.json().data.credentialSetupUrl).toBe(
      "https://web.example.invalid/external-tools?draft=draft_one",
    );
    const unconfigured = { ...draft, credentialConfigured: false };
    repository.overview.mockResolvedValueOnce({ drafts: [unconfigured], batches: [] });
    const catalog = await app.inject({ url: base, headers: input.headers });
    expect(catalog.json().data.drafts[0]).toMatchObject({
      credentialSetupUrl: "https://web.example.invalid/external-tools?draft=draft_one",
    });
    expect(catalog.json().data.drafts[0]).not.toHaveProperty("credentialStatus");
    expect(created.body.includes("write-only-test")).toBe(false);
  });

  it("页面的八个端点使用原有方法、路径与响应信封，凭据只写", async () => {
    const { app, repository, preview, lastHandlerTimeout: readTimeout } = fixture();
    const path = `${base}/mcp-drafts/${draft.draftId}`;
    const gen = { expectedGeneration: 1 };
    try {
      for (const [method, url, payload, status, data] of [
        ["GET", base, undefined, 200, { drafts: [draft], batches: [] }],
        [
          "POST",
          `${base}/mcp-drafts`,
          {
            settings,
            draftId: draft.draftId,
            credential: "write-only-test",
            expectedGeneration: 0,
          },
          201,
          draft,
        ],
        ["PUT", path, { settings, ...gen }, 200, draft],
        [
          "PUT",
          `${path}/credential`,
          { credential: null, ...gen },
          200,
          { ...draft, credentialConfigured: false },
        ],
        ["POST", `${path}/probe`, gen, 200, { publishable: true }],
        ["POST", `${path}/publish`, gen, 201, batch],
        [
          "POST",
          `${base}/batches/${batch.batchId}/revoke`,
          { reason: "已停用" },
          200,
          { ...batch, revoked: true },
        ],
        [
          "POST",
          `${base}/http/preview`,
          {
            mode: "endpoint",
            toolName: "lookup",
            description: "",
            method: "POST",
            endpoint: settings.endpoint,
            inputSchema: preview.inputSchema,
          },
          200,
          preview,
        ],
      ] as const) {
        const response = await app.inject({
          method,
          url,
          headers,
          ...(payload === undefined ? {} : { payload }),
        });
        expect(readTimeout()).toBe(
          url.endsWith("/probe") || url.endsWith("/publish") ? 180_000 : 60_000,
        );
        expect(response.statusCode, `${method} ${url}`).toBe(status);
        expect(response.json()).toMatchObject({
          version: "v1",
          requestId: expect.any(String),
          data,
        });
        expect(response.body.includes("write-only-test")).toBe(false);
      }
      expect(repository.setDraftCredential).toHaveBeenCalledWith({
        ...gen,
        credential: null,
        draftId: draft.draftId,
        actorUserId,
        idempotencyKey: headers["idempotency-key"],
      });
      expect(repository.requireAdmin).toHaveBeenCalledWith(actorUserId);
    } finally {
      await app.close();
    }
  });
  it("拒绝未认证、缺少幂等键和不严格的凭据写入，映射领域失败而不回显原始错误", async () => {
    const { app, repository } = fixture();
    const url = `${base}/mcp-drafts/draft_one/credential`;
    try {
      expect((await app.inject({ url: base })).statusCode).toBe(401);
      expect(repository.overview).not.toHaveBeenCalled();
      expect(
        (
          await app.inject({
            url,
            method: "PUT",
            headers: { authorization: headers.authorization },
            payload: { credential: null, expectedGeneration: 1 },
          })
        ).statusCode,
      ).toBe(400);
      for (const credential of [false, 0, [], ""]) {
        expect(
          (
            await app.inject({
              url,
              method: "PUT",
              headers,
              payload: { credential, expectedGeneration: 1 },
            })
          ).statusCode,
        ).toBe(400);
      }
      expect(repository.setDraftCredential).not.toHaveBeenCalled();
      for (const [code, status] of [
        ["NOT_AUTHORIZED", 401],
        ["CONFLICT", 409],
        ["NOT_FOUND", 404],
        ["PROBE_UNAVAILABLE", 503],
        ["PUBLISH_RESULT_UNKNOWN", 500],
        ["PUBLISH_REJECTED", 400],
      ] as const) {
        repository.overview.mockRejectedValueOnce(new ExternalToolAdminError(code, "受控错误"));
        expect((await app.inject({ url: base, headers })).statusCode).toBe(status);
      }
      repository.overview.mockRejectedValueOnce(new Error("write-only-test"));
      const error = await app.inject({ url: base, headers });
      expect(error.statusCode).toBe(500);
      expect(error.body.includes("write-only-test")).toBe(false);
    } finally {
      await app.close();
    }
  });
  it("发布结果未知返回不可自动重试的 500，不重复写入", async () => {
    const { app, repository } = fixture();
    const message = "发布结果未知，请先查询操作结果；不要自动重试。";
    repository.publishMcpBatch.mockRejectedValueOnce(
      new ExternalToolAdminError("PUBLISH_RESULT_UNKNOWN", message),
    );
    try {
      const response = await app.inject({
        url: `${base}/mcp-drafts/${draft.draftId}/publish`,
        method: "POST",
        headers,
        payload: { expectedGeneration: 1 },
      });
      expect(response.statusCode).toBe(500);
      expect(response.json()).toMatchObject({
        error: {
          code: "TRANSACTION_OUTCOME_UNKNOWN",
          message: "写入结果未知，请先查询操作结果；不要自动重试。",
          retryable: false,
        },
      });
      expect(repository.publishMcpBatch).toHaveBeenCalledTimes(1);
      expect(repository.publishMcpBatch).toHaveBeenCalledWith(
        expect.objectContaining({ leaseOwner: "test-lease-owner" }),
      );
    } finally {
      await app.close();
    }
  });
});
