import { AdminControlServiceError } from "@hoox/admin-control";
import { userId } from "@hoox/domain";
import { adminRunScreeningPath } from "@hoox/protocol";
import { expect, it, vi } from "vitest";
import { type AdminControlApiDependencies, createAdminControlApiApp } from "./app.js";
import type { RunScreeningRoutesPort } from "./run-screening-routes.js";

it("后台筛查校验会话、幂等键，设置响应只返回凭据配置状态", async () => {
  const scope = {
    tenantId: "tenant_a",
    createdFrom: "2026-11-19T00:00:00Z",
    createdTo: "2026-11-20T00:00:00Z",
    runIds: ["run_a"],
  };
  const launch = vi.fn(async () => ({
    id: "batch_a",
    tenantId: "tenant_a",
    status: "queued" as const,
    createdAt: scope.createdTo,
    scope,
    total: 1,
    processed: 0,
    issues: 0,
    failed: 0,
    cancelled: 0,
    inputTokens: 0,
  }));
  const saveSettings = vi.fn(async () => ({
    credentialConfigured: true,
    automatic: { enabled: false, agentDefinitionIds: [], allSpaces: false },
    disclosure: { zh: "脱敏文本发送给 Google", en: "Redacted text is sent to Google" },
  }));
  const trends = vi.fn(async () => ({
    from: scope.createdFrom,
    to: scope.createdTo,
    totalVersions: 0,
    questionSetVersion: "full-context-v1" as const,
    versions: [],
  }));
  const listBatches = vi.fn(async () => ({ items: [] }));
  const listGroups = vi.fn(async () => ({ items: [] }));
  const app = createAdminControlApiApp({
    auth: {
      resolve: async ({ authorization }) =>
        authorization === "Bearer member" ? { userId: userId("user_member") } : undefined,
    },
    runScreening: {
      launch,
      saveSettings,
      trends,
      listBatches,
      listGroups,
    } as unknown as RunScreeningRoutesPort,
    control: {} as AdminControlApiDependencies["control"],
    identity: {} as AdminControlApiDependencies["identity"],
    modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
    skills: {} as AdminControlApiDependencies["skills"],
    readiness: { async probe() {} },
  });
  try {
    const headers = { authorization: "Bearer member" };
    const secret = "example-gemini-key";
    const settings = {
      method: "PUT" as const,
      url: `${adminRunScreeningPath}/settings`,
      payload: { apiKey: secret },
    };
    expect((await app.inject(settings)).statusCode).toBe(401);
    expect(saveSettings).not.toHaveBeenCalled();
    const configured = await app.inject({ ...settings, headers });
    expect(configured.statusCode).toBe(200);
    expect(configured.json().data).toMatchObject({ credentialConfigured: true });
    expect(configured.body).not.toContain(secret);
    expect(configured.headers["cache-control"]).toContain("no-store");
    const request = {
      method: "POST" as const,
      url: adminRunScreeningPath,
      headers,
      payload: scope,
    };
    expect((await app.inject(request)).statusCode).toBe(400);
    expect(launch).not.toHaveBeenCalled();
    const approved = await app.inject({
      ...request,
      headers: { ...headers, "idempotency-key": "screening-request-001" },
    });
    expect(approved.statusCode).toBe(202);
    expect(launch).toHaveBeenCalledWith("user_member", scope, "screening-request-001", undefined);
    const trendUrl = `${adminRunScreeningPath}/tenant_a/trends`;
    expect((await app.inject({ url: trendUrl })).statusCode).toBe(401);
    expect((await app.inject({ url: `${trendUrl}?days=91`, headers })).statusCode).toBe(400);
    expect(trends).not.toHaveBeenCalled();
    const aggregated = await app.inject({
      url: `${trendUrl}?days=7&agentDefinitionId=agent_a&origin=api`,
      headers,
    });
    expect(aggregated.statusCode).toBe(200);
    expect(aggregated.headers["cache-control"]).toContain("no-store");
    expect(aggregated.json().data).toMatchObject({ totalVersions: 0, versions: [] });
    expect(trends).toHaveBeenCalledWith(
      "user_member",
      "tenant_a",
      {
        days: 7,
        agentDefinitionId: "agent_a",
        origin: "api",
      },
      undefined,
    );
    const query = { agentDefinitionId: "agent_a" };
    expect(
      (
        await app.inject({ url: `${adminRunScreeningPath}/tenant_a/batches`, query, headers })
      ).json().data,
    ).toEqual({ items: [] });
    expect(
      (await app.inject({ url: `${adminRunScreeningPath}/groups`, query, headers })).json().data,
    ).toEqual({ items: [] });
    expect(listBatches).toHaveBeenCalledWith("user_member", "tenant_a", query);
    expect(listGroups).toHaveBeenCalledWith("user_member", query);
  } finally {
    await app.close();
  }
});

