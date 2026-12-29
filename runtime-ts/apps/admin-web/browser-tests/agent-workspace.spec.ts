import { expect, type Page, test } from "@playwright/test";
import { chooseLanguage, chooseTheme } from "./header-controls.js";

const SESSION_KEY = "hoox.admin-session.v1";
const now = "2026-12-29T08:00:00.000Z";

async function setupWorkspaceMocks(page: Page) {
  await page.addInitScript(
    ({ key }) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          accessToken: "hoox_session_workspace-e2e",
          expiresAt: "2099-12-31T23:59:59.000Z",
        }),
      );
      localStorage.setItem("hoox.admin-theme.v1", "light");
      localStorage.setItem("hoox.ui-locale", "zh-CN");
    },
    { key: SESSION_KEY },
  );

  const actor = { userId: "usr_admin", displayName: "林晓", email: "lin@example.invalid" };
  let generation = 8;
  let nextRevisionNumber = 9;
  let forceSaveConflict = false;
  const savedPayloads: unknown[] = [];
  const playgroundRequests: unknown[] = [];

  const definition = {
    id: "agent_policy_writer",
    status: "published" as const,
    currentRevisionId: "rev_7",
    generation,
    createdAt: "2026-12-01T08:00:00.000Z",
    updatedAt: now,
  };

  const baseContent = {
    displayName: "公文写作与政策合规审查助手",
    description:
      "起草通知、函、请示和会议纪要，自动核对引用政策文号与现行有效期，并在必要时输出带章节编号的 Word 文档。",
    operatorInstructions:
      "1. 按公文规范起草，引用政策必须写全称和文号。\n2. 涉及有效期核对时先调用政策库检索工具，不得凭记忆补全条款。\n3. 结论先行，附关键依据与待确认事项。",
    welcomeMessage: "把来文、会议要点或待审合同发给我，我会按规范起草并核对依据。",
    suggestedQuestions: ["起草一份元旦值班与应急联络通知", "核对《数据安全管理办法》现行有效文号"],
    model: { mode: "platform_default" as const },
    tools: {
      mode: "configured" as const,
      builtinTools: ["read", "exec_command", "web_search"],
      externalTools: [{ kind: "http" as const, versionId: "ext_policy_v3" }],
      clientTools: [],
      toolCallingMode: "native" as const,
    },
    skillVersions: [{ skillId: "skill_docx", version: "2.0.0" }],
    includeTenantSkills: false,
    sandboxIdleAction: "pause" as const,
    memory: { mode: "platform_default" as const },
  };

  const revisions: Array<{
    id: string;
    definitionId: string;
    revision: number;
    status: "draft" | "published" | "revoked";
    digest: string;
    createdAt: string;
    createdBy: string;
    createdByDisplayName: string;
    versionNotes?: string;
    displayName: string;
    hasEvaluations: boolean;
    changedSections: string[];
    content: typeof baseContent;
  }> = [
    {
      id: "rev_8",
      definitionId: definition.id,
      revision: 8,
      status: "draft",
      digest: "8".repeat(64),
      createdAt: now,
      createdBy: actor.userId,
      createdByDisplayName: actor.displayName,
      versionNotes: "补充文号校验与附件模板说明",
      displayName: baseContent.displayName,
      hasEvaluations: false,
      changedSections: ["instructions"],
      content: baseContent,
    },
    {
      id: "rev_7",
      definitionId: definition.id,
      revision: 7,
      status: "published",
      digest: "7".repeat(64),
      createdAt: "2026-12-28T06:00:00.000Z",
      createdBy: actor.userId,
      createdByDisplayName: actor.displayName,
      versionNotes: "线上稳定版",
      displayName: baseContent.displayName,
      hasEvaluations: true,
      changedSections: ["instructions", "tools"],
      content: { ...baseContent, operatorInstructions: "线上稳定版公文指令正文。" },
    },
    {
      id: "rev_6",
      definitionId: definition.id,
      revision: 6,
      status: "draft",
      digest: "6".repeat(64),
      createdAt: "2026-12-27T10:00:00.000Z",
      createdBy: actor.userId,
      createdByDisplayName: actor.displayName,
      versionNotes: "中间临时草稿 6",
      displayName: baseContent.displayName,
      hasEvaluations: false,
      changedSections: ["instructions"],
      content: baseContent,
    },
    {
      id: "rev_5",
      definitionId: definition.id,
      revision: 5,
      status: "draft",
      digest: "5".repeat(64),
      createdAt: "2026-12-26T10:00:00.000Z",
      createdBy: actor.userId,
      createdByDisplayName: actor.displayName,
      versionNotes: "已评测草稿 5",
      displayName: baseContent.displayName,
      hasEvaluations: true,
      changedSections: ["instructions"],
      content: baseContent,
    },
  ];

  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const ok = (data: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data } });
    if (pathname === "/api/v1/installation") return ok({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return ok({
        productName: "Hoox 管理后台",
        logoDataUrl: null,
        primaryColor: null,
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") return ok({ ...actor, role: "admin" });
    if (pathname === "/api/v1/auth/me") {
      return ok({
        id: actor.userId,
        displayName: actor.displayName,
        email: actor.email,
        canAccessAdmin: true,
      });
    }
    if (pathname === "/api/v1/playground/runs" && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as {
        definitionId: string;
        revisionId: string;
        message: string;
        threadId?: string;
      };
      playgroundRequests.push(body);
      const turn = playgroundRequests.length;
      return ok({
        tenantId: "tenant_ops",
        threadId: body.threadId ?? "thread_pg_live",
        runId: `run_pg_${turn}`,
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const url = new URL(route.request().url());
    const { pathname } = url;
    const method = route.request().method();
    const ok = (data: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_ctrl", data } });

    if (pathname === "/v1/admin/control/access") {
      return ok({ allowed: true, canManageHttpTools: true, actor });
    }
    if (pathname === "/v1/admin/control/agent-access") {
      return ok({ canRead: true, canWrite: true, canPublish: true });
    }
    if (pathname === "/v1/admin/skill-publication-access") {
      return ok({ role: "admin", namespaces: [] });
    }
    if (pathname === "/v1/admin/control/overview") {
      return ok({
        activeModel: {
          configuration: { modelId: "deepseek-v4", providerKey: "deepseek" },
        },
        activeMemory: { configuration: { enabled: true } },
      });
    }
    if (pathname === "/v1/admin/control/user-app") {
      return ok({
        enabled: true,
        agentDefinitionId: definition.id,
        generation: 2,
        agent: {
          id: definition.id,
          displayName: baseContent.displayName,
          description: baseContent.description,
          suggestedQuestions: baseContent.suggestedQuestions,
        },
      });
    }
    if (pathname === "/v1/admin/control/web-tools") {
      return ok({
        enabled: true,
        searchProvider: "deepseek",
        fetchProvider: "builtin",
        defaultResultCount: 5,
        configuredProviders: { deepseek: true, baidu: false, tavily: false },
      });
    }
    if (pathname === "/v1/admin/control/models") {
      return ok({ items: [] });
    }
    if (pathname === "/v1/admin/control/agent-definitions" && method === "GET") {
      const latestDraft = revisions.find((r) => r.status === "draft" && r.revision > 7);
      const liveRev = revisions.find((r) => r.id === "rev_7")!;
      return ok({
        canManage: true,
        defaultHarnessPrompt: "1. 仅使用声明工具。\n2. 严禁虚构事实。",
        builtinToolLimit: [
          "read",
          "edit",
          "write",
          "exec_command",
          "skill",
          "web_search",
          "web_fetch",
        ],
        pinnedModelOptions: [
          { mode: "pinned", providerKey: "deepseek", providerRevision: 1, modelId: "deepseek-v4" },
        ],
        externalToolOptions: [
          {
            toolVersionId: "ext_policy_v3",
            modelToolName: "http__policy_search",
            batchName: "查询政策文件库",
            source: "http",
            description: "检索已入库政策原文与文号有效期",
          },
        ],
        skillOptions: [
          {
            skillId: "skill_docx",
            displayName: "图文 Word 报告",
            description: "输出标准版式 Word 文档",
            versions: ["2.0.0", "1.0.0"],
            versionLabels: { "2.0.0": "v2", "1.0.0": "v1" },
          },
        ],
        items: [
          {
            definition: { ...definition, generation },
            revision: { ...liveRev, content: undefined },
            description: baseContent.description,
            pendingDraftRevisionId: latestDraft?.id ?? null,
            pendingDraftRevision: latestDraft?.revision ?? null,
          },
          {
            definition: {
              id: "agent_disabled_ops",
              status: "disabled",
              currentRevisionId: "rev_dis_1",
              generation: 2,
              createdAt: "2026-11-10T08:00:00.000Z",
              updatedAt: "2026-12-20T08:00:00.000Z",
            },
            revision: {
              id: "rev_dis_1",
              definitionId: "agent_disabled_ops",
              revision: 1,
              status: "published",
              displayName: "旧版值班播报助手",
              digest: "1".repeat(64),
              createdAt: "2026-11-10T08:00:00.000Z",
              createdBy: actor.userId,
            },
            description: "已停用的历史播报助手，保留配置供查阅。",
            pendingDraftRevisionId: null,
            pendingDraftRevision: null,
          },
          {
            definition: {
              id: "agent_revoked_refund",
              status: "revoked",
              currentRevisionId: "rev_rvk_2",
              generation: 4,
              createdAt: "2026-11-12T08:00:00.000Z",
              updatedAt: "2026-12-22T08:00:00.000Z",
            },
            revision: {
              id: "rev_rvk_2",
              definitionId: "agent_revoked_refund",
              revision: 2,
              status: "revoked",
              displayName: "大额退款审核助手",
              digest: "2".repeat(64),
              createdAt: "2026-12-22T08:00:00.000Z",
              createdBy: actor.userId,
            },
            description: "因触发安全规则已紧急撤销，需恢复后启用。",
            pendingDraftRevisionId: null,
            pendingDraftRevision: null,
          },
        ],
      });
    }
    if (pathname === `/v1/admin/control/agent-definitions/${definition.id}/revisions`) {
      if (method === "GET") {
        return ok({
          definition: { ...definition, generation },
          items: revisions.map(({ content: _c, ...summary }) => summary),
        });
      }
      if (method === "POST") {
        if (forceSaveConflict) {
          return route.fulfill({
            status: 409,
            json: {
              version: "v1",
              requestId: "req_409",
              error: { code: "CONFLICT", message: "他人已修改此 Agent", retryable: false },
            },
          });
        }
        const body = route.request().postDataJSON() as {
          revisionId: string;
          versionNotes?: string;
          content: typeof baseContent;
        };
        savedPayloads.push(body);
        generation += 1;
        const created = {
          id: body.revisionId,
          definitionId: definition.id,
          revision: nextRevisionNumber++,
          status: "draft" as const,
          digest: "9".repeat(64),
          createdAt: now,
          createdBy: actor.userId,
          createdByDisplayName: actor.displayName,
          versionNotes: body.versionNotes ?? "",
          displayName: body.content.displayName,
          hasEvaluations: false,
          changedSections: ["instructions"],
          content: body.content,
        };
        revisions.unshift(created);
        return ok(created);
      }
    }
    if (pathname.startsWith(`/v1/admin/control/agent-definitions/${definition.id}/revisions/`)) {
      const revId = pathname.split("/").pop();
      const found = revisions.find((r) => r.id === revId) ?? revisions[0]!;
      return ok(found);
    }
    if (pathname.startsWith("/v1/admin/control/runs/tenant_ops/run_pg_")) {
      const runId = pathname.split("/").pop()!;
      const turn = runId.endsWith("2") ? 2 : 1;
      const reply =
        turn === 1
          ? "已起草《元旦值班与应急联络通知》初稿，并附值班表格式。"
          : "已按要求补充值班带班领导电话与交接班时段说明。";
      return ok({
        attemptId: `att_${turn}`,
        contentAccess: true,
        run: {
          tenantId: "tenant_ops",
          runId,
          threadId: "thread_pg_live",
          threadTitle: "试跑对话",
          status: "succeeded",
          createdAt: now,
          updatedAt: now,
          agentDefinitionId: definition.id,
          agentRevisionId: revisions[0]!.id,
          origin: "playground",
          attemptCount: 1,
          durationMs: 1850,
          modelCalls: 1,
          toolCalls: 1,
          failedToolCalls: 0,
          errorCount: 0,
          usage: {
            inputTokens: 1420,
            outputTokens: 380,
            cacheReadTokens: 0,
            generationDurationMs: 1500,
          },
          attempts: [],
        },
        timeline: {
          records: [
            {
              id: `rec_${turn}_think`,
              sequence: 1,
              endSequence: 1,
              kind: "reasoning",
              event: "reasoning",
              summary: "先核对公文格式与值班要点",
              status: "completed",
              startedAt: now,
            },
            {
              id: `rec_${turn}_tool`,
              sequence: 2,
              endSequence: 2,
              kind: "tool",
              event: "tool",
              summary: "http__policy_search",
              status: "completed",
              startedAt: now,
              detail: {
                toolName: "http__policy_search",
                arguments: { q: "元旦值班" },
                result: "命中 3 条现行规范",
              },
            },
            {
              id: `rec_${turn}_reply`,
              sequence: 3,
              endSequence: 3,
              kind: "assistant",
              event: "assistant",
              summary: reply,
              status: "completed",
              startedAt: now,
              detail: { text: reply },
            },
          ],
          stats: {
            eventCount: 3,
            recordCount: 3,
            modelSteps: 1,
            toolCalls: 1,
            failedToolCalls: 0,
            errors: 0,
          },
        },
      });
    }
    if (pathname === "/v1/admin/control/evaluation-suites") {
      return ok({ canCreate: true, items: [] });
    }
    return ok({ items: [] });
  });

  return {
    savedPayloads,
    playgroundRequests,
    setForceConflict: (value: boolean) => {
      forceSaveConflict = value;
    },
  };
}

test("Agent 卡片列表、共用顶栏、左配置右试跑自动存草稿续聊、折叠草稿与未保存离开确认", async ({
  page,
}) => {
  const state = await setupWorkspaceMocks(page);

  // 1. 卡片列表：含简介、待发布草稿、用户端标记；不含建议问题；未停用不含已停用与已撤销
  await page.goto("/admin/agent-definitions");
  await expect(page.locator(".agent-card")).toHaveCount(1);
  const gwCard = page.locator(".agent-card", { hasText: "公文写作与政策合规审查助手" });
  await expect(gwCard).toContainText("用户端使用中");
  await expect(gwCard).toContainText("第 7 版");
  await expect(gwCard).toContainText("第 8 版");
  await expect(gwCard).not.toContainText("起草一份元旦值班与应急联络通知");

  await page.locator(".agent-filter-pill", { hasText: "已停用" }).click();
  await expect(page.locator(".agent-card", { hasText: "旧版值班播报助手" })).toBeVisible();
  await page.locator(".agent-filter-pill", { hasText: "已撤销" }).click();
  const revokedCard = page.locator(".agent-card", { hasText: "大额退款审核助手" });
  await expect(revokedCard).toBeVisible();
  await expect(revokedCard.getByRole("button", { name: "恢复" })).toHaveCount(0);
  await page.locator(".agent-filter-pill", { hasText: "未停用" }).click();

  // 2. 进入详情：1280×800 下关键按钮和输入框都在首屏，整页无横向滚动条
  await page.setViewportSize({ width: 1280, height: 800 });
  await gwCard.click();
  await expect(page.locator(".agent-workspace-bar")).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText(["配置", "评测", "运行记录", "发布与交付"]);
  await expect(
    page.locator(".agent-workspace-bar").getByRole("button", { name: "保存", exact: true }),
  ).toBeInViewport();
  await expect(page.locator(".agent-chat-inbox textarea")).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // 3. 顶栏版本菜单折叠未评测的中间草稿 6，保留已评测草稿 5
  await page.locator(".agent-ebar-versions button").first().click();
  const verMenu = page.locator(".agent-ver-menu");
  await expect(verMenu).toContainText("第 8 版");
  await expect(verMenu).toContainText("第 7 版");
  await expect(verMenu).toContainText("第 5 版");
  await expect(verMenu).not.toContainText("第 6 版");
  await expect(verMenu.locator(".admin-dropdown-fold-toggle")).toBeVisible();
  // 切到第 7 版线上：进入同一布局的只读模式
  await verMenu.locator(".admin-dropdown-option", { hasText: "第 7 版" }).click();
  await expect(page.locator(".agent-ro-banner")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Agent 指令" })).toHaveAttribute("readonly", "");
  // 切回第 8 版草稿继续编辑
  await page.locator(".agent-ebar-versions button").first().click();
  await page.locator(".agent-ver-menu .admin-dropdown-option", { hasText: "第 8 版" }).click();
  await expect(page.locator(".agent-ro-banner")).toHaveCount(0);

  // 4. 修改指令 -> 右侧提示将先存草稿跑第 9 版 -> 发送自动存草稿并运行 -> 续聊复用 threadId
  await page
    .getByRole("textbox", { name: "Agent 指令" })
    .fill("1. 按公文规范起草，引用政策必须写全称和文号。\n2. 补充附件清单。");
  await expect(page.locator(".agent-runs-as").first()).toContainText("第 9 版");
  await page.locator(".agent-chat-inbox textarea").fill("起草一份元旦值班通知");
  await page.getByRole("button", { name: "发送", exact: true }).click();

  await expect(page.locator(".agent-chat-msgs")).toContainText(
    "已起草《元旦值班与应急联络通知》初稿",
  );
  await expect(
    page.locator(".agent-step-desc", { hasText: "元旦值班 → 命中 3 条现行规范" }),
  ).toBeVisible();
  expect(state.savedPayloads).toHaveLength(1);
  expect(state.playgroundRequests).toHaveLength(1);

  // 无改动续聊：不再新增草稿，复用 threadId
  await page.locator(".agent-chat-inbox textarea").fill("加上带班领导电话");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".agent-chat-msgs")).toContainText("已按要求补充值班带班领导电话");
  expect(state.savedPayloads).toHaveLength(1);
  expect(state.playgroundRequests).toHaveLength(2);
  expect((state.playgroundRequests[1] as { threadId?: string }).threadId).toBe("thread_pg_live");

  // 切到「评测」与「发布与交付」再切回「配置」，试跑对话完整保留
  await page.getByRole("tab", { name: "评测" }).click();
  await page.getByRole("tab", { name: "发布与交付" }).click();
  await page.getByRole("tab", { name: "配置" }).click();
  await expect(page.locator(".agent-chat-msgs")).toContainText("已按要求补充值班带班领导电话");

  // 5. 他人先改过（409）：提示冲突，不发送试跑
  state.setForceConflict(true);
  await page.getByRole("textbox", { name: "显示名称" }).fill("并发冲突修改名");
  await page.locator(".agent-chat-inbox textarea").fill("这条不应发出");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.locator(".agent-chat-alert")).toBeVisible();
  expect(state.playgroundRequests).toHaveLength(2);

  // 6. 有未保存改动时，页内返回与浏览器后退都走同一个离开确认
  await page.getByRole("button", { name: "返回 Agent 列表" }).click();
  await expect(page.getByRole("dialog")).toContainText("有未保存的改动");
  await page.getByRole("button", { name: "继续编辑" }).click();
  await expect(page.getByRole("textbox", { name: "显示名称" })).toHaveValue("并发冲突修改名");

  // 浏览器后退：先弹确认，取消留在详情且保留未保存编辑
  await page.goBack();
  await expect(page.getByRole("dialog")).toContainText("有未保存的改动");
  await page.getByRole("button", { name: "继续编辑" }).click();
  await expect(page).toHaveURL(/\/agent-definitions\/agent_policy_writer/u);
  await expect(page.getByRole("textbox", { name: "显示名称" })).toHaveValue("并发冲突修改名");

  // 切换到深色 + 英文验证核心界面无异常
  await chooseTheme(page, "dark");
  await chooseLanguage(page, "English");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("tab")).toHaveText([
    "Configuration",
    "Evaluations",
    "Publish & deliver",
  ]);

  // 再次浏览器后退并确认放弃离开，回到列表页
  await page.goBack();
  await expect(page.getByRole("dialog")).toContainText("Unsaved changes");
  await page.getByRole("button", { name: "Discard & leave" }).click();
  await expect(page).toHaveURL(/\/agent-definitions$/u);
});
