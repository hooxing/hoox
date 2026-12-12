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

test("已撤销 Agent 列表展示、恢复弹窗选版、冲突重试与恢复上线全流程", async ({ page }, info) => {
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

  const defaultDef = {
    id: "agent_default",
    status: "published" as const,
    currentRevisionId: "rev_default_2",
    generation: 2,
    createdAt: "2026-11-20T02:00:00.000Z",
    updatedAt: "2026-12-03T06:20:00.000Z",
  };
  const defaultRevSummary = {
    id: "rev_default_2",
    definitionId: "agent_default",
    revision: 2,
    status: "published" as const,
    displayName: "Hoox 默认助手",
    versionNotes: "通用对话与文档检索默认配置",
    digest: "1111111111111111111111111111111111111111111111111111111111111111",
    createdAt: "2026-12-03T06:20:00.000Z",
    createdBy: "user_zhang",
    createdByDisplayName: "张敏",
  };

  let ticketDef: {
    id: string;
    status: "published" | "revoked";
    currentRevisionId: string;
    generation: number;
    createdAt: string;
    updatedAt: string;
  } = {
    id: "agt_support_ticket_01",
    status: "revoked",
    currentRevisionId: "rev_ticket_3",
    generation: 5,
    createdAt: "2026-11-28T07:00:00.000Z",
    updatedAt: "2026-12-05T06:40:00.000Z",
  };

  const ticketRevisions = [
    {
      id: "rev_ticket_4",
      definitionId: "agt_support_ticket_01",
      revision: 4,
      status: "draft" as const,
      displayName: "客服工单助手",
      versionNotes: "补充大额退款二次核验指令，收紧工具白名单",
      digest: "4444444444444444444444444444444444444444444444444444444444444444",
      createdAt: "2026-12-05T05:15:00.000Z",
      createdBy: "user_zhang",
      createdByDisplayName: "张敏",
      changedSections: ["instructions", "tools"] as const,
      content: {
        suggestedQuestions: [],
        displayName: "客服工单助手",
        description: "接入退款查询与工单分类，支持售后分流",
        operatorInstructions: "大额退款须二次核验订单号与金额后再引导人工审核。",
        model: { mode: "platform_default" as const },
        tools: { mode: "platform_default" as const },
        skillVersions: [],
        includeTenantSkills: true,
        sandboxIdleAction: "pause" as const,
        memory: { mode: "platform_default" as const },
      },
    },
    {
      id: "rev_ticket_3",
      definitionId: "agt_support_ticket_01",
      revision: 3,
      status: "revoked" as const,
      displayName: "客服工单助手",
      versionNotes: "接入自动退款工具（已因风控规则缺失紧急撤销）",
      digest: "9f41b2c08e1a9f41b2c08e1a9f41b2c08e1a9f41b2c08e1a9f41b2c08e1a9f41",
      createdAt: "2026-12-04T09:30:00.000Z",
      createdBy: "user_lin",
      createdByDisplayName: "林涛",
      changedSections: ["tools", "instructions"] as const,
      content: {
        suggestedQuestions: [],
        displayName: "客服工单助手",
        description: "接入退款查询与工单分类，支持售后分流",
        operatorInstructions: "你是平台售后工单助手。优先查询订单状态与物流节点。",
        model: { mode: "platform_default" as const },
        tools: { mode: "platform_default" as const },
        skillVersions: [],
        includeTenantSkills: true,
        sandboxIdleAction: "pause" as const,
        memory: { mode: "platform_default" as const },
      },
    },
    {
      id: "rev_ticket_2",
      definitionId: "agt_support_ticket_01",
      revision: 2,
      status: "published" as const,
      displayName: "客服工单助手",
      versionNotes: "优化订单状态查询话术，稳定运行 3 天",
      digest: "4a8d10e27c5b4a8d10e27c5b4a8d10e27c5b4a8d10e27c5b4a8d10e27c5b4a8d",
      createdAt: "2026-12-02T02:18:00.000Z",
      createdBy: "user_lin",
      createdByDisplayName: "林涛",
      changedSections: ["instructions", "display"] as const,
      content: {
        suggestedQuestions: [],
        displayName: "客服工单助手",
        description: "接入退款查询与工单分类，支持售后分流",
        operatorInstructions:
          "你是平台售后工单助手。优先查询订单状态与物流节点，针对常见售后问题提供清晰指引，不直接执行退款操作。",
        model: { mode: "platform_default" as const },
        tools: { mode: "platform_default" as const },
        skillVersions: [],
        includeTenantSkills: true,
        sandboxIdleAction: "pause" as const,
        memory: { mode: "platform_default" as const },
      },
    },
    {
      id: "rev_ticket_1",
      definitionId: "agt_support_ticket_01",
      revision: 1,
      status: "published" as const,
      displayName: "客服工单助手",
      versionNotes: "初始上线版本，仅支持工单分类与常见问题解答",
      digest: "1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b",
      createdAt: "2026-11-28T07:00:00.000Z",
      createdBy: "user_zhang",
      createdByDisplayName: "张敏",
      content: {
        suggestedQuestions: [],
        displayName: "客服工单助手",
        description: "接入退款查询与工单分类，支持售后分流",
        operatorInstructions: "负责工单分类与常见问题解答。",
        model: { mode: "platform_default" as const },
        tools: { mode: "platform_default" as const },
        skillVersions: [],
        includeTenantSkills: true,
        sandboxIdleAction: "pause" as const,
        memory: { mode: "platform_default" as const },
      },
    },
  ];

  let restoreAttempt = 0;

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
    if (pathname === "/v1/admin/control/user-app" && request.method() === "GET") {
      return data({
        enabled: true,
        agentDefinitionId: "agent_default",
        generation: 1,
        agent: {
          id: "agent_default",
          displayName: "Hoox 默认助手",
          currentRevision: 2,
          description: "通用对话与文档检索默认配置",
          suggestedQuestions: [],
        },
      });
    }
    if (pathname === "/v1/admin/control/agent-definitions" && request.method() === "GET") {
      const ticketSummary =
        ticketRevisions.find((item) => item.id === ticketDef.currentRevisionId) ??
        ticketRevisions[1];
      return data({
        canManage: true,
        defaultHarnessPrompt: "1. 严禁虚构工具调用。",
        builtinToolLimit: ["read"],
        pinnedModelOptions: [],
        externalToolOptions: [],
        skillOptions: [],
        items: [
          { definition: defaultDef, revision: defaultRevSummary },
          {
            definition: ticketDef,
            revision: {
              id: ticketSummary.id,
              definitionId: ticketSummary.definitionId,
              revision: ticketSummary.revision,
              status: ticketSummary.status,
              displayName: ticketSummary.displayName,
              versionNotes: ticketSummary.versionNotes,
              digest: ticketSummary.digest,
              createdAt: ticketSummary.createdAt,
              createdBy: ticketSummary.createdBy,
              createdByDisplayName: ticketSummary.createdByDisplayName,
            },
          },
        ],
      });
    }
    if (pathname === "/v1/admin/control/agent-definitions/agt_support_ticket_01/revisions") {
      return data({
        definition: ticketDef,
        items: ticketRevisions.map(({ content: _content, ...summary }) => summary),
      });
    }
    if (
      pathname.startsWith("/v1/admin/control/agent-definitions/agt_support_ticket_01/revisions/")
    ) {
      const revId = pathname.split("/").pop();
      const found = ticketRevisions.find((item) => item.id === revId) ?? ticketRevisions[1];
      return data(found);
    }
    if (
      pathname === "/v1/admin/control/agent-definitions/agt_support_ticket_01/restore" &&
      request.method() === "POST"
    ) {
      restoreAttempt += 1;
      if (restoreAttempt === 1) {
        ticketDef = { ...ticketDef, generation: 6 };
        return route.fulfill({
          status: 409,
          json: {
            version: "v1",
            requestId: "req_conflict",
            error: { code: "CONFLICT", message: "Agent generation 已变化", retryable: false },
          },
        });
      }
      const body = request.postDataJSON() as { revisionId: string; expectedGeneration: number };
      ticketDef = {
        ...ticketDef,
        status: "published",
        currentRevisionId: body.revisionId,
        generation: body.expectedGeneration + 1,
        updatedAt: "2026-12-05T07:12:00.000Z",
      };
      return data(ticketDef);
    }
    if (pathname === "/v1/admin/control/evaluation-suites") {
      return data({ canCreate: true, items: [] });
    }
    if (pathname === "/v1/admin/control/overview") {
      return data({ activeModel: null });
    }
    return data({ items: [] });
  });

  // 1. Agent 列表页（已撤销态 + 恢复快捷按钮）
  await page.goto("/admin/agent-definitions");
  await expect(page.getByRole("heading", { name: "Agent", exact: true })).toBeVisible();
  await expect(page.getByText("客服工单助手")).toBeVisible();
  await expect(page.getByText("已撤销，不可调用")).toBeVisible();
  await expect(page.locator("tr.is-active-row")).toContainText("Hoox 默认助手");
  const boundRow = page.locator("tr.is-active-row");
  await expect(boundRow.getByRole("link", { name: "打开用户端" })).toHaveCount(0);
  const tableRight = await page
    .locator(".agent-table-wrap")
    .evaluate((e) => e.getBoundingClientRect().right);
  for (const button of await page
    .locator(".agent-table")
    .getByRole("button", { name: "查看详情" })
    .all()) {
    expect(await button.evaluate((e) => e.getBoundingClientRect().right)).toBeLessThanOrEqual(
      tableRight,
    );
  }
  const create = page.getByRole("button", { name: "新建 Agent" });
  for (const theme of ["dark", "light"]) {
    await page.getByRole("combobox", { name: "外观" }).selectOption(theme);
    await expect(create).toHaveCSS("background-color", "rgb(23, 107, 77)");
    await expect(create).toHaveCSS("color", "rgb(255, 255, 255)");
  }
  const appearance = page.getByRole("combobox", { name: "外观" });
  await appearance.selectOption("system");
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
  }
  await appearance.selectOption("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await saveScreenshot(page, info, "01-list-revoked.png");

  // 2. 点击「查看详情」切到「发布与交付」，验证禁用发布按钮与提示条
  const revokedRow = page.locator("tr", { hasText: "客服工单助手" });
  await revokedRow.getByRole("button", { name: "查看详情" }).click();
  await expect(
    page.getByText("该 Agent 已撤销，当前不接受新对话，也无法通过普通发布上线。"),
  ).toBeVisible();
  await expect(page.locator(".platform-breadcrumb")).toContainText("客服工单助手");
  const selectedTab = page.getByRole("tab", { selected: true });
  await selectedTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(selectedTab).toBeFocused();
  await expect(selectedTab).toContainText("验证");
  await page.keyboard.press("Home");
  await expect(selectedTab).toContainText("配置");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: /发布与交付/ }).click();
  await expect(page.getByText("撤销前当前版本")).toBeVisible();
  await saveScreenshot(page, info, "02-detail-revoked.png");

  // 3. 点击页头「恢复 Agent」打开恢复确认弹窗
  await page.locator(".agent-head-actions").getByRole("button", { name: "恢复 Agent" }).click();
  const dialog = page.getByRole("dialog", { name: "确认恢复「客服工单助手」？" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("恢复后，所选版本将立即上线生效")).toBeVisible();
  await expect(dialog.locator('input[type="radio"][value="rev_ticket_2"]')).toBeChecked();
  await expect(dialog.locator('input[type="radio"][value="rev_ticket_3"]')).toBeDisabled();
  await saveScreenshot(page, info, "03-restore-modal.png", false);

  // 4. 首次提交触发 409 冲突提示
  await dialog.getByRole("button", { name: "确认恢复并上线" }).click();
  await expect(dialog.getByText("Agent 状态已变化，恢复未执行")).toBeVisible();
  await saveScreenshot(page, info, "04-restore-conflict-error.png", false);

  // 5. 点击「刷新版本」并再次提交恢复成功
  await dialog.getByRole("button", { name: "刷新版本" }).click();
  await expect(dialog.getByText("Agent 状态已变化，恢复未执行")).toBeHidden();
  await dialog.getByRole("button", { name: "确认恢复并上线" }).click();
  await expect(page.getByText("Agent 已恢复上线，当前使用第 2 版")).toBeVisible();
  await saveScreenshot(page, info, "05-restored-success.png");
});
