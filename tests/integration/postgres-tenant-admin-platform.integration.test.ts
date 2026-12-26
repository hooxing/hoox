import { randomBytes, randomUUID } from "node:crypto";
import { digestCanonical, normalizeExternalToolSchema } from "@hoox/domain";
import { SkillPublicationService } from "@hoox/skill";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createAdminControlApiApp } from "../../runtime-ts/apps/admin-control-api/src/app.js";
import { createIdentityAdminService } from "../../runtime-ts/apps/admin-control-api/src/identity-configuration.js";
import { createPiModelCatalog } from "../../runtime-ts/apps/admin-control-api/src/pi-model-catalog.js";
import { createAdminAccessTokenAuthResolver } from "../../runtime-ts/apps/admin-control-api/src/session-auth.js";
import {
  AdminControlService,
  ExternalToolAdminService,
} from "../../runtime-ts/packages/admin-control/src/index.js";
import {
  ExternalToolCredentialCipher,
  ExternalToolDraftCredentialCipher,
} from "../../runtime-ts/packages/persistence/src/external-tool-credential.js";
import { ModelProviderCredentialCipher } from "../../runtime-ts/packages/persistence/src/model-provider-credential.js";
import { PgAdminAccessTokenRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-access-tokens.js";
import { PgAdminControlRepository } from "../../runtime-ts/packages/persistence/src/pg-admin-control.js";
import { PgBrandingRepository } from "../../runtime-ts/packages/persistence/src/pg-branding.js";
import { PgExternalToolAdminRepository } from "../../runtime-ts/packages/persistence/src/pg-external-tool-admin.js";
import { PgIdentityConfigurationRepository } from "../../runtime-ts/packages/persistence/src/pg-identity-configuration.js";
import { PgIntegrationAdminRepository } from "../../runtime-ts/packages/persistence/src/pg-integration-admin.js";
import { PgRuntimeConfigTransfer } from "../../runtime-ts/packages/persistence/src/pg-runtime-config-transfer.js";
import { PgSandboxControlRepository } from "../../runtime-ts/packages/persistence/src/pg-sandbox-configuration.js";
import {
  PgSkillPublicationAuthorization,
  PgSkillPublicationRepository,
} from "../../runtime-ts/packages/persistence/src/pg-skill-publication.js";
import { PgUserAppRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app.js";
import { PgUserAppFeatureSettingsRepository } from "../../runtime-ts/packages/persistence/src/pg-user-app-features.js";
import { PgAdminWebToolsConfigurationRepository } from "../../runtime-ts/packages/persistence/src/pg-web-tools-configuration.js";
import type { StableSkillPublicationObjectStore } from "../../runtime-ts/packages/persistence/src/skill-publication-object-store.js";
import { WebhookSecretCipher } from "../../runtime-ts/packages/persistence/src/webhook-crypto.js";
import { DEFAULT_BRANDING } from "../../runtime-ts/packages/protocol/src/branding.js";
import { previewHttpToolDeclaration } from "../../runtime-ts/packages/tool-router/src/http-external-tool.js";
import { createIsolationDatabase, seedIsolationTenants } from "./tenant-isolation-fixture.js";

let database: Awaited<ReturnType<typeof createIsolationDatabase>>;
let tenants: Awaited<ReturnType<typeof seedIsolationTenants>>;
let app: ReturnType<typeof createAdminControlApiApp>;
let accessTokens: PgAdminAccessTokenRepository;
let identities: readonly Actor[];

type Actor = { authorization: string };
type Operation = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  payload?: object;
  tables?: readonly string[];
  status?: number;
  hideFromUnauthorized?: boolean;
};

const probes = {
  probeModel: vi.fn(async () => undefined),
  probeMemory: vi.fn(async () => undefined),
  discoverModels: vi.fn(async () => [{ id: "fixture-model", name: "合成模型" }]),
};
const probeSandbox = vi.fn(async () => ({ healthy: true, browserReady: true }));
const mcpShape = { type: "object", additionalProperties: false, properties: {} };
const mcpSchema = normalizeExternalToolSchema(mcpShape);
const probeMcp = vi.fn(async () => [
  {
    accepted: true as const,
    remoteToolName: "lookup",
    modelToolName: "mcp__fixture__lookup",
    description: "合成工具",
    inputSchema: mcpSchema.schema,
    inputSchemaDigest: mcpSchema.digest,
  },
]);
const previewHttp = vi.fn<ConstructorParameters<typeof ExternalToolAdminService>[2]>((input) => {
  const { credentialRef: _credentialRef, ...preview } = previewHttpToolDeclaration(input);
  return { ...preview, publishable: false };
});
const skillObjects = new Map<string, Uint8Array>();
const publishSkillPackage = vi.fn<StableSkillPublicationObjectStore["publishPackage"]>(
  async (bundle) => {
    const packageBlobRef = `test/${bundle.packageDigest}`;
    skillObjects.set(packageBlobRef, bundle.packageManifest);
    const files = bundle.files.map(({ body, ...file }) => {
      const blobRef = `test/${file.contentDigest}`;
      skillObjects.set(blobRef, body);
      return { ...file, blobRef };
    });
    return { packageBlobRef, files };
  },
);
const web = {
  search: vi.fn(async () => []),
  extract: vi.fn(async () => ({
    sourceUrl: "https://example.invalid/",
    title: "测试网页",
    markdown: "合成网页内容",
  })),
};
const externalCalls = [
  probes.probeModel,
  probes.probeMemory,
  probes.discoverModels,
  probeSandbox,
  probeMcp,
  previewHttp,
  publishSkillPackage,
  web.search,
  web.extract,
];

const prefix = "/v1/admin/control";
const configurationTables = [
  "admin_control_config_revisions",
  "admin_control_active_configs",
  "admin_control_generation",
  "admin_control_commands",
  "admin_control_audits",
  "admin_control_provider_probes",
];
const sandboxTables = [
  "sandbox_control_head",
  "sandbox_provider_profiles",
  "sandbox_profile_probes",
  "sandbox_routing_revisions",
  "sandbox_routing_targets",
  "sandbox_control_audits",
];
const tokenTables = ["admin_access_tokens"];

beforeAll(async () => {
  database = await createIsolationDatabase();
  tenants = await seedIsolationTenants(database);
  const { a, b, platformAdmin } = tenants;
  await database.admin.query(
    "INSERT INTO platform_control_operators(user_id,role,status) VALUES($1,'admin','disabled')",
    [b.admin.user.id],
  );
  await database.admin.query(
    "INSERT INTO platform_skill_operators(user_id,role,status) VALUES($1,'admin','active'), ($2,'admin','revoked')",
    [platformAdmin.user.id, b.admin.user.id],
  );
  const { control } = database;
  const cipher = new ModelProviderCredentialCipher(randomBytes(32).toString("hex"));
  const repository = new PgAdminControlRepository(control, cipher);
  accessTokens = new PgAdminAccessTokenRepository(control);
  const features = new PgUserAppFeatureSettingsRepository(control);
  const sandbox = new PgSandboxControlRepository(control, cipher);
  const externalKey = randomBytes(32).toString("hex");
  const publications = new SkillPublicationService(
    new PgSkillPublicationAuthorization(database.skillPublisher),
    new PgSkillPublicationRepository(database.skillPublisher, {
      publishPackage: publishSkillPackage,
      read: async ({ blobRef }) => {
        const bytes = skillObjects.get(blobRef);
        if (!bytes) throw new Error("缺少技能对象夹具");
        return bytes;
      },
    }),
  );
  const createToken = async (name: string) =>
    accessTokens.create(platformAdmin.user.id, { name, scopes: ["agent-config:read"] });
  const limited = await createToken("隔离测试只读配置");
  const revoked = await createToken("隔离测试已撤销");
  await expect(accessTokens.revoke(revoked.accessToken.id)).resolves.toBe(true);
  identities = [
    a.member,
    b.admin,
    { authorization: `Bearer ${limited.token}` },
    { authorization: `Bearer ${revoked.token}` },
  ];
  app = createAdminControlApiApp({
    auth: createAdminAccessTokenAuthResolver(accessTokens, {
      resolve: async ({ authorization }) => tenants.identities.get(authorization ?? ""),
    }),
    controlAccess: repository,
    control: new AdminControlService(repository, repository, probes, []),
    accessTokens,
    branding: new PgBrandingRepository(control),
    userApp: new PgUserAppRepository(control),
    userAppFeatures: {
      read: features.read.bind(features),
      save: features.save.bind(features),
      mailConfigured: async () => false,
    },
    teamCreatorDirectory: features,
    identity: createIdentityAdminService({
      repository: new PgIdentityConfigurationRepository(control),
      roles: repository,
      secret: randomBytes(32).toString("hex"),
    }),
    modelCatalog: createPiModelCatalog(),
    externalTools: new ExternalToolAdminService(
      new PgExternalToolAdminRepository(
        control,
        new ExternalToolCredentialCipher(externalKey),
        new ExternalToolDraftCredentialCipher(externalKey),
      ),
      probeMcp,
      previewHttp,
    ),
    webTools: {
      repository: new PgAdminWebToolsConfigurationRepository(control, cipher),
      client: web,
    },
    sandbox: {
      overview: sandbox.overview.bind(sandbox),
      saveProfile: sandbox.saveProfile.bind(sandbox),
      publishRouting: sandbox.publishRouting.bind(sandbox),
      probeProfile: (actor, provider, revision) =>
        sandbox.probeProfile(actor, provider, revision, probeSandbox),
    },
    runtimeConfig: new PgRuntimeConfigTransfer(control, cipher, probes, probeSandbox),
    integrations: new PgIntegrationAdminRepository(
      control,
      new WebhookSecretCipher(randomBytes(32).toString("hex")),
    ),
    skills: { publications },
    skillNamespaces: publications,
    readiness: {
      probe: async () => {
        await control.query("SELECT 1");
      },
    },
  });
}, 60_000);

afterAll(async () => {
  try {
    await app?.close();
  } finally {
    await database?.close();
  }
});

function send(operation: Operation, actor: Actor = tenants.platformAdmin) {
  return app.inject({
    method: operation.method,
    url: operation.path,
    headers: { authorization: actor.authorization, "idempotency-key": randomUUID() },
    ...(operation.payload === undefined ? {} : { payload: operation.payload }),
  });
}

async function snapshot(tables: readonly string[]) {
  const rows = [];
  for (const name of tables) {
    const result = await database.admin.query<{ row: string }>(
      `SELECT to_jsonb(item)::text AS row FROM ${name} AS item ORDER BY row`,
    );
    rows.push(result.rows);
  }
  return digestCanonical(rows);
}

async function gated<Data = unknown>(operation: Operation) {
  const tables = operation.tables ?? [];
  const before = await snapshot(tables);
  const calls = externalCalls.map((probe) => probe.mock.calls.length);
  for (const [index, actor] of identities.entries()) {
    const response = await send(operation, actor);
    const label = `${operation.method} ${operation.path} 身份 ${index + 1}`;
    const code = response.json<{ error?: { code: string } }>().error?.code;
    expect(
      index < 2
        ? operation.hideFromUnauthorized
          ? [404]
          : [401, 403]
        : index === 2
          ? [403]
          : [401],
      `${label} ${code ?? ""}`,
    ).toContain(response.statusCode);
    expect(await snapshot(tables), label).toBe(before);
    expect(
      externalCalls.map((probe) => probe.mock.calls.length),
      label,
    ).toEqual(calls);
  }
  const response = await send(operation);
  expect(
    response.statusCode,
    `${operation.method} ${operation.path} ${response.statusCode >= 400 ? response.json<{ error?: { code: string } }>().error?.code : ""}`,
  ).toBe(operation.status ?? 200);
  return response.json<{ data: Data }>().data;
}

it("外部工具配置须经平台授权，未授权请求不落库且不探测远端", async () => {
  const path = `${prefix}/external-tools`;
  const draftId = "mcp_fixture";
  const draftPath = `${path}/mcp-drafts/${draftId}`;
  const settings = {
    serverName: "fixture",
    displayName: "合成工具目录",
    endpoint: "https://tools.example.invalid/mcp",
    timeoutMs: 1000,
    maxResponseBytes: 4096,
    sideEffect: "read_only",
    idempotent: true,
  };
  const tables = [
    "external_tool_registration_drafts",
    "external_tool_draft_credentials",
    "external_tool_publish_batches",
    "external_tool_publish_batch_versions",
    "external_tool_admin_publish_claims",
    "external_tool_admin_commands",
    "external_tool_admin_audits",
    "external_tool_versions",
    "external_tool_credentials",
    "external_tool_revocations",
  ];
  const operations: Operation[] = [
    {
      method: "POST",
      path: `${path}/mcp-drafts`,
      payload: { draftId, settings, expectedGeneration: 0 },
      status: 201,
    },
    {
      method: "PUT",
      path: draftPath,
      payload: { settings: { ...settings, displayName: "更新的合成工具" }, expectedGeneration: 0 },
    },
    {
      method: "PUT",
      path: `${draftPath}/credential`,
      payload: { credential: "synthetic-mcp-placeholder", expectedGeneration: 1 },
    },
  ];
  for (const [index, operation] of operations.entries()) {
    expect(await gated({ ...operation, tables })).toMatchObject({ draftId, generation: index });
  }
  const probesBefore = probeMcp.mock.calls.length;
  expect(
    await gated({
      method: "POST",
      path: `${draftPath}/probe`,
      payload: { expectedGeneration: 2 },
      tables,
    }),
  ).toMatchObject({ publishable: true });
  const batch = await gated<{ batchId: string }>({
    method: "POST",
    path: `${draftPath}/publish`,
    payload: { expectedGeneration: 2 },
    status: 201,
    tables,
  });
  expect(probeMcp.mock.calls.length).toBe(probesBefore + 2);
  expect(await gated({ method: "GET", path })).toMatchObject({
    drafts: [expect.objectContaining({ draftId })],
    batches: [expect.objectContaining({ batchId: batch.batchId })],
  });
  expect(
    await gated({
      method: "POST",
      path: `${path}/batches/${batch.batchId}/revoke`,
      payload: { reason: "停用合成工具" },
      tables,
    }),
  ).toMatchObject({ revoked: true });
  expect(
    await gated({
      method: "POST",
      path: `${path}/http/preview`,
      payload: {
        mode: "endpoint",
        toolName: "lookup",
        description: "合成 HTTP 工具",
        method: "POST",
        endpoint: "https://tools.example.invalid/lookup",
        inputSchema: mcpShape,
      },
      tables,
    }),
  ).toMatchObject({ modelToolName: "http__lookup", publishable: false });
});

it("技能命名空间、审核和发布按当前角色授权，撤销发布者资格立即生效", async () => {
  const namespaces = `${prefix}/skill-namespaces`;
  const submissions = "/v1/admin/skill-submissions";
  const access = `${prefix}/skill-publication-access`;
  const namespace = "isolation-fixture";
  const publisher = tenants.a.owner;
  const tables = [
    "skill_namespaces",
    "skill_namespace_publishers",
    "skill_namespace_audits",
    "skill_publication_submissions",
    "skill_publication_files",
    "skill_publication_commands",
    "skill_publication_audits",
    "skills",
    "skill_versions",
    "skill_version_files",
  ];
  async function protectedSkill<Data = unknown>(operation: Operation) {
    return gated<Data>({ ...operation, tables, hideFromUnauthorized: true });
  }
  expect(await protectedSkill({ method: "GET", path: access })).toMatchObject({ role: "admin" });
  expect(
    await protectedSkill({ method: "POST", path: namespaces, payload: { namespace } }),
  ).toEqual({ namespace });
  const grant = `${namespaces}/${namespace}/publishers`;
  expect(
    await protectedSkill({ method: "POST", path: grant, payload: { userId: publisher.user.id } }),
  ).toEqual({ granted: true });
  expect(await protectedSkill({ method: "GET", path: namespaces })).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        namespace,
        publishers: [expect.objectContaining({ userId: publisher.user.id })],
      }),
    ]),
  );
  expect((await send({ method: "GET", path: access }, publisher)).json().data).toEqual({
    role: "publisher",
    namespaces: [namespace],
  });

  const submission = await protectedSkill<{ submissionId: string; versionToken: number }>({
    method: "POST",
    path: submissions,
    payload: {
      canonicalKey: `${namespace}.fixture-skill`,
      displayName: "隔离测试技能",
      publisher: "Fixture",
      description: "合成发布内容",
      compatibility: "Agent Skills 标准格式",
      sourceUrl: "https://fixtures.example.invalid/skill",
      sourceRevision: "fixture-revision",
      licenseSpdx: "MIT",
      files: [
        {
          path: "SKILL.md",
          mediaType: "text/markdown",
          contentBase64: Buffer.from("# Fixture skill\n").toString("base64"),
        },
      ],
    },
  });
  expect(await protectedSkill({ method: "GET", path: submissions })).toMatchObject({
    items: [expect.objectContaining({ submissionId: submission.submissionId })],
  });
  const submissionPath = `${submissions}/${submission.submissionId}`;
  expect(await protectedSkill({ method: "GET", path: submissionPath })).toMatchObject(submission);
  let version = submission.versionToken;
  for (const [action, payload, status] of [
    ["submit", {}, "submitted"],
    ["review", { decision: "approve" }, "approved"],
    ["publish", { recommended: true }, "published"],
    ["revoke", {}, "revoked"],
  ] as const) {
    const result = await protectedSkill<{ versionToken: number; status: string }>({
      method: "POST",
      path: `${submissionPath}/${action}`,
      payload: { ...payload, expectedVersionToken: version },
    });
    expect(result).toMatchObject({ status, versionToken: version + 1 });
    version = result.versionToken;
  }
  expect(await protectedSkill({ method: "DELETE", path: `${grant}/${publisher.user.id}` })).toEqual(
    { revoked: true },
  );
  const before = await snapshot(tables);
  expect((await send({ method: "GET", path: access }, publisher)).statusCode).toBe(404);
  expect((await send({ method: "GET", path: submissionPath }, publisher)).statusCode).toBe(404);
  expect(await snapshot(tables)).toBe(before);
});