it("后台筛查 preview 返回排除的试跑/评测运行，launch 转发 UNSUPPORTED_RUN_ORIGIN 字段错误", async () => {
  const scope = {
    tenantId: "tenant_a",
    createdFrom: "2026-11-19T00:00:00Z",
    createdTo: "2026-11-20T00:00:00Z",
    runIds: ["run_pg_1"],
  };
  const preview = vi.fn(async () => ({
    matchedRuns: 0,
    suspiciousRuns: 0,
    plannedRuns: 0,
    credentialConfigured: true,
    estimatedInputTokens: 0,
    estimatedCostUsd: 0,
    inputUsdPerMillion: 0.1,
    windowDays: 1,
    excludedRuns: [
      {
        runId: "run_pg_1",
        origin: "playground" as const,
        reason: "unsupported_origin" as const,
      },
    ],
  }));
  const launch = vi.fn(async () => {
    throw new AdminControlServiceError(
      "INVALID_INPUT",
      "指定的 runIds 中包含试跑或评测运行，筛查仅统计已结束的用户真实对话（normal、api）。请移除这些运行后重试。",
      [
        {
          path: "/runIds/0",
          code: "UNSUPPORTED_RUN_ORIGIN",
          message: "run_pg_1 来源为试跑（playground），不可筛查",
        },
      ],
    );
  });
  const app = createAdminControlApiApp({
    auth: {
      resolve: async ({ authorization }) =>
        authorization === "Bearer member" ? { userId: userId("user_member") } : undefined,
    },
    runScreening: { preview, launch } as unknown as RunScreeningRoutesPort,
    control: {} as AdminControlApiDependencies["control"],
    identity: {} as AdminControlApiDependencies["identity"],
    modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
    skills: {} as AdminControlApiDependencies["skills"],
    readiness: { async probe() {} },
  });
  try {
    const headers = { authorization: "Bearer member" };
    const previewRes = await app.inject({
      method: "POST",
      url: `${adminRunScreeningPath}/preview`,
      headers,
      payload: scope,
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json().data.excludedRuns).toEqual([
      { runId: "run_pg_1", origin: "playground", reason: "unsupported_origin" },
    ]);

    const launchRes = await app.inject({
      method: "POST",
      url: adminRunScreeningPath,
      headers: { ...headers, "idempotency-key": "screening-request-unsupported" },
      payload: scope,
    });
    expect(launchRes.statusCode).toBe(400);
    expect(launchRes.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        message: expect.stringContaining("试跑或评测"),
      },
      validationErrors: [
        {
          path: "/runIds/0",
          code: "UNSUPPORTED_RUN_ORIGIN",
          message: expect.stringContaining("run_pg_1"),
        },
      ],
    });
  } finally {
    await app.close();
  }
});

it("跨空间接口校验条数类型与确认凭证，命令行凭据无法访问平台配置与跨空间批次", async () => {
  const window = { createdFrom: "2026-11-19T00:00:00Z", createdTo: "2026-11-20T00:00:00Z" };
  const port = {
    settings: vi.fn(),
    saveSettings: vi.fn(),
    previewGroup: vi.fn(async () => {
      throw new AdminControlServiceError(
        "INVALID_INPUT",
        "单批最多 1000 条。请缩小时间范围，分几批筛查。",
      );
    }),
    launchGroup: vi.fn(),
    getGroup: vi.fn(),
    listGroups: vi.fn(),
    listGroupResults: vi.fn(),
    cancelGroup: vi.fn(),
  };
  const app = createAdminControlApiApp({
    auth: {
      resolve: async ({ authorization }: { authorization?: string | undefined }) =>
        authorization === "Bearer member"
          ? { userId: userId("user_member") }
          : {
              userId: userId("user_member"),
              adminAccessToken: {
                id: "00000000-0000-4000-8000-000000000001",
                workspaceId: "tenant_a",
                scopes: ["agent-config:write" as const],
                delegatedScopes: ["user-app-runs:read" as const],
              },
            },
    },
    controlAccess: { resolveRole: async () => "admin" },
    runScreening: port as unknown as RunScreeningRoutesPort,
    control: {} as AdminControlApiDependencies["control"],
    identity: {} as AdminControlApiDependencies["identity"],
    modelCatalog: {} as AdminControlApiDependencies["modelCatalog"],
    skills: {} as AdminControlApiDependencies["skills"],
    readiness: { async probe() {} },
  } as unknown as AdminControlApiDependencies);
  try {
    const member = { authorization: "Bearer member", "idempotency-key": "screening-group-001" };
    const preview = {
      method: "POST" as const,
      url: `${adminRunScreeningPath}/groups/preview`,
      headers: member,
    };
    expect((await app.inject({ ...preview, payload: { ...window, limit: 1.5 } })).statusCode).toBe(
      400,
    );
    expect((await app.inject({ ...preview, payload: { ...window, limit: 0 } })).statusCode).toBe(
      400,
    );
    expect(port.previewGroup).not.toHaveBeenCalled();
    const tooMany = await app.inject({ ...preview, payload: { ...window, limit: 1001 } });
    expect(tooMany.statusCode).toBe(400);
    expect(tooMany.json().error.message).toContain("1000");
    expect(
      (
        await app.inject({
          method: "POST",
          url: `${adminRunScreeningPath}/groups`,
          headers: member,
          payload: window,
        })
      ).statusCode,
    ).toBe(400);
    expect(port.launchGroup).not.toHaveBeenCalled();

    const cli = { authorization: "Bearer cli", "idempotency-key": "screening-group-002" };
    const confirmed = { ...window, confirmation: "a".repeat(64) };
    for (const [method, path, payload] of [
      ["GET", "/settings", undefined],
      ["PUT", "/settings", { apiKey: "example-key" }],
      ["POST", "/groups/preview", window],
      ["POST", "/groups", confirmed],
      ["GET", "/groups", undefined],
      ["GET", "/groups/group_a", undefined],
      ["GET", "/groups/group_a/results", undefined],
      ["POST", "/groups/group_a/cancel", undefined],
    ] as const) {
      const response = await app.inject({
        method,
        url: `${adminRunScreeningPath}${path}`,
        headers: cli,
        ...(payload ? { payload } : {}),
      });
      expect([method, path, response.statusCode]).toEqual([method, path, 403]);
    }
    for (const [name, call] of Object.entries(port))
      if (name !== "previewGroup") expect(call).not.toHaveBeenCalled();
    expect(port.previewGroup).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
});
