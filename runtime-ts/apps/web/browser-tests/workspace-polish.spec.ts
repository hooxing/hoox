import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const team = {
  id: "tenant_fixture_team",
  displayName: "示例团队",
  role: "owner",
  joinedAt: "2026-11-27T00:00:00.000Z",
};
const date = "2026-11-27T00:00:00.000Z";
const runningThread = {
  id: "thread_running",
  title: "生成交付文件",
  status: "active",
  createdAt: date,
  updatedAt: date,
};
const cleanThread = { ...runningThread, id: "thread_clean", title: "另一条会话" };
const teamThread = {
  ...runningThread,
  id: "thread_team_new",
  title: "团队会话",
  tenantId: team.id,
};
const teamRun = {
  id: "run_team_new",
  threadId: teamThread.id,
  status: "succeeded",
  createdAt: date,
  updatedAt: date,
};
const running = {
  id: "run_running",
  threadId: runningThread.id,
  status: "running",
  createdAt: date,
  updatedAt: date,
};
const started = {
  eventId: "event_deliver",
  sequence: 0,
  occurredAt: date,
  kind: "agent_event",
  type: "tool.started",
  payload: {
    name: "write_file",
    callId: "file",
    presentation: { action: "write", title: "hello.md" },
  },
};

async function capture(page: Page, name: string): Promise<void> {
  if (process.env.HOOX_WORKSPACE_SCREENSHOTS !== "1") return;
  const out = resolve("temp/screenshots/workspace-polish");
  await mkdir(out, { recursive: true });
  await page.screenshot({ path: resolve(out, `${name}.png`), animations: "disabled" });
}

async function mockWorkspace(page: Page) {
  const requests: { path: string; tenant?: string }[] = [];
  const unexpected: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem(
      "hoox.auth-session.v2",
      JSON.stringify({
        accessToken: "workspace-mock-token",
        expiresAt: "2099-12-31T23:59:59.000Z",
        profile: { id: "user_fixture", displayName: "测试用户", email: "tester@example.invalid" },
      }),
    );
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const tenant = request.headers()["x-tenant-id"];
    requests.push({
      path: `${request.method()} ${pathname}`,
      ...(tenant === undefined ? {} : { tenant }),
    });
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
    switch (`${request.method()} ${pathname}`) {
      case "GET /api/v1/installation":
        return data({ initialized: true });
      case "GET /api/v1/public/branding":
        return data({});
      case "GET /api/v1/public/user-app":
        return data({
          enabled: true,
          agent: {
            id: "agent_default",
            displayName: "Hoox 默认助手",
            description: "",
            suggestedQuestions: [],
          },
        });
      case "GET /api/v1/public/user-app/features":
        return data({
          teams: true,
          personalization: true,
          cloudDrive: true,
          scheduledTasks: true,
          skillCenter: true,
        });
      case "GET /api/v1/auth/me":
        return data({
          id: "user_fixture",
          displayName: "测试用户",
          email: "tester@example.invalid",
          canAccessAdmin: false,
        });
      case "GET /api/v1/me/display-preferences":
        return data({ displayDetail: "milestones" });
      case "GET /api/v1/me/teams":
        return data({ items: [team] });
      case "GET /api/v1/me/team-capabilities":
        return data({
          creation: { canCreate: true },
          limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: null },
          emailInvitesAvailable: false,
        });
      case "GET /api/v1/me/team-invitations":
        return data({ items: [], nextCursor: null });
      case "GET /api/v1/me/history-files":
        return data({ items: [], range: {}, hasOlder: false });
      case "GET /api/v1/threads":
        return data({ items: tenant === team.id ? [] : [runningThread, cleanThread] });
      case "POST /api/v1/threads":
        return data(teamThread);
      case "POST /api/v1/threads/thread_team_new/inputs":
        return data({
          receiptId: "receipt_team",
          inputSequence: 1,
          requestedMode: "auto",
          disposition: "queued",
          queuedRun: teamRun,
        });
      case "GET /api/v1/threads/thread_team_new":
        return data(teamThread);
      case "GET /api/v1/threads/thread_running":
        return data(runningThread);
      case "GET /api/v1/threads/thread_running/runs":
        return data({ items: [running] });
      case "GET /api/v1/threads/thread_team_new/runs/run_team_new":
        return data(teamRun);
      case "GET /api/v1/threads/thread_running/runs/run_running":
        return data(running);
      case "GET /api/v1/threads/thread_team_new/context":
      case "GET /api/v1/threads/thread_clean/context":
      case "GET /api/v1/threads/thread_running/context":
        return data({ items: [], hasMore: false });
      case "GET /api/v1/threads/thread_team_new/continuity":
      case "GET /api/v1/threads/thread_clean/continuity":
      case "GET /api/v1/threads/thread_running/continuity":
        return data({ queueDepth: 0, contextSequence: 0, compactionWindow: 0 });
      case "GET /api/v1/threads/thread_team_new/runs/run_team_new/artifacts":
      case "GET /api/v1/threads/thread_running/runs/run_running/artifacts":
        return data({ items: [] });
      case "GET /api/v1/threads/thread_team_new/runs/run_team_new/feedback":
        return data({ feedback: null });
      case "GET /api/v1/threads/thread_running/runs/run_running/events/stream":
        return route.fulfill({
          contentType: "text/event-stream",
          body: `event: run-events\ndata: ${JSON.stringify({ run: running, page: { attemptId: "attempt_running", items: [started], hasMore: false } })}\n\nevent: end\ndata: {"reason":"settled"}\n\n`,
        });
      case "GET /api/v1/threads/thread_team_new/runs/run_team_new/events/stream":
        return route.fulfill({
          contentType: "text/event-stream",
          body: 'event: end\ndata: {"reason":"settled"}\n\n',
        });
      case "GET /api/v1/threads/thread_team_new/runs":
        return data({ items: [teamRun] });
      case "GET /api/v1/threads/thread_clean/runs":
        return data({ items: [] });
      default:
        unexpected.push(`${request.method()} ${pathname}`);
        return route.fulfill({ status: 500, json: { error: { code: "UNEXPECTED_MOCK_REQUEST" } } });
    }
  });
  await page.goto("/app");
  return { requests, unexpected };
}

