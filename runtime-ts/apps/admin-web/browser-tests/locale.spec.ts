import { createPiModelCatalog } from "@hoox/protocol/pi-model-catalog";
import { expect, type Page, test, type TestInfo } from "@playwright/test";

const date = "2026-12-09T16:00:00.000Z";
const actor = { userId: "user_locale", displayName: "林知夏", email: "operator@example.invalid" };
const agent = {
  id: "agent_locale",
  status: "published",
  tenantId: "tenant_locale",
  createdAt: date,
  updatedAt: date,
};
const name = "Global supply chain incident review and customer communications";
const models = createPiModelCatalog().findModels({ providerId: "openrouter", limit: 300 });
const longModels = [...models].sort((a, b) => b.id.length - a.id.length).slice(0, 8);
const selectedModel = longModels[0];
const provider = {
  revision: 1,
  status: "active",
  probeStatus: "healthy",
  versionToken: 1,
  createdAt: date,
  updatedAt: date,
  createdBy: actor.userId,
  configuration: {
    providerKey: "openrouter",
    displayName: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    protocol: "openai-completions",
    credentialConfigured: true,
    defaultModelId: selectedModel?.id,
    models: longModels.slice(0, 3).map((model) => ({
      id: model.id,
      name: model.name,
      enabled: true,
      reasoning: model.reasoning ?? false,
      contextWindow: model.contextWindow ?? 128000,
      maxTokens: model.maxTokens ?? 16000,
      input: ["text"],
    })),
  },
};
const statistics = {
  generatedAt: date,
  users: { total: 19474, registered24h: 279, disabled: 0, active7d: 12067 },
  conversations: { total: 803404, created24h: 4420, active24h: 25280, archived: 78 },
  runs: {
    total: 1955927,
    queued: 0,
    running: 28,
    succeeded24h: 23254,
    failed24h: 35,
    cancelled24h: 10,
  },
  dispatch: { pending: 0, claimed: 0 },
  sandboxes: { active: 200, paused: 12, cleanupPending: 0 },
  memory: { pending: 0, failed: 0 },
  automations: { active: 133, failedOccurrences24h: 0 },
  skills: { published: 43, installed: 103 },
  modelUsage24h: {
    inputTokens: 60365824,
    outputTokens: 45856038,
    outputTokensPerSecond: 145.4,
    cacheHitRate: 0.728,
  },
};

