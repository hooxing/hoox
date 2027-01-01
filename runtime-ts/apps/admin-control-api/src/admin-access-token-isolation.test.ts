import { userId } from "@hoox/domain";
import type { AuthContextResolver } from "@hoox/identity/auth";
import type {
  AdminAccessTokenCredential,
  PgAdminAccessTokenRepository,
} from "@hoox/persistence/admin";
import { PersistenceError } from "@hoox/persistence/postgres";
import { DEFAULT_BRANDING, serializeAgentConfiguration } from "@hoox/protocol";
import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { registerSkillAdminApiRoutes } from "@hoox/skill-admin-api";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type AdminControlApiDependencies, createAdminControlApiApp } from "./app.js";
import { createAdminAccessTokenAuthResolver } from "./session-auth.js";
import { registerSkillNamespaceRoutes } from "./skill-namespace-routes.js";

const READ_TOKEN = `hoox_at_${"a".repeat(43)}`;
const WRITE_TOKEN = `hoox_at_${"b".repeat(43)}`;
const FULL_TOKEN = `hoox_at_${"c".repeat(43)}`;
const PUBLISH_TOKEN = `hoox_at_${"d".repeat(43)}`;
const MODEL_TOKEN = `hoox_at_${"e".repeat(43)}`;
const USER_RUNS_TOKEN = `hoox_at_${"f".repeat(43)}`;
const VALIDATION_ARTIFACTS_TOKEN = `hoox_at_${"g".repeat(43)}`;
const UNKNOWN_TOKEN = `hoox_at_${"z".repeat(43)}`;
const MALFORMED_TOKENS = [
  "hoox_at_short",
  `hoox_at_${"a".repeat(42)}`,
  `hoox_at_${"a".repeat(44)}`,
  `hoox_at_${"a".repeat(42)}!`,
] as const;

const sampleContent = {
  displayName: "隔离验证助手",
  description: "用于验证管理访问令牌职责隔离",
  suggestedQuestions: ["如何开始？"],
  operatorInstructions: "使用中文回答。",
  harnessPrompt: "只执行被授权的配置操作。",
  model: { mode: "platform_default" as const },
  tools: { mode: "platform_default" as const },
  skillVersions: [],
  includeTenantSkills: false,
  sandboxIdleAction: "pause" as const,
  memory: { mode: "platform_default" as const },
};

const sampleYaml = serializeAgentConfiguration({
  schemaVersion: 1,
  definition: { id: "agent_isolation" },
  revision: { content: sampleContent, versionNotes: "隔离测试导入" },
});

