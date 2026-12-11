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
    models: longModels.map((model) => ({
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
    creatorDisplayName: actor.displayName,
    content: {
      displayName: name,
      description: "面向全球供应链团队的事故复盘与沟通助手。",
      operatorInstructions: "优先保留时区和报告来源。",
      model: { mode: "default" },
      tools: { mode: "default" },
      skillVersions: [],
    },
  };
  const empty = { items: [] };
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
    [`/v1/admin/control/agent-definitions/${agent.id}/revisions`]: { items: [revision] },
    "/v1/admin/control/external-tools": { drafts: [], batches: [] },
    "/v1/admin/control/access-tokens": { items: [], nextCursor: null },
    "/v1/admin/control/tenants": {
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
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport);
  await page.screenshot({ path: info.outputPath(`admin-en-${name}.png`), animations: "disabled" });
}

const mainPages = [
  ["start", "Get started"],
  ["overview", "Overview"],
  ["analytics", "Analytics"],
  ["agent-definitions", "Agents"],
  ["evaluations", "Evaluations"],
  ["playground", "Playground"],
  ["runs", "Runs"],
  ["user-app", "User app"],
  ["user-app?tab=auth", "User app"],
  ["user-app?tab=features", "User app"],
  ["user-app?tab=branding", "User app"],
  ["models", "Models"],
  ["memory", "Memory"],
  ["sandboxes", "Sandboxes"],
  ["web-tools", "Web tools"],
  ["external-tools", "External tools"],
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
          if (route === "models")
            await expect(page.getByText("OpenRouter", { exact: true }).first()).toBeVisible();
          await capture(page, info, `${width}-${theme}-${route.replace(/[?=]/gu, "-")}`);
        }
        await page.goto("/admin/models");
        await page.getByRole("button", { name: "Edit OpenRouter" }).click();
        await page.getByRole("button", { name: "Discover models" }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText(selectedModel?.id ?? "")).toBeVisible();
        await capture(page, info, `${width}-${theme}-model-discovery`);
      });
    }
  }
});