test("云盘最近文件提供原对话回找指引", async ({ page }) => {
  const { unexpected } = await mockWorkspace(page);
  await page.getByRole("button", { name: "云盘", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "云盘" });
  await expect(dialog.getByText("最近还没有可用文件")).toBeVisible();
  await expect(dialog.getByText("在云盘找不到交付文件时，可回到原对话预览或下载。")).toBeVisible();
  await capture(page, "01-cloud-drive-guidance");
  expect(unexpected).toEqual([]);
});

test("切换会话清除上一会话的文件活动和快速恢复占位", async ({ page }) => {
  const { unexpected } = await mockWorkspace(page);
  await page.getByRole("button", { name: runningThread.title, exact: true }).click();
  await expect(page).toHaveURL(/\/app\/threads\/thread_running$/u);
  await expect(page.locator(".run-progress-primary").getByText("正在编写内容")).toBeVisible();
  await page.getByRole("button", { name: cleanThread.title, exact: true }).click();
  await expect(page).toHaveURL(/\/app\/threads\/thread_clean$/u);
  await expect(page.getByRole("heading", { name: cleanThread.title })).toBeVisible();
  await expect(page.getByText("从一个明确的目标开始")).toHaveCount(0);
  await expect(page.locator(".conversation-empty")).toHaveCount(0);
  await expect(page.getByText("正在编写内容")).toHaveCount(0);
  await expect(page.getByText("正在恢复最新运行…")).toHaveCount(0);
  await capture(page, "02-switch-thread-clean");
  await page.reload();
  await expect(page.getByRole("heading", { name: cleanThread.title })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/app\/threads\/thread_running$/u);
  await page.goBack();
  await expect(page).toHaveURL(/\/app$/u);
  await expect(page.getByRole("heading", { name: cleanThread.title })).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test("欢迎区不展示创建到选择器，通过侧栏团队新增对话入口在团队空间创建会话", async ({ page }) => {
  const { requests, unexpected } = await mockWorkspace(page);
  await page.getByRole("button", { name: "新建会话" }).click();
  await expect(page.getByLabel("创建到")).toHaveCount(0);
  await expect(page.getByText("描述任务后会自动创建会话")).toHaveCount(0);
  await page.getByRole("button", { name: `在「${team.displayName}」新建对话` }).click();
  await expect(page.getByText(`当前将在「${team.displayName}」中创建新会话`)).toBeVisible();
  await capture(page, "03-team-destination");
  await page.getByRole("textbox", { name: "发送给 Hoox 的任务" }).fill(teamThread.title);
  await page.getByRole("button", { name: "发送任务", exact: true }).click();
  await expect(page.getByRole("heading", { name: teamThread.title })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/threads\/thread_team_new\?team=tenant_fixture_team$/u);
  expect(requests.filter((request) => request.path.startsWith("POST "))).toEqual([
    { path: "POST /api/v1/threads", tenant: team.id },
    { path: "POST /api/v1/threads/thread_team_new/inputs", tenant: team.id },
  ]);
  expect(unexpected).toEqual([]);
});

test("已有消息会话不渲染空状态且不显示 Agent 名称，回答反馈支持点按展开附言、提交与撤销", async ({
  page,
}) => {
  const savedThread = {
    id: "thread_margin_review",
    title: "Q3 华东渠道毛利复盘",
    status: "active",
    agentDefinitionId: "agent_default",
    createdAt: date,
    updatedAt: date,
  };
  const savedRun = {
    id: "run_margin_review",
    threadId: savedThread.id,
    status: "succeeded",
    createdAt: date,
    updatedAt: date,
  };
  let storedFeedback: {
    runId: string;
    revisionId: string;
    userId: string;
    rating: "up" | "down";
    comment?: string;
    createdAt: string;
    updatedAt: string;
  } | null = null;
  await page.addInitScript(() => {
    localStorage.setItem(
      "hoox.auth-session.v2",
      JSON.stringify({
        accessToken: "workspace-mock-token",
        expiresAt: "2099-12-31T23:59:59.000Z",
        profile: { id: "user_fixture", displayName: "林知行", email: "linzhixing@example.com" },
      }),
    );
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
    switch (`${request.method()} ${pathname}`) {
      case "GET /api/v1/installation":
        return data({ initialized: true });
      case "GET /api/v1/public/branding":
        return data({});
      case "GET /api/v1/public/user-app":
        return data({
          enabled: true,
          agent: {
            id: "agent_default",
            displayName: "Hoox 默认 Agent",
            description: "Hoox 默认 Agent",
            suggestedQuestions: ["梳理本季度华东渠道的费用率与毛利变动"],
          },
        });
      case "GET /api/v1/auth/me":
        return data({
          id: "user_fixture",
          displayName: "林知行",
          email: "linzhixing@example.com",
          canAccessAdmin: false,
        });
      case "GET /api/v1/me/teams":
        return data({ items: [] });
      case "GET /api/v1/threads":
        return data({ items: [savedThread] });
      case "GET /api/v1/threads/thread_margin_review":
        return data(savedThread);
      case "GET /api/v1/threads/thread_margin_review/runs":
        return data({ items: [savedRun] });
      case "GET /api/v1/threads/thread_margin_review/runs/run_margin_review":
        return data(savedRun);
      case "GET /api/v1/threads/thread_margin_review/context":
        return data({
          items: [
            {
              sequence: 1,
              role: "user",
              runId: savedRun.id,
              text: "帮我梳理 Q3 华东区渠道毛利下滑的主要原因。",
              createdAt: date,
            },
            {
              sequence: 2,
              role: "assistant",
              runId: savedRun.id,
              phase: "final_answer",
              text: "华东区 Q3 整体毛利率环比下降 2.4 个百分点，主要来自暑期返利阶梯触发与冷链仓配费上调。",
              createdAt: date,
            },
          ],
          hasMore: false,
        });
      case "GET /api/v1/threads/thread_margin_review/continuity":
        return data({ queueDepth: 0, contextSequence: 2, compactionWindow: 0 });
      case "GET /api/v1/threads/thread_margin_review/runs/run_margin_review/artifacts":
        return data({ items: [] });
      case "GET /api/v1/threads/thread_margin_review/runs/run_margin_review/events":
        return data({ attemptId: "attempt_margin", items: [], hasMore: false });
      case "GET /api/v1/threads/thread_margin_review/runs/run_margin_review/feedback":
        return data({ feedback: storedFeedback });
      case "PUT /api/v1/threads/thread_margin_review/runs/run_margin_review/feedback": {
        const body = request.postDataJSON() as { rating: "up" | "down"; comment?: string };
        storedFeedback = {
          runId: savedRun.id,
          revisionId: "rev_1",
          userId: "user_fixture",
          rating: body.rating,
          ...(body.comment ? { comment: body.comment } : {}),
          createdAt: date,
          updatedAt: date,
        };
        return data({ feedback: storedFeedback });
      }
      case "DELETE /api/v1/threads/thread_margin_review/runs/run_margin_review/feedback":
        storedFeedback = null;
        return data({ feedback: null });
      default:
        return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
    }
  });
  await page.goto("/app/threads/thread_margin_review");
  await expect(page.getByRole("heading", { name: savedThread.title })).toBeVisible();
  await expect(page.locator(".conversation-empty")).toHaveCount(0);
  await expect(page.getByText("Hoox 默认 Agent")).toHaveCount(0);

  const feedback = page.locator("fieldset.run-feedback");
  await expect(feedback).toHaveAttribute("data-state", "default");
  await expect(feedback.locator("button")).toHaveCount(2);

  await feedback.getByRole("button", { name: "没帮助" }).click();
  await expect(feedback).toHaveAttribute("data-state", "expanded");
  await feedback
    .getByRole("textbox", { name: "反馈附言" })
    .fill("建议补充华东各渠道冷链临采溢价拆分明细。");
  await feedback.getByRole("button", { name: "保存附言" }).click();
  await expect(feedback).toHaveAttribute("data-state", "submitted");
  await expect(feedback.getByText("感谢反馈")).toBeVisible();

  await feedback.getByRole("button", { name: "撤销" }).click();
  await expect(feedback).toHaveAttribute("data-state", "default");
  await expect(feedback.getByText("感谢反馈")).toHaveCount(0);
});