const storedDefinition = {
  id: "agent_isolation",
  status: "published" as const,
  generation: 1,
  currentRevisionId: "rev_1",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const storedRevision = {
  id: "rev_1",
  definitionId: "agent_isolation",
  revision: 1,
  status: "published" as const,
  content: sampleContent,
  digest: "d".repeat(64),
  versionNotes: "初始版本",
  createdBy: "user_admin",
  createdAt: "2026-12-01T00:00:00.000Z",
};

const sampleSubmissionBody = {
  canonicalKey: "acme.demo-skill",
  displayName: "示例技能",
  publisher: "Acme",
  version: "1.0.0",
  description: "不应被管理访问令牌创建",
  files: [
    {
      path: "SKILL.md",
      contentBase64: Buffer.from("# Demo\n").toString("base64"),
      mediaType: "text/markdown; charset=utf-8",
    },
  ],
};

const modelConfiguration = {
  providerKey: "civic",
  displayName: "市政咨询模型",
  baseUrl: "https://model.example.invalid/v1",
  protocol: "openai-completions" as const,
  defaultModelId: "model",
  models: [
    {
      id: "model",
      name: "模型",
      enabled: true,
      reasoning: false,
      input: ["text" as const],
      contextWindow: 128_000,
      maxTokens: 2_048,
    },
  ],
};

function createIsolationHarness() {
  let auditSeq = 0;
  let creatorRole: "admin" | "operator" | "viewer" | undefined = "admin";
  let finishUseError: Error | undefined;
  let authenticateError: Error | undefined;

  const tokenCatalog = new Map<
    string,
    Pick<
      AdminAccessTokenCredential,
      "id" | "creatorUserId" | "scopes" | "workspaceId" | "delegatedScopes"
    >
  >([
    [READ_TOKEN, { id: "tok_read", creatorUserId: "user_admin", scopes: ["agent-config:read"] }],
    [WRITE_TOKEN, { id: "tok_write", creatorUserId: "user_admin", scopes: ["agent-config:write"] }],
    [
      FULL_TOKEN,
      {
        id: "tok_full",
        creatorUserId: "user_admin",
        scopes: ["agent-config:read", "agent-config:write"],
      },
    ],
    [
      MODEL_TOKEN,
      {
        id: "tok_model",
        creatorUserId: "user_admin",
        scopes: ["agent-config:read", "agent-config:write"],
        workspaceId: "tenant_personal",
        delegatedScopes: ["model-providers:write"],
      },
    ],
    [
      PUBLISH_TOKEN,
      {
        id: "tok_publish",
        creatorUserId: "user_admin",
        scopes: ["agent-config:read", "agent-config:write"],
        workspaceId: "tenant_personal",
        delegatedScopes: ["skill:publish"],
      },
    ],
  ]);
  tokenCatalog.set(USER_RUNS_TOKEN, {
    id: "tok_user_runs",
    creatorUserId: "user_admin",
    scopes: ["agent-config:read", "agent-config:write"],
    workspaceId: "tenant_personal",
    delegatedScopes: ["user-app-runs:read"],
  });
  tokenCatalog.set(VALIDATION_ARTIFACTS_TOKEN, {
    id: "tok_validation_artifacts",
    creatorUserId: "user_admin",
    scopes: ["agent-config:read", "agent-config:write"],
    workspaceId: "tenant_personal",
    delegatedScopes: ["validation-artifacts:read"],
  });

  const authenticate = vi.fn(
    async (token: string, route: string): Promise<AdminAccessTokenCredential | undefined> => {
      if (authenticateError !== undefined) throw authenticateError;
      const entry = tokenCatalog.get(token);
      if (entry === undefined) return undefined;
      auditSeq += 1;
      return {
        ...entry,
        auditId: `audit_${auditSeq}`,
        route,
      };
    },
  );
  const finishUse = vi.fn(
    async (_credential: AdminAccessTokenCredential, allowed: boolean): Promise<boolean> => {
      if (finishUseError !== undefined) throw finishUseError;
      return allowed;
    },
  );
  const listTokens = vi.fn(async () => ({ items: [], nextCursor: null }));
  const createToken = vi.fn(async () => ({
    token: FULL_TOKEN,
    accessToken: {
      id: "tok_new",
      name: "新令牌",
      scopes: ["agent-config:read" as const],
      createdBy: "user_admin",
      createdAt: "2026-12-01T00:00:00.000Z",
      lastUsedAt: null,
      expiresAt: "2027-03-01T00:00:00.000Z",
      revokedAt: null,
    },
  }));
  const revokeToken = vi.fn(async () => true);
  const revokeSelf = vi.fn(async (_token: string, _route: string) => "revoked" as const);

  const allowsWorkflowObjects = vi.fn(
    async (_actor: string, _workspace: string, _agents: string[], suiteId?: string) =>
      suiteId !== "suite_other",
  );
  const accessTokens = {
    authenticate,
    finishUse,
    readLifetime: async () => ({ expiresAt: "2026-12-23T20:00:00.000Z", autoRenew: false }),
    list: listTokens,
    create: createToken,
    revoke: revokeToken,
    revokeSelf,
    allowsWorkflowObjects,
  } as unknown as PgAdminAccessTokenRepository;

  const fallback: AuthContextResolver = {
    resolve: vi.fn(async (request) => {
      if (
        request.authorization === "Bearer hoox_session_valid" ||
        request.authorization === "Bearer dev_admin"
      ) {
        return { userId: userId("user_session_admin") };
      }
      return undefined;
    }),
  };

  const auth = createAdminAccessTokenAuthResolver(accessTokens, fallback);

  const agents = {
    listDefinitions: vi.fn(async () => ({
      canManage: true,
      builtinToolLimit: [],
      pinnedModelOptions: [],
      skillOptions: [],
      externalToolOptions: [],
      items: [],
    })),
    listRevisions: vi.fn(async () => ({ definition: storedDefinition, items: [] })),
    readAdminRevision: vi.fn(async () => storedRevision),
    readRevisionForExport: vi.fn(async () => ({
      definition: storedDefinition,
      revision: storedRevision,
    })),
    validateImport: vi.fn(async () => undefined),
    createDraft: vi.fn(async () => ({ definition: storedDefinition, revision: storedRevision })),
    createDraftRevision: vi.fn(async () => ({
      definition: storedDefinition,
      revision: storedRevision,
    })),
    publish: vi.fn(async () => storedDefinition),
    publishCli: vi.fn(async () => ({ status: "pending_confirmation", requestId: "req_example" })),
    confirmCliPublication: vi.fn(async () => storedDefinition),
    saveCliOwnership: vi.fn(async () => storedDefinition),
    deactivate: vi.fn(async () => storedDefinition),
    restore: vi.fn(async () => storedDefinition),
    revoke: vi.fn(async () => storedDefinition),
  };

  const publications = {
    list: vi.fn(async () => ({ items: [] })),
    get: vi.fn(async () => ({})),
    create: vi.fn(async () => ({})),
    submit: vi.fn(async () => ({})),
    review: vi.fn(async () => ({})),
    publish: vi.fn(async () => ({})),
    revoke: vi.fn(async () => ({})),
  };

  const skillNamespaces = {
    publicationAccess: vi.fn(async () => ({ role: "admin" as const, namespaces: ["acme"] })),
    listNamespaces: vi.fn(async () => ({ items: [] })),
    createNamespace: vi.fn(async () => undefined),
    grantNamespace: vi.fn(async () => undefined),
    revokeNamespace: vi.fn(async () => undefined),
  };

  const control = {
    overview: vi.fn(async () => ({})),
    agentMetrics: vi.fn(async () => []),
    listModelProviders: vi.fn<AdminControlApiDependencies["control"]["listModelProviders"]>(
      async () => [],
    ),
    listMemoryProviders: vi.fn(async () => []),
    listRuntimeSettings: vi.fn(async () => []),
    listAudits: vi.fn(async () => []),
    listUsers: vi.fn(async () => ({ total: 0, items: [] })),
    updateUserStatus: vi.fn(async () => ({})),
    createModelDraftForCredentialSetup: vi.fn(),
    saveModelConfiguration: vi.fn(async () => ({})),
    saveMemoryConfiguration: vi.fn(async () => ({})),
    saveRuntimeSettingsConfiguration: vi.fn(async () => ({})),
    probe: vi.fn(async () => ({})),
    publish: vi.fn(async () => ({})),
  };

  const userApp = {
    read: vi.fn(async () => ({
      enabled: true,
      agentDefinitionId: "agent_isolation",
      generation: 1,
    })),
    save: vi.fn(async () => ({
      enabled: false,
      agentDefinitionId: "agent_isolation",
      generation: 2,
    })),
  };

  const branding = {
    read: vi.fn(async () => DEFAULT_BRANDING),
    save: vi.fn(async () => DEFAULT_BRANDING),
  };

  const identity = {
    read: vi.fn(async () => ({})),
    save: vi.fn(async () => ({})),
  };
  const integrations = {
    createKey: vi.fn(),
    rotateKey: vi.fn(),
    createWebhook: vi.fn(),
    rotateWebhook: vi.fn(),
  };

  const controlAccess = {
    resolveRole: vi.fn(async () => creatorRole),
    resolveActor: vi.fn(async () => ({
      displayName: "管理员",
    })),
  };
  const runs = {
    listRuns: vi.fn(async () => ({ items: [], contentAccess: true })),
    getRunDetail: vi.fn(),
    readRunContent: vi.fn(),
    readTrajectory: vi.fn(),
    listArtifacts: vi.fn(),
    downloadArtifact: vi.fn(),
  };

  const updateSuite = vi.fn(async () => evaluationRedesignFixtures.suiteVisible.data);
  const evaluations = {
    draftImportCases: vi.fn(async () => ({ items: [] })),
    importRunCases: vi.fn(async () => ({
      suiteId: "suite_mine",
      contentVersion: 2,
      items: [],
    })),
    listCases: vi.fn(async () => evaluationRedesignFixtures.casesRedacted.data),
  };
  const app = createAdminControlApiApp(
    {
      auth,
      runs,
      accessTokens,
      independentEvaluations: {
        independent: { updateSuite, listCases: evaluations.listCases },
        draftImportCases: evaluations.draftImportCases,
        importRunCases: evaluations.importRunCases,
      } as unknown as NonNullable<AdminControlApiDependencies["independentEvaluations"]>,
      controlAccess,
      agents: agents as unknown as NonNullable<AdminControlApiDependencies["agents"]>,
      control: control as unknown as AdminControlApiDependencies["control"],
      identity: identity as unknown as AdminControlApiDependencies["identity"],
      userApp: userApp as unknown as NonNullable<AdminControlApiDependencies["userApp"]>,
      integrations: integrations as unknown as NonNullable<
        AdminControlApiDependencies["integrations"]
      >,
      branding: branding as unknown as NonNullable<AdminControlApiDependencies["branding"]>,
      modelCatalog: { listProviders: () => [], findModels: () => [] },
      skills: {
        publications:
          publications as unknown as AdminControlApiDependencies["skills"]["publications"],
      },
      skillNamespaces: skillNamespaces as unknown as NonNullable<
        AdminControlApiDependencies["skillNamespaces"]
      >,
      readiness: { async probe() {} },
    },
    { logger: false },
  );

  const reset = () => {
    auditSeq = 0;
    creatorRole = "admin";
    finishUseError = undefined;
    authenticateError = undefined;
    vi.clearAllMocks();
  };

  return {
    app,
    auth,
    authenticate,
    finishUse,
    listTokens,
    createToken,
    revokeToken,
    revokeSelf,
    fallback,
    agents,
    updateSuite,
    evaluations,
    allowsWorkflowObjects,
    publications,
    skillNamespaces,
    control,
    userApp,
    integrations,
    branding,
    identity,
    controlAccess,
    runs,
    reset,
    setCreatorRole: (role: "admin" | "operator" | "viewer" | undefined) => {
      creatorRole = role;
    },
    setFinishUseError: (error: Error | undefined) => {
      finishUseError = error;
    },
    setAuthenticateError: (error: Error | undefined) => {
      authenticateError = error;
    },
  };
}

it("单独授权后允许发布 Skill，每次请求复核角色并记录令牌审计", async () => {
  const h = createIsolationHarness();
  const request = (token: string) =>
    h.app.inject({
      method: "GET",
      url: "/v1/admin/skill-submissions",
      headers: { authorization: `Bearer ${token}` },
    });
  try {
    expect((await request(FULL_TOKEN)).statusCode).toBe(403);
    expect((await request(PUBLISH_TOKEN)).statusCode).toBe(200);
    expect(h.publications.list).toHaveBeenCalledExactlyOnceWith({
      userId: "user_admin",
      limit: 30,
    });
    expect(h.finishUse).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "tok_publish" }),
      true,
    );
    for (const [path, payload] of [
      ["api-keys", { name: "目录集成", scopes: ["threads:read"] }],
      ["api-keys/key_example/rotate"],
      [
        "webhooks",
        {
          name: "运行通知",
          endpointUrl: "https://hooks.example.invalid/",
          eventTypes: ["run.succeeded"],
        },
      ],
      ["webhooks/hook_example/rotate-secret"],
    ] as const) {
      const response = await h.app.inject({
        method: "POST",
        url: `/v1/admin/control/integrations/tenant_personal/${path}`,
        headers: { authorization: `Bearer ${PUBLISH_TOKEN}` },
        ...(payload === undefined ? {} : { payload }),
      });
      expect(response.statusCode, path).toBe(403);
    }
    for (const action of Object.values(h.integrations)) expect(action).not.toHaveBeenCalled();
    expect(
      (
        await h.app.inject({
          method: "POST",
          url: "/v1/admin/control/cli-login/approve",
          headers: { authorization: `Bearer ${PUBLISH_TOKEN}` },
          payload: { code: "ABCDEFGH", writeAccess: true, delegatedScopes: ["skill:publish"] },
        })
      ).statusCode,
    ).toBe(403);
    h.setCreatorRole("viewer");
    expect((await request(PUBLISH_TOKEN)).statusCode).toBe(403);
    expect(h.finishUse).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "tok_publish" }),
      false,
    );
  } finally {
    await h.app.close();
  }
});