async function mockApi(page: Page, authenticated: boolean, theme: "dark" | "light") {
  await page.addInitScript(
    ({ authenticated, theme }) => {
      localStorage.setItem("hoox.admin-theme.v1", theme);
      if (authenticated) {
        localStorage.setItem(
          "hoox.admin-session.v1",
          JSON.stringify({
            accessToken: "hoox_session_fixture-token",
            expiresAt: "2099-12-31T23:59:59.000Z",
          }),
        );
      }
    },
    { authenticated, theme },
  );
  const revision = {
    id: "revision_locale",
    definitionId: agent.id,
    revision: 13,
    status: "published",
    createdAt: date,
    updatedAt: date,
    createdBy: actor.userId,
    createdByDisplayName: actor.displayName,
    displayName: name,
    content: {
      displayName: name,
      description: "面向全球供应链团队的事故复盘与沟通助手。",
      operatorInstructions: "优先保留时区和报告来源。",
      model: { mode: "platform_default" },
      tools: { mode: "platform_default" },
      skillVersions: [],
      includeTenantSkills: true,
      sandboxIdleAction: "pause",
      memory: { mode: "platform_default" },
    },
  };
  const empty = { items: [] };
  const run = {
    tenantId: "tenant_locale",
    runId: "run_locale",
    threadId: "thread_locale",
    threadTitle: "Review the December supply-chain incident and summarize customer impact",
    userInput: "梳理十二月事件的业务影响，并准备风险摘要。",
    userEmail: actor.email,
    userDisplayName: actor.displayName,
    agentDisplayName: name,
    status: "failed",
    origin: "normal",
    createdAt: date,
    updatedAt: date,
    agentDefinitionId: agent.id,
    agentRevisionId: revision.id,
    agentRevisionNumber: revision.revision,
    attemptCount: 1,
    latestAttemptId: "attempt_locale",
    latestAttemptStatus: "failed",
    durationMs: 9285,
    toolCalls: 3,
    modelCalls: 2,
    failedToolCalls: 1,
    errorCount: 1,
    usage: {
      inputTokens: 20725,
      outputTokens: 3331,
      cacheReadTokens: 12614,
      generationDurationMs: 3890,
    },
  };
  const runDetail = {
    run: {
      ...run,
      attempts: [
        { attemptId: run.latestAttemptId, status: "failed", stage: "executing", createdAt: date },
      ],
    },
    attemptId: run.latestAttemptId,
    contentAccess: false,
    timeline: {
      records: [
        {
          id: "record_locale",
          sequence: 1,
          endSequence: 1,
          kind: "runtime",
          event: "runtime.notice",
          status: "failed",
          startedAt: date,
          summary: "模型服务不可用，内部诊断。",
          detail: { code: "DEPENDENCY_UNAVAILABLE", message: "模型服务不可用，内部诊断。" },
        },
      ],
      stats: {
        eventCount: 1,
        recordCount: 1,
        modelSteps: 2,
        toolCalls: 3,
        failedToolCalls: 1,
        errors: 1,
      },
    },
  };
  const suite = {
    suiteId: "suite_locale",
    name: "Annual enterprise support readiness and escalation coverage",
    description: "核对跨区工单与值班团队的升级路径。",
    status: "active",
    contentVersion: 7,
    usedDefinitionIds: [agent.id],
    caseCount: 12,
    createdAt: date,
    updatedAt: date,
  };
  const data: Record<string, unknown> = {
    "/api/v1/installation": { initialized: true, setupTokenRequired: false },
    "/api/v1/auth/admin-principal": { ...actor, role: "admin" },
    "/api/v1/auth/me": { ...actor, id: actor.userId, canAccessAdmin: true },
    "/api/v1/public/branding": {
      productName: "Hoox",
      logoDataUrl: null,
      primaryColor: null,
      footerLinks: [],
      hiddenModules: [],
    },
    "/v1/admin/control/access": { allowed: true, actor },
    "/v1/admin/control/skill-publication-access": { role: "admin", namespaces: [] },
    "/v1/admin/control/skill-namespaces": [],
    "/v1/admin/control/identity": {
      versionToken: 3,
      emailPasswordEnabled: true,
      emailVerificationEnabled: false,
      smtpPort: 465,
      smtpSecure: true,
      smtpPasswordConfigured: false,
      registrationEnabled: true,
      phoneEnabled: false,
      smsWebhookSecretConfigured: false,
      providers: ["google", "github", "wechat", "qq"].map((key) => ({
        key,
        enabled: false,
        clientId: "",
        secretConfigured: false,
      })),
    },
    "/v1/admin/control/branding": {
      generation: 1,
      configuration: {
        productName: "Hoox",
        logoDataUrl: null,
        primaryColor: null,
        footerLinks: [],
        hiddenModules: [],
      },
    },
    "/v1/admin/control/web-tools": {
      enabled: true,
      searchProvider: "tavily",
      fetchProvider: null,
      defaultResultCount: 8,
      configuredProviders: { tavily: true, deepseek: false, baidu: false },
    },
    "/v1/admin/control/sandbox": {
      generation: 2,
      routing: {
        mode: "weighted",
        targets: [{ providerKey: "e2b", profileRevision: 1, weight: 1 }],
      },
      profiles: [
        {
          revision: 1,
          createdAt: date,
          probeStatus: "healthy",
          browserProbe: { ready: true, memoryMb: 4096 },
          configuration: {
            providerKey: "e2b",
            displayName: "International operations browser sandbox",
            endpoint: "e2b.app",
            credentialConfigured: true,
            policy: {
              templateId: "hoox-office-base",
              browserTemplateId: "hoox-office-browser",
              sessionTtlSeconds: 3600,
              operationTimeoutMs: 60_000,
              lifecycleTimeoutMs: 90_000,
              pausedRetentionSeconds: 86_400,
              idleAction: "pause",
            },
          },
        },
      ],
    },
    "/v1/admin/control/runs": { items: [run], contentAccess: false },
    "/v1/admin/control/runs/tenant_locale/run_locale": runDetail,
    "/v1/admin/control/evaluation-suites": { items: [suite], canCreate: true },
    "/v1/admin/control/evaluation-suites/suite_locale": {
      ...suite,
      contentAccess: true,
      reviewer: null,
      permissions: { canWrite: true, canExport: true, canLaunch: true },
    },
    "/v1/admin/control/evaluation-suites/suite_locale/cases": { items: [], contentVersion: 7 },
    "/v1/admin/control/evaluation-suites/suite_locale/batches": { items: [] },
    "/v1/admin/control/agent-access": {
      canRead: true,
      canWrite: true,
      canPublish: true,
      permissions: ["agents:manage"],
    },
    "/v1/admin/control/user-app": {
      enabled: true,
      boundAgentDefinitionId: agent.id,
      generation: 1,
    },
    "/v1/admin/control/user-app/features": {
      generation: 1,
      features: {
        teams: true,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      },
      team: {
        creationMode: "all",
        creatorUserIds: [],
        maxTeamsPerCreator: 3,
        maxMembersPerTeam: null,
      },
      emailInvitesAvailable: true,
    },
    "/v1/admin/control/overview": {
      generation: 1,
      activeModel: provider,
      statistics,
      deploymentSettings: [],
      recentAudits: [],
    },
    "/v1/admin/control/model-providers": { items: [provider] },
    "/v1/admin/control/model-catalog/providers": {
      items: [
        {
          providerId: "openrouter",
          displayName: "OpenRouter",
          protocol: "openai-completions",
          protocols: ["openai-completions"],
          baseUrl: provider.configuration.baseUrl,
          modelCount: models.length,
        },
      ],
    },
    "/v1/admin/control/model-catalog/models": { items: longModels },
    "/v1/admin/control/model-providers/discover": { items: longModels },
    "/v1/admin/control/audits": empty,
    "/v1/admin/control/agent-metrics": { items: [], trend: [] },
    "/v1/admin/control/users": {
      ...empty,
      items: [
        {
          ...actor,
          status: "active",
          createdAt: date,
          lastActiveAt: date,
          activeSessions: 2,
          conversationCount: 1945,
          runCount: 9802,
        },
      ],
    },
    "/v1/admin/control/agent-definitions": {
      canManage: true,
      items: [
        {
          definition: { ...agent, currentRevisionId: revision.id },
          revision: { ...revision, ...revision.content },
          currentPublishedRevision: revision,
          publishedRevision: revision,
          currentRevision: revision,
        },
      ],
      builtinToolLimit: [],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
    },
    [`/v1/admin/control/agent-definitions/${agent.id}/revisions`]: {
      definition: { ...agent, currentRevisionId: revision.id },
      items: [revision],
    },
    [`/v1/admin/control/agent-definitions/${agent.id}/revisions/${revision.id}`]: revision,
    "/v1/admin/control/external-tools": { drafts: [], batches: [] },
    "/v1/admin/control/access-tokens": { items: [], nextCursor: null },
    "/v1/admin/control/integrations/tenants": {
      items: [
        {
          tenantId: "tenant_locale",
          displayName: "International operations",
          kind: "team",
          role: "owner",
        },
      ],
    },
    "/v1/admin/skill-submissions": empty,
  };
  await page.route(/(?:\/api)?\/v1\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/installation/login") {
      return route.fulfill({
        status: 401,
        json: {
          error: { code: "UNKNOWN_FIXTURE_CODE", message: "内部测试诊断，不应出现在英文界面。" },
        },
      });
    }
    if (Object.hasOwn(data, path)) {
      return route.fulfill({
        json: { version: "v1", requestId: "request_fixture", data: data[path] },
      });
    }
    if (/\/(?:runs|evaluation-suites|api-keys|webhooks|skill-submissions)(?:\/|$)/u.test(path)) {
      return route.fulfill({ json: { data: empty } });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
}

async function capture(page: Page, info: TestInfo, name: string) {
  const widths = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    overflow: [...document.querySelectorAll<HTMLElement>("main *")]
      .filter(
        (element) =>
          element.getBoundingClientRect().right > window.innerWidth + 1 &&
          element.getBoundingClientRect().width > 0 &&
          !element.closest("[aria-hidden=true]"),
      )
      .slice(0, 10)
      .map((element) => element.getAttribute("class") ?? element.tagName),
  }));
  expect(widths.document, `${name}: ${widths.overflow.join(", ")}`).toBeLessThanOrEqual(
    widths.viewport,
  );
  await page.screenshot({ path: info.outputPath(`admin-en-${name}.png`), animations: "disabled" });
}

