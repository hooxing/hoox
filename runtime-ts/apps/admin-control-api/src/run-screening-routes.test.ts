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
    automatic: { enabled: false, agentDefinitionIds: [] },
    disclosure: { zh: "脱敏文本发送给 Google", en: "Redacted text is sent to Google" },
  }));
  const trends = vi.fn(async () => ({
    from: scope.createdFrom,
    to: scope.createdTo,
    totalVersions: 0,
    questionSetVersion: "full-context-v1" as const,
    versions: [],
  }));
  const app = createAdminControlApiApp({
    auth: {
      resolve: async ({ authorization }) =>
        authorization === "Bearer member" ? { userId: userId("user_member") } : undefined,
    },
    runScreening: { launch, saveSettings, trends } as unknown as RunScreeningRoutesPort,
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
      url: `${adminRunScreeningPath}/tenant_a/settings`,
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