it("评测设置更新检查写入凭据、管理员角色和套件工作区", async () => {
  const h = createIsolationHarness();
  const payload = { expectedContentVersion: 2, changes: { reviewer: null } };
  const change = (token: string, suiteId: string, method: "PATCH" | "DELETE" = "PATCH") =>
    h.app.inject({
      method,
      url: `/v1/admin/control/evaluation-suites/${suiteId}`,
      headers: { authorization: `Bearer ${token}`, "if-match": '"2"' },
      ...(method === "PATCH" ? { payload } : {}),
    });
  try {
    expect((await change(READ_TOKEN, "suite_refund")).statusCode).toBe(403);
    expect((await change(PUBLISH_TOKEN, "suite_other")).statusCode).toBe(404);
    expect((await change(PUBLISH_TOKEN, "suite_refund", "DELETE")).statusCode).toBe(403);
    expect((await change(PUBLISH_TOKEN, "suite_refund")).statusCode).toBe(200);
    expect(h.allowsWorkflowObjects).toHaveBeenLastCalledWith(
      "user_admin",
      "tenant_personal",
      [],
      "suite_refund",
    );
    h.setCreatorRole("operator");
    expect((await change(PUBLISH_TOKEN, "suite_refund")).statusCode).toBe(403);
    expect(h.updateSuite).toHaveBeenCalledExactlyOnceWith("user_admin", "suite_refund", payload);
  } finally {
    await h.app.close();
  }
});

