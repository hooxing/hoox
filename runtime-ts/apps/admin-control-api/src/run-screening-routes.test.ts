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
  const app = createAdminControlApiApp({
    auth: {
      resolve: async ({ authorization }) =>
        authorization === "Bearer member" ? { userId: userId("user_member") } : undefined,
    },
    runScreening: { launch, saveSettings } as unknown as RunScreeningRoutesPort,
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
    expect(launch).toHaveBeenCalledWith("user_member", scope, "screening-request-001");
  } finally {
    await app.close();
  }
});
