import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentRevisionDto } from "@hoox/protocol";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { chooseLanguage, chooseTheme } from "./header-controls.js";

const SESSION_KEY = "hoox.admin-session.v1";

async function saveScreenshot(
  page: Page,
  info: TestInfo,
  filename: string,
  fullPage = true,
): Promise<void> {
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath, fullPage, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

test("沙箱浏览器模板配置、内存校验状态与 Agent 可选启用开关全流程", async ({ page }, info) => {
  await page.setViewportSize({ width: 1360, height: 920 });
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
      window.localStorage.setItem("hoox.admin-theme.v1", "light");
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_local-placeholder",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  let sandboxBrowserStatus: {
    status: "missing_template" | "ready" | "unverified";
    configuredProviders: ("cube" | "e2b" | "tencent-ags" | "aliyun")[];
    missingProviders: ("cube" | "e2b" | "tencent-ags" | "aliyun")[];
    minMemoryMb: number;
    summary: string;
    probeFailureCode?: "BROWSER_MEMORY_INSUFFICIENT";
  } = {
    status: "missing_template",
    configuredProviders: [],
    missingProviders: ["e2b"],
    minMemoryMb: 2048,
    summary:
      "当前生效的沙箱模板未配置浏览器版模板（缺少：E2B）。请先前往「沙箱服务」为对应供应商配置预装 agent-browser 的浏览器版模板（如 hoox-office-browser，内存至少 2048 MiB / 2 GiB）并完成探测。",
  };

  const sandboxControl = {
    generation: 4,
    routing: {
      mode: "weighted" as const,
      targets: [
        { providerKey: "tencent-ags" as const, profileRevision: 2, weight: 3 },
        { providerKey: "e2b" as const, profileRevision: 1, weight: 1 },
      ],
    },
    profiles: [
      {
        revision: 2,
        createdAt: "2026-12-06T09:00:00.000Z",
        probeStatus: "healthy" as const,
        browserProbe: { ready: true, memoryMb: 2048 },
        configuration: {
          providerKey: "tencent-ags" as const,
          displayName: "腾讯云 AGS 生产集群",
          endpoint: "ap-shanghai.tencentags.com",
          credentialConfigured: true,
          policy: {
            templateId: "hoox-office-base",
            browserTemplateId: "hoox-office-browser",
            sessionTtlSeconds: 3600,
            operationTimeoutMs: 60000,
            lifecycleTimeoutMs: 90000,
            pausedRetentionSeconds: 86400,
            idleAction: "pause" as const,
          },
        },
      },
      {
        revision: 1,
        createdAt: "2026-12-05T14:20:00.000Z",
        probeStatus: "healthy" as const,
        configuration: {
          providerKey: "e2b" as const,
          displayName: "E2B 备用沙箱",
          endpoint: "e2b.app",
          credentialConfigured: true,
          policy: {
            templateId: "hoox-office-base",
            sessionTtlSeconds: 3600,
            operationTimeoutMs: 60000,
            lifecycleTimeoutMs: 90000,
            pausedRetentionSeconds: 86400,
            idleAction: "pause" as const,
          },
        },
      },
      {
        revision: 1,
        createdAt: "2026-12-04T10:15:00.000Z",
        probeStatus: "failed" as const,
        browserProbe: {
          ready: false,
          memoryMb: 512,
          failureCode: "BROWSER_MEMORY_INSUFFICIENT" as const,
        },
        configuration: {
          providerKey: "cube" as const,
          displayName: "CubeSandbox 测试节点",
          endpoint: "https://cube.example.test",
          credentialConfigured: false,
          policy: {
            templateId: "hoox-office-base-cube",
            browserTemplateId: "hoox-office-browser-512m",
            sessionTtlSeconds: 1800,
            operationTimeoutMs: 60000,
            lifecycleTimeoutMs: 60000,
            pausedRetentionSeconds: 43200,
            idleAction: "pause" as const,
          },
        },
      },
    ],
  };

  const agentDef = {
    id: "agt_research_browser",
    status: "published" as const,
    currentRevisionId: "rev_research_1",
    generation: 2,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: "2026-12-06T11:30:00.000Z",
  };

  const savedPayloads: unknown[] = [];

  const revisions: (AgentRevisionDto & { displayName: string })[] = [
    {
      id: "rev_research_1",
      definitionId: agentDef.id,
      revision: 1,
      status: "published" as const,
      displayName: "网页调研与资料整理助手",
      versionNotes: "首版通用调研配置",
      digest: "2222222222222222222222222222222222222222222222222222222222222222",
      createdAt: "2026-12-06T11:30:00.000Z",
      createdBy: "user_lin",
      createdByDisplayName: "林涛",
      content: {
        displayName: "网页调研与资料整理助手",
        description:
          "为产品、研究和客户交付团队核对公开资料。记录每个页面的来源、核验时间和适用范围，整理产品定价与技术说明，在结论中标出有待确认的项目。",
        suggestedQuestions: [
          "帮我打开产品发布页并整理更新亮点",
          "抓取指定页面的定价表并生成对比说明",
        ],
        operatorInstructions: [
          "你是网页调研助理，负责整理来自公开文档、产品发布和供应商定价页的信息。",
          "开始前，确认用户需要比较的市场、币种和时间范围。对来源不足的条目保留待核对标记。",
          "优先使用原始发布与官网文档。对变化频繁的价格条款记录检索日期、地区和计费单位。",
          "遇到网页内容与下载文档不一致时，分别记录两处证据，并向用户解释还需要谁确认。",
          "使用清晰的表格呈现结论。为每个条目附上原始链接、对应章节和适用的有效期。",
          "交付前检查所有引用能否打开，保留截图、采集时间和未知项。不要猜测供应商条款。",
          "如用户只需要一页简报，先写本次调研结论，再附上可复核的明细与后续事项。",
        ].join("\n\n"),
        model: { mode: "platform_default" as const },
        tools: {
          mode: "configured" as const,
          builtinTools: ["exec_command", "read", "write", "skill", "deliver_file"],
          externalTools: [],
          clientTools: [],
          toolCallingMode: "native" as const,
        },
        skillVersions: [],
        includeTenantSkills: true,
        sandboxIdleAction: "pause" as const,
        memory: { mode: "platform_default" as const },
      },
    },
  ];
  const liveRevision = revisions[0];
  if (!liveRevision) throw new Error("缺少线上版本夹具");
  const historicalDraft: (typeof revisions)[number] = {
    ...liveRevision,
    id: "rev_research_2",
    revision: 2,
    status: "draft",
    versionNotes: "验证旧模型和 Skill 停用后的草稿编辑行为",
    content: {
      ...liveRevision.content,
      model: {
        mode: "pinned",
        providerKey: "research-provider",
        providerRevision: 1,
        modelId: "regional-research-and-document-classification-2026-preview",
      },
      skillVersions: [{ skillId: "research-references", version: "1.0.0" }],
      memory: { mode: "configured", longTermEnabled: true },
      browserEnabled: true,
      tools: {
        mode: "configured",
        builtinTools: ["exec_command", "read", "skill"],
        externalTools: [],
        clientTools: [
          {
            name: "lookup_source_document",
            description: "Retrieve source metadata from the application.",
            inputSchema: { type: "object", additionalProperties: false },
          },
        ],
        toolCallingMode: "ptc",
      },
    },
  };

  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data: value } });
    if (pathname === "/api/v1/installation") {
      return data({ initialized: true });
    }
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
        userId: "user_lin",
        displayName: "林涛",
        email: "lin.tao@hoox.local",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_lin",
        displayName: "林涛",
        email: "lin.tao@hoox.local",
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
      return data({ allowed: true, actor: { displayName: "林涛", email: "lin.tao@hoox.local" } });
    }
    if (pathname === "/v1/admin/control/agent-access") {
      return data({ canRead: true, canWrite: true, canPublish: true });
    }
    if (pathname === "/v1/admin/control/overview") {
      return data({
        generation: 3,
        activeModel: {
          revision: 1,
          versionToken: 1,
          status: "active",
          probeStatus: "healthy",
          createdBy: "user_lin",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          configuration: {
            providerKey: "deepseek",
            displayName: "DeepSeek",
            protocol: "openai-completions",
            baseUrl: "https://api.deepseek.com",
            credentialConfigured: true,
            defaultModelId: "deepseek-chat",
            models: [],
          },
        },
        statistics: {
          generatedAt: "2026-12-06T12:00:00.000Z",
          users: { total: 12, registered24h: 1, active7d: 8, disabled: 0 },
          conversations: { total: 42, created24h: 4, active24h: 6, archived: 2 },
          runs: {
            total: 120,
            queued: 0,
            running: 0,
            succeeded24h: 24,
            failed24h: 0,
            cancelled24h: 0,
          },
          dispatch: { pending: 0, claimed: 0 },
          sandboxes: { active: 1, paused: 3, cleanupPending: 0 },
          memory: { pending: 0, failed: 0 },
          automations: { active: 0, failedOccurrences24h: 0 },
          skills: { published: 2, installed: 3 },
          modelUsage24h: {
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            models: [],
            inputTokens: 12000,
            outputTokens: 3200,
            outputTokensPerSecond: 48,
            cacheHitRate: 0.62,
          },
        },
        deploymentSettings: [],
      });
    }
    if (pathname === "/v1/admin/control/model-providers") {
      return data([]);
    }
    if (pathname === "/v1/admin/control/user-app" && request.method() === "GET") {
      return data({ enabled: false, generation: 1 });
    }
    if (pathname === "/v1/admin/control/sandbox" && request.method() === "GET") {
      return data(sandboxControl);
    }
    if (pathname === "/v1/admin/control/agent-definitions" && request.method() === "GET") {
      return data({
        canManage: true,
        defaultHarnessPrompt: "1. 严禁虚构工具调用。",
        builtinToolLimit: ["exec_command", "read", "edit", "write", "skill", "deliver_file"],
        sandboxBrowserStatus,
        pinnedModelOptions: [],
        externalToolOptions: [],
        skillOptions: [
          {
            skillId: "research-references",
            displayName: "公开资料引用与定价证据校验",
            description: "核对引用来源、缩写、有效期和区域定价范围。",
            versions: ["2.0.0"],
          },
        ],
        items: [
          {
            definition: agentDef,
            revision: {
              id: liveRevision.id,
              definitionId: liveRevision.definitionId,
              revision: liveRevision.revision,
              status: liveRevision.status,
              displayName: liveRevision.displayName,
              versionNotes: liveRevision.versionNotes,
              digest: liveRevision.digest,
              createdAt: liveRevision.createdAt,
              createdBy: liveRevision.createdBy,
              createdByDisplayName: liveRevision.createdByDisplayName,
            },
          },
        ],
      });
    }
    if (pathname === `/v1/admin/control/agent-definitions/${agentDef.id}/revisions`) {
      if (request.method() === "POST") {
        const body = request.postDataJSON() as {
          revisionId: string;
          content: (typeof revisions)[0]["content"] & { browserEnabled?: boolean };
          versionNotes?: string;
        };
        savedPayloads.push(body);
        const created = {
          id: body.revisionId,
          definitionId: agentDef.id,
          revision: 2,
          status: "draft" as const,
          displayName: body.content.displayName,
          versionNotes: body.versionNotes ?? "启用沙箱浏览器能力",
          digest: "3333333333333333333333333333333333333333333333333333333333333333",
          createdAt: "2026-12-06T12:10:00.000Z",
          createdBy: "user_lin",
          createdByDisplayName: "林涛",
          content: body.content,
        };
        return data(created);
      }
      return data({
        definition: agentDef,
        items: revisions.map(({ content: _content, ...summary }) => summary),
      });
    }
    if (pathname.startsWith(`/v1/admin/control/agent-definitions/${agentDef.id}/revisions/`)) {
      return data(
        revisions.find((revision) => pathname.endsWith(`/${revision.id}`)) ?? liveRevision,
      );
    }
    if (pathname === "/v1/admin/control/agent-metrics") {
      return data({ items: [] });
    }
    if (pathname === "/v1/admin/evaluations/suites") {
      return data({ items: [], canManage: true, canLaunch: true });
    }
    return data({});
  });

  // 1) 沙箱服务页：展示浏览器就绪 / 仅文档版 / 内存不足状态与浏览器版模板表单
  await page.goto("/admin/sandboxes");
  await expect(page.getByRole("heading", { name: "沙箱服务" })).toBeVisible();
  await expect(page.getByText("浏览器就绪 · 2048 MiB")).toBeVisible();
  await expect(page.getByText("仅文档版")).toBeVisible();
  await expect(page.getByText("内存不足（实测 512 MiB < 2048 MiB）")).toBeVisible();
  const policy = page
    .locator("details")
    .filter({ has: page.getByText("浏览器模板", { exact: true }) });
  await expect(policy).not.toHaveAttribute("open", "");
  await policy.locator("summary").click();
  await expect(page.getByText("浏览器模板", { exact: true })).toBeVisible();
  await expect(page.locator('input[name="browserTemplateId"]')).toHaveValue("hoox-office-browser");
  await saveScreenshot(page, info, "sandbox-browser-config.png");
  // 表单只露出开头时，保存按钮也固定在视口底部。
  await policy.locator("fieldset").evaluate((element) => {
    element.scrollIntoView();
    window.scrollBy(0, -500);
  });
  await expect(policy.getByRole("button", { name: "保存配置" })).toBeInViewport({ ratio: 1 });

  // 2) Agent 详情「工具与 Skill」：开启沙箱浏览器 -> 提示模板未带浏览器并支持一键跳沙箱服务
  await page.goto(`/admin/agent-definitions/${agentDef.id}?tab=tools`);
  await expect(page.locator(".agent-summary-grid")).toBeVisible();
  await page.getByRole("button", { name: "编辑为新草稿" }).click();
  await page.locator(".agent-edit-advanced summary").click();
  const browserSwitch = page.getByRole("switch", { name: "启用沙箱浏览器" });
  await browserSwitch.click();
  await expect(browserSwitch).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText("沙箱未配置浏览器模板，发布前需先配置。")).toBeVisible();
  await page.getByText("沙箱浏览器能力").scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "agent-browser-missing-template.png", false);

  await page.getByRole("button", { name: "前往沙箱服务" }).click();
  await page.getByRole("button", { name: "放弃改动并继续" }).click();
  await expect(page).toHaveURL(/\/admin\/sandboxes$/u);

  // 3) 沙箱模板已全部就绪时回到 Agent 工具与 Skill 页：展示绿色就绪状态并保存草稿
  sandboxBrowserStatus = {
    status: "ready",
    configuredProviders: ["e2b", "tencent-ags"],
    missingProviders: [],
    minMemoryMb: 2048,
    summary: "当前生效的沙箱模板均已配置浏览器版并通过校验（内存至少 2048 MiB / 2 GiB）。",
  };
  await page.goto(`/admin/agent-definitions/${agentDef.id}?tab=tools`);
  await page.getByRole("button", { name: "编辑为新草稿" }).click();
  await page.locator(".agent-edit-advanced summary").click();
  await page.getByRole("switch", { name: "启用沙箱浏览器" }).click();
  await expect(page.getByText("沙箱浏览器模板已就绪")).toBeVisible();
  await page.getByText("沙箱浏览器能力").scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "agent-browser-ready.png", false);

  await page.getByRole("button", { name: "保存新草稿" }).click();
  await expect.poll(() => savedPayloads.length).toBe(1);
  expect(savedPayloads[0]).toMatchObject({
    content: { browserEnabled: true },
  });

  revisions.unshift(historicalDraft);
  sandboxBrowserStatus = {
    status: "unverified",
    configuredProviders: ["tencent-ags"],
    missingProviders: [],
    minMemoryMb: 2048,
    probeFailureCode: "BROWSER_MEMORY_INSUFFICIENT",
    summary: "浏览器探测发现模板内存不足，当前仅 939 MiB。模板需要至少 2048 MiB。",
  };
  const configUrl = `/admin/agent-definitions/${agentDef.id}?tab=config`;
  await page.goto(configUrl);
  const version = page.getByRole("combobox", { name: "选择查看版本" });
  await version.selectOption(liveRevision.id);
  await expect(page.getByText("管理信息", { exact: true })).toBeVisible();
  await saveScreenshot(page, info, "admin-trim-1a-summary-zh-light.png", false);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const sidebar = page.locator(".platform-sider");
  await expect(sidebar).toBeInViewport({ ratio: 0.99 });
  await expect(sidebar).toHaveCSS("height", "920px");
  await saveScreenshot(page, info, "admin-trim-1a-summary-zh-light-scrolled.png", false);

  const instructions = page.locator(".agent-summary-instructions");
  const toggle = instructions.locator("summary");
  await expect(instructions).not.toHaveAttribute("open", "");
  await expect(toggle).toHaveCSS("list-style-type", "none");
  await expect(toggle).toHaveAccessibleName("查看全文 →");
  await toggle.press("Enter");
  await expect(instructions.locator("pre")).toBeVisible();
  await expect(toggle).toHaveAccessibleName("收起");
  await toggle.press("Space");
  await expect(instructions).not.toHaveAttribute("open", "");

  await page.getByRole("button", { name: "编辑为新草稿" }).click();
  await expect(page.getByRole("button", { name: "保存新草稿" })).toHaveCount(1);
  await saveScreenshot(page, info, "admin-trim-1b-edit-zh-light.png");
  await page.locator(".agent-save-dock button").first().click();
  await chooseLanguage(page, "English");
  await chooseTheme(page, "dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByText("Basics", { exact: true })).toBeVisible();
  await saveScreenshot(page, info, "admin-trim-1a-summary-en-dark.png", false);
  await page.getByRole("button", { name: "Edit as new draft" }).click();
  const saveDraft = page.getByRole("button", { name: "Save new draft" });
  await expect(saveDraft).toHaveCount(1);
  await expect(saveDraft).toBeEnabled();
  // 保存栏固定在视口底部；滚到底时回到表单末尾，不盖住最后一项。
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(saveDraft).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const advancedBottom = await page.locator(".agent-edit-advanced").boundingBox();
  const dock = await page.locator(".agent-save-dock").boundingBox();
  if (!advancedBottom || !dock) throw new Error("缺少高级设置或保存栏");
  expect(dock.y).toBeGreaterThan(advancedBottom.y + advancedBottom.height);
  await saveScreenshot(page, info, "admin-trim-1b-edit-en-dark.png");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await page.locator(".agent-inline-select select").selectOption(historicalDraft.id);
  await expect(page.getByText(/Pinned model regional-research/u)).toBeVisible();
  await page.getByRole("button", { name: "Continue editing" }).click();
  await expect(saveDraft).toBeDisabled();
  await expect(page.locator(".agent-edit-advanced")).toHaveAttribute("open", "");
  await expect(
    page
      .locator(".agent-notice.is-blocking")
      .filter({ hasText: "Programmatic calling cannot be used with client tools" }),
  ).toBeVisible();
  await expect(
    page.locator(".agent-notice.is-inert").filter({ hasText: "Platform long-term memory is off" }),
  ).toBeVisible();
  await saveScreenshot(page, info, "admin-trim-1c-unavailable-en-dark.png");
});