it("真实用户端 Run 需要单独勾选，原 Run 入口仍限制个人空间", async () => {
  const h = createIsolationHarness();
  const list = (token: string, path: string) =>
    h.app.inject({
      method: "POST",
      url: `/v1/admin/control/${path}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { tenantId: "tenant_real_user" },
    });
  try {
    expect((await list(PUBLISH_TOKEN, "user-app-runs")).statusCode).toBe(403);
    expect((await list(USER_RUNS_TOKEN, "runs")).statusCode).toBe(404);
    expect(h.runs.listRuns).not.toHaveBeenCalled();
    expect((await list(USER_RUNS_TOKEN, "user-app-runs")).statusCode).toBe(200);
    expect(h.runs.listRuns).toHaveBeenCalledExactlyOnceWith(
      "user_admin",
      { tenantId: "tenant_real_user", limit: 50 },
      { kind: "user-app", tokenId: "tok_user_runs" },
    );
    expect(h.finishUse).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "tok_user_runs" }),
      true,
    );
    h.setCreatorRole("operator");
    expect((await list(USER_RUNS_TOKEN, "user-app-runs")).statusCode).toBe(403);
    expect(h.runs.listRuns).toHaveBeenCalledTimes(1);
  } finally {
    await h.app.close();
  }
});

it("把真实运行加入评测集需要用户端对话授权，并检查套件工作区", async () => {
  const h = createIsolationHarness();
  const run = { tenantId: "tenant_real_user", runId: "run_1" };
  const draft = (token: string, options?: { suiteId?: string; omitPlaceholders?: boolean }) =>
    h.app.inject({
      method: "POST",
      url: "/v1/admin/control/evaluations/import-sources/drafts",
      headers: { authorization: `Bearer ${token}` },
      payload: { items: [run], ...options },
    });
  const importRuns = (token: string, suiteId: string) =>
    h.app.inject({
      method: "POST",
      url: `/v1/admin/control/evaluation-suites/${suiteId}/import-cases`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        items: [
          { ...run, assertions: [{ kind: "model_score", minimumScore: 0.7, rubric: "标准" }] },
        ],
      },
    });
  try {
    for (const token of [READ_TOKEN, FULL_TOKEN, PUBLISH_TOKEN]) {
      expect((await draft(token)).statusCode).toBe(403);
      expect((await importRuns(token, "suite_mine")).statusCode).toBe(403);
    }
    expect((await draft(USER_RUNS_TOKEN, { suiteId: "suite_other" })).statusCode).toBe(404);
    expect((await importRuns(USER_RUNS_TOKEN, "suite_other")).statusCode).toBe(404);
    const invalid = await draft(USER_RUNS_TOKEN, { omitPlaceholders: true });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().validationErrors).toEqual([
      expect.objectContaining({ path: "/omitPlaceholders", code: "INVALID_VALUE" }),
    ]);
    expect(h.evaluations.draftImportCases).not.toHaveBeenCalled();
    expect(h.evaluations.importRunCases).not.toHaveBeenCalled();

    const access = { kind: "user-app", tokenId: "tok_user_runs" };
    expect((await draft(USER_RUNS_TOKEN, { suiteId: "suite_mine" })).statusCode).toBe(200);
    expect(h.evaluations.draftImportCases).toHaveBeenCalledExactlyOnceWith(
      "user_admin",
      { items: [run], suiteId: "suite_mine" },
      access,
    );
    expect((await importRuns(USER_RUNS_TOKEN, "suite_mine")).statusCode).toBe(200);
    expect(h.evaluations.importRunCases).toHaveBeenCalledExactlyOnceWith(
      "user_admin",
      "suite_mine",
      expect.objectContaining({ items: [expect.objectContaining(run)] }),
      access,
    );
    expect(h.finishUse).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "tok_user_runs" }),
      true,
    );
    h.setCreatorRole("operator");
    expect((await importRuns(USER_RUNS_TOKEN, "suite_mine")).statusCode).toBe(403);
    expect(h.evaluations.importRunCases).toHaveBeenCalledTimes(1);

    // 浏览器会话不带凭据范围，仍由仓储按管理员身份校验并审计。
    h.setCreatorRole("admin");
    expect((await draft("hoox_session_valid")).statusCode).toBe(200);
    expect(h.evaluations.draftImportCases).toHaveBeenLastCalledWith(
      "user_session_admin",
      { items: [run] },
      undefined,
    );
  } finally {
    await h.app.close();
  }
});

it("命令行读取评测用例时把凭据交给仓储判断来源，浏览器会话不受影响", async () => {
  const h = createIsolationHarness();
  const list = (token: string) =>
    h.app.inject({
      url: "/v1/admin/control/evaluation-suites/suite_mine/cases",
      headers: { authorization: `Bearer ${token}` },
    });
  try {
    expect((await list(PUBLISH_TOKEN)).statusCode).toBe(200);
    expect(h.evaluations.listCases).toHaveBeenLastCalledWith(
      "user_admin",
      "suite_mine",
      expect.anything(),
      { workspaceId: "tenant_personal", tokenId: "tok_publish" },
    );
    expect((await list("hoox_session_valid")).statusCode).toBe(200);
    expect(h.evaluations.listCases).toHaveBeenLastCalledWith(
      "user_session_admin",
      "suite_mine",
      expect.anything(),
      undefined,
    );
  } finally {
    await h.app.close();
  }
});

it("现有 CLI 委托不可下载后台验证交付文件", async () => {
  const h = createIsolationHarness();
  const base = "/v1/admin/control/runs/tenant_personal/run_test/artifacts";
  try {
    for (const token of [FULL_TOKEN, PUBLISH_TOKEN, USER_RUNS_TOKEN]) {
      for (const url of [base, `${base}/artifact_test/download`]) {
        const response = await h.app.inject({ url, headers: { authorization: `Bearer ${token}` } });
        expect(response.statusCode).toBe(403);
      }
    }
    expect(h.runs.listArtifacts).not.toHaveBeenCalled();
    expect(h.runs.downloadArtifact).not.toHaveBeenCalled();
  } finally {
    await h.app.close();
  }
});

it("单独授权后才允许同空间列表和下载，撤销与跨空间请求不触达文件", async () => {
  const h = createIsolationHarness();
  const base = "/v1/admin/control/runs/tenant_personal/run_test/artifacts";
  const headers = { authorization: `Bearer ${VALIDATION_ARTIFACTS_TOKEN}` };
  h.runs.listArtifacts.mockResolvedValue({ items: [] });
  h.runs.downloadArtifact.mockResolvedValue({
    bytes: Uint8Array.of(1),
    sizeBytes: 1,
    sha256: "a".repeat(64),
  });
  try {
    for (const url of [base, `${base}/artifact_test/download`]) {
      expect(
        (await h.app.inject({ url: url.replace("tenant_personal", "tenant_other"), headers }))
          .statusCode,
      ).toBe(404);
      expect(h.finishUse).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "tok_validation_artifacts" }),
        false,
      );
      expect((await h.app.inject({ url, headers })).statusCode).toBe(200);
      expect(h.finishUse).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: "tok_validation_artifacts",
          route: expect.stringContaining("/artifacts"),
        }),
        true,
      );
      // 模拟通过初次解析后在最终用途确认前被撤销。
      h.finishUse.mockResolvedValueOnce(false);
      expect((await h.app.inject({ url, headers })).statusCode).toBe(401);
    }
    expect(h.runs.listArtifacts).toHaveBeenCalledExactlyOnceWith(
      "user_admin",
      "tenant_personal",
      "run_test",
      { kind: "workspace" },
    );
    expect(h.runs.downloadArtifact).toHaveBeenCalledExactlyOnceWith(
      "user_admin",
      "tenant_personal",
      "run_test",
      "artifact_test",
      { kind: "workspace" },
    );
  } finally {
    await h.app.close();
  }
});

it("命令行供应商目录不回显既有地址中的访问参数", async () => {
  const h = createIsolationHarness();
  try {
    const placeholder = "provider-query-placeholder";
    h.control.listModelProviders.mockResolvedValueOnce([
      {
        revision: 1,
        versionToken: 1,
        status: "active",
        probeStatus: "healthy",
        configuration: {
          ...modelConfiguration,
          baseUrl: `https://model.example.invalid/v1?key=${placeholder}`,
          credentialConfigured: true,
        },
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
        createdBy: "user_admin",
      },
    ]);
    const response = await h.app.inject({
      method: "GET",
      url: "/v1/admin/control/model-providers",
      headers: { authorization: `Bearer ${PUBLISH_TOKEN}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body.includes(placeholder)).toBe(false);
    expect(response.json().data.items[0].configuration.baseUrl).toBe(
      "https://model.example.invalid/v1",
    );
  } finally {
    await h.app.close();
  }
});

it("模型委托凭据只能创建无密钥草稿，旧凭据无新增权限", async () => {
  const h = createIsolationHarness();
  const request = {
    method: "POST" as const,
    url: "/v1/admin/control/model-providers/cli-drafts",
    headers: {
      authorization: `Bearer ${MODEL_TOKEN}`,
      "idempotency-key": "draft-civic-model",
    },
  };
  const secret = "provider-placeholder-never-print";
  try {
    for (const override of [
      { apiKey: secret },
      { reuseCredentialFromRevision: 1 },
      { baseUrl: `https://model.example.invalid/v1?key=${secret}` },
      { headers: { Authorization: secret } },
      { proxyUrl: "https://proxy.example.invalid" },
    ]) {
      const response = await h.app.inject({
        ...request,
        payload: { ...modelConfiguration, ...override },
      });
      expect(response.statusCode).toBe(400);
      expect(response.body.includes(secret)).toBe(false);
    }
    const oldCredential = await h.app.inject({
      ...request,
      headers: { ...request.headers, authorization: `Bearer ${FULL_TOKEN}` },
      payload: modelConfiguration,
    });
    expect(oldCredential.statusCode).toBe(403);
    const browserOnly = await h.app.inject({
      ...request,
      method: "PUT",
      url: "/v1/admin/control/model-providers/current",
      payload: { ...modelConfiguration, reuseCredentialFromRevision: 1, expectedGeneration: 1 },
    });
    expect(browserOnly.statusCode).toBe(403);
    expect(h.control.createModelDraftForCredentialSetup).not.toHaveBeenCalled();
    expect(h.control.saveModelConfiguration).not.toHaveBeenCalled();

    h.control.createModelDraftForCredentialSetup.mockResolvedValueOnce({
      revision: 1,
      versionToken: 1,
      status: "draft",
      probeStatus: "untested",
      configuration: { ...modelConfiguration, credentialConfigured: false },
      createdBy: "user_admin",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    });
    const created = await h.app.inject({ ...request, payload: modelConfiguration });
    expect(created.statusCode).toBe(201);
    expect(created.json().data).toMatchObject({
      credentialStatus: "pending_credential",
      configuration: { credentialConfigured: false },
    });
    expect(h.control.createModelDraftForCredentialSetup).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ actorUserId: "user_admin" }),
      modelConfiguration,
    );
  } finally {
    await h.app.close();
  }
});

