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

async function setNarrowViewport(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  // 等待 Ant Design Sider 折叠过渡结束再测量与截图，避免捕获中间帧。
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const sider = document.querySelector<HTMLElement>(".platform-sider");
        return sider ? Math.round(sider.getBoundingClientRect().width) : 0;
      }),
    )
    .toBeLessThanOrEqual(80);
}

async function assertContainerFitsViewport(page: Page, selector: string): Promise<void> {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return null;
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
  }, selector);
  expect(box).not.toBeNull();
  if (box === null) throw new Error(`未找到容器：${selector}`);
  expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
}

test("网页工具后台配置与 Agent 编辑页联动：桌面与窄屏全场景交互与截图", async ({ page }, info) => {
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

  let webToolsState = {
    enabled: false,
    searchProvider: null as "deepseek" | "baidu" | "tavily" | null,
    fetchProvider: null as "deepseek" | "tavily" | null,
    defaultResultCount: 5,
    configuredProviders: {
      deepseek: false,
      baidu: false,
      tavily: false,
    },
  };

  let agentTools:
    | { readonly mode: "platform_default" }
    | {
        readonly mode: "configured";
        readonly builtinTools: readonly string[];
        readonly externalTools: readonly { readonly kind: "mcp"; readonly versionId: string }[];
        readonly clientTools: readonly unknown[];
        readonly toolCallingMode: "native" | "ptc";
      } = { mode: "platform_default" };

  let lastSavedDraftPayload: unknown;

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
    const { pathname } = new URL(request.url());
    const ok = (data: unknown) =>
      route.fulfill({ status: 200, json: { version: "v1", requestId: "req_web_tools", data } });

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
      return ok({ enabled: true, boundAgentDefinitionId: "agent_research", generation: 1 });
    }
    if (pathname === "/v1/admin/control/overview") {
      return ok({
        generation: 3,
        statistics: {
          generatedAt: "2026-12-07T00:00:00.000Z",
          users: { total: 4, registered24h: 1, active7d: 3, disabled: 0 },
          conversations: { total: 12, created24h: 2, active24h: 2, archived: 0 },
          runs: {
            total: 18,
            queued: 0,
            running: 1,
            succeeded24h: 5,
            failed24h: 0,
            cancelled24h: 0,
          },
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
        },
        deploymentSettings: [],
      });
    }
    if (pathname === "/v1/admin/control/model-providers") {
      return ok({ items: [] });
    }
    if (pathname === "/v1/admin/control/web-tools" && request.method() === "GET") {
      return ok(webToolsState);
    }
    if (pathname === "/v1/admin/control/web-tools" && request.method() === "PUT") {
      const body = request.postDataJSON() as {
        enabled: boolean;
        searchProvider: "deepseek" | "baidu" | "tavily" | null;
        fetchProvider: "deepseek" | "tavily" | null;
        defaultResultCount?: number;
        apiKeys?: Partial<Record<"deepseek" | "baidu" | "tavily", string | null>>;
      };
      const nextConfigured = { ...webToolsState.configuredProviders };
      for (const provider of ["deepseek", "baidu", "tavily"] as const) {
        const update = body.apiKeys?.[provider];
        if (update === null) nextConfigured[provider] = false;
        else if (typeof update === "string") nextConfigured[provider] = true;
      }
      webToolsState = {
        enabled: body.enabled,
        searchProvider: body.searchProvider,
        fetchProvider: body.fetchProvider,
        defaultResultCount: body.defaultResultCount ?? 5,
        configuredProviders: nextConfigured,
      };
      return ok(webToolsState);
    }
    if (pathname === "/v1/admin/control/web-tools/test" && request.method() === "POST") {
      const body = request.postDataJSON() as {
        provider: "deepseek" | "baidu" | "tavily";
        operation: "search" | "fetch";
        apiKey?: string;
      };
      if (body.provider === "deepseek" && body.apiKey === "sk-invalid-key-demo") {
        return ok({
          ok: false,
          code: "UPSTREAM_HTTP",
          upstreamStatus: 401,
          message: "网页服务返回 HTTP 401：Authentication Fails, Your api key is invalid",
        });
      }
      if (body.provider === "baidu" && !body.apiKey && !webToolsState.configuredProviders.baidu) {
        return ok({
          ok: false,
          code: "KEY_MISSING",
          message: "请先提供此供应商的 API Key",
        });
      }
      return ok({ ok: true });
    }
    if (pathname === "/v1/admin/control/agent-definitions") {
      return ok({
        canManage: true,
        defaultHarnessPrompt: "",
        builtinToolLimit: ["read", "edit", "exec_command", "web_search", "web_fetch"],
        pinnedModelOptions: [],
        skillOptions: [],
        externalToolOptions: [],
        items: [
          {
            definition: {
              id: "agent_research",
              status: "published",
              isBuiltin: false,
              currentRevisionId: "rev_1",
              generation: 1,
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-07T00:00:00.000Z",
            },
            revision: {
              id: "rev_1",
              definitionId: "agent_research",
              revision: 1,
              status: "published",
              displayName: "公开资料调研助手",
              description: "联网检索并整理行业资料与网页正文",
              createdBy: "user_admin",
              createdAt: "2026-12-01T00:00:00.000Z",
            },
          },
        ],
      });
    }
    if (pathname === "/v1/admin/control/agent-definitions/agent_research/revisions") {
      if (request.method() === "POST") {
        const body = request.postDataJSON() as {
          content: { tools: typeof agentTools };
        };
        lastSavedDraftPayload = body;
        agentTools = body.content.tools;
        return ok({
          id: "rev_2",
          definitionId: "agent_research",
          revision: 2,
          status: "draft",
          createdBy: "user_admin",
          createdAt: "2026-12-07T01:00:00.000Z",
          content: body.content,
        });
      }
      return ok({
        definition: {
          id: "agent_research",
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
            definitionId: "agent_research",
            revision: 1,
            status: "published",
            displayName: "公开资料调研助手",
            description: "联网检索并整理行业资料与网页正文",
            createdBy: "user_admin",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      });
    }
    if (pathname === "/v1/admin/control/agent-definitions/agent_research/revisions/rev_1") {
      return ok({
        id: "rev_1",
        definitionId: "agent_research",
        revision: 1,
        status: "published",
        createdBy: "user_admin",
        createdAt: "2026-12-01T00:00:00.000Z",
        content: {
          displayName: "公开资料调研助手",
          description: "联网检索并整理行业资料与网页正文",
          suggestedQuestions: [],
          operatorInstructions: "按来源核对公开信息并附上链接。",
          model: { mode: "platform_default" },
          tools: agentTools,
          skillVersions: [],
          includeTenantSkills: true,
          sandboxIdleAction: "pause",
          memory: { mode: "platform_default" },
        },
      });
    }
    return ok({ items: [] });
  });

  // 1. 桌面端：网页工具初始未启用状态（未配 Key 时测试按钮禁用，DeepSeek 占位符含 sk-...）
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/web-tools");
  await expect(page.getByRole("heading", { name: "网页工具", level: 1 })).toBeVisible();
  await expect(page.getByText("平台网页工具")).toBeVisible();
  const deepseekCard = page.getByRole("article", { name: "DeepSeek 网页工具配置" });
  await expect(deepseekCard.getByRole("button", { name: "测试搜索" })).toBeDisabled();
  await expect(deepseekCard.getByRole("button", { name: "测试抓取" })).toBeDisabled();
  await expect(deepseekCard.locator("#wt-key-deepseek")).toHaveAttribute(
    "placeholder",
    /sk-\.\.\./u,
  );
  await assertContainerFitsViewport(page, ".wt-stage");
  await saveScreenshot(page, info, "01-web-tools-initial-desktop.png");

  // 窄屏：初始状态
  await setNarrowViewport(page);
  await assertContainerFitsViewport(page, ".wt-stage");
  await saveScreenshot(page, info, "05-web-tools-initial-mobile.png");

  // 2. 桌面端：直接点击 role="switch" 开启开关（验证不被装饰轨道遮挡）、同时选 DeepSeek 搜索与抓取触发联合校验
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("switch", { name: "启用网页工具" }).click();
  await page.getByLabel("搜索供应商").selectOption("deepseek");
  await page.getByLabel("抓取供应商").selectOption("deepseek");
  await page.getByRole("button", { name: "8 条" }).click();
  await page.getByRole("button", { name: "保存并生效" }).click();
  await expect(
    deepseekCard.getByText("启用状态下已选「DeepSeek」用于网页搜索与网页抓取，请先填写 API Key。"),
  ).toBeVisible();
  await saveScreenshot(page, info, "09-web-tools-both-validation-desktop.png");

  // 填未保存密钥：顶部下拉应显示「待保存 Key」而非「已配 Key」；测试连接展示真实 401 报错
  await page.getByLabel("抓取供应商").selectOption("");
  await deepseekCard.locator("#wt-key-deepseek").fill("sk-invalid-key-demo");
  await expect(page.locator('#wt-search-provider option[value="deepseek"]')).toHaveText(
    "DeepSeek（待保存 Key）",
  );
  await expect(deepseekCard.getByRole("button", { name: "测试搜索" })).toBeEnabled();
  await deepseekCard.getByRole("button", { name: "测试搜索" }).click();
  await expect(deepseekCard.getByText("HTTP 401", { exact: true })).toBeVisible();
  await expect(
    deepseekCard.getByText("网页服务返回 HTTP 401：Authentication Fails, Your api key is invalid"),
  ).toBeVisible();
  await saveScreenshot(page, info, "02-web-tools-test-error-desktop.png");

  // 3. 换有效密钥依次测试搜索与抓取：两项结果同时展示互不覆盖；保存后下拉变为「已配 Key」
  await deepseekCard.locator("#wt-key-deepseek").fill("sk-valid-deepseek-demo");
  await deepseekCard.getByRole("button", { name: "测试搜索" }).click();
  await expect(deepseekCard.getByText("搜索连接测试通过")).toBeVisible();
  await deepseekCard.getByRole("button", { name: "测试抓取" }).click();
  await expect(deepseekCard.getByText("抓取连接测试通过")).toBeVisible();
  await expect(deepseekCard.getByText("搜索连接测试通过")).toBeVisible();
  await expect(deepseekCard.locator(".wt-test-result")).toHaveCount(2);

  await page.getByRole("button", { name: "保存并生效" }).click();
  await expect(page.locator('#wt-search-provider option[value="deepseek"]')).toHaveText(
    "DeepSeek（已配 Key）",
  );
  await expect(deepseekCard.getByText("已加密保存（••••••••）")).toBeVisible();
  await expect(deepseekCard.locator(".wt-test-result")).toHaveCount(2);
  await expect(deepseekCard.getByText("未保存密钥")).toHaveCount(0);
  await expect(page.locator(".mc-toast")).toContainText("已保存并生效");
  await expect(page.locator(".mc-toast")).toBeHidden({ timeout: 6_000 });
  await assertContainerFitsViewport(page, ".wt-stage");
  await saveScreenshot(page, info, "03-web-tools-saved-desktop.png");

  // 窄屏：已启用已保存状态
  await setNarrowViewport(page);
  await assertContainerFitsViewport(page, ".wt-stage");
  await saveScreenshot(page, info, "06-web-tools-saved-mobile.png");

  // 4. 平台关闭时保留已引用的网页工具，提供配置入口与显式移除操作
  webToolsState = { ...webToolsState, enabled: false };
  agentTools = {
    mode: "configured",
    builtinTools: ["read", "edit", "exec_command", "web_search", "web_fetch"],
    externalTools: [],
    clientTools: [],
    toolCallingMode: "native",
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/agent-definitions/agent_research?tab=tools");
  await expect(page.getByText("平台尚未启用网页工具")).toBeVisible();
  await expect(page.getByRole("button", { name: "前往配置网页工具" })).toBeVisible();

  await page.getByRole("button", { name: "编辑为新草稿" }).first().click();
  await expect(page.locator(".agent-web-tools-group")).toContainText("平台尚未启用网页工具");
  await expect(page.getByText("内置工具（已选 3 / 3 平台可用，另预选 2 项未生效）")).toBeVisible();
  await expect(page.locator(".agent-web-tools-group input")).toHaveCount(0);
  await expect(page.locator(".agent-inactive-tool")).toHaveCount(2);
  await page.locator(".agent-tool-tile", { hasText: "exec_command" }).scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "04-agent-tools-platform-disabled-desktop.png", false);

  // 窄屏：Agent 工具页平台未启用提示（校验警告条不溢出）
  await setNarrowViewport(page);
  await page.locator(".agent-web-tools-group").scrollIntoViewIfNeeded();
  await assertContainerFitsViewport(page, ".agent-web-tools-group");
  await assertContainerFitsViewport(page, ".agent-web-tools-group .agent-notice");
  await saveScreenshot(page, info, "07-agent-tools-platform-disabled-mobile.png", false);

  // 取消勾选 web_search，仅保留 web_fetch 并保存新草稿
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "移除 搜索网页" }).click();
  await page.getByRole("button", { name: "保存新草稿" }).click();
  await expect.poll(() => lastSavedDraftPayload).toBeTruthy();
  expect(
    (lastSavedDraftPayload as { content: { tools: { builtinTools: string[] } } }).content.tools
      .builtinTools,
  ).toEqual(["read", "edit", "exec_command", "web_fetch"]);

  // 配置摘要仅将生效工具计入可用数量，仍展示预选的网页工具。
  await page.goto("/admin/agent-definitions/agent_research");
  await expect(page.getByText("3 项可用", { exact: true })).toBeVisible();
  await expect(page.getByText("读取网页 · 暂不生效")).toBeVisible();
  await saveScreenshot(page, info, "10-agent-summary-platform-off-desktop.png");

  // 点击「前往配置网页工具」可正确跳转到 /admin/web-tools
  await page.goto("/admin/agent-definitions/agent_research?tab=tools");
  await page.getByRole("button", { name: "前往配置网页工具" }).first().click();
  await expect(page).toHaveURL(/\/admin\/web-tools$/u);
  await expect(page.getByRole("heading", { name: "网页工具", level: 1 })).toBeVisible();

  // 重新开启平台网页工具并验证 Agent 工具页展示生效供应商
  webToolsState = { ...webToolsState, enabled: true };
  await page.goto("/admin/agent-definitions/agent_research?tab=tools");
  await expect(page.getByText("平台已启用").first()).toBeVisible();
  await expect(page.getByText(/搜索：DeepSeek · 抓取：内置抓取/u).first()).toBeVisible();
  await saveScreenshot(page, info, "08-agent-tools-enabled-desktop.png");
});