const mainPages = [
  ["start", "Get started"],
  ["overview", "Overview"],
  ["analytics", "Analytics"],
  ["agent-definitions", "Agents"],
  ["agent-definitions/draft/new", "Agents"],
  ["agent-definitions/agent_locale", "Agents"],
  ["evaluations", "Evaluations"],
  ["evaluations/launch", "Evaluations"],
  ["evaluations/suite_locale", "Evaluations"],
  ["playground", "Playground"],
  ["runs", "Runs"],
  ["runs/tenant_locale/run_locale", "Runs"],
  ["user-app", "User app"],
  ["user-app?tab=auth", "User app"],
  ["user-app?tab=features", "User app"],
  ["user-app?tab=branding", "User app"],
  ["models", "Models"],
  ["memory", "Memory"],
  ["sandboxes", "Sandboxes"],
  ["web-tools", "Web tools"],
  ["external-tools", "External tools"],
  ["external-tools/http-preview", "External tools"],
  ["skills", "Skills"],
  ["settings", "Runtime settings"],
  ["users", "Users"],
  ["audits", "Audit log"],
  ["access-tokens", "Admin access tokens"],
  ["integration-api-keys", "API Key"],
  ["integration-webhooks", "Webhook"],
] as const;

test.describe("Admin language", () => {
  test.use({ locale: "en-US", timezoneId: "UTC" });

  test("sign-in keeps form input and shows HTTP status for an unknown error", async ({
    page,
  }, info) => {
    await mockApi(page, false, "light");
    await page.goto("/admin/");
    await expect(page.getByRole("heading", { name: "Admin sign-in" })).toBeVisible();
    const email = page.getByRole("textbox", { name: "Admin email" });
    await email.fill(actor.email);
    await page.getByRole("button", { name: "中文 / English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("textbox", { name: "管理员邮箱" })).toHaveValue(actor.email);
    await page.getByRole("button", { name: "中文 / English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await capture(page, info, "login");
    await page.getByLabel("Password", { exact: true }).fill("fixture-only-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("HTTP 401");
    await expect(page.getByText("内部测试诊断，不应出现在英文界面。")).toHaveCount(0);
  });

  for (const theme of ["light", "dark"] as const) {
    for (const width of [1440, 390]) {
      test(`${width}px, ${theme}: workspace routes and long model names`, async ({
        page,
      }, info) => {
        test.setTimeout(150000);
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await mockApi(page, true, theme);
        for (const [route, title] of mainPages) {
          await page.goto(`/admin/${route}`);
          await expect(page).toHaveTitle(`${title} · Hoox admin console`);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(page.locator("html")).toHaveAttribute("lang", "en");
          await expect(page.getByRole("combobox", { name: "Appearance" })).toBeVisible();
          await expect(page).toHaveURL(new RegExp(`/admin/${route.split("?")[0]}`));
          await expect(page.locator(".platform-content").first()).toBeVisible();
          if (route === "evaluations/launch")
            await expect(
              page.getByText(/preflight|pre-check|evaluation run/i).first(),
            ).toBeVisible();
          if (route === "agent-definitions")
            await expect(page.getByText(name, { exact: true })).toBeVisible();
          if (route === "runs/tenant_locale/run_locale") {
            await expect(page.getByText("模型服务不可用，内部诊断。", { exact: true })).toHaveCount(
              0,
            );
          }
          if (route === "models")
            await expect(page.getByText("OpenRouter", { exact: true }).first()).toBeVisible();
          await capture(page, info, `${width}-${theme}-${route.replace(/[/?=]/gu, "-")}`);
        }
        await page.goto("/admin/models");
        await page.getByRole("button", { name: "Edit OpenRouter" }).click();
        await page.getByRole("button", { name: /advanced settings/i }).click();
        const providerName = page.locator('input[data-mc-field="displayName"]:visible').first();
        await providerName.fill("OpenRouter international operations");
        await page.getByRole("button", { name: "中文 / English" }).click();
        await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
        await expect(providerName).toHaveValue("OpenRouter international operations");
        await page.getByRole("button", { name: "中文 / English" }).click();
        await expect(page.locator("html")).toHaveAttribute("lang", "en");
        await expect(providerName).toHaveValue("OpenRouter international operations");
        await page.getByRole("button", { name: "Discover models" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(selectedModel?.id ?? "")).toBeVisible();
        await capture(page, info, `${width}-${theme}-model-discovery`);
      });
    }
  }
});