it("CLI 可请求上线发布，后台会话才能确认或变更归属", async () => {
  const h = createIsolationHarness();
  const headers = {
    authorization: `Bearer ${PUBLISH_TOKEN}`,
    "idempotency-key": "publish-bound-agent",
  };
  const agent = "/v1/admin/control/agent-definitions/agent_isolation";
  try {
    const publish = await h.app.inject({
      method: "POST",
      url: `${agent}/revisions/rev_1/publish`,
      headers,
      payload: { expectedGeneration: 1 },
    });
    expect(publish.statusCode).toBe(200);
    expect(publish.json().data).toEqual({
      status: "pending_confirmation",
      confirmationUrl: "/admin/agent-definitions/agent_isolation?confirmPublication=req_example",
    });
    expect(h.agents.publish).not.toHaveBeenCalled();
    expect(h.agents.publishCli).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenId: "tok_publish",
        cliWorkspaceId: "tenant_personal",
      }),
    );
    const confirm = await h.app.inject({
      method: "POST",
      url: `${agent}/cli-publications/req_example`,
      headers,
      payload: {},
    });
    expect(confirm.statusCode).toBe(403);
    expect(h.agents.confirmCliPublication).not.toHaveBeenCalled();
    const transfer = await h.app.inject({
      method: "PUT",
      url: `${agent}/cli-ownership`,
      headers,
      payload: { assigned: true, expectedGeneration: 1 },
    });
    expect(transfer.statusCode).toBe(403);
    expect(h.agents.saveCliOwnership).not.toHaveBeenCalled();
    const browser = await h.app.inject({
      method: "POST",
      url: `${agent}/cli-publications/req_example`,
      headers: { authorization: "Bearer hoox_session_valid" },
      payload: {},
    });
    expect(browser.statusCode).toBe(200);
    expect(h.agents.confirmCliPublication).toHaveBeenCalledExactlyOnceWith(
      "user_session_admin",
      "agent_isolation",
      "req_example",
    );
  } finally {
    await h.app.close();
  }
});

describe("createAdminAccessTokenAuthResolver 路由元数据与失败关闭边界", () => {
  it("缺少可信路由元数据时对有效令牌写拒绝审计且不回退，无效令牌不写 finishUse", async () => {
    const harness = createIsolationHarness();
    try {
      const denied = await harness.auth.resolve({
        authorization: `Bearer ${FULL_TOKEN}`,
        requestId: "req-no-route",
      });
      expect(denied).toBeUndefined();
      expect(harness.authenticate).toHaveBeenCalledWith(FULL_TOKEN, "UNKNOWN UNKNOWN");
      expect(harness.finishUse).toHaveBeenCalledWith(
        expect.objectContaining({ id: "tok_full", route: "UNKNOWN UNKNOWN" }),
        false,
      );
      expect(harness.fallback.resolve).not.toHaveBeenCalled();

      harness.reset();
      const unknown = await harness.auth.resolve({
        authorization: `Bearer ${UNKNOWN_TOKEN}`,
        requestId: "req-unknown-no-route",
      });
      expect(unknown).toBeUndefined();
      expect(harness.authenticate).toHaveBeenCalledWith(UNKNOWN_TOKEN, "UNKNOWN UNKNOWN");
      expect(harness.finishUse).not.toHaveBeenCalled();
      expect(harness.fallback.resolve).not.toHaveBeenCalled();
    } finally {
      await harness.app.close();
    }
  });

  it("格式无效的管理令牌直接拒绝，既不查询仓储也不回退到会话", async () => {
    const harness = createIsolationHarness();
    try {
      for (const malformed of MALFORMED_TOKENS) {
        const result = await harness.auth.resolve({
          authorization: `Bearer ${malformed}`,
          requestId: "req-malformed",
          route: { method: "GET", path: "/v1/admin/control/agent-definitions", dryRun: false },
        });
        expect(result, malformed).toBeUndefined();
      }
      expect(harness.authenticate).not.toHaveBeenCalled();
      expect(harness.finishUse).not.toHaveBeenCalled();
      expect(harness.fallback.resolve).not.toHaveBeenCalled();
    } finally {
      await harness.app.close();
    }
  });

  it("无路由元数据时的拒绝审计写入失败向外抛错，绝不静默放行或回退", async () => {
    const harness = createIsolationHarness();
    try {
      harness.setFinishUseError(new PersistenceError("UNAVAILABLE", "审计写入不可用"));
      await expect(
        harness.auth.resolve({
          authorization: `Bearer ${FULL_TOKEN}`,
          requestId: "req-audit-fail",
        }),
      ).rejects.toMatchObject({ code: "UNAVAILABLE" });
      expect(harness.fallback.resolve).not.toHaveBeenCalled();
    } finally {
      await harness.app.close();
    }
  });
});

