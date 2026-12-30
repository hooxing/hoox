import { createConnection } from "node:net";
import {
  AdminControlServiceError,
  BrandingError,
  EvaluationRedesignError,
} from "@hoox/admin-control";
import { userId } from "@hoox/domain";
import type { AuthContextResolver } from "@hoox/identity/auth";
import {
  AgentDefinitionAccessError,
  AgentDefinitionValidationError,
  ModelProviderCredentialCipher,
  PgSandboxControlRepository,
  UserAppFeatureSettingsError,
} from "@hoox/persistence/admin";
import {
  mapPersistenceError,
  PersistenceError,
  TransactionCommitUnknownError,
  withTenantTransaction,
} from "@hoox/persistence/postgres";
import { DEFAULT_BRANDING, serializeAgentConfiguration } from "@hoox/protocol";
import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { WebProviderClient } from "@hoox/tool-router";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, describe, expect, it, vi } from "vitest";
import { type AdminControlApiDependencies, createAdminControlApiApp } from "./app.js";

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
const modelRevision = {
  revision: 1,
  versionToken: 1,
  status: "draft" as const,
  probeStatus: "untested" as const,
  createdBy: "user_admin",
  createdAt: "2026-08-19T00:00:00.000Z",
  updatedAt: "2026-08-19T00:00:00.000Z",
  configuration: {
    providerKey: "main",
    displayName: "主模型",
    protocol: "openai-completions" as const,
    baseUrl: "https://model.example.com/v1",
    credentialConfigured: true,
    defaultModelId: "model-a",
    models: [
      {
        id: "model-a",
        name: "Model A",
        enabled: true,
        reasoning: false,
        input: ["text" as const],
        contextWindow: 128_000,
        maxTokens: 8_192,
      },
    ],
  },
};

type AdminDependencySlot = {
  current: AdminControlApiDependencies | undefined;
  inFlight: number;
};

const sharedAdminApps = new Map<
  string,
  { readonly app: FastifyInstance; readonly slot: AdminDependencySlot }
>();

afterAll(async () => {
  const entries = [...sharedAdminApps.values()];
  sharedAdminApps.clear();
  await Promise.all(entries.map((entry) => entry.app.close()));
});

function readAdminSlot(slot: AdminDependencySlot): AdminControlApiDependencies {
  if (slot.current === undefined) {
    throw new Error("共享后台测试实例在活跃 inject 之外访问了依赖");
  }
  return slot.current;
}

function delegateAdminObject<T extends object>(read: () => T): T {
  const childCache = new Map<PropertyKey, unknown>();
  const proxy: T = new Proxy({} as T, {
    get(_target, property) {
      const current = read();
      const value = Reflect.get(current, property, current);
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          const latest = read();
          const method = Reflect.get(latest, property, latest);
          if (typeof method !== "function") {
            throw new TypeError(`共享后台测试依赖缺少方法：${String(property)}`);
          }
          return Reflect.apply(method, latest, args);
        };
      }
      if (
        property !== "then" &&
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        !(value instanceof Date) &&
        !(value instanceof RegExp) &&
        !(value instanceof URL) &&
        !ArrayBuffer.isView(value) &&
        typeof (value as { then?: unknown }).then !== "function"
      ) {
        let nested = childCache.get(property);
        if (nested === undefined) {
          nested = delegateAdminObject(() => Reflect.get(read(), property) as object);
          childCache.set(property, nested);
        }
        return nested;
      }
      return value;
    },
    has(_target, property) {
      return Reflect.has(read(), property);
    },
    ownKeys() {
      return Reflect.ownKeys(read());
    },
    getOwnPropertyDescriptor(_target, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(read(), property);
      if (descriptor === undefined) return undefined;
      return { ...descriptor, configurable: true, value: Reflect.get(proxy, property) };
    },
  });
  return proxy;
}

function acquireSharedAdminApp(dependencies: AdminControlApiDependencies): FastifyInstance {
  const key = Object.entries(dependencies)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) =>
      typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? `${name}=${JSON.stringify(value)}`
        : name,
    )
    .join("|");
  const ensure = () => {
    let cached = sharedAdminApps.get(key);
    if (cached === undefined) {
      const slot: AdminDependencySlot = { current: dependencies, inFlight: 0 };
      const proxied: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(dependencies)) {
        if (value === undefined) continue;
        if (typeof value === "function") {
          proxied[name] = (...args: unknown[]) => {
            const current = Reflect.get(readAdminSlot(slot), name);
            if (typeof current !== "function") {
              throw new TypeError(`共享后台测试依赖缺少函数：${name}`);
            }
            return Reflect.apply(current, undefined, args);
          };
        } else if (value !== null && typeof value === "object") {
          proxied[name] = delegateAdminObject(
            () => Reflect.get(readAdminSlot(slot), name) as object,
          );
        } else {
          proxied[name] = value;
        }
      }
      try {
        cached = {
          app: createAdminControlApiApp(proxied as unknown as AdminControlApiDependencies),
          slot,
        };
        sharedAdminApps.set(key, cached);
      } finally {
        slot.current = undefined;
      }
    }
    return cached;
  };
  return new Proxy({} as FastifyInstance, {
    get(_target, property) {
      if (property === "inject") {
        return async (options: InjectOptions | string) => {
          const { app, slot } = ensure();
          if (slot.inFlight > 0 && slot.current !== dependencies) {
            throw new Error(
              "不能在共享后台测试实例上并发注入两份不同 fixture，请传入 isolated = true",
            );
          }
          slot.current = dependencies;
          slot.inFlight += 1;
          try {
            return await app.inject(options);
          } finally {
            slot.inFlight -= 1;
            if (slot.inFlight === 0) slot.current = undefined;
          }
        };
      }
      if (property === "close") {
        return async () => {
          const cached = sharedAdminApps.get(key);
          if (
            cached !== undefined &&
            cached.slot.inFlight === 0 &&
            cached.slot.current === dependencies
          ) {
            cached.slot.current = undefined;
          }
        };
      }
      if (property === "listen" || property === "addHook") {
        return () => {
          throw new Error(`共享后台测试实例不支持 ${String(property)}，请改用 isolatedFixture`);
        };
      }
      const { app } = ensure();
      const value = Reflect.get(app, property, app);
      return typeof value === "function" ? value.bind(app) : value;
    },
  });
}

function fixture(
  sandbox?: AdminControlApiDependencies["sandbox"],
  agents?: AdminControlApiDependencies["agents"],
  branding?: AdminControlApiDependencies["branding"],
  controlAccess?: AdminControlApiDependencies["controlAccess"],
  demoReleaseId?: string,
  independentEvaluations?: AdminControlApiDependencies["independentEvaluations"],
  teamCreatorDirectory?: AdminControlApiDependencies["teamCreatorDirectory"],
  userAppFeatures?: AdminControlApiDependencies["userAppFeatures"],
  isolated = false,
  webTools?: AdminControlApiDependencies["webTools"],
  runtimeConfig?: AdminControlApiDependencies["runtimeConfig"],
) {
  const auth: AuthContextResolver = {
    resolve: vi.fn(async (input) =>
      input.authorization === "Bearer admin" ||
      input.authorization === "Bearer hoox_session_fixture"
        ? { userId: userId("user_admin") }
        : input.authorization === "Bearer admin_config_token"
          ? {
              userId: userId("user_admin"),
              adminAccessToken: {
                id: "tok_agent_config",
                scopes: ["agent-config:read", "agent-config:write"] as const,
                auditId: "audit_tok_1",
                route: `${input.route?.method ?? "GET"} ${input.route?.path ?? ""}`,
              },
            }
          : undefined,
    ),
  };
  const control = {
    overview: vi.fn(),
    agentMetrics: vi.fn(async () => []),
    modelUsage: vi.fn(async (_actor: string, modelId?: string) => ({
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 60,
      cacheWriteTokens: 20,
      outputTokensPerSecond: null,
      cacheHitRate: 0.6,
      ...(modelId === undefined ? {} : { modelId }),
      models: ["model-a", "model-b"],
    })),
    listModelProviders: vi.fn(async () => [modelRevision]),
    listMemoryProviders: vi.fn(async () => []),
    listRuntimeSettings: vi.fn(
      async (): Promise<
        Awaited<ReturnType<AdminControlApiDependencies["control"]["listRuntimeSettings"]>>
      > => [],
    ),
    listAudits: vi.fn(async () => []),
    listUsers: vi.fn(async () => ({
      total: 1,
      items: [
        {
          userId: "user_customer",
          email: "customer@example.com",
          displayName: "测试用户",
          status: "active" as const,
          createdAt: "2026-08-20T00:00:00.000Z",
          activeSessions: 1,
          conversationCount: 2,
          runCount: 5,
        },
      ],
    })),
    updateUserStatus: vi.fn(async (_context, input) => ({
      userId: input.targetUserId,
      email: "customer@example.com",
      displayName: "测试用户",
      status: input.status,
      createdAt: "2026-08-20T00:00:00.000Z",
      activeSessions: 0,
      conversationCount: 2,
      runCount: 5,
    })),
    saveModelConfiguration: vi.fn(async () => ({ ...modelRevision, status: "active" as const })),
    saveMemoryConfiguration: vi.fn(),
    saveRuntimeSettingsConfiguration: vi.fn(),
    discoverModels: vi.fn(async () => ({
      protocol: "anthropic-messages" as const,
      items: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
    })),
    probe: vi.fn(async () => ({
      ...modelRevision,
      versionToken: 2,
      probeStatus: "healthy" as const,
    })),
    publish: vi.fn(),
  } satisfies AdminControlApiDependencies["control"];
  const modelCatalog: AdminControlApiDependencies["modelCatalog"] = {
    listProviders: vi.fn(() => [
      {
        providerId: "deepseek",
        displayName: "DeepSeek",
        protocol: "openai-completions" as const,
        protocols: ["openai-completions" as const],
        baseUrl: "https://api.deepseek.com",
        modelCount: 1,
      },
    ]),
    findModels: vi.fn(() => [
      {
        providerId: "deepseek",
        providerName: "DeepSeek",
        id: "deepseek-chat",
        name: "DeepSeek Chat",
        api: "openai-completions" as const,
        reasoning: false,
        input: ["text" as const],
        contextWindow: 128_000,
        maxTokens: 8_192,
      },
    ]),
  };
  const publications = {
    list: vi.fn(async () => ({ items: [] })),
    get: vi.fn(),
    create: vi.fn(),
    submit: vi.fn(),
    review: vi.fn(),
    publish: vi.fn(),
    revoke: vi.fn(),
  } as unknown as AdminControlApiDependencies["skills"]["publications"];
  const identity: AdminControlApiDependencies["identity"] = {
    read: vi.fn(async () => ({
      versionToken: 0,
      emailPasswordEnabled: true,
      emailVerificationEnabled: false,
      smtpPort: 465,
      smtpSecure: true,
      smtpPasswordConfigured: false,
      registrationEnabled: true,
      phoneEnabled: false,
      smsWebhookSecretConfigured: false,
      providers: {
        google: { enabled: false, clientId: "", secretConfigured: false },
        github: { enabled: false, clientId: "", secretConfigured: false },
        wechat: { enabled: false, clientId: "", secretConfigured: false },
        qq: { enabled: false, clientId: "", secretConfigured: false },
      },
    })),
    update: vi.fn(async (_context, input) => ({
      versionToken: input.expectedVersionToken + 1,
      emailPasswordEnabled: input.emailPasswordEnabled,
      emailVerificationEnabled: input.emailVerificationEnabled,
      smtpPort: input.smtpPort,
      smtpSecure: input.smtpSecure,
      smtpPasswordConfigured: input.smtpPassword !== undefined,
      registrationEnabled: input.registrationEnabled,
      phoneEnabled: input.phoneEnabled,
      smsWebhookSecretConfigured: input.smsWebhookSecret !== undefined,
      providers: {
        google: {
          enabled: input.providers.google.enabled,
          clientId: input.providers.google.clientId,
          secretConfigured: input.providers.google.clientSecret !== undefined,
        },
        github: {
          enabled: input.providers.github.enabled,
          clientId: input.providers.github.clientId,
          secretConfigured: input.providers.github.clientSecret !== undefined,
        },
        wechat: {
          enabled: input.providers.wechat.enabled,
          clientId: input.providers.wechat.clientId,
          secretConfigured: input.providers.wechat.clientSecret !== undefined,
        },
        qq: {
          enabled: input.providers.qq.enabled,
          clientId: input.providers.qq.clientId,
          secretConfigured: input.providers.qq.clientSecret !== undefined,
        },
      },
    })),
  };
  const dependencies: AdminControlApiDependencies = {
    ...(branding === undefined ? {} : { branding }),
    ...(sandbox === undefined ? {} : { sandbox }),
    ...(runtimeConfig === undefined ? {} : { runtimeConfig }),
    ...(webTools === undefined ? {} : { webTools }),
    ...(agents === undefined ? {} : { agents }),
    ...(independentEvaluations === undefined ? {} : { independentEvaluations }),
    ...(teamCreatorDirectory === undefined ? {} : { teamCreatorDirectory }),
    ...(userAppFeatures === undefined ? {} : { userAppFeatures }),
    auth,
    control,
    ...(controlAccess === undefined ? {} : { controlAccess }),
    ...(demoReleaseId === undefined ? {} : { demoReleaseId }),
    modelCatalog,
    identity,
    skills: { publications },
    readiness: { async probe() {} },
  };
  return {
    control,
    identity,
    publications,
    app: isolated ? createAdminControlApiApp(dependencies) : acquireSharedAdminApp(dependencies),
  };
}

