import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

const SESSION_KEY = "hoox.admin-session.v1";

async function saveScreenshot(
  page: Page,
  info: TestInfo,
  filename: string,
  fullPage = true,
): Promise<void> {
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath, fullPage, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

async function openPlatformMenu(page: Page, label: string): Promise<void> {
  const groups: Record<string, string> = {
    用户: "运营",
    审计: "运营",
    记忆服务: "运行环境",
    执行策略: "运行环境",
  };
  const group = groups[label];
  if (group) {
    const tab = page.locator(".admin-section-nav").getByRole("link", { name: label, exact: true });
    if (!(await tab.isVisible())) await openPlatformMenu(page, group);
    await tab.click();
    return;
  }
  const direct = page.locator(".platform-menu").getByRole("menuitem", { name: label, exact: true });
  if (!(await direct.isVisible())) {
    await page.locator(".ant-menu-submenu-title", { hasText: "平台管理" }).click();
  }
  await direct.click();
}

test("控制面各标签页切换、用户搜索不触发概览请求及操作后刷新", async ({ page }, info) => {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_local-placeholder",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  let generation = 3;
  let memoryEnabled = false;
  let runtimeMaxConcurrent = 20;
  let runtimeRevision = 1;
  const counts = {
    overview: 0,
    users: 0,
    modelProviders: 0,
    catalogProviders: 0,
    audits: 0,
  };

  let usersState = [
    {
      userId: "user_lin",
      email: "lin.zhixia@example.com",
      displayName: "林知夏",
      status: "active" as "active" | "disabled",
      createdAt: "2026-11-10T08:00:00.000Z",
      lastActiveAt: "2026-12-04T09:30:00.000Z",
      activeSessions: 2,
      conversationCount: 12,
      runCount: 38,
    },
    {
      userId: "user_chen",
      email: "chen.siyu@example.com",
      displayName: "陈思语",
      status: "active" as "active" | "disabled",
      createdAt: "2026-11-15T10:00:00.000Z",
      lastActiveAt: "2026-12-05T04:15:00.000Z",
      activeSessions: 1,
      conversationCount: 5,
      runCount: 14,
    },
  ];

  let modelRevisions = [
    {
      revision: 1,
      versionToken: 2,
      status: "active" as const,
      probeStatus: "untested" as "untested" | "healthy" | "failed",
      createdBy: "user_admin",
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-01T08:05:00.000Z",
      configuration: {
        providerKey: "deepseek",
        displayName: "DeepSeek",
        protocol: "openai-completions" as const,
        baseUrl: "https://api.deepseek.com",
        credentialConfigured: true,
        defaultModelId: "deepseek-chat",
        models: [
          {
            id: "deepseek-chat",
            name: "DeepSeek Chat",
            enabled: true,
            reasoning: false,
            input: ["text"] as const,
            contextWindow: 128_000,
            maxTokens: 8_192,
          },
        ],
      },
    },
  ];

  const auditsState = [
    {
      auditId: "audit_1",
      action: "publish" as const,
      objectKey: "deepseek",
      actorUserId: "user_admin",
      reason: "启用默认模型配置",
      outcome: "succeeded" as const,
      createdAt: "2026-12-04T08:00:00.000Z",
    },
  ];

  const buildOverview = () => ({
    generation,
    activeModel: modelRevisions[0],
    activeMemory: {
      revision: memoryEnabled ? 2 : 1,
      versionToken: memoryEnabled ? 2 : 1,
      status: "active" as const,
      probeStatus: "untested" as const,
      createdBy: "user_admin",
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-01T08:05:00.000Z",
      configuration: {
        providerKey: "mem0",
        displayName: "Mem0 Platform",
        providerKind: "mem0" as const,
        baseUrl: "https://api.mem0.ai/",
        apiSecretRef: "managed:memory-api",
        scopeSecretRef: "platform:memory-scope",
        requestTimeoutMs: 10_000,
        enabled: memoryEnabled,
      },
    },
    activeRuntimeSettings: {
      revision: runtimeRevision,
      versionToken: runtimeRevision,
      status: "active" as const,
      probeStatus: "untested" as const,
      createdBy: "user_admin",
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-01T08:05:00.000Z",
      configuration: {
        toolCallingMode: "native" as const,
        compactionEnabled: true,
        workerMaxConcurrentRuns: runtimeMaxConcurrent,
        userMaxConcurrentRunsPerTenant: 2,
        compactionSoftLimitPercent: 80,
        compactionTargetPercent: 55,
        compactionRecentUserTokens: 4096,
        compactionMaxOutputTokens: 4096,
        compactionTimeoutMs: 60000,
      },
    },
    statistics: {
      generatedAt: "2026-12-05T08:00:00.000Z",
      users: {
        total: usersState.length,
        registered24h: 1,
        active7d: 2,
        disabled: usersState.filter((u) => u.status === "disabled").length,
      },
      conversations: { total: 17, created24h: 3, active24h: 6, archived: 1 },
      runs: { total: 52, queued: 0, running: 1, succeeded24h: 18, failed24h: 1, cancelled24h: 0 },
      dispatch: { pending: 0, claimed: 1 },
      sandboxes: { active: 2, paused: 0, cleanupPending: 0 },
      memory: { pending: 0, failed: 0 },
      automations: { active: 2, failedOccurrences24h: 0 },
      skills: { published: 4, installed: 7 },
      modelUsage24h: {
        inputTokens: 24_500,
        outputTokens: 6_200,
        outputTokensPerSecond: 58.4,
        cacheHitRate: 0.72,
      },
      modelUsageByModel24h: [
        {
          modelId: "fixture-glm",
          modelName: "GLM Coding",
          inputTokens: 19_000,
          outputTokens: 4_500,
          outputTokensPerSecond: 50,
          cacheHitRate: 0.804,
        },
        {
          modelId: "fixture-claude",
          modelName: "Claude Sonnet",
          inputTokens: 5_500,
          outputTokens: 1_700,
          outputTokensPerSecond: 31.2,
          cacheHitRate: 0.43,
        },
      ],
    },
    deploymentSettings: [
      {
        key: "MODEL_API_KEY",
        category: "secret" as const,
        source: "environment" as const,
        configured: true,
        mutable: false as const,
        description: "模型 Provider 部署秘密",
      },
      {
        key: "MEM0_API_KEY",
        category: "secret" as const,
        source: "environment" as const,
        configured: true,
        mutable: false as const,
        description: "Mem0 API Key",
      },
      {
        key: "MEM0_SCOPE_HMAC_KEY",
        category: "secret" as const,
        source: "environment" as const,
        configured: true,
        mutable: false as const,
        description: "Mem0 scope key",
      },
    ],
  });

  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return data({
        productName: "Hoox 管理后台",
        logoDataUrl: null,
        primaryColor: "#176b4d",
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") {
      return data({
        userId: "user_admin",
        displayName: "林致远",
        email: "admin@example.com",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_admin",
        displayName: "林致远",
        email: "admin@example.com",
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_ctrl", data: value } });

    if (pathname === "/v1/admin/control/access") {
      return data({
        allowed: true,
        actor: { displayName: "林致远", email: "admin@example.com" },
      });
    }
    if (pathname === "/v1/admin/control/agent-access") {
      return data({ canRead: true, canWrite: true, canPublish: true });
    }
    if (pathname === "/v1/admin/control/user-app" && request.method() === "GET") {
      return data({
        enabled: true,
        agentDefinitionId: "agent_default",
        generation: 1,
      });
    }
    if (pathname === "/v1/admin/control/overview") {
      counts.overview += 1;
      return data(buildOverview());
    }
    if (pathname === "/v1/admin/control/agent-metrics") {
      return data({ items: [] });
    }
    if (pathname === "/v1/admin/control/model-providers" && request.method() === "GET") {
      counts.modelProviders += 1;
      return data({ items: modelRevisions });
    }
    if (pathname === "/v1/admin/control/model-catalog/providers") {
      counts.catalogProviders += 1;
      return data({
        items: [
          {
            providerId: "deepseek",
            displayName: "DeepSeek",
            protocol: "openai-completions",
            protocols: ["openai-completions"],
            baseUrl: "https://api.deepseek.com",
            modelCount: 2,
          },
        ],
      });
    }
    if (
      pathname === "/v1/admin/control/model-providers/deepseek/revisions/1/probe" &&
      request.method() === "POST"
    ) {
      modelRevisions = modelRevisions.map((item) => ({
        ...item,
        probeStatus: "healthy",
      }));
      auditsState.unshift({
        auditId: `audit_${auditsState.length + 1}`,
        action: "probe",
        objectKey: "deepseek",
        actorUserId: "user_admin",
        reason: "测试连接成功",
        outcome: "succeeded",
        createdAt: "2026-12-05T08:10:00.000Z",
      });
      return data(modelRevisions[0]);
    }
    if (pathname === "/v1/admin/control/memory-providers/current" && request.method() === "PUT") {
      const body = request.postDataJSON() as { enabled: boolean };
      generation += 1;
      memoryEnabled = body.enabled;
      return data(buildOverview().activeMemory);
    }
    if (pathname === "/v1/admin/control/runtime-settings/current" && request.method() === "PUT") {
      const body = request.postDataJSON() as { workerMaxConcurrentRuns: number };
      generation += 1;
      runtimeRevision += 1;
      runtimeMaxConcurrent = body.workerMaxConcurrentRuns;
      return data(buildOverview().activeRuntimeSettings);
    }
    if (pathname === "/v1/admin/control/audits") {
      counts.audits += 1;
      return data({ items: auditsState });
    }
    if (pathname === "/v1/admin/control/users" && request.method() === "GET") {
      counts.users += 1;
      const q = (url.searchParams.get("query") ?? "").trim().toLowerCase();
      const filtered = usersState.filter(
        (u) =>
          q === "" ||
          u.displayName.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q) ||
          u.userId.toLowerCase().includes(q),
      );
      return data({ total: filtered.length, items: filtered });
    }
    if (
      pathname.startsWith("/v1/admin/control/users/") &&
      pathname.endsWith("/status") &&
      request.method() === "POST"
    ) {
      const userId = decodeURIComponent(pathname.split("/")[5] ?? "");
      const body = request.postDataJSON() as { status: "active" | "disabled" };
      usersState = usersState.map((u) =>
        u.userId === userId
          ? { ...u, status: body.status, activeSessions: body.status === "active" ? 1 : 0 }
          : u,
      );
      const updated = usersState.find((u) => u.userId === userId);
      return data(updated);
    }
    return data({ items: [] });
  });

  // 1. 概览驾驶舱
  await page.goto("/admin/overview");
  await expect(page.getByText("DeepSeek / deepseek-chat")).toBeVisible();
  await expect(page.getByText("启用默认模型配置")).toBeVisible();
  expect(counts.overview).toBe(1);
  expect(counts.audits).toBe(1);
  await saveScreenshot(page, info, "01-overview.png");

  // 2. 用户管理 + 搜索（不触发 overview）+ 状态变更刷新（仅刷新一次 users，不二次拉取）
  await openPlatformMenu(page, "用户");
  await expect(page.getByText("林知夏")).toBeVisible();
  await expect(page.getByText("陈思语")).toBeVisible();
  expect(counts.users).toBe(1);
  expect(counts.overview).toBe(1);
  await saveScreenshot(page, info, "02-users.png");

  await page.getByLabel("搜索用户").fill("陈思语");
  await page.getByRole("button", { name: "查询" }).click();
  await expect(page.getByText("陈思语")).toBeVisible();
  await expect(page.getByText("林知夏")).toBeHidden();
  expect(counts.users).toBe(2);
  expect(counts.overview).toBe(1);
  await saveScreenshot(page, info, "03-users-search.png");

  // 停用陈思语并验证只刷新一次 users，且不立即拉取非当前视图的 overview/audits
  await page.getByRole("button", { name: "停用" }).click();
  await page.getByRole("button", { name: "确认停用" }).click();
  await expect(page.getByText("已停用")).toBeVisible();
  expect(counts.users).toBe(3);
  expect(counts.overview).toBe(1);
  expect(counts.audits).toBe(1);

  // 3. 模型服务（此前 users 操作标脏了 overview，进入时按需拉取一次）+ 测试连接操作刷新
  await openPlatformMenu(page, "模型");
  await expect(page.locator(".mc-default-model-bar")).toContainText("平台默认模型");
  await expect(page.getByText("未测试")).toBeVisible();
  expect(counts.overview).toBe(2);
  expect(counts.modelProviders).toBe(1);
  expect(counts.catalogProviders).toBe(1);
  await saveScreenshot(page, info, "04-models.png");

  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.locator(".mc-probe-inline", { hasText: "测试通过" })).toBeVisible();
  expect(counts.overview).toBe(3);
  expect(counts.modelProviders).toBe(2);
  expect(counts.catalogProviders).toBe(1);
  expect(counts.audits).toBe(1);

  // 4. 记忆服务（复用 fresh overview 缓存）+ 保存单次刷新
  await openPlatformMenu(page, "记忆服务");
  await expect(page.getByRole("heading", { name: "长期记忆" })).toBeVisible();
  expect(counts.overview).toBe(3);
  await saveScreenshot(page, info, "05-memory.png");

  await page.getByLabel("开启长期记忆").check();
  await page.getByRole("button", { name: "保存并生效" }).click();
  await expect(page.locator(".memory-active-state")).toHaveText("已开启");
  expect(counts.overview).toBe(4);

  // 5. 运行设置（复用 fresh overview 与 modelProviders 缓存）
  await openPlatformMenu(page, "执行策略");
  await expect(page.getByRole("heading", { name: "运行设置", level: 1 })).toBeVisible();
  expect(counts.overview).toBe(4);
  expect(counts.modelProviders).toBe(2);
  await saveScreenshot(page, info, "06-settings.png");

  // 保存运行设置：仅刷新一次 overview，不重拉 modelProviders
  await page.getByRole("button", { name: "保存并生效" }).click();
  await expect.poll(() => counts.overview).toBe(5);
  expect(counts.modelProviders).toBe(2);

  // 6. 从运营进入审计。指标先刷新近期摘要，审计页另读完整列表。
  await openPlatformMenu(page, "审计");
  await expect(page.getByRole("heading", { name: "配置变更记录" })).toBeVisible();
  await expect(page.getByText("测试连接成功")).toBeVisible();
  expect(counts.audits).toBe(3);
  expect(counts.overview).toBe(5);
  await saveScreenshot(page, info, "07-audits.png");

  // 7. 数据运营（复用 fresh overview 缓存）
  await openPlatformMenu(page, "运营");
  await expect(page.getByRole("heading", { name: "运营", level: 1 })).toBeVisible();
  await page.getByText("用量与队列明细", { exact: true }).click();
  const modelUsage = page.locator(".model-usage-section");
  await expect(modelUsage.getByText("72%", { exact: true })).toBeVisible();
  await modelUsage.getByRole("combobox", { name: "按模型筛选用量" }).click();
  await page.getByText("Claude Sonnet", { exact: true }).click();
  await expect(modelUsage.getByText("43%", { exact: true })).toBeVisible();
  await expect(modelUsage.getByText("5,500", { exact: true })).toBeVisible();
  await expect(modelUsage.getByText("fixture-claude")).toHaveCount(0);
  await modelUsage.getByRole("combobox", { name: "按模型筛选用量" }).blur();
  await modelUsage.evaluate((section) => section.scrollIntoView({ block: "center" }));
  await modelUsage.screenshot({
    path: info.outputPath("admin-zh-CN-model-cache-usage.png"),
    animations: "disabled",
  });
  const language = page.locator(".ui-language-switch");
  await language.getByRole("button", { name: "EN" }).click();
  await expect(modelUsage.getByRole("combobox", { name: "Filter usage by model" })).toBeVisible();
  await expect(modelUsage.getByText("43%", { exact: true })).toBeVisible();
  await modelUsage.evaluate((section) => section.scrollIntoView({ block: "center" }));
  await modelUsage.screenshot({
    path: info.outputPath("admin-en-model-cache-usage.png"),
    animations: "disabled",
  });
  await language.getByRole("button", { name: "中文" }).click();

  await expect(page.getByRole("heading", { name: "模型用量与吞吐" })).toBeVisible();
  expect(counts.overview).toBe(5);
  await saveScreenshot(page, info, "08-analytics.png");
});

test("概览瞬态失败切到模型服务自动重试，模型保存失败切走再切回不重现旧错误", async ({ page }) => {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_local-placeholder",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  let overviewCalls = 0;
  let failOverview = true;
  const activeModel = {
    revision: 1,
    versionToken: 2,
    status: "active" as const,
    probeStatus: "healthy" as const,
    createdBy: "user_admin",
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-01T08:05:00.000Z",
    configuration: {
      providerKey: "deepseek",
      displayName: "DeepSeek",
      protocol: "openai-compatible" as const,
      baseUrl: "https://api.deepseek.com",
      credentialConfigured: true,
      defaultModelId: "deepseek-chat",
      models: [
        {
          id: "deepseek-chat",
          name: "DeepSeek Chat",
          enabled: true,
          reasoning: false,
          input: ["text"] as const,
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
      ],
    },
  };

  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return data({
        productName: "Hoox 管理后台",
        logoDataUrl: null,
        primaryColor: "#176b4d",
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") {
      return data({
        userId: "user_admin",
        displayName: "林致远",
        email: "admin@example.com",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_admin",
        displayName: "林致远",
        email: "admin@example.com",
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_ctrl", data: value } });

    if (pathname === "/v1/admin/control/access") {
      return data({ allowed: true, actor: { displayName: "林致远", email: "admin@example.com" } });
    }
    if (pathname === "/v1/admin/control/agent-access") {
      return data({ canRead: true, canWrite: true, canPublish: true });
    }
    if (pathname === "/v1/admin/control/user-app" && request.method() === "GET") {
      return data({ enabled: true, agentDefinitionId: "agent_default", generation: 1 });
    }
    if (pathname === "/v1/admin/control/overview") {
      overviewCalls += 1;
      if (failOverview) {
        return route.fulfill({
          status: 503,
          json: {
            version: "v1",
            requestId: "req_err",
            error: { code: "DEPENDENCY_UNAVAILABLE", message: "控制服务暂不可用", retryable: true },
          },
        });
      }
      return data({
        generation: 3,
        activeModel,
        statistics: {
          generatedAt: "2026-12-05T08:00:00.000Z",
          users: { total: 2, registered24h: 0, active7d: 2, disabled: 0 },
          conversations: { total: 5, created24h: 1, active24h: 2, archived: 0 },
          runs: {
            total: 10,
            queued: 0,
            running: 0,
            succeeded24h: 5,
            failed24h: 0,
            cancelled24h: 0,
          },
          dispatch: { pending: 0, claimed: 0 },
          sandboxes: { active: 0, paused: 0, cleanupPending: 0 },
          memory: { pending: 0, failed: 0 },
          automations: { active: 0, failedOccurrences24h: 0 },
          skills: { published: 1, installed: 1 },
          modelUsage24h: {
            inputTokens: 1000,
            outputTokens: 200,
            outputTokensPerSecond: 40,
            cacheHitRate: 0.5,
          },
        },
        deploymentSettings: [],
      });
    }
    if (pathname === "/v1/admin/control/model-providers" && request.method() === "GET") {
      return data({ items: [activeModel] });
    }
    if (pathname === "/v1/admin/control/model-catalog/providers") {
      return data({ items: [] });
    }
    if (pathname === "/v1/admin/control/model-providers/current" && request.method() === "PUT") {
      return route.fulfill({
        status: 409,
        json: {
          version: "v1",
          requestId: "req_conflict",
          error: { code: "CONFLICT", message: "配置已被更新，请刷新后重试。", retryable: false },
        },
      });
    }
    return data({ items: [] });
  });

  // 1. 概览瞬态 503 后直接切换到模型服务，应自动重新拉取 overview 并恢复正常
  await page.goto("/admin/overview");
  await expect(page.getByText("运营数据暂不可用")).toBeVisible();
  expect(overviewCalls).toBe(1);

  failOverview = false;
  await openPlatformMenu(page, "模型");
  await expect(page.locator(".mc-default-model-bar")).toContainText("平台默认模型");
  await expect(page.locator(".mc-inline-alert")).toBeHidden();
  expect(overviewCalls).toBe(2);

  // 2. 模型保存触发 409 后切到概览再切回模型服务，旧并发冲突提示不重现
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".mc-inline-alert.is-warning")).toContainText("并发冲突");

  await openPlatformMenu(page, "运营");
  await expect(page.getByText("DeepSeek / deepseek-chat")).toBeVisible();
  await expect(page.locator(".error-banner")).toBeHidden();

  await openPlatformMenu(page, "模型");
  await expect(page.locator(".mc-default-model-bar")).toContainText("平台默认模型");
  await expect(page.locator(".mc-inline-alert")).toBeHidden();
});