describe("统一管理 API 同进程 listener 的管理令牌职责隔离", () => {
  const harness = createIsolationHarness();

  beforeAll(async () => {
    await harness.app.ready();
  });

  beforeEach(() => {
    harness.reset();
  });

  afterAll(async () => {
    await harness.app.close();
  });

  it("允许的 Agent 配置读写按 scope 与创建者角色放行并记录 scope_allowed / scope_denied", async () => {
    const readHeaders = { authorization: `Bearer ${READ_TOKEN}` };
    const readRequests = [
      { method: "GET" as const, url: "/v1/admin/control/agent-access" },
      { method: "GET" as const, url: "/v1/admin/control/agent-definitions" },
      {
        method: "GET" as const,
        url: "/v1/admin/control/agent-definitions/agent_isolation/revisions",
      },
      {
        method: "GET" as const,
        url: "/v1/admin/control/agent-definitions/agent_isolation/revisions/rev_1",
      },
      {
        method: "GET" as const,
        url: "/v1/admin/control/agent-definitions/agent_isolation/revisions/rev_1/export",
      },
      {
        method: "POST" as const,
        url: "/v1/admin/control/agent-definitions/import",
        payload: { yaml: sampleYaml, dryRun: true },
      },
    ];
    for (const request of readRequests) {
      const response = await harness.app.inject({ ...request, headers: readHeaders });
      expect(response.statusCode, `${request.method} ${request.url}: ${response.body}`).toBe(200);
    }
    expect(harness.finishUse).toHaveBeenCalledTimes(readRequests.length);
    for (const call of harness.finishUse.mock.calls) {
      expect(call[1]).toBe(true);
    }
    expect(harness.agents.createDraft).not.toHaveBeenCalled();
    expect(harness.fallback.resolve).not.toHaveBeenCalled();

    // 只读令牌执行真实导入（dryRun 为 false）必须 403 且写拒绝审计。
    harness.reset();
    for (const request of [
      {
        url: "/v1/admin/control/agent-definitions/import",
        payload: { yaml: sampleYaml, dryRun: false },
      },
      {
        url: "/v1/admin/control/agent-definitions/agent_isolation/import",
        payload: { yaml: sampleYaml, dryRun: false, expectedGeneration: 1 },
      },
    ]) {
      const response = await harness.app.inject({
        method: "POST",
        url: request.url,
        headers: { ...readHeaders, "idempotency-key": "idem-read-denied" },
        payload: request.payload,
      });
      expect(response.statusCode, request.url).toBe(403);
    }
    expect(harness.agents.createDraft).not.toHaveBeenCalled();
    expect(harness.agents.createDraftRevision).not.toHaveBeenCalled();
    expect(harness.finishUse).toHaveBeenCalledTimes(2);
    for (const call of harness.finishUse.mock.calls) {
      expect(call[1]).toBe(false);
    }

    // 仅含 write scope 的令牌在 agent-access 探针与非 dryRun 导入上按操作员角色生效。
    harness.reset();
    harness.setCreatorRole("operator");
    const probe = await harness.app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-access",
      headers: { authorization: `Bearer ${WRITE_TOKEN}` },
    });
    expect(probe.statusCode).toBe(200);
    expect(probe.json().data).toEqual({
      canRead: false,
      canWrite: true,
      canPublish: false,
      autoRenew: false,
      expiresAt: "2026-12-23T20:00:00.000Z",
    });
    const imported = await harness.app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/import",
      headers: {
        authorization: `Bearer ${WRITE_TOKEN}`,
        "idempotency-key": "idem-write-allowed-1",
      },
      payload: { yaml: sampleYaml, dryRun: false },
    });
    expect(imported.statusCode, imported.body).toBe(201);
    expect(harness.agents.createDraft).toHaveBeenCalledOnce();
    expect(harness.finishUse).toHaveBeenCalledTimes(2);
    expect(harness.finishUse.mock.calls.every((call) => call[1] === true)).toBe(true);

    // viewer 即使持有 write 令牌也不能导入写库。
    harness.reset();
    harness.setCreatorRole("viewer");
    const viewerImport = await harness.app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/import",
      headers: {
        authorization: `Bearer ${FULL_TOKEN}`,
        "idempotency-key": "idem-viewer-denied",
      },
      payload: { yaml: sampleYaml, dryRun: false },
    });
    expect(viewerImport.statusCode).toBe(403);
    expect(harness.agents.createDraft).not.toHaveBeenCalled();
    expect(harness.finishUse).toHaveBeenCalledWith(
      expect.objectContaining({ id: "tok_full" }),
      false,
    );
    expect(harness.fallback.resolve).not.toHaveBeenCalled();
  });

  it("拒绝满权限管理令牌访问同一 listener 上的 Skill 发布路由且不回退会话", async () => {
    const headers = {
      authorization: `Bearer ${FULL_TOKEN}`,
      "idempotency-key": "idem-skill-denied",
    };
    const skillRequests = [
      { method: "GET" as const, url: "/v1/admin/skill-submissions" },
      { method: "GET" as const, url: "/v1/admin/skill-submissions/sub_1" },
      {
        method: "POST" as const,
        url: "/v1/admin/skill-submissions",
        payload: sampleSubmissionBody,
      },
      {
        method: "POST" as const,
        url: "/v1/admin/skill-submissions/sub_1/submit",
        payload: { expectedVersionToken: 1 },
      },
      {
        method: "POST" as const,
        url: "/v1/admin/skill-submissions/sub_1/review",
        payload: { expectedVersionToken: 1, decision: "approve" },
      },
      {
        method: "POST" as const,
        url: "/v1/admin/skill-submissions/sub_1/publish",
        payload: { expectedVersionToken: 1, recommended: true },
      },
      {
        method: "POST" as const,
        url: "/v1/admin/skill-submissions/sub_1/revoke",
        payload: { expectedVersionToken: 1 },
      },
    ];
    const expectedRoutes = [
      "GET /v1/admin/skill-submissions",
      "GET /v1/admin/skill-submissions/:submissionId",
      "POST /v1/admin/skill-submissions",
      "POST /v1/admin/skill-submissions/:submissionId/submit",
      "POST /v1/admin/skill-submissions/:submissionId/review",
      "POST /v1/admin/skill-submissions/:submissionId/publish",
      "POST /v1/admin/skill-submissions/:submissionId/revoke",
    ];
    for (const request of skillRequests) {
      const response = await harness.app.inject({ ...request, headers });
      expect(response.statusCode, `${request.method} ${request.url}: ${response.body}`).toBe(403);
      expect(response.json().error.code).toBe("FORBIDDEN");
    }
    expect(harness.authenticate).toHaveBeenCalledTimes(skillRequests.length);
    expect(harness.authenticate.mock.calls).toEqual(
      expectedRoutes.map((route) => [FULL_TOKEN, route]),
    );
    expect(harness.finishUse).toHaveBeenCalledTimes(skillRequests.length);
    for (const [index, call] of harness.finishUse.mock.calls.entries()) {
      expect(call[0]).toMatchObject({ id: "tok_full", route: expectedRoutes[index] });
      expect(call[1]).toBe(false);
    }
    expect(harness.fallback.resolve).not.toHaveBeenCalled();
    for (const fn of Object.values(harness.publications)) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("拒绝满权限管理令牌访问同一 listener 上的 Skill 命名空间路由且不回退会话", async () => {
    const headers = { authorization: `Bearer ${FULL_TOKEN}` };
    const namespaceRequests = [
      { method: "GET" as const, url: "/v1/admin/control/skill-publication-access" },
      { method: "GET" as const, url: "/v1/admin/control/skill-namespaces" },
      {
        method: "POST" as const,
        url: "/v1/admin/control/skill-namespaces",
        payload: { namespace: "acme" },
      },
      {
        method: "POST" as const,
        url: "/v1/admin/control/skill-namespaces/acme/publishers",
        payload: { userId: "user_other" },
      },
      {
        method: "DELETE" as const,
        url: "/v1/admin/control/skill-namespaces/acme/publishers/user_other",
      },
    ];
    const expectedRoutes = [
      "GET /v1/admin/control/skill-publication-access",
      "GET /v1/admin/control/skill-namespaces",
      "POST /v1/admin/control/skill-namespaces",
      "POST /v1/admin/control/skill-namespaces/:namespace/publishers",
      "DELETE /v1/admin/control/skill-namespaces/:namespace/publishers/:userId",
    ];
    for (const request of namespaceRequests) {
      const response = await harness.app.inject({ ...request, headers });
      expect(response.statusCode, `${request.method} ${request.url}: ${response.body}`).toBe(403);
      expect(response.json().error.code).toBe("FORBIDDEN");
    }
    expect(harness.authenticate).toHaveBeenCalledTimes(namespaceRequests.length);
    expect(harness.authenticate.mock.calls).toEqual(
      expectedRoutes.map((route) => [FULL_TOKEN, route]),
    );
    expect(harness.finishUse).toHaveBeenCalledTimes(namespaceRequests.length);
    for (const [index, call] of harness.finishUse.mock.calls.entries()) {
      expect(call[0]).toMatchObject({ id: "tok_full", route: expectedRoutes[index] });
      expect(call[1]).toBe(false);
    }
    expect(harness.fallback.resolve).not.toHaveBeenCalled();
    for (const fn of Object.values(harness.skillNamespaces)) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("独立挂载 Skill 与命名空间子插件时，缺少 route 元数据仍由解析器拒绝并写审计", async () => {
    const standalone = Fastify({ logger: false });
    registerSkillAdminApiRoutes(standalone, {
      auth: harness.auth,
      publications:
        harness.publications as unknown as AdminControlApiDependencies["skills"]["publications"],
    });
    registerSkillNamespaceRoutes(standalone, {
      auth: harness.auth,
      publications: harness.skillNamespaces as unknown as NonNullable<
        AdminControlApiDependencies["skillNamespaces"]
      >,
    });
    try {
      const skillResponse = await standalone.inject({
        method: "GET",
        url: "/v1/admin/skill-submissions",
        headers: { authorization: `Bearer ${FULL_TOKEN}` },
      });
      expect(skillResponse.statusCode).toBe(404);
      expect(skillResponse.json().error.code).toBe("NOT_FOUND");
      const namespaceResponse = await standalone.inject({
        method: "GET",
        url: "/v1/admin/control/skill-namespaces",
        headers: { authorization: `Bearer ${FULL_TOKEN}` },
      });
      expect(namespaceResponse.statusCode).toBe(401);
      expect(namespaceResponse.json().error.code).toBe("UNAUTHORIZED");
      expect(harness.authenticate.mock.calls).toEqual([
        [FULL_TOKEN, "UNKNOWN UNKNOWN"],
        [FULL_TOKEN, "UNKNOWN UNKNOWN"],
      ]);
      expect(harness.finishUse).toHaveBeenCalledTimes(2);
      expect(harness.finishUse.mock.calls.every((call) => call[1] === false)).toBe(true);
      expect(harness.fallback.resolve).not.toHaveBeenCalled();
      expect(harness.publications.list).not.toHaveBeenCalled();
      expect(harness.skillNamespaces.listNamespaces).not.toHaveBeenCalled();
    } finally {
      await standalone.close();
    }
  });

  it("拒绝满权限管理令牌访问非白名单控制面与 Agent 生命周期变更路由", async () => {
    const headers = {
      authorization: `Bearer ${FULL_TOKEN}`,
      "idempotency-key": "idem-control-denied",
    };
    const deniedRequests = [
      { method: "GET" as const, url: "/v1/admin/control/access" },
      { method: "GET" as const, url: "/v1/admin/control/access-tokens" },
      {
        method: "POST" as const,
        url: "/v1/admin/control/access-tokens",
        payload: { name: "越权签发", scopes: ["agent-config:read"] },
      },
      { method: "GET" as const, url: "/v1/admin/control/user-app" },
      {
        method: "PUT" as const,
        url: "/v1/admin/control/user-app",
        payload: {
          enabled: false,
          agentDefinitionId: "agent_isolation",
          expectedGeneration: 1,
          requestId: "req-user-app-denied",
        },
      },
      { method: "GET" as const, url: "/v1/admin/control/branding" },
      { method: "GET" as const, url: "/v1/admin/control/identity" },
      { method: "GET" as const, url: "/v1/admin/control/runtime-settings" },
      { method: "GET" as const, url: "/v1/admin/control/model-providers" },
      {
        method: "POST" as const,
        url: "/v1/admin/control/agent-definitions/agent_isolation/publish",
        payload: { revisionId: "rev_1", expectedGeneration: 1 },
      },
      {
        method: "POST" as const,
        url: "/v1/admin/control/agent-definitions/agent_isolation/deactivate",
        payload: { expectedGeneration: 1 },
      },
      {
        method: "POST" as const,
        url: "/v1/admin/control/agent-definitions/agent_isolation/revisions/rev_1/revoke",
        payload: { expectedGeneration: 1, reason: "越权撤销" },
      },
    ];
    for (const request of deniedRequests) {
      const response = await harness.app.inject({ ...request, headers });
      expect(response.statusCode, `${request.method} ${request.url}: ${response.body}`).toBe(403);
    }
    expect(harness.finishUse).toHaveBeenCalledTimes(deniedRequests.length);
    for (const call of harness.finishUse.mock.calls) {
      expect(call[1]).toBe(false);
    }
    expect(harness.fallback.resolve).not.toHaveBeenCalled();
    expect(harness.listTokens).not.toHaveBeenCalled();
    expect(harness.createToken).not.toHaveBeenCalled();
    expect(harness.userApp.read).not.toHaveBeenCalled();
    expect(harness.userApp.save).not.toHaveBeenCalled();
    expect(harness.branding.read).not.toHaveBeenCalled();
    expect(harness.identity.read).not.toHaveBeenCalled();
    expect(harness.control.listRuntimeSettings).not.toHaveBeenCalled();
    expect(harness.control.listModelProviders).not.toHaveBeenCalled();
    expect(harness.agents.publish).not.toHaveBeenCalled();
    expect(harness.agents.deactivate).not.toHaveBeenCalled();
    expect(harness.agents.revoke).not.toHaveBeenCalled();
  });

  it("格式无效或未命中的管理令牌跨三类路由均拒绝、不回退且不触发业务写入", async () => {
    const importRequest = {
      method: "POST" as const,
      url: "/v1/admin/control/agent-definitions/import",
      payload: { yaml: sampleYaml, dryRun: false },
    };
    const requests = [
      importRequest,
      {
        method: "POST" as const,
        url: "/v1/admin/skill-submissions",
        payload: sampleSubmissionBody,
      },
      {
        method: "POST" as const,
        url: "/v1/admin/control/skill-namespaces",
        payload: { namespace: "acme" },
      },
    ];
    const lookupRequests = [
      importRequest,
      { method: "GET" as const, url: "/v1/admin/skill-submissions" },
      { method: "GET" as const, url: "/v1/admin/control/skill-namespaces" },
    ];
    for (const [token, matrix] of [
      [MALFORMED_TOKENS[0], requests],
      [UNKNOWN_TOKEN, lookupRequests],
    ] as const) {
      for (const request of matrix) {
        const response = await harness.app.inject({
          ...request,
          headers: { authorization: `Bearer ${token}`, "idempotency-key": "idem-invalid" },
        });
        expect(response.statusCode, request.url).toBe(401);
        expect(response.json().error.code).toBe("UNAUTHORIZED");
      }
      if (token === MALFORMED_TOKENS[0]) expect(harness.authenticate).not.toHaveBeenCalled();
    }
    expect(harness.authenticate).toHaveBeenCalledTimes(3);
    expect(harness.finishUse).not.toHaveBeenCalled();
    expect(harness.fallback.resolve).not.toHaveBeenCalled();
    expect(harness.agents.createDraft).not.toHaveBeenCalled();
    expect(harness.publications.create).not.toHaveBeenCalled();
    expect(harness.skillNamespaces.createNamespace).not.toHaveBeenCalled();
  });

  it("审计写入或令牌认证失败时对允许与拒绝路由都失败关闭，不执行业务写入也不回退", async () => {
    harness.setFinishUseError(new PersistenceError("UNAVAILABLE", "审计库故障"));
    const headers = {
      authorization: `Bearer ${FULL_TOKEN}`,
      "idempotency-key": "idem-audit-failure",
    };

    const allowedWrite = await harness.app.inject({
      method: "POST",
      url: "/v1/admin/control/agent-definitions/import",
      headers,
      payload: { yaml: sampleYaml, dryRun: false },
    });
    expect(allowedWrite.statusCode).toBe(503);
    expect(allowedWrite.json().error.code).toBe("DEPENDENCY_UNAVAILABLE");
    expect(harness.agents.createDraft).not.toHaveBeenCalled();

    const deniedControl = await harness.app.inject({
      method: "GET",
      url: "/v1/admin/control/access",
      headers,
    });
    expect(deniedControl.statusCode).toBe(503);
    expect(deniedControl.json().error.code).toBe("DEPENDENCY_UNAVAILABLE");

    const skillWrite = await harness.app.inject({
      method: "POST",
      url: "/v1/admin/skill-submissions",
      headers,
      payload: sampleSubmissionBody,
    });
    expect(skillWrite.statusCode).toBe(500);
    expect(skillWrite.json().error.code).toBe("INTERNAL");
    expect(harness.publications.create).not.toHaveBeenCalled();

    const namespaceWrite = await harness.app.inject({
      method: "POST",
      url: "/v1/admin/control/skill-namespaces",
      headers,
      payload: { namespace: "acme" },
    });
    expect(namespaceWrite.statusCode).toBe(500);
    expect(namespaceWrite.json().error.code).toBe("INTERNAL");
    expect(harness.skillNamespaces.createNamespace).not.toHaveBeenCalled();
    expect(harness.fallback.resolve).not.toHaveBeenCalled();

    // authenticate 自身故障同样失败关闭。
    harness.reset();
    harness.setAuthenticateError(new PersistenceError("UNAVAILABLE", "认证库故障"));
    const authFail = await harness.app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-definitions",
      headers,
    });
    expect(authFail.statusCode).toBe(503);
    expect(authFail.json().error.code).toBe("DEPENDENCY_UNAVAILABLE");
    expect(harness.agents.listDefinitions).not.toHaveBeenCalled();
    expect(harness.finishUse).not.toHaveBeenCalled();
    expect(harness.fallback.resolve).not.toHaveBeenCalled();
  });

  it("对照组：会话与开发身份正常走 fallback 访问全部三类路由，不触碰管理令牌仓储", async () => {
    for (const authorization of ["Bearer hoox_session_valid", "Bearer dev_admin"]) {
      harness.reset();
      const headers = { authorization };
      expect(
        (await harness.app.inject({ method: "GET", url: "/v1/admin/control/access", headers }))
          .statusCode,
      ).toBe(200);
      expect(
        (
          await harness.app.inject({
            method: "GET",
            url: "/v1/admin/control/agent-definitions",
            headers,
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await harness.app.inject({ method: "GET", url: "/v1/admin/skill-submissions", headers }))
          .statusCode,
      ).toBe(200);
      expect(
        (
          await harness.app.inject({
            method: "POST",
            url: "/v1/admin/control/skill-namespaces",
            headers,
            payload: { namespace: "acme" },
          })
        ).statusCode,
      ).toBe(200);
      expect(harness.fallback.resolve).toHaveBeenCalledTimes(4);
      expect(harness.authenticate).not.toHaveBeenCalled();
      expect(harness.finishUse).not.toHaveBeenCalled();
      expect(harness.skillNamespaces.createNamespace).toHaveBeenCalledWith(
        "user_session_admin",
        "acme",
      );
    }
  });
});

describe("命令行凭据撤销自己", () => {
  const harness = createIsolationHarness();
  const url = "/v1/admin/control/cli-login/revoke";
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    await harness.app.ready();
  });
  beforeEach(() => harness.reset());
  afterAll(async () => {
    await harness.app.close();
  });

  it.each([
    ["只读", READ_TOKEN],
    ["带委托权限", MODEL_TOKEN],
  ])("%s凭据可以撤销自己，且只撤销出示的这一个", async (_name, token) => {
    const response = await harness.app.inject({
      method: "POST",
      url: `${url}?tokenId=tok_full`,
      headers: bearer(token),
      payload: { tokenId: "tok_full", token: FULL_TOKEN },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ status: "revoked" });
    expect(harness.revokeSelf.mock.calls).toEqual([[token, `POST ${url}`]]);
    expect(harness.revokeToken).not.toHaveBeenCalled();
  });

  it("创建者失去后台角色后仍可撤销自己的凭据", async () => {
    harness.setCreatorRole(undefined);
    const response = await harness.app.inject({ method: "POST", url, headers: bearer(READ_TOKEN) });
    expect(response.statusCode).toBe(200);
  });

  it.each([
    ["没有凭据", {}],
    ["后台会话凭据", bearer("hoox_session_valid")],
    ["格式错误的令牌", bearer("hoox_at_short")],
  ])("%s不能调用", async (_name, headers) => {
    const response = await harness.app.inject({ method: "POST", url, headers });
    expect(response.statusCode).toBe(401);
    expect(harness.revokeSelf).not.toHaveBeenCalled();
  });

  it("不能借命令行凭据撤销或列出其他凭据", async () => {
    for (const [method, path] of [
      ["GET", "/v1/admin/control/access-tokens"],
      ["DELETE", "/v1/admin/control/access-tokens/00000000-0000-4000-8000-000000000001"],
    ] as const) {
      const response = await harness.app.inject({
        method,
        url: path,
        headers: bearer(FULL_TOKEN),
      });
      expect(response.statusCode, `${method} ${path}`).toBe(403);
    }
    expect(harness.listTokens).not.toHaveBeenCalled();
    expect(harness.revokeToken).not.toHaveBeenCalled();
  });
});