it("健康探针公开返回运行状态，后台身份探针只向当前操作者返回身份", async () => {
  for (const path of ["/live", "/ready"]) {
    const response = await send({ method: "GET", path }, { authorization: "" });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ status: "ok", checkedAt: expect.any(String) });
  }
  const operation = { method: "GET", path: `${prefix}/access` } as const;
  expect((await send(operation)).json().data).toMatchObject({
    allowed: true,
    actor: { userId: tenants.platformAdmin.user.id },
  });
  for (const actor of identities.slice(0, 2)) {
    expect((await send(operation, actor)).json().data).toEqual({ allowed: false });
  }
  expect((await send(operation, identities[3])).statusCode).toBe(401);
});

it("平台配置按后台权限读写，未授权请求不落库且不触发探测", async () => {
  const { a, platformAdmin } = tenants;
  const model = {
    providerKey: "fixture_model",
    displayName: "测试模型",
    baseUrl: "https://model.example.invalid/v1",
    protocol: "openai-completions",
    defaultModelId: "fixture-model",
    models: [
      {
        id: "fixture-model",
        name: "测试模型",
        enabled: true,
        reasoning: false,
        input: ["text"],
        contextWindow: 16_384,
        maxTokens: 2_048,
      },
    ],
  };
  const reads = [
    "/overview",
    "/model-usage",
    "/agent-metrics?from=2026-12-25T00:00:00.000Z&to=2026-12-26T00:00:00.000Z",
    "/model-providers",
    "/model-catalog/providers",
    "/model-catalog/models",
    "/runtime-settings",
    "/audits",
    "/users",
    "/identity",
    "/web-tools",
    "/user-app",
    "/user-app/features",
    "/user-app/features/team-creators",
    "/branding",
  ];
  for (const path of reads) await gated({ method: "GET", path: `${prefix}${path}` });
  const userId = platformAdmin.user.id;
  const features = await new PgUserAppFeatureSettingsRepository(database.control).read(userId);
  const userApp = await new PgUserAppRepository(database.control).read(userId);
  const branding = await new PgBrandingRepository(database.control).read(userId);
  const writes: Operation[] = [
    {
      method: "POST",
      path: `${prefix}/model-providers/discover`,
      payload: {
        providerKey: model.providerKey,
        baseUrl: model.baseUrl,
        protocol: model.protocol,
        apiKey: "test-model-key",
      },
      tables: configurationTables,
    },
    {
      method: "POST",
      path: `${prefix}/model-providers/cli-drafts`,
      payload: { ...model, providerKey: "fixture_draft" },
      tables: configurationTables,
      status: 201,
    },
    {
      method: "PUT",
      path: `${prefix}/model-providers/current`,
      payload: { ...model, apiKey: "test-model-key", expectedGeneration: 0 },
      tables: configurationTables,
    },
    {
      method: "PUT",
      path: `${prefix}/memory-providers/current`,
      tables: configurationTables,
      payload: {
        expectedGeneration: 0,
        providerKey: "fixture_memory",
        providerKind: "mem0",
        displayName: "测试记忆",
        baseUrl: "https://memory.example.invalid/v1",
        apiSecretRef: "deployment:memory-api",
        scopeSecretRef: "deployment:memory-scope",
        requestTimeoutMs: 1_000,
        enabled: false,
      },
    },
    {
      method: "PUT",
      path: `${prefix}/runtime-settings/current`,
      tables: configurationTables,
      payload: {
        expectedGeneration: 0,
        workerMaxConcurrentRuns: 20,
        userMaxConcurrentRunsPerTenant: 2,
        compactionSoftLimitPercent: 80,
        compactionTargetPercent: 55,
        compactionRecentUserTokens: 4096,
        compactionMaxOutputTokens: 4096,
        compactionTimeoutMs: 60_000,
      },
    },
    {
      method: "PUT",
      path: `${prefix}/identity`,
      tables: ["identity_auth_configuration", "identity_auth_commands", "identity_auth_audits"],
      payload: {
        expectedVersionToken: 0,
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        smtpPort: 465,
        smtpSecure: true,
        registrationEnabled: true,
        phoneEnabled: false,
        providers: ["google", "github", "wechat", "qq"].map((key) => ({
          key,
          enabled: false,
          clientId: "",
        })),
      },
    },
    {
      method: "PUT",
      path: `${prefix}/web-tools`,
      tables: ["web_tools_configuration"],
      payload: {
        enabled: true,
        searchProvider: "tavily",
        fetchProvider: null,
        apiKeys: { tavily: "test-web-key" },
      },
    },
    {
      method: "POST",
      path: `${prefix}/web-tools/test`,
      tables: ["web_tools_configuration"],
      payload: { provider: "tavily", operation: "search" },
    },
    {
      method: "PUT",
      path: `${prefix}/user-app`,
      tables: ["user_app_settings", "user_app_settings_audits"],
      payload: {
        expectedGeneration: userApp.generation,
        agentDefinitionId: userApp.agentDefinitionId,
        enabled: true,
        requestId: randomUUID(),
      },
    },
    {
      method: "PUT",
      path: `${prefix}/user-app/features`,
      tables: ["user_app_feature_settings", "user_app_feature_settings_audits"],
      payload: {
        expectedGeneration: features.generation,
        requestId: randomUUID(),
        features: { ...features.features, cloudDrive: true },
        team: features.team,
      },
    },
    {
      method: "PUT",
      path: `${prefix}/branding`,
      tables: ["platform_branding", "platform_branding_audits"],
      payload: {
        expectedGeneration: branding.generation,
        requestId: randomUUID(),
        configuration: DEFAULT_BRANDING,
      },
    },
    {
      method: "POST",
      path: `${prefix}/users/${a.removed.user.id}/status`,
      tables: ["user_accounts", "user_sessions", "admin_user_account_audits"],
      payload: { status: "disabled", reason: "仅禁用合成账号" },
    },
  ];
  for (const operation of writes) {
    if (operation.tables === configurationTables && operation.method === "PUT") {
      const result = await database.admin.query<{ generation: number }>(
        "SELECT generation::integer FROM admin_control_generation",
      );
      await gated({
        ...operation,
        payload: { ...operation.payload, expectedGeneration: result.rows[0]?.generation },
      });
    } else {
      await gated(operation);
    }
  }
  expect(probes.discoverModels).toHaveBeenCalledTimes(1);
  expect(web.search).toHaveBeenCalledTimes(1);
});

