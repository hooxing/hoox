import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createPiModelCatalog } from "@hoox/protocol/pi-model-catalog";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

const SESSION_KEY = "hoox.admin-session.v1";
const upstreamOpenRouterModels = createPiModelCatalog().findModels({
  providerId: "openrouter",
  limit: 300,
});
const longOpenRouterModels = [...upstreamOpenRouterModels]
  .sort((left, right) => right.id.length - left.id.length)
  .slice(0, 2);

async function saveScreenshot(
  page: Page,
  info: TestInfo,
  filename: string,
  fullPage = true,
): Promise<void> {
  if (fullPage) {
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath, fullPage, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

const catalogProviders = [
  {
    providerId: "deepseek",
    displayName: "DeepSeek",
    protocol: "openai-completions",
    protocols: ["openai-completions"],
    baseUrl: "https://api.deepseek.com",
    modelCount: 2,
  },
  {
    providerId: "openrouter",
    displayName: "OpenRouter",
    protocol: "openai-completions",
    protocols: ["openai-completions"],
    baseUrl: "https://openrouter.ai/api/v1",
    modelCount: 276,
  },
  {
    providerId: "anthropic",
    displayName: "Anthropic",
    protocol: "anthropic-messages",
    protocols: ["anthropic-messages"],
    baseUrl: "https://api.anthropic.com",
    modelCount: 15,
  },
  {
    providerId: "openai",
    displayName: "OpenAI",
    protocol: "openai-responses",
    protocols: ["openai-responses"],
    baseUrl: "https://api.openai.com/v1",
    modelCount: 1,
  },
  {
    providerId: "fireworks",
    displayName: "Fireworks",
    protocol: "anthropic-messages",
    protocols: ["anthropic-messages", "openai-completions"],
    baseUrl: "https://api.fireworks.ai/inference/v1",
    modelCount: 16,
  },
  {
    providerId: "cloudflare-ai-gateway",
    displayName: "Cloudflare AI Gateway",
    protocol: "openai-responses",
    protocols: ["openai-responses", "anthropic-messages", "openai-completions"],
    baseUrl:
      "https://gateway.ai.cloudflare.com/v1/{CLOUDFLARE_ACCOUNT_ID}/{CLOUDFLARE_GATEWAY_ID}/openai",
    modelCount: 5,
  },
];

const deepseekCatalogModels = [
  {
    providerId: "deepseek",
    providerName: "DeepSeek",
    id: "deepseek-v4-flash",
    name: "DeepSeek V4 Flash",
    api: "openai-completions",
    reasoning: true,
    input: ["text"],
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    pricing: {
      currency: "USD",
      inputPerMillion: 0.14,
      outputPerMillion: 0.28,
      cacheReadPerMillion: 0.0028,
    },
  },
  {
    providerId: "deepseek",
    providerName: "DeepSeek",
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    api: "openai-completions",
    reasoning: true,
    input: ["text"],
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    pricing: {
      currency: "USD",
      inputPerMillion: 0.435,
      outputPerMillion: 0.87,
      cacheReadPerMillion: 0.003625,
    },
  },
];

const openrouterCatalogModels = [
  {
    providerId: "openrouter",
    providerName: "OpenRouter",
    id: "anthropic/claude-sonnet-4.6",
    name: "Anthropic: Claude Sonnet 4.6",
    api: "openai-completions",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 128_000,
    pricing: {
      currency: "USD",
      inputPerMillion: 3,
      outputPerMillion: 15,
      cacheReadPerMillion: 0.3,
    },
  },
  {
    providerId: "openrouter",
    providerName: "OpenRouter",
    id: "openai/gpt-5",
    name: "OpenAI: GPT-5",
    api: "openai-completions",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 400_000,
    maxTokens: 128_000,
    pricing: {
      currency: "USD",
      inputPerMillion: 1.25,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.125,
    },
  },
  {
    providerId: "openrouter",
    providerName: "OpenRouter",
    id: "google/gemini-2.5-pro",
    name: "Google: Gemini 2.5 Pro",
    api: "openai-completions",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 1_048_576,
    maxTokens: 65_536,
    pricing: {
      currency: "USD",
      inputPerMillion: 1.25,
      outputPerMillion: 10,
      cacheReadPerMillion: 0.125,
    },
  },
  {
    providerId: "openrouter",
    providerName: "OpenRouter",
    id: "openai/gpt-5-mini",
    name: "OpenAI: GPT-5 Mini",
    api: "openai-completions",
    reasoning: true,
    input: ["text", "image"],
    contextWindow: 400_000,
    maxTokens: 128_000,
    pricing: {
      currency: "USD",
      inputPerMillion: 0.25,
      outputPerMillion: 2,
      cacheReadPerMillion: 0.025,
    },
  },
];

const sampleProviders = [
  {
    revision: 2,
    versionToken: 4,
    status: "active",
    probeStatus: "healthy",
    createdBy: "user_admin",
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    configuration: {
      providerKey: "deepseek",
      displayName: "DeepSeek",
      protocol: "openai-completions",
      baseUrl: "https://api.deepseek.com",
      credentialConfigured: true,
      defaultModelId: "deepseek-v4-flash",
      models: deepseekCatalogModels.map(({ providerId: _p, providerName: _n, api: _a, ...m }) => ({
        ...m,
        enabled: true,
      })),
    },
  },
  {
    revision: 2,
    versionToken: 2,
    status: "draft",
    probeStatus: "untested",
    createdBy: "user_admin",
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    configuration: {
      providerKey: "openrouter",
      displayName: "OpenRouter",
      protocol: "openai-completions",
      baseUrl: "https://openrouter.ai/api/v1",
      credentialConfigured: true,
      defaultModelId: "anthropic/claude-sonnet-4.6",
      models: openrouterCatalogModels
        .slice(0, 3)
        .map(({ providerId: _p, providerName: _n, api: _a, ...m }) => ({
          ...m,
          enabled: true,
        })),
    },
  },
  {
    revision: 1,
    versionToken: 2,
    status: "draft",
    probeStatus: "failed",
    createdBy: "user_admin",
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    configuration: {
      providerKey: "acme-gateway",
      displayName: "公司中转站",
      protocol: "openai-completions",
      baseUrl: "https://gateway.example.com/v1",
      credentialConfigured: true,
      defaultModelId: "deepseek-v4-flash",
      models: [
        {
          id: "deepseek-v4-flash",
          name: "DeepSeek V4 Flash",
          enabled: true,
          reasoning: true,
          input: ["text"],
          contextWindow: 1_000_000,
          maxTokens: 384_000,
        },
        {
          id: "claude-sonnet-4-6",
          name: "Claude Sonnet 4.6",
          protocol: "anthropic-messages",
          enabled: true,
          reasoning: true,
          input: ["text", "image"],
          contextWindow: 200_000,
          maxTokens: 64_000,
        },
        {
          id: "qwen3-coder-plus",
          name: "Qwen3 Coder Plus",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 256_000,
          maxTokens: 64_000,
        },
        {
          id: "internal-finance-32b",
          name: "internal-finance-32b",
          enabled: false,
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 16_000,
        },
      ],
    },
  },
];

const emptyStats = {
  generatedAt: "2026-12-07T00:00:00.000Z",
  users: { total: 4, registered24h: 1, active7d: 3, disabled: 0 },
  conversations: { total: 12, created24h: 2, active24h: 2, archived: 0 },
  runs: { total: 18, queued: 0, running: 1, succeeded24h: 5, failed24h: 0, cancelled24h: 0 },
  dispatch: { pending: 0, claimed: 0 },
  sandboxes: { active: 1, paused: 0, cleanupPending: 0 },
  memory: { pending: 0, failed: 0 },
  automations: { active: 0, failedOccurrences24h: 0 },
  skills: { published: 2, installed: 3 },
  modelUsage24h: {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    models: [],
    inputTokens: 1000,
    outputTokens: 500,
    outputTokensPerSecond: 40,
    cacheHitRate: 0.5,
  },
};

test("模型配置改版：桌面与窄屏全场景交互与截图", async ({ page }, info) => {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_admin_demo",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  let mode: "empty" | "multi" = "empty";
  let saveConflictMode: "none" | "compaction" | "concurrency" = "none";
  let discoverFail = false;
  let lastDiscoveryRequest: Record<string, unknown> | undefined;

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
        displayName: "林知行",
        email: "lin@example.com",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_admin",
        displayName: "林知行",
        email: "lin@example.com",
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  await page.route("**/v1/admin/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const ok = (data: unknown) =>
      route.fulfill({ status: 200, json: { version: "v1", requestId: "req_demo", data } });

    if (pathname === "/v1/admin/control/access") {
      return ok({ allowed: true, actor: { displayName: "林知行", email: "lin@example.com" } });
    }
    if (pathname === "/v1/admin/control/agent-access") {
      return ok({ canRead: true, canWrite: true, canPublish: true });
    }
    if (pathname === "/v1/admin/control/branding") {
      return ok({ productName: "Hoox" });
    }
    if (pathname === "/v1/admin/control/user-app") {
      return ok({ enabled: true, boundAgentDefinitionId: "agent_coder", generation: 1 });
    }
    if (pathname === "/v1/admin/control/overview") {
      return ok({
        generation: 7,
        ...(mode === "multi" ? { activeModel: sampleProviders[0] } : {}),
        statistics: emptyStats,
        deploymentSettings: [],
      });
    }
    if (pathname === "/v1/admin/control/model-providers") {
      return ok({ items: mode === "multi" ? sampleProviders : [] });
    }
    if (pathname === "/v1/admin/control/model-catalog/providers") {
      return ok({ items: catalogProviders });
    }
    if (pathname === "/v1/admin/control/model-catalog/models") {
      const providerId = url.searchParams.get("providerId");
      if (providerId === "deepseek") return ok({ items: deepseekCatalogModels });
      if (providerId === "openrouter") return ok({ items: openrouterCatalogModels });
      return ok({ items: deepseekCatalogModels.slice(0, 1) });
    }
    if (pathname === "/v1/admin/control/model-providers/discover") {
      lastDiscoveryRequest = request.postDataJSON() as Record<string, unknown>;
      if (discoverFail) {
        return route.fulfill({
          status: 503,
          json: {
            version: "v1",
            requestId: "req_disc_err",
            error: {
              code: "DEPENDENCY_UNAVAILABLE",
              message: "获取模型列表失败：HTTP 401（API Key 无效或未授权）",
              retryable: true,
            },
          },
        });
      }
      if (lastDiscoveryRequest.providerKey === "openrouter") {
        const featured = [
          ...longOpenRouterModels,
          ...upstreamOpenRouterModels.filter((model) => model.id === "anthropic/claude-sonnet-4.6"),
        ];
        return ok({
          protocol: "openai-completions",
          items: [
            ...featured,
            ...upstreamOpenRouterModels.filter(
              (model) => !featured.some((featuredModel) => featuredModel.id === model.id),
            ),
          ].map(({ id, name, contextWindow, maxTokens }) => ({
            id,
            name,
            contextWindow,
            maxTokens,
          })),
        });
      }
      return ok({
        protocol: "openai-completions",
        items: [
          {
            id: "deepseek-v4-flash",
            name: "DeepSeek V4 Flash",
            reasoning: true,
            input: ["text"],
            contextWindow: 1_000_000,
            maxTokens: 384_000,
          },
          {
            id: "claude-sonnet-4-6",
            name: "Claude Sonnet 4.6",
            protocol: "anthropic-messages",
            reasoning: true,
            input: ["text", "image"],
            contextWindow: 200_000,
            maxTokens: 64_000,
          },
          {
            id: "qwen3-coder-plus",
            name: "Qwen3 Coder Plus",
            contextWindow: 256_000,
            maxTokens: 64_000,
          },
          { id: "internal-finance-32b", name: "内部财务助手 32B" },
        ],
      });
    }
    if (pathname === "/v1/admin/control/model-providers/acme-gateway/revisions/1/probe") {
      return route.fulfill({
        status: 503,
        json: {
          version: "v1",
          requestId: "req_probe_err",
          error: {
            code: "DEPENDENCY_UNAVAILABLE",
            message: "模型连接测试失败：HTTP 401（API Key 无效或已过期）",
            retryable: true,
          },
        },
      });
    }
    if (pathname === "/v1/admin/control/model-providers/current" && request.method() === "PUT") {
      if (saveConflictMode === "compaction") {
        return route.fulfill({
          status: 409,
          json: {
            version: "v1",
            requestId: "req_comp",
            error: {
              code: "CONFLICT",
              message:
                "压缩最大输出 Token（8192）超过当前默认模型「deepseek-v4-pro」的最大输出上限（4096）",
              retryable: false,
            },
          },
        });
      }
      if (saveConflictMode === "concurrency") {
        return route.fulfill({
          status: 409,
          json: {
            version: "v1",
            requestId: "req_conc",
            error: {
              code: "CONFLICT",
              message: "配置已被更新，请刷新后重试。",
              retryable: false,
            },
          },
        });
      }
      return ok(sampleProviders[0]);
    }
    if (pathname === "/v1/admin/control/agent-definitions") {
      return ok({
        canManage: true,
        defaultHarnessPrompt: "",
        builtinToolLimit: ["read", "exec_command"],
        pinnedModelOptions: [
          {
            mode: "pinned",
            providerKey: "deepseek",
            providerRevision: 2,
            modelId: "deepseek-v4-flash",
          },
          {
            mode: "pinned",
            providerKey: "deepseek",
            providerRevision: 2,
            modelId: "deepseek-v4-pro",
          },
          {
            mode: "pinned",
            providerKey: "openrouter",
            providerRevision: 2,
            modelId: "anthropic/claude-sonnet-4.6",
          },
          {
            mode: "pinned",
            providerKey: "openrouter",
            providerRevision: 2,
            modelId: "openai/gpt-5",
          },
        ],
        skillOptions: [],
        externalToolOptions: [],
        items: [
          {
            definition: {
              id: "agent_coder",
              status: "published",
              isBuiltin: false,
              currentRevisionId: "rev_1",
              generation: 1,
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-07T00:00:00.000Z",
            },
            revision: {
              id: "rev_1",
              definitionId: "agent_coder",
              revision: 1,
              status: "published",
              displayName: "研发代码助手",
              description: "协助排查问题与编写代码",
              createdBy: "user_admin",
              createdAt: "2026-12-01T00:00:00.000Z",
            },
          },
        ],
      });
    }
    if (pathname === "/v1/admin/control/agent-definitions/agent_coder/revisions") {
      return ok({
        definition: {
          id: "agent_coder",
          status: "published",
          isBuiltin: false,
          currentRevisionId: "rev_1",
          generation: 1,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-07T00:00:00.000Z",
        },
        items: [
          {
            id: "rev_1",
            definitionId: "agent_coder",
            revision: 1,
            status: "published",
            displayName: "研发代码助手",
            description: "协助排查问题与编写代码",
            createdBy: "user_admin",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      });
    }
    if (pathname === "/v1/admin/control/agent-definitions/agent_coder/revisions/rev_1") {
      return ok({
        id: "rev_1",
        definitionId: "agent_coder",
        revision: 1,
        status: "published",
        createdBy: "user_admin",
        createdAt: "2026-12-01T00:00:00.000Z",
        content: {
          displayName: "研发代码助手",
          description: "协助排查问题与编写代码",
          suggestedQuestions: [],
          operatorInstructions: "请简洁准确回答。",
          model: {
            mode: "pinned",
            providerKey: "openrouter",
            providerRevision: 1,
            modelId: "anthropic/claude-sonnet-4.6",
          },
          tools: { mode: "platform_default" },
          skillVersions: [],
          includeTenantSkills: true,
          sandboxIdleAction: "pause",
          memory: { mode: "platform_default" },
        },
      });
    }
    return ok({ items: [] });
  });

  // 1. 桌面端：首次空状态
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/models");
  await expect(page.getByText("首次推荐")).toBeVisible();
  await expect(page.getByText("deepseek-v4-flash")).toBeVisible();
  await saveScreenshot(page, info, "01-empty-first-run-desktop.png");

  // 窄屏：首次空状态
  await page.setViewportSize({ width: 390, height: 844 });
  await saveScreenshot(page, info, "09-empty-first-run-mobile.png");

  // 2. 桌面端：多供应商列表（含真实 401 探活报错展示）
  mode = "multi";
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/models");
  await expect(page.getByText("平台默认模型")).toBeVisible();
  const deepseekMark = page
    .getByRole("button", { name: "编辑 DeepSeek" })
    .locator(".mc-provider-avatar");
  const openrouterMark = page
    .getByRole("button", { name: "编辑 OpenRouter" })
    .locator(".mc-provider-avatar");
  await expect(deepseekMark.locator("img")).toHaveJSProperty("complete", true);
  await expect(openrouterMark.locator(".mc-provider-icon-image")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "编辑 公司中转站" }).locator(".mc-provider-avatar"),
  ).toHaveText("公");
  await expect(page.locator(".mc-current-models")).toContainText("deepseek-v4-flash");
  await expect(page.locator(".mc-probe-inline.is-healthy", { hasText: "测试通过" })).toBeVisible();
  await page.getByRole("button", { name: "重新测试" }).click();
  await expect(page.getByText("HTTP 401（API Key 无效或已过期）").first()).toBeVisible();
  await expect(page.locator(".mc-toast")).toBeHidden({ timeout: 6_000 });
  await saveScreenshot(page, info, "02-providers-list-desktop.png");

  await page.getByRole("button", { name: "添加模型供应商" }).click();
  const openaiMark = page
    .locator(".mc-catalog-item", { hasText: "OpenAI" })
    .locator(".mc-catalog-item-mark");
  await expect(openaiMark.locator(".mc-provider-icon-image")).toBeVisible();
  await expect(
    page.locator(".mc-catalog-item", { hasText: "Anthropic" }).locator("img"),
  ).toBeVisible();
  const lightLogoColor = await openaiMark.evaluate((mark) => getComputedStyle(mark).color);
  await saveScreenshot(page, info, "provider-icons-light.png");
  await page.getByRole("combobox", { name: "外观" }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(openaiMark).not.toHaveCSS("color", lightLogoColor);
  await saveScreenshot(page, info, "provider-icons-dark.png");
  await page.getByRole("combobox", { name: "外观" }).selectOption("light");
  await page.getByRole("button", { name: "关闭添加卡片" }).click();

  // 窄屏：多供应商列表
  await page.setViewportSize({ width: 390, height: 844 });
  await saveScreenshot(page, info, "10-providers-list-mobile.png");

  // 3. 桌面端：展开供应商 + 展开模型行 + 单价 + 高级设置
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "编辑", exact: true }).first().click();
  await expect(page.getByText("已加密保存（••••••••）")).toBeVisible();
  await expect(page.locator(".mc-editor-head .mc-provider-avatar img")).toBeVisible();
  await page.locator(".mc-model-row-trigger").first().click();
  await page.getByRole("button", { name: /单价设置/u }).click();
  await page.getByRole("button", { name: /高级设置/u }).click();
  await saveScreenshot(page, info, "03-provider-expanded-desktop.png");

  // 窄屏：展开供应商
  await page.setViewportSize({ width: 390, height: 844 });
  await saveScreenshot(page, info, "11-provider-expanded-mobile.png");

  // 4. 桌面端：OpenRouter 大目录按需勾选弹窗
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "编辑 OpenRouter" }).click();
  await page.getByRole("button", { name: /从目录勾选/u }).click();
  await expect(page.getByRole("dialog")).toContainText("从 OpenRouter 目录勾选模型（共 276 个）");
  await saveScreenshot(page, info, "04-catalog-openrouter-modal-desktop.png", false);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "获取可用模型" }).click();
  const upstreamPicker = page.getByRole("dialog");
  await expect(upstreamPicker).toContainText(`接口返回 ${upstreamOpenRouterModels.length} 个`);
  expect(upstreamOpenRouterModels.length).toBeGreaterThan(200);
  expect(lastDiscoveryRequest).toEqual({
    providerKey: "openrouter",
    protocol: "openai-completions",
    baseUrl: "https://openrouter.ai/api/v1",
    reuseCredentialFromRevision: 2,
  });
  await expect(upstreamPicker.getByRole("checkbox")).toHaveCount(60);
  await upstreamPicker.getByRole("button", { name: "显示更多" }).click();
  await expect(upstreamPicker.getByRole("checkbox")).toHaveCount(120);
  const search = upstreamPicker.getByRole("searchbox");
  await search.fill("anthropic/claude-sonnet-4.6");
  const added = upstreamPicker.locator(".mc-picker-row", {
    has: page.getByText("anthropic/claude-sonnet-4.6", { exact: true }),
  });
  await expect(added.getByRole("checkbox")).toBeDisabled();
  await expect(added.getByText("已添加")).toBeVisible();
  for (const model of longOpenRouterModels) {
    await search.fill(model.id);
    await upstreamPicker
      .locator(".mc-picker-row", {
        has: page.getByText(model.id, { exact: true }),
      })
      .getByRole("checkbox")
      .check();
  }
  await search.clear();
  await saveScreenshot(page, info, "model-discovery-light.png", false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    upstreamPicker.getByText(longOpenRouterModels[0]?.id ?? "", { exact: true }),
  ).toBeVisible();
  await saveScreenshot(page, info, "model-discovery-mobile.png", false);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "外观" }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "获取可用模型" }).click();
  await expect(upstreamPicker).toBeVisible();
  await saveScreenshot(page, info, "model-discovery-dark.png", false);
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "外观" }).selectOption("light");

  // 5. 桌面端：自定义接口 + 获取可用模型弹窗
  await page.getByRole("button", { name: "添加模型供应商" }).click();
  await page.getByRole("tab", { name: "自定义模型 API" }).click();
  await page.locator('[data-mc-field="displayName"]').fill("内部模型网关");
  await page.locator('[data-mc-field="baseUrl"]').fill("https://gateway.example.com/v1");
  await page.locator('[data-mc-field="apiKey"]').fill("sk-demo-gateway-key-9f3a");
  await page.getByRole("button", { name: "获取可用模型" }).click();
  await expect(page.getByRole("dialog")).toContainText("选择可用模型（接口返回 4 个）");
  await saveScreenshot(page, info, "05-custom-discover-modal-desktop.png", false);

  // 窄屏：获取可用模型弹窗
  await page.setViewportSize({ width: 390, height: 844 });
  await saveScreenshot(page, info, "12-custom-discover-modal-mobile.png", false);

  // 加入列表并展开未返回容量的模型（展示留空默认 128K / 16K）+ 触发一次发现失败
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: /加入列表/u }).click();
  await page.locator(".mc-model-row-trigger", { hasText: "internal-finance-32b" }).click();
  discoverFail = true;
  await page.getByRole("button", { name: "获取可用模型" }).click();
  await expect(page.getByText(/获取模型失败：HTTP 401/u)).toBeVisible();
  await saveScreenshot(page, info, "06-custom-api-form-desktop.png");

  // 6. 字段级校验自动展开 + 标红聚焦
  await page.getByRole("button", { name: "编辑", exact: true }).first().click();
  await page.locator(".mc-model-row-trigger").first().click();
  await page.locator('[data-mc-field$=":contextWindow"]').fill("256x");
  await page.locator(".mc-model-row-trigger").first().click();
  await page.getByRole("button", { name: /高级设置/u }).click();
  await page
    .locator('[data-mc-field="baseUrl"]')
    .fill("https://gateway.ai.cloudflare.com/v1/{CLOUDFLARE_ACCOUNT_ID}/compat");
  await page.getByRole("button", { name: /高级设置/u }).click();
  await page.getByRole("button", { name: "更换" }).click();
  await page.locator('[data-mc-field="apiKey"]').fill('DEEPSEEK_API_KEY="sk-demo-invalid-paste"');
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText(/检测到整行环境变量赋值/u)).toBeVisible();
  await expect(page.getByText(/\{CLOUDFLARE_ACCOUNT_ID\}/u)).toBeVisible();
  await saveScreenshot(page, info, "07-errors-validation-desktop.png");

  // 7. 并发冲突 + 压缩上限冲突真实透出（同时展示顶部红条与卡片内黄条）
  await page.getByRole("button", { name: "取消" }).click();
  saveConflictMode = "concurrency";
  await page.getByRole("button", { name: "编辑", exact: true }).first().click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("配置已被其他管理员改动（并发冲突）")).toBeVisible();
  saveConflictMode = "compaction";
  await page.getByRole("combobox", { name: "选择平台默认模型" }).click();
  const defaultOption = page.locator('.ant-select-item-option[title="DeepSeek / DeepSeek V4 Pro"]');
  await expect(defaultOption.locator("img")).toBeVisible();
  await defaultOption.click();
  await expect(page.getByText("无法切换默认模型：与上下文压缩上限冲突")).toBeVisible();
  await saveScreenshot(page, info, "08-errors-conflicts-desktop.png");

  // 8. 联动：在 Agent 摘要核对模型，编辑时可查看供应商分组和旧快照更新提示。
  await page.goto("/admin/agent-definitions/agent_coder?tab=config");
  await expect(page.locator(".agent-summary-grid")).toBeVisible();
  await page.getByRole("button", { name: "编辑为新草稿" }).click();
  const modelCard = page.locator("#agent-sec-model");
  await expect(modelCard.getByRole("combobox", { name: "模型" })).toBeVisible();
  await expect(modelCard.locator('optgroup[label="OpenRouter"] option').first()).toHaveCount(1);
  await expect(modelCard.getByText(/OpenRouter 的密钥或模型参数刚刚更新/u)).toBeVisible();
  await modelCard.scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "13-agent-model-picker-desktop.png", false);
});
