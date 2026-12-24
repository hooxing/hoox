import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

// 云盘满额提示、多团队切换，以及运行中追加输入的状态。API 全部由夹具应答。

const now = "2026-12-23T03:30:00.000Z";
const later = "2026-12-23T03:31:00.000Z";
const personal = {
  id: "thread_shared",
  title: "学习贯彻通知改稿",
  status: "active",
  createdAt: now,
  updatedAt: now,
};
const teams = [
  { id: "tenant_one", displayName: "市直机关公文工作组", role: "member", joinedAt: now },
  { id: "tenant_two", displayName: "政务服务协同办公组", role: "member", joinedAt: now },
];
const historyFile = {
  threadId: personal.id,
  taskName: personal.title,
  resourceId: "resource_drive",
  versionId: "version_drive",
  name: "办件数据汇总.docx",
  entryName: "办件数据汇总.docx",
  path: "/resources/resource_drive/version_drive/办件数据汇总.docx",
  mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  sizeBytes: 2048,
  attachedAt: now,
};
const firstRequest = "请把第二部分改得更简洁";
const appended = "并在附注后补充施行日期";

async function screenshot(page: Page, info: TestInfo, name: string): Promise<void> {
  const path = info.outputPath(name);
  await page.screenshot({ path, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(path, join(exportDir, name));
  }
}

async function mockWorkspace(page: Page) {
  // phase：追加前只有已完成的上一轮；提交后服务端过一会儿才出现新 Run，最后回复完成。
  const state = { phase: "before" as "before" | "submitted" | "replying" | "done" };
  await page.addInitScript(() => {
    localStorage.setItem(
      "hoox.auth-session.v2",
      JSON.stringify({
        accessToken: "workspace-mock-token",
        expiresAt: "2099-12-31T23:59:59.000Z",
        profile: { id: "user_fixture", displayName: "林知远", email: "lin@example.invalid" },
      }),
    );
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const tenant = request.headers()["x-tenant-id"];
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
    const base = `/api/v1/threads/${personal.id}`;
    const previousRun = {
      id: "run_previous",
      threadId: personal.id,
      status: "succeeded",
      createdAt: now,
      updatedAt: now,
    };
    const nextRun = {
      id: "run_next",
      threadId: personal.id,
      status: state.phase === "done" ? "succeeded" : "running",
      createdAt: later,
      updatedAt: later,
    };
    const run = state.phase === "before" || state.phase === "submitted" ? previousRun : nextRun;
    const message = (sequence: number, role: string, text: string, runId: string) => ({
      sequence,
      role,
      text,
      runId,
      createdAt: later,
    });
    const context = [message(1, "user", "请起草通知", previousRun.id)];
    if (run === nextRun) {
      context.push(
        message(2, "user", firstRequest, nextRun.id),
        message(3, "user", appended, nextRun.id),
      );
    }
    if (state.phase === "done") {
      context.push(message(4, "assistant", "两处修改都已完成。", nextRun.id));
    }
    const receipt = {
      receiptId: "receipt_append",
      inputSequence: 3,
      requestedMode: "auto",
      disposition: "pending_steer",
      createdAt: later,
      updatedAt: later,
    };
    if (request.method() === "POST" && pathname === `${base}/inputs`) {
      state.phase = "submitted";
      return data(receipt);
    }
    const teamThread = tenant === undefined ? undefined : teams.find((team) => team.id === tenant);
    const fixed: Record<string, unknown> = {
      "/api/v1/installation": { initialized: true },
      "/api/v1/public/branding": {},
      "/api/v1/public/user-app": {
        enabled: true,
        agent: {
          id: "agent_default",
          displayName: "Hoox",
          description: "",
          suggestedQuestions: [],
        },
      },
      "/api/v1/public/user-app/features": {
        teams: true,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      },
      "/api/v1/auth/me": {
        id: "user_fixture",
        displayName: "林知远",
        email: "lin@example.invalid",
        canAccessAdmin: false,
      },
      "/api/v1/me/teams": { items: teams },
      "/api/v1/me/team-invitations": { items: [], nextCursor: null },
      "/api/v1/me/history-files": {
        items: [
          {
            threadId: personal.id,
            name: personal.title,
            createdAt: now,
            lastFileAt: now,
            fileCount: 1,
            files: [historyFile],
          },
        ],
        range: {},
        hasMore: false,
        hasOlder: false,
      },
      "/api/v1/threads": {
        items: teamThread
          ? [{ ...personal, id: `thread_${teamThread.id}`, title: `${teamThread.displayName}对话` }]
          : [personal],
      },
      [base]: personal,
      [`${base}/runs`]: { items: [run] },
      [`${base}/runs/${run.id}`]: run,
      [`${base}/context`]: { items: context, hasMore: false },
      [`${base}/continuity`]: { queueDepth: 0, contextSequence: 1, compactionWindow: 0 },
      [`${base}/runs/${run.id}/artifacts`]: { items: [] },
      [`${base}/runs/${run.id}/feedback`]: { feedback: null },
      [`${base}/runs/${previousRun.id}/feedback`]: { feedback: null },
      [`${base}/runs/${previousRun.id}/artifacts`]: { items: [] },
      [`${base}/inputs/${receipt.receiptId}`]: receipt,
    };
    if (pathname in fixed) return data(fixed[pathname]);
    if (pathname === `${base}/runs/${run.id}/events/stream`) {
      const settled = run.status !== "running";
      if (!settled) await new Promise((resolve) => setTimeout(resolve, 300));
      return route.fulfill({
        contentType: "text/event-stream",
        body: `event: run-events\ndata: ${JSON.stringify({ run, page: { attemptId: "att_1", items: [], hasMore: false } })}\n\nevent: end\ndata: ${JSON.stringify({ reason: settled ? "settled" : "renew" })}\n\n`,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  return state;
}

const copy = {
  "zh-CN": {
    send: "发送任务",
    completed: "已完成",
    processing: "正在处理…",
    pending: "当前步骤完成后处理",
    merged: "已并入本次任务",
    openNavigation: "打开会话导航",
    switchTeam: "切换团队",
    drive: "云盘",
    add: `加入当前输入 ${historyFile.entryName}`,
    full: "每条消息最多 20 个附件，超出的 1 个未添加。",
  },
  "en-US": {
    send: "Send task",
    completed: "Completed",
    processing: "Working on it…",
    pending: "Will be handled after the current step",
    merged: "Added to this task",
    openNavigation: "Open conversation navigation",
    switchTeam: "Switch team",
    drive: "Drive",
    add: `Add ${historyFile.entryName} to your message`,
    full: "Up to 20 attachments per message. Not added: 1.",
  },
} as const;

const viewports = {
  desktop: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
} as const;

for (const [locale, text] of Object.entries(copy)) {
  for (const [device, settings] of Object.entries(viewports)) {
    test.describe(`${locale} ${device}`, () => {
      test.use({ locale, ...settings });
      const path = `/app/threads/${personal.id}`;
      const shot = (page: Page, info: TestInfo, name: string) =>
        screenshot(page, info, `${name}-${locale}-${device}.png`);
      const openNavigation = async (page: Page) => {
        if (device === "mobile") {
          await page.getByRole("button", { name: text.openNavigation }).click();
        }
      };

      test("追加输入在回复到达前不显示已完成，并入后有标记", async ({ page }, info) => {
        const state = await mockWorkspace(page);
        await page.goto(path);
        const dock = page.locator(".run-progress-dock");
        await expect(dock).toContainText(text.completed);
        await page.locator("#agent-request").fill(appended);
        await page.getByRole("button", { name: text.send }).click();
        await expect(dock).toContainText(text.processing);
        await expect(dock).not.toContainText(text.completed);
        await shot(page, info, "append-pending");

        state.phase = "replying";
        const merged = page.locator(".user-request", { hasText: appended });
        await expect(merged).toContainText(text.merged);
        await expect(page.locator(".user-request", { hasText: firstRequest })).not.toContainText(
          text.merged,
        );
        await expect(dock).not.toContainText(text.completed);
        await shot(page, info, "append-merged");

        state.phase = "done";
        await expect(page.locator(".run-area")).toContainText("两处修改都已完成。");
        await expect(dock).toContainText(text.completed);
        await expect(merged).toContainText(text.merged);
      });

      test("多个团队时可从团队名旁切换", async ({ page }, info) => {
        await mockWorkspace(page);
        await page.goto(path);
        await openNavigation(page);
        const sidebar = page.locator(".team-sidebar-section");
        await expect(sidebar).toContainText(teams[0]?.displayName ?? "");
        await sidebar.getByRole("button", { name: text.switchTeam }).click();
        await expect(sidebar.locator(".team-switch-option")).toHaveCount(2);
        await shot(page, info, "team-switch-list");
        await sidebar.locator(".team-switch-option").nth(1).click();
        await expect(sidebar.locator(".team-switch-option")).toHaveCount(0);
        await expect(sidebar.locator(".team-sidebar-name")).toHaveText(teams[1]?.displayName ?? "");
        await shot(page, info, "team-switched");
      });

      test("云盘选择时附件已满会说明原因", async ({ page }, info) => {
        await mockWorkspace(page);
        await page.goto(path);
        await page.locator('input[type="file"]').setInputFiles(
          Array.from({ length: 20 }, (_, index) => ({
            name: `附件-${index}.txt`,
            mimeType: "text/plain",
            buffer: Buffer.from("x"),
          })),
        );
        await openNavigation(page);
        await page.getByRole("button", { name: text.drive, exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: text.add }).click();
        await expect(dialog.getByRole("alert")).toHaveText(text.full);
        await shot(page, info, "drive-full");
      });
    });
  }
}