it("沙箱设置和运行配置导入导出仅平台管理员可用", async () => {
  const path = `${prefix}/sandbox`;
  const before = await gated<{ generation: number }>({ method: "GET", path });
  const profile = await gated<{ revision: number }>({
    method: "PUT",
    path: `${path}/profiles`,
    tables: sandboxTables,
    payload: {
      expectedGeneration: before.generation,
      apiKey: "test-sandbox-key",
      configuration: {
        providerKey: "e2b",
        displayName: "合成沙箱",
        endpoint: "sandbox.example.invalid",
        policy: {
          templateId: "fixture",
          sessionTtlSeconds: 600,
          operationTimeoutMs: 10_000,
          lifecycleTimeoutMs: 10_000,
          pausedRetentionSeconds: 60,
          idleAction: "pause",
        },
      },
    },
  });
  const probe = await gated({
    method: "POST",
    path: `${path}/profiles/e2b/${profile.revision}/probe`,
    tables: sandboxTables,
  });
  expect(probe).toMatchObject({ healthy: true });
  const { generation } = await gated<{ generation: number }>({ method: "GET", path });
  await gated({
    method: "PUT",
    path: `${path}/routing`,
    tables: sandboxTables,
    payload: {
      expectedGeneration: generation,
      configuration: {
        mode: "single",
        targets: [{ providerKey: "e2b", profileRevision: profile.revision, weight: 1 }],
      },
    },
  });

  const root = `${prefix}/runtime-config`;
  const { file } = await gated<{ file: string }>({ method: "GET", path: `${root}/export` });
  const response = await gated<{ status: string; token?: string }>({
    method: "POST",
    path: `${root}/preview`,
    payload: { file },
  });
  expect(response.status).toBe("ready");
  const result = await gated({
    method: "POST",
    path: `${root}/import`,
    payload: { file, token: response.token },
    tables: [...configurationTables, ...sandboxTables, "web_tools_configuration"],
  });
  expect(result).toMatchObject({ status: "applied" });
});

