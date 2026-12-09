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

test("沙箱浏览器模板配置、内存校验状态与 Agent 可选启用开关全流程", async ({ page }, info) => {
  await page.setViewportSize({ width: 1360, height: 920 });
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

  let sandboxBrowserStatus: {
    status: "missing_template" | "ready";
    configuredProviders: ("cube" | "e2b" | "tencent-ags")[];
    missingProviders: ("cube" | "e2b" | "tencent-ags")[];
    minMemoryMb: number;
    summary: string;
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

  const revisions = [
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
        description: "结合文档分析与网页交互完成竞品信息采集、截图核验与报告整理",
        suggestedQuestions: [
          "帮我打开产品发布页并整理更新亮点",
          "抓取指定页面的定价表并生成对比说明",
        ],
        operatorInstructions: "你是专业调研助手。引用网页信息时务必标明来源与核验日期。",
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
        skillOptions: [],
        items: [
          {
            definition: agentDef,
            revision: {
              id: revisions[0].id,
              definitionId: revisions[0].definitionId,
              revision: revisions[0].revision,
              status: revisions[0].status,
              displayName: revisions[0].displayName,
              versionNotes: revisions[0].versionNotes,
              digest: revisions[0].digest,
              createdAt: revisions[0].createdAt,
              createdBy: revisions[0].createdBy,
              createdByDisplayName: revisions[0].createdByDisplayName,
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
      return data(revisions[0]);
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
  const policy = page.locator("details").filter({ has: page.getByText("浏览器版模板（可选）") });
  await expect(policy).not.toHaveAttribute("open", "");
  await policy.locator("summary").click();
  await expect(page.getByText("浏览器版模板（可选）")).toBeVisible();
  await expect(page.locator('input[name="browserTemplateId"]')).toHaveValue("hoox-office-browser");
  await saveScreenshot(page, info, "sandbox-browser-config.png");

  // 2) Agent 详情「工具与 Skill」：开启沙箱浏览器 -> 提示模板未带浏览器并支持一键跳沙箱服务
  await page.goto(`/admin/agent-definitions/${agentDef.id}?tab=tools`);
  await expect(page.getByText("沙箱浏览器能力")).toBeVisible();
  await page.getByRole("button", { name: "编辑为新草稿" }).first().click();
  const browserSwitch = page.getByRole("switch", { name: "启用沙箱浏览器" });
  await browserSwitch.click();
  await expect(page.getByText("内置 Skill：browser")).toBeVisible();
  await expect(
    page.getByText("当前生效的沙箱模板未带浏览器，发布前请先配置浏览器版模板"),
  ).toBeVisible();
  await page.getByText("沙箱浏览器能力").scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "agent-browser-missing-template.png", false);

  await page.getByRole("button", { name: "前往沙箱服务" }).click();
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
  await page.getByRole("button", { name: "编辑为新草稿" }).first().click();
  await page.getByRole("switch", { name: "启用沙箱浏览器" }).click();
  await expect(page.getByText("沙箱浏览器模板已就绪")).toBeVisible();
  await page.getByText("沙箱浏览器能力").scrollIntoViewIfNeeded();
  await saveScreenshot(page, info, "agent-browser-ready.png", false);

  await page.getByRole("button", { name: "保存新草稿" }).click();
  await expect.poll(() => savedPayloads.length).toBe(1);
  expect(savedPayloads[0]).toMatchObject({
    content: { browserEnabled: true },
  });
});