describe("后台控制 API", () => {
  it("网页配置仅管理员可读写，连接测试返回脱敏真实上游错误且不保存密钥", async () => {
    const path = "/v1/admin/control/web-tools";
    const role = vi.fn().mockResolvedValue("operator");
    const config = {
      enabled: true,
      searchProvider: "deepseek" as const,
      fetchProvider: null,
      defaultResultCount: 5,
      configuredProviders: { deepseek: true, baidu: false, tavily: false },
    };
    const repository = {
      get: vi.fn(async () => ({ ...config, credentials: "内部字段" })),
      save: vi.fn(async () => config),
      resolveKey: vi.fn(async () => undefined),
    };
    const key = "placeholder-unsaved-web-key";
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: { message: `Invalid ${key}` } }, { status: 401 }));
    const { app } = fixture(
      undefined,
      undefined,
      undefined,
      { resolveRole: role },
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      { repository, client: new WebProviderClient(send) },
    );
    const headers = { authorization: "Bearer hoox_session_fixture" };
    try {
      expect((await app.inject({ url: path })).statusCode).toBe(401);
      expect((await app.inject({ url: path, headers })).statusCode).toBe(403);
      role.mockResolvedValue("admin");
      expect(
        (await app.inject({ url: path, headers: { authorization: "Bearer admin_config_token" } }))
          .statusCode,
      ).toBe(403);
      const settings = await app.inject({ url: path, headers });
      expect(settings.statusCode).toBe(200);
      expect(settings.json().data).toEqual(config);
      const body = {
        enabled: true,
        searchProvider: "deepseek",
        fetchProvider: null,
        apiKeys: { deepseek: key },
      };
      const saved = await app.inject({ method: "PUT", url: path, headers, payload: body });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().data).toEqual(config);
      expect(saved.body.includes(key)).toBe(false);
      expect(repository.save).toHaveBeenCalledOnce();
      const invalid = await app.inject({
        method: "PUT",
        url: path,
        headers,
        payload: { ...body, fetchProvider: "baidu" },
      });
      expect(invalid.statusCode).toBe(400);
      const payload = { provider: "deepseek", operation: "search" };
      const missing = await app.inject({ method: "POST", url: `${path}/test`, headers, payload });
      expect(missing.json().data).toMatchObject({ ok: false, code: "KEY_MISSING" });
      const test = await app.inject({
        method: "POST",
        url: `${path}/test`,
        headers,
        payload: { ...payload, apiKey: key },
      });
      expect(test.statusCode).toBe(200);
      expect(test.json().data).toMatchObject({
        ok: false,
        code: "UPSTREAM_HTTP",
        upstreamStatus: 401,
        message: "网页服务返回 HTTP 401：Invalid [已隐藏]",
      });
      expect(test.body.includes(key)).toBe(false);
      expect(repository.save).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("用户端功能设置对操作员开放，保存验证代数、完整开关和仅布尔的发信状态", async () => {
    const setting = {
      generation: 7,
      features: {
        teams: true,
        personalization: true,
        cloudDrive: true,
        skillCenter: true,
        scheduledTasks: true,
      },
      team: {
        creationMode: "all" as const,
        creatorUserIds: [],
        maxTeamsPerCreator: 3,
        maxMembersPerTeam: null,
      },
    };
    const read = vi.fn(async () => setting);
    const save = vi.fn<NonNullable<AdminControlApiDependencies["userAppFeatures"]>["save"]>(
      async (_userId, input) => ({
        generation: setting.generation + 1,
        features: input.features,
        team: input.team,
      }),
    );
    const mailConfigured = vi.fn(async () => true);
    const { app } = fixture(
      undefined,
      undefined,
      undefined,
      { resolveRole: async () => "operator" },
      undefined,
      undefined,
      undefined,
      { read, save, mailConfigured },
    );
    const url = "/v1/admin/control/user-app/features";
    const headers = { authorization: "Bearer admin" };
    const command = {
      requestId: "features_update",
      expectedGeneration: 7,
      team: setting.team,
      features: { ...setting.features, teams: false },
    };
    try {
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect(
        (await app.inject({ url, headers: { authorization: "Bearer admin_config_token" } }))
          .statusCode,
      ).toBe(403);
      const response = await app.inject({ url, headers });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(response.json().data).toEqual({
        ...setting,
        mail: { configured: true, configurationPath: "/user-app?tab=auth" },
      });
      expect(
        (
          await app.inject({
            method: "PUT",
            url,
            headers,
            payload: { ...command, features: { teams: true } },
          })
        ).statusCode,
      ).toBe(400);
      for (const payload of [
        { ...command, features: { ...command.features, teams: null } },
        { ...command, features: { ...command.features, cloudDrive: "false" } },
        { ...command, expectedGeneration: "0" },
        { ...command, team: { ...command.team, maxTeamsPerCreator: null } },
        { ...command, team: { ...command.team, maxMembersPerTeam: "" } },
      ]) {
        expect((await app.inject({ method: "PUT", url, headers, payload })).statusCode).toBe(400);
      }
      expect(save).not.toHaveBeenCalled();
      const saved = await app.inject({ method: "PUT", url, headers, payload: command });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().data).toMatchObject({ generation: 8, features: { teams: false } });
      expect(save).toHaveBeenCalledExactlyOnceWith("user_admin", command);
      save.mockRejectedValueOnce(new UserAppFeatureSettingsError("conflict"));
      expect((await app.inject({ method: "PUT", url, headers, payload: command })).statusCode).toBe(
        409,
      );
      read.mockRejectedValueOnce(new UserAppFeatureSettingsError("forbidden"));
      expect((await app.inject({ url, headers })).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("团队创建者搜索验证参数、禁止 Agent 令牌并返回专用账号投影", async () => {
    const items = [{ userId: "user_sales", displayName: "陈颂", email: "sales@example.invalid" }];
    const listTeamCreators = vi.fn(async () => items);
    const { app } = fixture(
      undefined,
      undefined,
      undefined,
      { resolveRole: async () => "admin" },
      undefined,
      undefined,
      { listTeamCreators },
    );
    const url = "/v1/admin/control/user-app/features/team-creators";
    const headers = { authorization: "Bearer admin" };
    try {
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect(
        (await app.inject({ url, headers: { authorization: "Bearer admin_config_token" } }))
          .statusCode,
      ).toBe(403);
      expect((await app.inject({ url: `${url}?limit=201`, headers })).statusCode).toBe(400);
      expect(listTeamCreators).not.toHaveBeenCalled();
      const result = await app.inject({ url: `${url}?query=sales&limit=12`, headers });
      expect(result.statusCode).toBe(200);
      expect(result.headers["cache-control"]).toContain("no-store");
      expect(result.json().data).toEqual({ items });
      expect(listTeamCreators).toHaveBeenCalledExactlyOnceWith("user_admin", {
        query: "sales",
        limit: 12,
      });
      listTeamCreators.mockRejectedValueOnce(new UserAppFeatureSettingsError("forbidden"));
      expect((await app.inject({ url, headers })).statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });
  it("控制面权限探针只返回当前已认证用户是否有独立控制面角色", async () => {
    const resolveRole = vi.fn(async (id: string) => (id === "user_admin" ? "operator" : undefined));
    const { app } = fixture(undefined, undefined, undefined, { resolveRole });
    const response = await app.inject({
      url: "/v1/admin/control/access",
      headers: { authorization: "Bearer admin" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ allowed: true });
    expect(resolveRole).toHaveBeenCalledWith("user_admin");
    expect(
      (
        await app.inject({
          url: "/v1/admin/control/access",
          headers: { authorization: "Bearer publisher" },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("Agent 轻量权限探针按当前角色计算能力且不返回 Agent 数据", async () => {
    const resolveRole = vi.fn(async (id: string) =>
      id === "user_admin" ? "admin" : id === "user_viewer" ? "viewer" : undefined,
    );
    const { app } = fixture(undefined, undefined, undefined, { resolveRole });
    const response = await app.inject({
      url: "/v1/admin/control/agent-access",
      headers: { authorization: "Bearer admin" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data).toEqual({ canRead: true, canWrite: true, canPublish: true });
    expect(response.json().data).not.toHaveProperty("items");
    expect(response.headers["cache-control"]).toBe("private, no-store, no-cache, must-revalidate");

    const tokenResponse = await app.inject({
      url: "/v1/admin/control/agent-access",
      headers: { authorization: "Bearer admin_config_token" },
    });
    expect(tokenResponse.statusCode).toBe(200);
    expect(tokenResponse.json().data).toEqual({ canRead: true, canWrite: true, canPublish: false });

    resolveRole.mockImplementation(async (id: string) =>
      id === "user_admin" ? "viewer" : undefined,
    );
    expect(
      (
        await app.inject({
          url: "/v1/admin/control/agent-access",
          headers: { authorization: "Bearer admin" },
        })
      ).json().data,
    ).toEqual({ canRead: true, canWrite: false, canPublish: false });

    resolveRole.mockResolvedValue(undefined);
    expect(
      (
        await app.inject({
          url: "/v1/admin/control/agent-access",
          headers: { authorization: "Bearer admin" },
        })
      ).json().data,
    ).toEqual({ canRead: false, canWrite: false, canPublish: false });
    expect((await app.inject({ url: "/v1/admin/control/agent-access" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          url: "/v1/admin/control/agent-access",
          headers: { authorization: "Bearer admin_config_token" },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("控制面访问只返回本人资料，命令行令牌不返回", async () => {
    const resolveRole = vi.fn(async () => "operator");
    const resolveActor = vi.fn(async (userId: string) =>
      userId === "user_admin" ? { displayName: "管理员本人" } : undefined,
    );
    const { app } = fixture(undefined, undefined, undefined, { resolveRole, resolveActor });
    const sessionResponse = await app.inject({
      url: "/v1/admin/control/access",
      headers: { authorization: "Bearer hoox_session_fixture" },
    });
    expect(sessionResponse.json().data).toEqual({
      allowed: true,
      actor: { userId: "user_admin", displayName: "管理员本人" },
    });
    expect(resolveActor).toHaveBeenCalledWith("user_admin");

    // 部署代理核实登录后会换成后台凭据，请求头不再是会话令牌，本人资料仍要给出。
    const proxiedResponse = await app.inject({
      url: "/v1/admin/control/access",
      headers: { authorization: "Bearer admin" },
    });
    expect(proxiedResponse.json().data).toEqual({
      allowed: true,
      actor: { userId: "user_admin", displayName: "管理员本人" },
    });

    resolveActor.mockClear();
    const tokenResponse = await app.inject({
      url: "/v1/admin/control/access",
      headers: { authorization: "Bearer admin_config_token" },
    });
    expect(tokenResponse.statusCode).toBe(403);
    expect(tokenResponse.body).not.toContain("管理员本人");
    expect(resolveActor).not.toHaveBeenCalled();
  });

  it("Demo 发布 ID 只随有控制面权限的操作人返回，不进入健康探针", async () => {
    const resolveRole = vi
      .fn<NonNullable<AdminControlApiDependencies["controlAccess"]>["resolveRole"]>()
      .mockResolvedValueOnce("operator")
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce("operator");
    const { app } = fixture(undefined, undefined, undefined, { resolveRole }, "demo-42");
    const url = "/v1/admin/control/access";
    const headers = { authorization: "Bearer hoox_session_fixture" };
    const allowed = await app.inject({ url, headers });
    expect(allowed.json().data).toEqual({ allowed: true, demoReleaseId: "demo-42" });
    expect(allowed.headers["cache-control"]).toContain("no-store");
    const denied = await app.inject({ url, headers });
    expect(denied.json().data).toEqual({ allowed: false });
    const cliToken = await app.inject({
      url,
      headers: { authorization: "Bearer admin_config_token" },
    });
    expect(cliToken.body).not.toContain("demo-42");
    const anonymous = await app.inject({ url });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.body).not.toContain("demo-42");
    const readiness = await app.inject({ url: "/ready" });
    expect(readiness.statusCode).toBe(200);
    expect(readiness.body).not.toContain("demo-42");
  });

  it("品牌配置要求管理身份，严格校验字段并转发保存；拒绝权限与冲突映射", async () => {
    const branding = {
      read: vi.fn(async () => ({ generation: 0, configuration: DEFAULT_BRANDING })),
      save: vi.fn(async () => ({ generation: 1, configuration: DEFAULT_BRANDING })),
    };
    const { app } = fixture(undefined, undefined, branding);
    const url = "/v1/admin/control/branding";
    const headers = { authorization: "Bearer admin" };
    const input = {
      expectedGeneration: 0,
      requestId: "branding_route_1",
      configuration: DEFAULT_BRANDING,
    };
    try {
      expect((await app.inject({ url })).statusCode).toBe(401);
      expect(branding.read).not.toHaveBeenCalled();
      expect((await app.inject({ url, headers })).json().data).toEqual({
        generation: 0,
        configuration: DEFAULT_BRANDING,
      });
      expect((await app.inject({ url, headers, method: "PUT", payload: input })).statusCode).toBe(
        200,
      );
      expect(branding.save).toHaveBeenCalledWith("user_admin", input);
      expect(
        (
          await app.inject({
            url,
            headers,
            method: "PUT",
            payload: {
              ...input,
              configuration: { ...DEFAULT_BRANDING, internalSecret: "placeholder" },
            },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            url,
            headers,
            method: "PUT",
            payload: {
              ...input,
              configuration: { ...DEFAULT_BRANDING, hiddenModules: ["team_spaces"] },
            },
          })
        ).statusCode,
      ).toBe(400);
      expect(branding.save).toHaveBeenCalledOnce();
      branding.save.mockRejectedValueOnce(new BrandingError("forbidden"));
      expect((await app.inject({ url, headers, method: "PUT", payload: input })).statusCode).toBe(
        401,
      );
      branding.save.mockRejectedValueOnce(new BrandingError("conflict"));
      expect((await app.inject({ url, headers, method: "PUT", payload: input })).statusCode).toBe(
        409,
      );
    } finally {
      await app.close();
    }
  });

  it("保护配置导出和导入权限、写入审计并返回格式路径错误", async () => {
    const content = {
      displayName: "导入示例",
      description: "测试",
      suggestedQuestions: [],
      operatorInstructions: "使用中文回答。",
      harnessPrompt: "先核对事实。\n缺少信息时询问用户。",
      model: { mode: "platform_default" as const },
      tools: { mode: "platform_default" as const },
      skillVersions: [],
      includeTenantSkills: false,
      sandboxIdleAction: "pause" as const,
      memory: { mode: "platform_default" as const },
    };
    const definition = {
      id: "agent_transfer",
      status: "published" as const,
      generation: 1,

      currentRevisionId: "agent_transfer_revision",
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:00:00.000Z",
    };
    const revision = {
      id: "agent_transfer_revision",
      definitionId: definition.id,
      revision: 1,
      status: "published" as const,
      content,
      digest: "a".repeat(64),
      createdAt: definition.createdAt,
      createdBy: "user_admin",
    };
    const credentialSecret = "credential-secret-placeholder-e1";
    const agents = {
      validateImport: vi.fn(async () => undefined),
      publish: vi.fn(async () => definition),
      readRevisionForExport: vi.fn(async () => ({ definition, revision, credentialSecret })),
      createDraft: vi.fn(async () => ({
        definition: { ...definition, status: "draft" },
        revision: { ...revision, status: "draft" },
      })),
    } as unknown as NonNullable<AdminControlApiDependencies["agents"]>;
    const { app } = fixture(undefined, agents);
    const url = "/v1/admin/control/agent-definitions";
    const yaml = `schemaVersion: 1\ndefinition:\n  id: agent_transfer\nrevision:\n  content:\n    displayName: 导入示例\n    description: 测试\n    suggestedQuestions: []\n    operatorInstructions: 使用中文回答。\n    harnessPrompt: |-\n      先核对事实。\n      缺少信息时询问用户。\n    model:\n      mode: platform_default\n    tools:\n      mode: platform_default\n    skillVersions: []\n    includeTenantSkills: false\n    sandboxIdleAction: pause\n    memory:\n      mode: platform_default\n`;
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${url}/${definition.id}/revisions/${revision.id}/export`,
        })
      ).statusCode,
    ).toBe(401);
    const exported = await app.inject({
      method: "GET",
      url: `${url}/${definition.id}/revisions/${revision.id}/export`,
      headers: { authorization: "Bearer admin" },
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["content-type"]).toContain("application/yaml");
    expect(exported.body).toContain("schemaVersion: 1");
    expect(exported.body).toContain("harnessPrompt: |-");
    expect(exported.body).not.toContain("replyLanguage");
    expect(exported.body).not.toContain("availability");
    expect(exported.body).not.toContain(credentialSecret);
    expect(agents.readRevisionForExport).toHaveBeenCalledWith(
      "user_admin",
      definition.id,
      revision.id,
    );

    const noPermission = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: { "content-type": "application/json" },
      payload: { yaml, dryRun: true },
    });
    expect(noPermission.statusCode).toBe(401);
    const invalid = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: { yaml: `${yaml}unknownField: true\n`, dryRun: false },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({
      validationErrors: [{ path: "/unknownField", code: "UNKNOWN_FIELD" }],
    });
    const legacyYaml = yaml.replace(
      "  id: agent_transfer\n",
      "  id: agent_transfer\n  availability:\n    mode: all_tenants\n",
    );
    const legacyError = { path: "/definition/availability", code: "UNKNOWN_FIELD" };
    const legacyDryRun = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: { yaml: legacyYaml, dryRun: true },
    });
    expect(legacyDryRun.statusCode).toBe(200);
    expect(legacyDryRun.json()).toMatchObject({ data: { valid: false, errors: [legacyError] } });
    const legacyImport = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "agent-config-import-legacy",
      },
      payload: { yaml: legacyYaml, dryRun: false },
    });
    expect(legacyImport.statusCode).toBe(400);
    expect(legacyImport.json()).toMatchObject({ validationErrors: [legacyError] });
    const unsupportedSchemaYaml = serializeAgentConfiguration({
      schemaVersion: 1,
      definition: { id: definition.id },
      revision: {
        content: {
          ...content,
          tools: {
            mode: "configured",
            builtinTools: [],
            externalTools: [],
            toolCallingMode: "native",
            clientTools: [
              {
                name: "search",
                description: "搜索",
                inputSchema: {
                  type: "object",
                  additionalProperties: false,
                  properties: { query: { type: "string", minLength: 1 } },
                },
              },
            ],
          },
        },
      },
    });
    const schemaError = {
      path: "/revision/content/tools/clientTools/0/inputSchema",
      code: "UNSUPPORTED_SCHEMA_KEYWORD",
      message: expect.stringContaining("不支持 minLength。支持的关键字为"),
    };
    for (const dryRun of [true, false]) {
      const response = await app.inject({
        method: "POST",
        url: `${url}/import`,
        headers: {
          authorization: "Bearer admin",
          "content-type": "application/json",
          "idempotency-key": "agent-config-import-unsupported-schema",
        },
        payload: { yaml: unsupportedSchemaYaml, dryRun },
      });
      expect(response.statusCode).toBe(dryRun ? 200 : 400);
      expect(response.json()).toMatchObject(
        dryRun
          ? { data: { valid: false, errors: [schemaError] } }
          : { validationErrors: [schemaError] },
      );
    }
    expect(agents.validateImport).not.toHaveBeenCalled();
    expect(agents.createDraft).not.toHaveBeenCalled();
    const paddedContent = {
      ...content,
      operatorInstructions: ` \n${content.operatorInstructions}\n`,
      harnessPrompt: `\t${content.harnessPrompt}\n`,
    };
    const paddedYaml = serializeAgentConfiguration({
      schemaVersion: 1,
      definition: { id: definition.id },
      revision: { content: paddedContent },
    });
    const imported = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "agent-config-import-1",
      },
      payload: { yaml: paddedYaml, dryRun: false },
    });
    expect(imported.statusCode).toBe(201);
    expect(agents.validateImport).not.toHaveBeenCalled();
    expect(agents.createDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "agent_transfer",
        auditAction: "imported",
        content: paddedContent,
      }),
    );
    vi.mocked(agents.validateImport).mockRejectedValueOnce(
      new AgentDefinitionValidationError("请选择已保存、已启用且绑定托管凭据的模型"),
    );
    const missingCredential = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: { yaml, dryRun: true },
    });
    expect(missingCredential.statusCode).toBe(200);
    expect(missingCredential.json()).toMatchObject({
      data: { valid: false, errors: [{ code: "REFERENCE_INVALID", path: "/revision/content" }] },
    });
    vi.mocked(agents.validateImport).mockRejectedValueOnce(new AgentDefinitionAccessError());
    const deniedDryRun = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: { yaml, dryRun: true },
    });
    expect(deniedDryRun.statusCode).toBe(401);
    vi.mocked(agents.createDraft).mockRejectedValueOnce(new AgentDefinitionAccessError());
    const deniedImport = await app.inject({
      method: "POST",
      url: `${url}/import`,
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "agent-config-import-denied",
      },
      payload: { yaml, dryRun: false },
    });
    expect(deniedImport.statusCode).toBe(401);
    const missingBrowserMessage =
      "当前生效的沙箱模板未配置浏览器版模板（缺少：腾讯云 AGS）。请先前往「沙箱服务」为对应供应商配置预装 agent-browser 的浏览器版模板（如 hoox-office-browser，内存至少 2048 MiB / 2 GiB）并完成探测。";
    vi.mocked(agents.publish).mockRejectedValueOnce(
      new AgentDefinitionValidationError(missingBrowserMessage),
    );
    const publishBlocked = await app.inject({
      method: "POST",
      url: `${url}/agent_transfer/revisions/rev_transfer_1/publish`,
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "agent-publish-browser-missing",
      },
      payload: { expectedGeneration: 1 },
    });
    expect(publishBlocked.statusCode).toBe(400);
    expect(publishBlocked.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        message: missingBrowserMessage,
        retryable: false,
      },
    });
    await app.close();
  });

  it("指标路由需要后台身份并转发窗口与来源筛选", async () => {
    const { app, control } = fixture();
    const url =
      "/v1/admin/control/agent-metrics?from=2026-08-01T00%3A00%3A00.000Z&to=2026-08-02T00%3A00%3A00.000Z&origin=evaluation";
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url, headers: { authorization: "Bearer admin" } }))
        .statusCode,
    ).toBe(200);
    expect(control.agentMetrics).toHaveBeenCalledWith("user_admin", {
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-08-02T00:00:00.000Z",
      origin: "evaluation",
    });
    await app.close();
  });

  it("模型用量路由需要后台身份，转发模型筛选并返回缓存读写", async () => {
    const { app, control } = fixture();
    const url = "/v1/admin/control/model-usage?modelId=model-a";
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    const response = await app.inject({
      method: "GET",
      url,
      headers: { authorization: "Bearer admin" },
    });
    expect(response.statusCode).toBe(200);
    expect(control.modelUsage).toHaveBeenCalledWith("user_admin", "model-a");
    expect(response.json()).toMatchObject({
      data: { modelId: "model-a", cacheReadTokens: 60, cacheWriteTokens: 20, cacheHitRate: 0.6 },
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/admin/control/model-usage?modelId=",
          headers: { authorization: "Bearer admin" },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });

  it("指标查询繁忙时返回 503", async () => {
    const { app, control } = fixture();
    vi.mocked(control.agentMetrics).mockRejectedValueOnce(
      new PersistenceError("UNAVAILABLE", "指标查询繁忙，请稍后重试"),
    );
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/control/agent-metrics?from=2026-08-01T00%3A00%3A00.000Z&to=2026-08-02T00%3A00%3A00.000Z",
      headers: { authorization: "Bearer admin" },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: "DEPENDENCY_UNAVAILABLE" } });
    await app.close();
  });

  it("控制面总览遇到 PostgreSQL 语句超时返回可重试的 503", async () => {
    const { app, control } = fixture();
    control.overview.mockRejectedValueOnce(
      mapPersistenceError(
        Object.assign(new Error("内部 SQL 诊断"), { code: "57014" }),
        "查询控制面总览",
      ),
    );
    try {
      const response = await app.inject({
        method: "GET",
        url: "/v1/admin/control/overview",
        headers: { authorization: "Bearer admin" },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().error).toMatchObject({
        code: "DEPENDENCY_UNAVAILABLE",
        retryable: true,
      });
      expect(response.body).not.toContain("内部 SQL 诊断");
      expect(control.overview).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it.each(["原始异常", "持久层映射"])(
    "控制面写入提交未知（%s）返回不可重试的 500",
    async (shape) => {
      const { app, control } = fixture();
      const query = vi.fn(async (sql: string) => {
        if (sql === "COMMIT") throw new Error("内部连接诊断");
        return { rows: [], rowCount: 0 };
      });
      const client = { query, release: vi.fn() };
      control.updateUserStatus.mockImplementationOnce(async () => {
        try {
          await withTenantTransaction(
            { connect: async () => client } as never,
            { tenantId: "tenant_fixture" },
            async () => {
              await query("UPDATE platform_users");
            },
          );
        } catch (error) {
          expect(error).toBeInstanceOf(TransactionCommitUnknownError);
          throw shape === "原始异常" ? error : mapPersistenceError(error, "更新平台用户");
        }
        throw new Error("预期事务提交结果未知");
      });
      try {
        const response = await app.inject({
          method: "POST",
          url: "/v1/admin/control/users/user_customer/status",
          headers: { authorization: "Bearer admin", "idempotency-key": "user-status-unknown" },
          payload: { status: "disabled" },
        });
        expect(response.statusCode).toBe(500);
        expect(response.json().error).toMatchObject({
          code: "TRANSACTION_OUTCOME_UNKNOWN",
          retryable: false,
        });
        expect(response.body).not.toContain("内部连接诊断");
        expect(query).toHaveBeenCalledWith("COMMIT");
        expect(control.updateUserStatus).toHaveBeenCalledOnce();
      } finally {
        await app.close();
      }
    },
  );

  it("沙箱接口保护身份、严格校验策略且不回显写入密钥", async () => {
    const configuration: {
      providerKey: "cube" | "e2b" | "tencent-ags" | "aliyun";
      displayName: string;
      endpoint: string;
      credentialConfigured: boolean;
      policy: {
        templateId: string;
        sessionTtlSeconds: number;
        operationTimeoutMs: number;
        lifecycleTimeoutMs: number;
        pausedRetentionSeconds: number;
        idleAction: "pause" | "kill";
      };
    } = {
      providerKey: "tencent-ags",
      displayName: "腾讯云",
      endpoint: "sandbox.example.test",
      credentialConfigured: true,
      policy: {
        templateId: "template-test",
        sessionTtlSeconds: 300,
        operationTimeoutMs: 30000,
        lifecycleTimeoutMs: 60000,
        pausedRetentionSeconds: 123,
        idleAction: "pause",
      },
    };
    const revision = {
      revision: 1,
      configuration,
      createdAt: "2026-09-10T00:00:00.000Z",
      probeStatus: "healthy" as const,
    };
    const sandbox = {
      overview: vi.fn(async () => ({ generation: 1, routing: undefined, profiles: [revision] })),
      saveProfile: vi.fn(async () => ({ ...revision, apiKey: "sandbox-secret-placeholder" })),
      publishRouting: vi.fn(async () => undefined),
      probeProfile: vi.fn(async () => ({ healthy: true, durationMs: 1000 })),
    };
    const { app } = fixture(sandbox);
    const headers = { authorization: "Bearer admin" };
    const path = "/v1/admin/control/sandbox";
    expect((await app.inject({ method: "GET", url: path })).statusCode).toBe(401);
    expect(sandbox.overview).not.toHaveBeenCalled();
    expect((await app.inject({ method: "GET", url: path, headers })).statusCode).toBe(200);
    const { credentialConfigured: _state, ...writeConfiguration } = configuration;
    const response = await app.inject({
      method: "PUT",
      url: `${path}/profiles`,
      headers,
      payload: {
        expectedGeneration: 1,
        configuration: writeConfiguration,
        apiKey: "sandbox-secret-placeholder",
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("sandbox-secret-placeholder");
    expect(sandbox.saveProfile).toHaveBeenCalledWith(
      "user_admin",
      expect.objectContaining({ apiKey: "sandbox-secret-placeholder" }),
    );
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${path}/profiles`,
          headers,
          payload: {
            expectedGeneration: 1,
            configuration: {
              ...writeConfiguration,
              policy: { ...configuration.policy, lifecycleTimeoutMs: 90001 },
            },
          },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${path}/routing`,
          headers,
          payload: {
            expectedGeneration: 1,
            configuration: {
              mode: "single",
              targets: [{ providerKey: "tencent-ags", profileRevision: 1, weight: 1 }],
            },
          },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "POST", url: `${path}/profiles/tencent-ags/1/probe`, headers }))
        .statusCode,
    ).toBe(200);
    expect(sandbox.probeProfile).toHaveBeenCalledWith("user_admin", "tencent-ags", 1);
    const aliyunWrite = {
      ...writeConfiguration,
      providerKey: "aliyun" as const,
      displayName: "阿里云 Agent Sandbox",
      endpoint: "cn-beijing.sandbox.aliyuncs.com",
    };
    sandbox.saveProfile.mockResolvedValueOnce({
      ...revision,
      configuration: { ...aliyunWrite, credentialConfigured: true },
      apiKey: "aliyun-secret-placeholder",
    });
    const aliyunSave = await app.inject({
      method: "PUT",
      url: `${path}/profiles`,
      headers,
      payload: {
        expectedGeneration: 1,
        configuration: aliyunWrite,
        apiKey: "aliyun-secret-placeholder",
      },
    });
    expect(aliyunSave.statusCode).toBe(200);
    expect(aliyunSave.body).not.toContain("aliyun-secret-placeholder");
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `${path}/routing`,
          headers,
          payload: {
            expectedGeneration: 1,
            configuration: {
              mode: "weighted",
              targets: [
                { providerKey: "cube", profileRevision: 1, weight: 1 },
                { providerKey: "e2b", profileRevision: 1, weight: 1 },
                { providerKey: "tencent-ags", profileRevision: 1, weight: 1 },
                { providerKey: "aliyun", profileRevision: 1, weight: 1 },
              ],
            },
          },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: "POST", url: `${path}/profiles/aliyun/1/probe`, headers }))
        .statusCode,
    ).toBe(200);
    expect(sandbox.probeProfile).toHaveBeenCalledWith("user_admin", "aliyun", 1);
    await app.close();
  });

  it("沙箱配置保存走真实校验逻辑，返回受控中文原因且不透出内部异常或凭据", async () => {
    const cipher = new ModelProviderCredentialCipher("api-test-encryption-root-at-least-32-bytes");
    const storedCredential = cipher.encrypt("sandbox:aliyun", "real-beijing-secret-canary");
    const client = {
      release: vi.fn(),
      query: vi.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes("SELECT role FROM platform_control_operators"))
          return { rows: [{ role: "admin" }], rowCount: 1 };
        if (sql.includes("SELECT generation::text FROM sandbox_control_head"))
          return { rows: [{ generation: "1" }], rowCount: 1 };
        if (
          sql.includes(
            "SELECT * FROM sandbox_provider_profiles WHERE provider_key=$1 AND revision=$2",
          )
        ) {
          const [providerKey, revision] = params as [string, number];
          if (providerKey === "aliyun" && revision === 1) {
            return {
              rows: [
                {
                  provider_key: "aliyun",
                  revision: "1",
                  configuration: {
                    providerKey: "aliyun",
                    displayName: "阿里云北京",
                    endpoint: "cn-beijing.sandbox.aliyuncs.com",
                    credentialConfigured: true,
                    policy: {
                      templateId: "template-test",
                      sessionTtlSeconds: 300,
                      operationTimeoutMs: 30000,
                      lifecycleTimeoutMs: 60000,
                      pausedRetentionSeconds: 123,
                      idleAction: "pause",
                    },
                  },
                  credential: storedCredential,
                  created_at: new Date("2026-12-26T00:00:00.000Z"),
                },
              ],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
    };
    const realRepository = new PgSandboxControlRepository(
      { connect: async () => client } as never,
      cipher,
    );
    let injectRawTypeError = false;
    const { app } = fixture({
      overview: realRepository.overview.bind(realRepository),
      saveProfile: async (userId, input) => {
        if (injectRawTypeError) throw new TypeError("unexpected secret-canary-999");
        return realRepository.saveProfile(userId, input);
      },
      publishRouting: realRepository.publishRouting.bind(realRepository),
      probeProfile: vi.fn(async () => ({
        healthy: false,
        durationMs: 12,
        failureCode: "ALIYUN_CONFLICTING_E2B_ENV" as const,
      })),
    });
    const headers = { authorization: "Bearer admin" };
    const url = "/v1/admin/control/sandbox/profiles";
    const base = {
      providerKey: "aliyun" as const,
      displayName: "阿里云",
      endpoint: "cn-beijing.sandbox.aliyuncs.com",
      policy: {
        templateId: "template-test",
        sessionTtlSeconds: 300,
        operationTimeoutMs: 30000,
        lifecycleTimeoutMs: 60000,
        pausedRetentionSeconds: 123,
        idleAction: "pause" as const,
      },
    };

    const lowTtl = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: {
        expectedGeneration: 1,
        configuration: { ...base, policy: { ...base.policy, sessionTtlSeconds: 299 } },
        apiKey: "placeholder-key",
      },
    });
    expect(lowTtl.statusCode).toBe(400);
    expect(lowTtl.json().error.message).toBe("阿里云 Agent Sandbox 实例存活时间至少为 300 秒");

    const badRegion = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: {
        expectedGeneration: 1,
        configuration: { ...base, endpoint: "cn-qingdao.sandbox.aliyuncs.com" },
        apiKey: "placeholder-key",
      },
    });
    expect(badRegion.statusCode).toBe(400);
    expect(badRegion.json().error.message).toBe("阿里云 Agent Sandbox 域名与支持的地域不符");

    const crossRegionReuse = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: {
        expectedGeneration: 1,
        configuration: { ...base, endpoint: "cn-shanghai.sandbox.aliyuncs.com" },
        reuseCredentialFromRevision: 1,
      },
    });
    expect(crossRegionReuse.statusCode).toBe(400);
    expect(crossRegionReuse.json().error.message).toBe("更换地域或账号时，请重新填写 API Key");

    const missingKey = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: { expectedGeneration: 1, configuration: base },
    });
    expect(missingKey.statusCode).toBe(400);
    expect(missingKey.json().error.message).toBe("该供应商需要 API Key");

    const probeEnvConflict = await app.inject({
      method: "POST",
      url: "/v1/admin/control/sandbox/profiles/aliyun/1/probe",
      headers,
    });
    expect(probeEnvConflict.statusCode).toBe(200);
    expect(probeEnvConflict.json().data).toMatchObject({
      healthy: false,
      failureCode: "ALIYUN_CONFLICTING_E2B_ENV",
    });

    injectRawTypeError = true;
    const rawError = await app.inject({
      method: "PUT",
      url,
      headers,
      payload: { expectedGeneration: 1, configuration: base, apiKey: "placeholder-key" },
    });
    expect(rawError.statusCode).toBe(400);
    expect(rawError.body).not.toContain("secret-canary-999");
    expect(rawError.json().error.message).toBe("请求参数无效");
    await app.close();
  });

  it("用户目录查询超过连接超时时只记录路由模板和请求标识", async () => {
    const { app, control } = fixture(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    control.listUsers.mockImplementationOnce(async () => {
      await pending;
      return { items: [], total: 0 };
    });
    const warn = vi.fn();
    app.addHook("onRequest", async (request) => {
      request.log.warn = warn;
    });
    try {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      app.server.setTimeout(50);
      await expect(
        fetch(`${address}/v1/admin/control/users?query=private-search`, {
          headers: { authorization: "Bearer admin" },
          signal: AbortSignal.timeout(3000),
        }),
      ).rejects.toThrow();
      expect(warn.mock.calls).toEqual([
        [
          {
            requestId: expect.any(String),
            route: "/v1/admin/control/users",
          },
          "后台控制面连接超时",
        ],
      ]);
    } finally {
      release();
      await app.close();
    }
  });

  it("回环 HTTP 探测慢于 socket 超时时仍返回成功，任何失败路径都关闭监听", async () => {
    const sandbox = {
      overview: vi.fn(async () => ({ generation: 1, routing: undefined, profiles: [] })),
      saveProfile: vi.fn<NonNullable<AdminControlApiDependencies["sandbox"]>["saveProfile"]>(
        async () => {
          throw new Error("本用例不应调用 saveProfile");
        },
      ),
      publishRouting: vi.fn(async () => undefined),
      probeProfile: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return { healthy: true, durationMs: 150 };
      }),
    } satisfies NonNullable<AdminControlApiDependencies["sandbox"]>;
    const { app } = fixture(
      sandbox,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    // 只有真实 socket 才能覆盖 Node 的连接超时语义，其余路由仍用 inject 验证。
    try {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      app.server.setTimeout(50);
      // 客户端设置有界等待，避免服务端挂起时测试无限期占用 CI。
      const slowProbe = await fetch(
        `${address}/v1/admin/control/sandbox/profiles/tencent-ags/1/probe`,
        {
          method: "POST",
          headers: { authorization: "Bearer admin" },
          signal: AbortSignal.timeout(5_000),
        },
      );
      expect(slowProbe.status).toBe(200);
      expect(await slowProbe.json()).toMatchObject({ data: { healthy: true, durationMs: 150 } });
    } finally {
      await app.close();
    }
  });
  it("在同一管理 API 实例提供 Skill 发布路由并复用管理身份", async () => {
    const { app, publications } = fixture();
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/skill-submissions?limit=20",
      headers: { authorization: "Bearer admin" },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().data.items).toEqual([]);
    expect(publications.list).toHaveBeenCalledWith({ userId: "user_admin", limit: 20 });
    await app.close();
  });

  it("读取和更新身份配置时不回显 Provider 与 SMTP Secret", async () => {
    const { app, identity } = fixture();
    const read = await app.inject({
      method: "GET",
      url: "/v1/admin/control/identity",
      headers: { authorization: "Bearer admin" },
    });
    expect(read.statusCode).toBe(200);
    expect(read.body).not.toContain("clientSecret");

    const update = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/identity",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "identity-config-0001",
      },
      payload: {
        expectedVersionToken: 0,
        emailPasswordEnabled: true,
        emailVerificationEnabled: true,
        emailFromAddress: "no-reply@example.com",
        emailFromName: "Hoox",
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "mailer@example.com",
        smtpPassword: "smtp-secret",
        registrationEnabled: true,
        phoneEnabled: false,
        providers: [
          {
            key: "google",
            enabled: true,
            clientId: "google-client",
            clientSecret: "google-secret",
          },
          { key: "github", enabled: false, clientId: "" },
          { key: "wechat", enabled: false, clientId: "" },
          { key: "qq", enabled: false, clientId: "" },
        ],
        reason: "启用 Google 登录",
      },
    });
    expect(update.statusCode, update.body).toBe(200);
    expect(update.body).not.toContain("google-secret");
    expect(update.body).not.toContain("smtp-secret");
    expect(identity.update).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "user_admin",
        idempotencyKey: "identity-config-0001",
      }),
      expect.objectContaining({ reason: "启用 Google 登录" }),
    );
    await app.close();
  });

  it("拒绝未认证读取且不返回内部异常正文", async () => {
    const { app } = fixture();
    const response = await app.inject({ method: "GET", url: "/v1/admin/control/model-providers" });
    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain("stack");
    await app.close();
  });

  it("受认证保护地返回 Pi Provider，并支持自定义 Provider 按模型名查询", async () => {
    const { app, control } = fixture();
    const providers = await app.inject({
      method: "GET",
      url: "/v1/admin/control/model-catalog/providers",
      headers: { authorization: "Bearer admin" },
    });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().data.items).toEqual([
      expect.objectContaining({ providerId: "deepseek", modelCount: 1 }),
    ]);

    const models = await app.inject({
      method: "GET",
      url: "/v1/admin/control/model-catalog/models?query=DeepSeek%20Chat&limit=10",
      headers: { authorization: "Bearer admin" },
    });
    expect(models.statusCode).toBe(200);
    expect(models.json().data.items).toEqual([
      expect.objectContaining({ id: "deepseek-chat", contextWindow: 128_000 }),
    ]);

    const unauthenticatedDiscovery = await app.inject({
      method: "POST",
      url: "/v1/admin/control/model-providers/discover",
      payload: {
        providerKey: "anthropic",
        baseUrl: "https://api.anthropic.com",
        reuseCredentialFromRevision: 1,
      },
    });
    expect(unauthenticatedDiscovery.statusCode).toBe(401);
    expect(control.discoverModels).not.toHaveBeenCalled();

    const discovered = await app.inject({
      method: "POST",
      url: "/v1/admin/control/model-providers/discover",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
      },
      payload: {
        providerKey: "anthropic",
        baseUrl: "https://api.anthropic.com",
        apiKey: "sk-ant-test-key",
      },
    });
    expect(discovered.statusCode).toBe(200);
    expect(discovered.json().data).toEqual({
      protocol: "anthropic-messages",
      items: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" }],
    });
    expect(control.discoverModels).toHaveBeenCalledWith("user_admin", {
      providerKey: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-ant-test-key",
    });
    expect(control.listModelProviders).toHaveBeenCalledWith("user_admin");
    expect(models.body).not.toContain("apiKey");
    await app.close();
  });

  it("已移除的模型与记忆草稿 POST 路由返回 404 且不调用控制面", async () => {
    const { app, control } = fixture();
    for (const url of ["/v1/admin/control/model-providers", "/v1/admin/control/memory-providers"]) {
      const response = await app.inject({
        method: "POST",
        url,
        headers: {
          authorization: "Bearer admin",
          "content-type": "application/json",
          "idempotency-key": "control-create-0001",
        },
        payload: { apiKey: "write-only-key" },
      });
      expect(response.statusCode).toBe(404);
    }
    expect(control.saveModelConfiguration).not.toHaveBeenCalled();
    expect(control.saveMemoryConfiguration).not.toHaveBeenCalled();
    await app.close();
  });

  it("写路由的幂等键与认证头在解析前被拒绝且不调用控制面", async () => {
    const { app, control } = fixture();
    for (const headers of [
      {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "bad",
      },
      {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": ["control-create-contract-0001", "control-create-contract-0002"],
      },
      {
        authorization: "Bearer admin, Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "control-create-contract-0001",
      },
    ]) {
      const rejected = await app.inject({
        method: "POST",
        url: "/v1/admin/control/users/user_customer/status",
        headers,
        payload: { status: "disabled" },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe("INVALID_REQUEST");
    }
    expect(control.updateUserStatus).not.toHaveBeenCalled();
    await app.close();
  });

  it("运行参数不再暴露草稿及审批发布接口", async () => {
    const { app } = fixture();
    for (const url of [
      "/v1/admin/control/runtime-settings",
      "/v1/admin/control/runtime-settings/global/revisions/1/publish",
    ]) {
      const response = await app.inject({
        method: "POST",
        url,
        headers: {
          authorization: "Bearer admin",
          "content-type": "application/json",
          "idempotency-key": "runtime-settings-0001",
        },
        payload: {},
      });
      expect(response.statusCode).toBe(404);
    }
    await app.close();
  });

  it("运行设置 PUT 一次保存并激活，要求幂等键且无需原因", async () => {
    const { app, control } = fixture();
    const configuration = {
      workerMaxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      compactionSoftLimitPercent: 80,
      compactionTargetPercent: 55,
      compactionRecentUserTokens: 4096,
      compactionMaxOutputTokens: 4096,
      compactionTimeoutMs: 60000,
    };
    control.saveRuntimeSettingsConfiguration.mockResolvedValue({
      ...modelRevision,
      status: "active",
      configuration,
    });
    const response = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/runtime-settings/current",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "settings-save-0001",
      },
      payload: { ...configuration, expectedGeneration: 0 },
    });
    expect(response.statusCode).toBe(200);
    expect(control.saveRuntimeSettingsConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "user_admin", idempotencyKey: "settings-save-0001" }),
      { ...configuration, expectedGeneration: 0 },
    );
    expect(response.json().data.status).toBe("active");
    await app.close();
  });

  it("运行设置 API 正常与 PTC 往返，保存与读取都保留模式字段", async () => {
    const { app, control } = fixture();
    const configuration = {
      workerMaxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      compactionSoftLimitPercent: 80,
      compactionTargetPercent: 55,
      compactionRecentUserTokens: 4096,
      compactionMaxOutputTokens: 4096,
      compactionTimeoutMs: 60000,
    };
    for (const [index, toolCallingMode] of (["native", "ptc", "native"] as const).entries()) {
      const revision = {
        ...modelRevision,
        revision: index + 1,
        status: "active" as const,
        configuration: { ...configuration, toolCallingMode },
      };
      control.saveRuntimeSettingsConfiguration.mockResolvedValueOnce(revision);
      const payload = { ...revision.configuration, expectedGeneration: index };
      const response = await app.inject({
        method: "PUT",
        url: "/v1/admin/control/runtime-settings/current",
        headers: {
          authorization: "Bearer admin",
          "content-type": "application/json",
          "idempotency-key": `settings-mode-${index}`,
        },
        payload,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data.configuration.toolCallingMode).toBe(toolCallingMode);
      expect(control.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
        expect.objectContaining({ actorUserId: "user_admin" }),
        payload,
      );
      control.listRuntimeSettings.mockResolvedValueOnce([revision]);
      const read = await app.inject({
        method: "GET",
        url: "/v1/admin/control/runtime-settings",
        headers: { authorization: "Bearer admin" },
      });
      expect(read.statusCode).toBe(200);
      expect(read.json().data.items[0].configuration.toolCallingMode).toBe(toolCallingMode);
    }
    await app.close();
  });

  it("运行设置 API 部分工具与空清单往返，保存与读取保留选择", async () => {
    const { app, control } = fixture();
    const configuration = {
      toolCallingMode: "native" as const,
      workerMaxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      compactionSoftLimitPercent: 80,
      compactionTargetPercent: 55,
      compactionRecentUserTokens: 4096,
      compactionMaxOutputTokens: 4096,
      compactionTimeoutMs: 60000,
    };
    for (const [index, enabledTools] of (
      [["read", "skill"], [], ["exec_command"]] as const
    ).entries()) {
      const revision = {
        ...modelRevision,
        revision: index + 1,
        status: "active" as const,
        configuration: { ...configuration, enabledTools: [...enabledTools] },
      };
      control.saveRuntimeSettingsConfiguration.mockResolvedValueOnce(revision);
      const payload = { ...revision.configuration, expectedGeneration: index };
      const response = await app.inject({
        method: "PUT",
        url: "/v1/admin/control/runtime-settings/current",
        headers: {
          authorization: "Bearer admin",
          "content-type": "application/json",
          "idempotency-key": `settings-tools-${index}`,
        },
        payload,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data.configuration.enabledTools).toEqual(enabledTools);
      expect(control.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
        expect.objectContaining({ actorUserId: "user_admin" }),
        payload,
      );
      control.listRuntimeSettings.mockResolvedValueOnce([revision]);
      const read = await app.inject({
        method: "GET",
        url: "/v1/admin/control/runtime-settings",
        headers: { authorization: "Bearer admin" },
      });
      expect(read.statusCode).toBe(200);
      expect(read.json().data.items[0].configuration.enabledTools).toEqual(enabledTools);
    }
    await app.close();
  });

  it.each([null, "", "PTC", "auto", 1, false])(
    "API 拒绝非法工具调用模式 %s",
    async (toolCallingMode) => {
      const { app, control } = fixture();
      const response = await app.inject({
        method: "PUT",
        url: "/v1/admin/control/runtime-settings/current",
        headers: {
          authorization: "Bearer admin",
          "content-type": "application/json",
          "idempotency-key": "settings-invalid-mode",
        },
        payload: {
          workerMaxConcurrentRuns: 20,
          userMaxConcurrentRunsPerTenant: 2,
          compactionSoftLimitPercent: 80,
          compactionTargetPercent: 55,
          compactionRecentUserTokens: 4096,
          compactionMaxOutputTokens: 4096,
          compactionTimeoutMs: 60000,
          toolCallingMode,
          expectedGeneration: 0,
        },
      });
      expect(response.statusCode).toBe(400);
      expect(control.saveRuntimeSettingsConfiguration).not.toHaveBeenCalled();
      await app.close();
    },
  );

  it.each(["未登录", "缺少幂等键"])("PTC 保存仍拒绝%s", async (invalidContext) => {
    const { app, control } = fixture();
    const response = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/runtime-settings/current",
      headers: {
        "content-type": "application/json",
        ...(invalidContext === "未登录"
          ? { "idempotency-key": "settings-auth-mode" }
          : { authorization: "Bearer admin" }),
      },
      payload: {
        workerMaxConcurrentRuns: 20,
        userMaxConcurrentRunsPerTenant: 2,
        compactionSoftLimitPercent: 80,
        compactionTargetPercent: 55,
        compactionRecentUserTokens: 4096,
        compactionMaxOutputTokens: 4096,
        compactionTimeoutMs: 60000,
        toolCallingMode: "ptc",
        expectedGeneration: 0,
      },
    });
    expect(response.statusCode).toBe(invalidContext === "未登录" ? 401 : 400);
    expect(control.saveRuntimeSettingsConfiguration).not.toHaveBeenCalled();
    await app.close();
  });

  it("模型保存一次请求生效，要求内部并发状态且不要求原因", async () => {
    const { app, control } = fixture();
    const { credentialConfigured: _credentialConfigured, ...configuration } =
      modelRevision.configuration;
    const payload = { ...configuration, apiKey: "unit-provider-key", expectedGeneration: 0 };
    const response = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/model-providers/current",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "save-model-0001",
      },
      payload,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.status).toBe("active");
    expect(control.saveModelConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "user_admin" }),
      payload,
    );
    expect(control.publish).not.toHaveBeenCalled();
    const { expectedGeneration: _expectedGeneration, ...invalid } = payload;
    const rejected = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/model-providers/current",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "save-model-0002",
      },
      payload: invalid,
    });
    expect(rejected.statusCode).toBe(400);
    await app.close();
  });

  it.each([false, true])("记忆保存直接返回当前配置且不调用探测，托管凭据=%s", async (managed) => {
    const { app, control } = fixture();
    const configuration = {
      providerKey: "mem0",
      displayName: "Mem0",
      providerKind: "mem0",
      baseUrl: "https://memory.example.invalid/",
      apiSecretRef: managed ? "managed:memory-api" : "deployment:memory-api",
      scopeSecretRef: managed ? "platform:memory-scope" : "deployment:memory-scope",
      requestTimeoutMs: 10000,
      enabled: false,
    };
    control.saveMemoryConfiguration.mockResolvedValueOnce({
      ...modelRevision,
      status: "active",
      configuration,
    });
    const response = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/memory-providers/current",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "save-memory-0001",
      },
      payload: {
        ...configuration,
        expectedGeneration: 1,
        ...(managed ? { apiKey: "unit-write-only-memory-key" } : {}),
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.configuration.enabled).toBe(false);
    expect(response.body).not.toContain("unit-write-only-memory-key");
    expect(control.saveMemoryConfiguration).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ...configuration,
        ...(managed ? { apiKey: "unit-write-only-memory-key" } : {}),
      }),
    );
    expect(control.probe).not.toHaveBeenCalled();
    await app.close();
  });
  it("探测路由只传递已读取 revision，不接受客户端伪造配置", async () => {
    const { app, control } = fixture();
    const response = await app.inject({
      method: "POST",
      url: "/v1/admin/control/model-providers/main/revisions/1/probe",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "control-probe-0001",
      },
      payload: { expectedVersionToken: 1 },
    });
    expect(response.statusCode).toBe(200);
    expect(control.probe).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "user_admin" }),
      expect.objectContaining({
        kind: "model_provider",
        revision: modelRevision,
        expectedVersionToken: 1,
      }),
    );
    await app.close();
  });

  it("探测失败、压缩输出超限冲突与运行设置校验失败透传具体原因", async () => {
    const { app, control } = fixture();
    control.probe.mockRejectedValueOnce(
      new AdminControlServiceError(
        "PROBE_FAILED",
        "模型连接测试失败：HTTP 401（API Key 无效或未授权）：Incorrect API key provided",
      ),
    );
    const probeFailed = await app.inject({
      method: "POST",
      url: "/v1/admin/control/model-providers/main/revisions/1/probe",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "control-probe-fail-0001",
      },
      payload: { expectedVersionToken: 1 },
    });
    expect(probeFailed.statusCode).toBe(503);
    expect(probeFailed.json().error).toMatchObject({
      code: "DEPENDENCY_UNAVAILABLE",
      message: "模型连接测试失败：HTTP 401（API Key 无效或未授权）：Incorrect API key provided",
    });

    control.saveRuntimeSettingsConfiguration.mockRejectedValueOnce(
      new AdminControlServiceError(
        "CONFLICT",
        "压缩最大输出 Token（8192）超过当前默认模型「model-a」的最大输出上限（4096）",
      ),
    );
    const conflict = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/runtime-settings/current",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "runtime-settings-conflict-0001",
      },
      payload: {
        workerMaxConcurrentRuns: 20,
        userMaxConcurrentRunsPerTenant: 2,
        compactionSoftLimitPercent: 80,
        compactionTargetPercent: 55,
        compactionRecentUserTokens: 4096,
        compactionMaxOutputTokens: 8192,
        compactionTimeoutMs: 60000,
        expectedGeneration: 1,
      },
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toMatchObject({
      code: "CONFLICT",
      message: "压缩最大输出 Token（8192）超过当前默认模型「model-a」的最大输出上限（4096）",
    });

    const schemaOverflow = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/runtime-settings/current",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "runtime-settings-overflow-0001",
      },
      payload: {
        workerMaxConcurrentRuns: 20,
        userMaxConcurrentRunsPerTenant: 2,
        compactionSoftLimitPercent: 80,
        compactionTargetPercent: 55,
        compactionRecentUserTokens: 4096,
        compactionMaxOutputTokens: 2_000_000,
        compactionTimeoutMs: 60000,
        expectedGeneration: 1,
      },
    });
    expect(schemaOverflow.statusCode).toBe(400);
    expect(schemaOverflow.json().error.message).toBe("压缩最大输出 Token不能超过 1000000");

    control.saveRuntimeSettingsConfiguration.mockRejectedValueOnce(
      new TypeError("压缩目标必须低于软上限（目标 80%，软上限 80%）"),
    );
    const domainInvalid = await app.inject({
      method: "PUT",
      url: "/v1/admin/control/runtime-settings/current",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "runtime-settings-invalid-0001",
      },
      payload: {
        workerMaxConcurrentRuns: 20,
        userMaxConcurrentRunsPerTenant: 2,
        compactionSoftLimitPercent: 80,
        compactionTargetPercent: 80,
        compactionRecentUserTokens: 4096,
        compactionMaxOutputTokens: 4096,
        compactionTimeoutMs: 60000,
        expectedGeneration: 1,
      },
    });
    expect(domainInvalid.statusCode).toBe(400);
    expect(domainInvalid.json().error.message).toBe(
      "压缩目标必须低于软上限（目标 80%，软上限 80%）",
    );
    await app.close();
  });

  it("审计读取受认证保护并限制返回条数", async () => {
    const { app, control } = fixture();
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/control/audits?limit=20",
      headers: { authorization: "Bearer admin" },
    });
    expect(response.statusCode).toBe(200);
    expect(control.listAudits).toHaveBeenCalledWith("user_admin", 20);
    await app.close();
  });

  it("用户目录和状态治理只使用认证管理员身份且不返回凭据材料", async () => {
    const { app, control } = fixture();
    const directory = await app.inject({
      method: "GET",
      url: "/v1/admin/control/users?query=customer&limit=20",
      headers: { authorization: "Bearer admin" },
    });
    expect(directory.statusCode).toBe(200);
    expect(control.listUsers).toHaveBeenCalledWith("user_admin", "customer", 20);
    expect(directory.body).not.toContain("passwordHash");
    expect(directory.body).not.toContain("tokenDigest");

    const update = await app.inject({
      method: "POST",
      url: "/v1/admin/control/users/user_customer/status",
      headers: {
        authorization: "Bearer admin",
        "content-type": "application/json",
        "idempotency-key": "user-status-0001",
      },
      payload: { status: "disabled", reason: "风险账号处置" },
    });
    expect(update.statusCode).toBe(200);
    expect(control.updateUserStatus).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: "user_admin", idempotencyKey: "user-status-0001" }),
      { targetUserId: "user_customer", status: "disabled", reason: "风险账号处置" },
    );
    await app.close();
  });
});

describe("后台工具开关输入保护", () => {
  it.each([null, "read", ["unknown"], ["read", "read"], ["run_code"]])(
    "非法工具选择 %j 不进入控制服务",
    async (enabledTools) => {
      const { app, control } = fixture();
      const response = await app.inject({
        method: "PUT",
        url: "/v1/admin/control/runtime-settings/current",
        headers: {
          authorization: "Bearer admin",
          "content-type": "application/json",
          "idempotency-key": "invalid-tools-selection",
        },
        payload: {
          workerMaxConcurrentRuns: 20,
          userMaxConcurrentRunsPerTenant: 2,
          compactionSoftLimitPercent: 80,
          compactionTargetPercent: 55,
          compactionRecentUserTokens: 4096,
          compactionMaxOutputTokens: 4096,
          compactionTimeoutMs: 60000,
          expectedGeneration: 0,
          enabledTools,
        },
      });
      expect(response.statusCode).toBe(400);
      expect(control.saveRuntimeSettingsConfiguration).not.toHaveBeenCalled();
      await app.close();
    },
  );
});

describe("仅提供独立评测路由", () => {
  const sources = "/v1/admin/control/evaluations/import-sources";
  const suite = "/v1/admin/control/evaluation-suites/suite_1";
  const sourceSearch = { method: "POST", url: `${sources}/runs`, payload: {} } as const;

  it("建套件返回 Schema 和业务校验字段，但省略输入值", async () => {
    const evaluations = evaluationFixture();
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    const url = "/v1/admin/control/evaluation-suites";
    const model = {
      mode: "pinned",
      providerKey: "provider_example",
      providerRevision: 1,
      modelId: "model_example",
    };
    try {
      const headers = { authorization: "Bearer admin" };
      const invalid = await app.inject({
        method: "POST",
        url,
        headers,
        payload: {
          name: "套件",
          description: "",
          reviewer: {
            model: { ...model, providerRevision: "private-placeholder" },
            rubric: "准确",
          },
        },
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().validationErrors).toContainEqual({
        path: "/reviewer/model/providerRevision",
        code: "INVALID_VALUE",
        message: "字段类型无效",
      });
      expect(invalid.body).not.toContain("private-placeholder");
      expect(evaluations.independent.createSuite).not.toHaveBeenCalled();
      const fields = [
        {
          path: "/reviewer/model/providerKey",
          code: "REVIEWER_KEY_MISSING",
          message: "评审模型供应商未配置 API Key",
        },
      ];
      evaluations.independent.createSuite.mockRejectedValueOnce(
        new EvaluationRedesignError("INVALID_REQUEST", undefined, fields),
      );
      const rejected = await app.inject({
        method: "POST",
        url,
        headers,
        payload: { name: "套件", description: "", reviewer: { model, rubric: "准确" } },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().validationErrors).toEqual(fields);
    } finally {
      await app.close();
    }
  });

  function evaluationFixture() {
    const independentEvaluations = {
      independent: {
        listSuites: vi.fn(),
        createSuite: vi.fn(),
        getSuite: vi.fn(),
        updateSuite: vi.fn(),
        archiveSuite: vi.fn(),
        listCases: vi.fn(),
        updateCases: vi.fn(),
        importCaseFile: vi.fn(),
        exportCaseFile: vi.fn(),
      },
      listReviewerModels: vi.fn(),
      checkImportContentAccess: vi.fn(),
      searchImportSourceRuns: vi.fn(),
      listImportThreadTurns: vi.fn(),
      previewImportSourceRun: vi.fn(),
      importIndependentCase: vi.fn(),
      draftImportCases: vi.fn(),
      importRunCases: vi.fn(),
      readProtectedAttachmentContent: vi.fn(),
      previewBatch: vi.fn(),
      launchBatches: vi.fn(),
      listBatches: vi.fn(),
      listAgentBatches: vi.fn(),
      listSuiteAgents: vi.fn(),
      getBatch: vi.fn(),
      getMatrix: vi.fn(),
      getBatchCase: vi.fn(),
      getCaseTrajectory: vi.fn(),
      getLocalGraderEvidence: vi.fn(),
      submitLocalGraderVerdict: vi.fn(),
      cancelIndependentBatch: vi.fn(),
    } satisfies NonNullable<AdminControlApiDependencies["independentEvaluations"]>;
    return independentEvaluations;
  }

  it("Agent 评测列表必填定义 ID，评测集 Agent 汇总沿用评测授权", async () => {
    const evaluations = evaluationFixture();
    evaluations.listAgentBatches.mockResolvedValue({ items: [] });
    evaluations.listSuiteAgents.mockResolvedValue({ items: [] });
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    const base = "/v1/admin/control/evaluations/batches";
    const suite = "/v1/admin/control/evaluation-suites/suite_test/agents";
    const headers = { authorization: "Bearer admin" };
    try {
      expect((await app.inject({ url: base, headers })).statusCode).toBe(400);
      expect((await app.inject({ url: suite })).statusCode).toBe(401);
      expect((await app.inject({ url: `${suite}?limit=101`, headers })).statusCode).toBe(400);
      expect(evaluations.listAgentBatches).not.toHaveBeenCalled();
      expect(evaluations.listSuiteAgents).not.toHaveBeenCalled();
      const query = {
        definitionId: "agent_one",
        revisionId: "rev_one",
        suiteId: "suite_test",
        latestPerSuite: "true",
      };
      const batchPage = await app.inject({ url: base, query, headers });
      const agentPage = await app.inject({ url: suite, query: { limit: "1" }, headers });
      expect(batchPage.json().data).toEqual({ items: [] });
      expect(agentPage.json().data).toEqual({ items: [] });
      expect(evaluations.listAgentBatches).toHaveBeenCalledWith(expect.any(String), {
        definitionId: "agent_one",
        revisionId: "rev_one",
        suiteId: "suite_test",
        latestPerSuite: true,
      });
      expect(evaluations.listSuiteAgents).toHaveBeenCalledWith(expect.any(String), "suite_test", {
        limit: 1,
      });
    } finally {
      await app.close();
    }
  });

  it("脚本判定回传沿用当前操作者并拒绝无效回执", async () => {
    const evaluations = evaluationFixture();
    evaluations.submitLocalGraderVerdict.mockResolvedValue({ outcome: "failed", score: 0 });
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    const url =
      "/v1/admin/control/evaluation-suites/suite_test/batches/batch_test/cases/case_test/local-grader-verdict";
    const headers = { authorization: "Bearer admin" };
    try {
      for (const payload of [
        { passed: true, reason: "  " },
        { passed: true, score: 2, reason: "超过上限" },
        { passed: "true", reason: "错误布尔值" },
        { passed: true, reason: "额外字段", actorUserId: "user_other" },
      ]) {
        expect((await app.inject({ method: "POST", url, headers, payload })).statusCode).toBe(400);
      }
      expect(evaluations.submitLocalGraderVerdict).not.toHaveBeenCalled();
      const payload = { passed: false, score: 0, reason: "期数不符" };
      const response = await app.inject({ method: "POST", url, headers, payload });
      expect(response.statusCode).toBe(200);
      expect(response.json().data).toEqual({ outcome: "failed", score: 0 });
      expect(evaluations.submitLocalGraderVerdict).toHaveBeenCalledWith(
        expect.any(String),
        { suiteId: "suite_test", batchId: "batch_test", caseId: "case_test" },
        payload,
        undefined,
      );
    } finally {
      await app.close();
    }
  });

  it.each([false, true])("评测启动回执返回同序批次 ID，多个目标 %s", async (multiple) => {
    const evaluations = evaluationFixture();
    const first = evaluationRedesignFixtures.batch.data;
    const batches = multiple
      ? [
          first,
          {
            ...first,
            batchId: "batch_second",
            target: { ...first.target, revisionId: "rev_second" },
          },
        ]
      : [first];
    const receipt = { batches, missingTools: [] };
    evaluations.launchBatches.mockResolvedValue(receipt);
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    try {
      const response = await app.inject({
        method: "POST",
        url: `/v1/admin/control/evaluation-suites/${first.suiteId}/batches`,
        headers: { authorization: "Bearer admin", "idempotency-key": "launch-batch-key" },
        payload: {
          expectedContentVersion: first.suiteVersion,
          maxConcurrency: 1,
          targets: batches.map(({ target: { definitionId, revisionId } }) => ({
            definitionId,
            revisionId,
          })),
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().data).toEqual({
        ...receipt,
        batchIds: batches.map(({ batchId }) => batchId),
        ...(multiple ? {} : { batchId: first.batchId }),
      });
    } finally {
      await app.close();
    }
  });

  it("旧 Agent 归属路由移除后不调用独立查询、附件或取消", async () => {
    const evaluations = evaluationFixture();
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    const base = "/v1/admin/control/agent-definitions/agent_1/evaluations";
    try {
      for (const [method, path] of [
        ["GET", ""],
        ["GET", "/reviewer-models"],
        ["GET", "/runs"],
        ["GET", "/runs/run_1"],
        ["DELETE", "/runs/run_1"],
        ["GET", "/compare?leftRunId=run_1&rightRunId=run_2"],
        ["GET", "/import-sources/access"],
        ["POST", "/import-sources/runs"],
        ["GET", "/import-sources/threads/tenant_1/thread_1/turns"],
        ["POST", "/import-sources/preview"],
        ["GET", "/suites/suite_1/cases/case_1/attachments/copy_1/content"],
      ] as const) {
        const response = await app.inject({
          method,
          url: `${base}${path}`,
          headers: { authorization: "Bearer admin" },
          ...(method === "POST" ? { payload: {} } : {}),
        });
        expect(response.statusCode, `${method} ${path}`).toBe(404);
      }
      expect(evaluations.independent.listSuites).not.toHaveBeenCalled();
      expect(evaluations.searchImportSourceRuns).not.toHaveBeenCalled();
      expect(evaluations.readProtectedAttachmentContent).not.toHaveBeenCalled();
      expect(evaluations.cancelIndependentBatch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("独立来源搜索未认证返回 401，无效查询返回 400", async () => {
    const evaluations = evaluationFixture();
    evaluations.searchImportSourceRuns.mockRejectedValueOnce(
      new PersistenceError("CONSTRAINT_VIOLATION", "来源查询无效"),
    );
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    try {
      expect((await app.inject(sourceSearch)).statusCode).toBe(401);
      expect(evaluations.searchImportSourceRuns).not.toHaveBeenCalled();
      const response = await app.inject({
        ...sourceSearch,
        headers: { authorization: "Bearer admin" },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe("INVALID_REQUEST");
    } finally {
      await app.close();
    }
  });

  it("提交导入文件必须带合法幂等键，缺失或非法时在缓冲前返回 400 且不写入", async () => {
    const evaluations = evaluationFixture();
    evaluations.checkImportContentAccess.mockResolvedValue({ contentAccess: true });
    evaluations.independent.importCaseFile.mockResolvedValue({
      mode: "commit",
      suiteId: "suite_1",
      contentVersion: 2,
      addedCaseIds: ["case_new"],
    });
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    const url = `${suite}/cases/import?format=csv&mode=commit&expectedContentVersion=1`;
    const headers = { authorization: "Bearer admin", "content-type": "text/csv" };
    const payload = "name,inputText\n用例,hello\n";
    try {
      for (const idempotencyHeaders of [{}, { "idempotency-key": "short" }]) {
        const response = await app.inject({
          method: "POST",
          url,
          headers: { ...headers, ...idempotencyHeaders },
          payload,
        });
        expect(response.statusCode, JSON.stringify(idempotencyHeaders)).toBe(400);
        expect(response.json().error.code).toBe("INVALID_REQUEST");
      }
      expect(evaluations.independent.importCaseFile).not.toHaveBeenCalled();

      const accepted = await app.inject({
        method: "POST",
        url,
        headers: { ...headers, "idempotency-key": "file-import-key" },
        payload,
      });
      expect(accepted.statusCode, accepted.body).toBe(200);
      expect(evaluations.independent.importCaseFile).toHaveBeenCalledWith(
        "user_admin",
        "suite_1",
        { format: "csv", mode: "commit", expectedContentVersion: 1 },
        "file-import-key",
        expect.any(Buffer),
      );
    } finally {
      await app.close();
    }
  });

  it("预检导入文件不要求幂等键", async () => {
    const evaluations = evaluationFixture();
    evaluations.checkImportContentAccess.mockResolvedValue({ contentAccess: true });
    evaluations.independent.importCaseFile.mockResolvedValue({
      mode: "validate",
      report: { valid: true, rowCount: 1, issues: [], hasMoreIssues: false },
    });
    const { app } = fixture(undefined, undefined, undefined, undefined, undefined, evaluations);
    try {
      const response = await app.inject({
        method: "POST",
        url: `${suite}/cases/import?format=csv&mode=validate`,
        headers: { authorization: "Bearer admin", "content-type": "text/csv" },
        payload: "name,inputText\n用例,hello\n",
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(evaluations.independent.importCaseFile).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });

  it("配置专用 Admin Access Token 不得读取独立评测或取消批次", async () => {
    const finishUse = vi.fn(async () => undefined);
    const independentEvaluations = evaluationFixture();
    const base = fixture();
    const app = createAdminControlApiApp({
      independentEvaluations,
      auth: {
        resolve: async () => ({
          userId: userId("user_admin"),
          adminAccessToken: {
            id: "tok_1",
            scopes: ["agent-config:read", "agent-config:write"],
            auditId: "audit_tok",
            route: "GET /v1/admin/control/agent-definitions",
          },
        }),
      },
      control: base.control,
      controlAccess: { resolveRole: async () => "admin" },
      accessTokens: { finishUse } as never,
      identity: base.identity,
      modelCatalog: { listProviders: () => [], findModels: () => [] },
      skills: { publications: base.publications },
      readiness: { async probe() {} },
    });
    try {
      for (const request of [
        sourceSearch,
        { method: "GET", url: `${sources}/access` },
        { method: "GET", url: `${sources}/threads/tenant_1/thread_1/turns` },
        {
          method: "POST",
          url: `${sources}/preview`,
          payload: { tenantId: "tenant_1", runId: "run_1" },
        },
        { method: "GET", url: `${suite}/cases/case_1/attachments/copy_1/content` },
        { method: "GET", url: `${suite}/batches/batch_1/cases/case_1` },
        { method: "DELETE", url: `${suite}/batches/batch_1` },
      ] as const) {
        const response = await app.inject({
          ...request,
          headers: { authorization: "Bearer admin_config_token" },
        });
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(403);
      }
      expect(independentEvaluations.checkImportContentAccess).not.toHaveBeenCalled();
      expect(independentEvaluations.searchImportSourceRuns).not.toHaveBeenCalled();
      expect(independentEvaluations.readProtectedAttachmentContent).not.toHaveBeenCalled();
      expect(independentEvaluations.getBatchCase).not.toHaveBeenCalled();
      expect(independentEvaluations.cancelIndependentBatch).not.toHaveBeenCalled();
      expect(finishUse).toHaveBeenCalled();
    } finally {
      await app.close();
      await base.app.close();
    }
  });

  it("脚本评分材料只接受个人空间凭据，响应禁止缓存", async () => {
    const independentEvaluations = evaluationFixture();
    const base = fixture();
    const data = {
      name: "查订单",
      input: "查询订单",
      finalReply: "已找到",
      turns: [{ input: "查询订单", finalReply: "已找到" }],
      toolCalls: [
        {
          tool: "mcp__orders__lookup",
          idempotencyKey: "test-call-key",
          request: { arguments: { order: { ref: "order-test" } } },
          response: null,
        },
      ],
    };
    independentEvaluations.getLocalGraderEvidence.mockResolvedValue(data);
    const app = createAdminControlApiApp({
      independentEvaluations,
      auth: {
        resolve: async ({ authorization }) => ({
          userId: userId("user_admin"),
          ...(authorization === "Bearer hoox_at_grader_placeholder"
            ? {
                adminAccessToken: {
                  id: "token_grader",
                  workspaceId: "tenant_grader",
                  scopes: ["agent-config:read"],
                  delegatedScopes: ["evaluations:read"],
                  auditId: "audit_test",
                  route: "GET /grader-evidence",
                },
              }
            : {}),
        }),
      },
      control: base.control,
      controlAccess: { resolveRole: async () => "admin" },
      accessTokens: {
        finishUse: async () => true,
        allowsWorkflowObjects: async () => true,
      } as never,
      identity: base.identity,
      modelCatalog: { listProviders: () => [], findModels: () => [] },
      skills: { publications: base.publications },
      readiness: { async probe() {} },
    });
    const url = `${suite}/batches/batch_1/cases/case_1/grader-evidence`;
    try {
      const denied = await app.inject({ url, headers: { authorization: "Bearer admin" } });
      expect(denied.statusCode).toBe(403);
      expect(independentEvaluations.getLocalGraderEvidence).not.toHaveBeenCalled();
      const response = await app.inject({
        url,
        headers: { authorization: "Bearer hoox_at_grader_placeholder" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json().data).toEqual(data);
      expect(independentEvaluations.getLocalGraderEvidence).toHaveBeenCalledWith(
        "user_admin",
        { suiteId: "suite_1", batchId: "batch_1", caseId: "case_1" },
        { workspaceId: "tenant_grader", tokenId: "token_grader" },
      );
    } finally {
      await app.close();
      await base.app.close();
    }
  });

  it("个人空间凭据可预览和发起限量筛查，拒绝跨空间并给出范围字段原因", async () => {
    const base = fixture();
    const tenantId = "tenant_workflow";
    const scope = {
      tenantId,
      createdFrom: "2026-12-01T00:00:00Z",
      createdTo: "2026-12-23T00:00:00Z",
    };
    const preview = vi.fn(async () => ({
      matchedRuns: 50,
      suspiciousRuns: 0,
      plannedRuns: 50,
      credentialConfigured: true,
      estimatedInputTokens: 0,
      estimatedCostUsd: 0,
      inputUsdPerMillion: 0,
      windowDays: 22,
    }));
    const launch = vi.fn(async () => ({
      id: "batch_workflow",
      tenantId,
      status: "queued" as const,
      createdAt: scope.createdTo,
      scope: { ...scope, limit: 50 },
      total: 50,
      processed: 0,
      issues: 0,
      failed: 0,
      cancelled: 0,
      inputTokens: 0,
    }));
    const listRuns = vi.fn();
    const trends = vi.fn(async () => ({ total: 0 }));
    const app = createAdminControlApiApp({
      auth: {
        resolve: async () => ({
          userId: userId("user_admin"),
          adminAccessToken: {
            id: "token_workflow",
            workspaceId: tenantId,
            scopes: ["agent-config:read", "agent-config:write"],
            auditId: "audit_workflow",
            route: "POST /v1/admin/control/runs",
          },
        }),
      },
      control: base.control,
      controlAccess: { resolveRole: async () => "admin" },
      accessTokens: { finishUse: async () => {}, allowsWorkflowObjects: async () => true } as never,
      identity: base.identity,
      modelCatalog: { listProviders: () => [], findModels: () => [] },
      skills: { publications: base.publications },
      readiness: { async probe() {} },
      runs: { listRuns } as never,
      runScreening: { preview, launch, trends } as never,
    });
    const headers = {
      authorization: "Bearer hoox_at_test_workflow_placeholder",
      "idempotency-key": "screening-workflow-0001",
    };
    try {
      await app.inject({
        method: "GET",
        url: `/v1/admin/control/run-screenings/${tenantId}/trends`,
        headers,
      });
      expect(trends).toHaveBeenCalledOnce();
      const runIds = Array.from({ length: 50 }, (_, index) => `run_workflow_${index}`);
      for (const [url, status] of [
        ["/v1/admin/control/run-screenings/preview", 200],
        ["/v1/admin/control/run-screenings", 202],
      ] as const) {
        for (const payload of [
          { ...scope, selection: "recent", limit: 50 },
          { ...scope, runIds },
        ]) {
          const response = await app.inject({ method: "POST", url, headers, payload });
          expect(response.statusCode, url).toBe(status);
        }
        for (const [payload, path, code] of [
          [scope, "/limit", "REQUIRED"],
          [{ ...scope, limit: 51 }, "/limit", "INVALID_VALUE"],
          [{ ...scope, limit: 50, selection: "all" }, "/selection", "INVALID_VALUE"],
          [
            { ...scope, limit: 50, runIds: [...runIds, "run_workflow_extra"] },
            "/runIds",
            "INVALID_VALUE",
          ],
        ] as const) {
          const response = await app.inject({ method: "POST", url, headers, payload });
          expect(response.statusCode).toBe(400);
          expect(response.json()).toMatchObject({
            error: { code: "INVALID_REQUEST" },
            validationErrors: [{ path, code, message: expect.stringContaining("50") }],
          });
        }
        const crossWorkspace = await app.inject({
          method: "POST",
          url,
          headers,
          payload: { ...scope, tenantId: "tenant_other", selection: "all" },
        });
        expect(crossWorkspace.statusCode).toBe(404);
      }
      expect(preview).toHaveBeenCalledTimes(2);
      expect(launch).toHaveBeenCalledTimes(2);
      expect(preview).toHaveBeenCalledWith(
        "user_admin",
        { ...scope, runIds },
        { kind: "workspace" },
      );
      expect(launch).toHaveBeenCalledWith(
        "user_admin",
        { ...scope, runIds },
        "screening-workflow-0001",
        { kind: "workspace" },
      );
      const response = await app.inject({
        method: "POST",
        url: "/v1/admin/control/runs",
        headers,
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().validationErrors).toMatchObject([
        { path: "/tenantId", code: "REQUIRED" },
      ]);
      expect(listRuns).not.toHaveBeenCalled();
    } finally {
      await app.close();
      await base.app.close();
    }
  });
});

describe("请求头真实路由契约", () => {
  it("真实 HTTP 重复 Authorization 原始头统一返回 400 INVALID_REQUEST", async () => {
    const { app } = fixture(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    const response = await sendRepeatedAuthorization(app, "/v1/admin/control/agent-definitions");
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code, response.body).toBe("INVALID_REQUEST");
  });

  it("Admin Control API 真实路由拒绝逗号连接的单个 Authorization 头", async () => {
    const { app } = fixture();
    try {
      for (const authorization of [
        ["Bearer admin", "Bearer admin"],
        "Bearer admin, Bearer admin",
      ]) {
        const response = await app.inject({
          method: "GET",
          url: "/v1/admin/control/agent-definitions",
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

describe("运行配置文件", () => {
  const runtimeConfig = {
    exportFile: vi.fn(async () => ({ file: "{}" })),
    preview: vi.fn(async () => ({ status: "ready" as const, items: [], token: "a".repeat(64) })),
    importFile: vi.fn(async () => ({ status: "applied" as const, items: [] })),
  };
  const routes = [
    { method: "GET", url: "/v1/admin/control/runtime-config/export" },
    { method: "POST", url: "/v1/admin/control/runtime-config/preview", payload: { file: "{}" } },
    {
      method: "POST",
      url: "/v1/admin/control/runtime-config/import",
      payload: { file: "{}", token: "a".repeat(64) },
    },
  ] as const;
  it.each(["viewer", "operator", undefined, "admin"])(
    "拒绝非管理员及限定 Agent 作用域的令牌，角色 %s",
    async (role) => {
      const { app } = fixture(
        undefined,
        undefined,
        undefined,
        { resolveRole: async () => role },
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        runtimeConfig,
      );
      for (const route of routes) {
        const authorization = role === "admin" ? "Bearer admin_config_token" : "Bearer admin";
        expect((await app.inject({ ...route, headers: { authorization } })).statusCode).toBe(403);
      }
      for (const method of Object.values(runtimeConfig)) expect(method).not.toHaveBeenCalled();
    },
  );
  it("管理员可下载、预览及确认，响应禁止缓存", async () => {
    const { app } = fixture(
      undefined,
      undefined,
      undefined,
      { resolveRole: async () => "admin" },
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      runtimeConfig,
    );
    for (const route of routes) {
      const response = await app.inject({ ...route, headers: { authorization: "Bearer admin" } });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toContain("no-store");
    }
    expect(runtimeConfig.importFile).toHaveBeenCalledWith("user_admin", routes[2].payload);
  });
});