it("访问令牌管理只有平台管理员可变更，撤销立即收回授权", async () => {
  const path = `${prefix}/access-tokens`;
  await gated({ method: "GET", path });
  const { accessToken, token } = await gated<{ accessToken: { id: string }; token: string }>({
    method: "POST",
    path,
    status: 201,
    tables: tokenTables,
    payload: { name: "平台发放的合成令牌", scopes: ["agent-config:read"] },
  });
  const actor = { authorization: `Bearer ${token}` };
  const probe = { method: "GET", path: `${prefix}/agent-access` } as const;
  expect((await send(probe, actor)).statusCode).toBe(200);
  expect(
    await gated({ method: "DELETE", path: `${path}/${accessToken.id}`, tables: tokenTables }),
  ).toEqual({ revoked: true });
  expect((await send(probe, actor)).statusCode).toBe(401);
});

it("命令行凭据只能撤销自身，留存其它可用凭据", async () => {
  const actorId = tenants.platformAdmin.user.id;
  const issued = await Promise.all(
    ["alpha", "beta"].map((label) =>
      accessTokens.create(actorId, {
        name: `自行撤销 ${label}`,
        scopes: ["agent-config:read"],
      }),
    ),
  );
  const [own, other] = issued;
  if (!own || !other) throw new Error("缺少成对的命令行凭据");
  const revoke = { method: "POST", path: `${prefix}/cli-login/revoke` } as const;
  const before = await snapshot(tokenTables);
  expect((await send(revoke, tenants.a.member)).statusCode).toBe(401);
  expect(await snapshot(tokenTables)).toBe(before);
  const response = await send(revoke, { authorization: `Bearer ${own.token}` });
  expect(response.statusCode).toBe(200);
  expect(response.json().data).toEqual({ status: "revoked" });
  const checks = await database.admin.query<{ id: string; revoked: boolean }>(
    "SELECT id,revoked_at IS NOT NULL AS revoked FROM admin_access_tokens WHERE id IN ($1,$2)",
    [own.accessToken.id, other.accessToken.id],
  );
  expect(checks.rows).toEqual(
    expect.arrayContaining([
      { id: own.accessToken.id, revoked: true },
      { id: other.accessToken.id, revoked: false },
    ]),
  );
});

it("接入凭据和回调的路径资源绑定目标空间，拒绝时保留数据和审计", async () => {
  const { a, b } = tenants;
  const path = `${prefix}/integrations`;
  const directory = await gated<{ items: { tenantId: string }[] }>({
    method: "GET",
    path: `${path}/tenants`,
  });
  expect(directory.items.map(({ tenantId }) => tenantId)).toEqual(
    expect.arrayContaining([a.teamId, b.teamId]),
  );
  const tables = [
    "api_keys",
    "tenant_webhooks",
    "integration_admin_audits",
    "memberships",
    "app_users",
  ];
  const seed = async (tenantId: string) => {
    const base = `${path}/${tenantId}`;
    const { key } = await gated<{ key: { id: string } }>({
      method: "POST",
      path: `${base}/api-keys`,
      payload: { name: "合成接入凭据", scopes: ["threads:read"] },
      tables,
    });
    const { webhook } = await gated<{ webhook: { id: string } }>({
      method: "POST",
      path: `${base}/webhooks`,
      payload: {
        name: "合成回调",
        endpointUrl: "https://1.1.1.1/events",
        eventTypes: ["run.succeeded"],
      },
      tables,
    });
    return { base, key, webhook };
  };
  const alpha = await seed(a.teamId);
  const beta = await seed(b.teamId);
  for (const [own, other] of [
    [alpha, beta],
    [beta, alpha],
  ] as const) {
    for (const [resource, id] of [
      ["api-keys", own.key.id],
      ["webhooks", own.webhook.id],
    ] as const) {
      const result = await gated<{ items: { id: string }[] }>({
        method: "GET",
        path: `${own.base}/${resource}`,
      });
      expect(result.items.map((entry) => entry.id)).toEqual([id]);
    }
    for (const [method, suffix] of [
      ["POST", `/api-keys/${own.key.id}/rotate`],
      ["DELETE", `/api-keys/${own.key.id}`],
      ["POST", `/webhooks/${own.webhook.id}/rotate-secret`],
      ["POST", `/webhooks/${own.webhook.id}/disable`],
      ["DELETE", `/webhooks/${own.webhook.id}`],
    ] as const) {
      const before = await snapshot(tables);
      expect((await send({ method, path: other.base + suffix })).statusCode).toBe(404);
      expect(await snapshot(tables)).toBe(before);
      await gated({ method, path: own.base + suffix, tables });
    }
  }
});
