import { copyFileSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

// 用户端的下载、超限附件、断网、停止、恢复与定时任务状态。API 全部由夹具应答。

const now = "2026-12-23T03:30:00.000Z";
const thread = {
  id: "thread_states",
  title: "冬季消防安全隐患排查请示",
  status: "active",
  createdAt: now,
  updatedAt: now,
};
const baseRun = { id: "run_states", threadId: thread.id, createdAt: now, updatedAt: now };
const artifact = {
  id: "artifact_states",
  name: "冬季消防安全隐患排查请示.docx",
  resourceVersionId: "version_states",
  status: "published",
  createdAt: now,
  updatedAt: now,
};

let storage: Server;
let storageOrigin: string;

test.beforeAll(async () => {
  // 独立源加 Content-Disposition，对应对象存储的预签名地址。
  storage = createServer((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment; filename*=UTF-8''%E8%AF%B7%E7%A4%BA.docx",
    });
    response.end("docx");
  });
  await new Promise<void>((resolve) => storage.listen(0, "127.0.0.1", resolve));
  const address = storage.address();
  if (address === null || typeof address === "string") throw new Error("下载夹具未监听");
  storageOrigin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => storage.close(resolve));
});

async function screenshot(page: Page, info: TestInfo, name: string): Promise<void> {
  const path = info.outputPath(name);
  await page.screenshot({ path, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(path, join(exportDir, name));
  }
}

async function mockWorkspace(
  page: Page,
  options: {
    readonly status: "running" | "succeeded" | "cancelled";
    readonly delayStream?: boolean;
  },
) {
  const state = {
    offline: false,
    submissions: 0,
    feedback: null as Record<string, unknown> | null,
    feedbackWrites: [] as unknown[],
    failFeedback: false,
    releaseUpload: undefined as (() => void) | undefined,
  };
  const run = { ...baseRun, status: options.status };
  await page.addInitScript(() => {
    localStorage.setItem(
      "hoox.auth-session.v2",
      JSON.stringify({
        accessToken: "workspace-mock-token",
        expiresAt: "2099-12-31T23:59:59.000Z",
        profile: { id: "user_fixture", displayName: "林知行", email: "lin@example.invalid" },
      }),
    );
  });
  await page.route("**/api/**", async (route) => {
    if (state.offline) return route.abort("internetdisconnected");
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
    const base = `/api/v1/threads/${thread.id}`;
    if (route.request().method() === "POST" && pathname === `${base}/inputs`) {
      state.submissions += 1;
      return data({
        receiptId: "receipt_states",
        inputSequence: 2,
        requestedMode: "auto",
        disposition: "queued",
        createdAt: now,
        updatedAt: now,
      });
    }
    if (pathname === "/api/v1/resources/uploads") {
      // 挂起到测试放行，再以失败结束。
      await new Promise<void>((resolve) => {
        state.releaseUpload = resolve;
      });
      return route.abort("connectionreset");
    }
    if (pathname === `${base}/runs/${run.id}/feedback`) {
      if (route.request().method() === "PUT") {
        if (state.failFeedback) {
          return route.fulfill({
            status: 503,
            json: { error: { code: "DEPENDENCY_UNAVAILABLE", message: "x", retryable: true } },
          });
        }
        const body = route.request().postDataJSON();
        state.feedbackWrites.push(body);
        state.feedback = {
          runId: run.id,
          revisionId: "revision_states",
          userId: "user_fixture",
          ...body,
          createdAt: now,
          updatedAt: now,
        };
      }
      return data({ feedback: state.feedback });
    }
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
        teams: false,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      },
      "/api/v1/auth/me": {
        id: "user_fixture",
        displayName: "林知行",
        email: "lin@example.invalid",
        canAccessAdmin: false,
      },
      "/api/v1/me/teams": { items: [] },
      "/api/v1/me/team-invitations": { items: [], nextCursor: null },
      "/api/v1/me/history-files": { items: [], range: {}, hasOlder: false },
      "/api/v1/threads": { items: [thread] },
      "/api/v1/automations": {
        items: ["waiting", "executing"].map((id) => ({
          id,
          tenantId: "tenant_1",
          ownerUserId: "user_fixture",
          sourceThreadId: thread.id,
          targetThreadId: thread.id,
          name: id === "waiting" ? "政务值班简报提醒" : "每日项目摘要",
          instruction: "汇总当天事项",
          timezone: "UTC",
          status: id === "waiting" ? "active" : "completed",
          executing: id === "executing",
          overlapPolicy: "coalesce",
          ...(id === "waiting" ? { nextRunAt: "2099-01-01T00:00:00.000Z" } : {}),
          currentRevision: 1,
          createdAt: now,
          updatedAt: now,
        })),
      },
      [base]: thread,
      [`${base}/runs`]: { items: [run] },
      [`${base}/runs/${run.id}`]: run,
      [`${base}/context`]: {
        items: [
          { sequence: 1, role: "user", text: "请起草请示", createdAt: now, runId: run.id },
          ...(options.status === "cancelled"
            ? [
                {
                  sequence: 2,
                  role: "runtime",
                  text: "运行已取消。",
                  createdAt: now,
                  runId: run.id,
                },
              ]
            : []),
        ],
        hasMore: false,
      },
      [`${base}/continuity`]: { queueDepth: 0, contextSequence: 1, compactionWindow: 0 },
      [`${base}/runs/${run.id}/artifacts`]: { items: [artifact] },
      [`${base}/runs/${run.id}/artifacts/${artifact.id}/download`]: {
        url: `${storageOrigin}/request.docx`,
      },
    };
    if (pathname in fixed) return data(fixed[pathname]);
    if (pathname === `${base}/runs/${run.id}/events/stream`) {
      if (options.delayStream) await new Promise((resolve) => setTimeout(resolve, 20_000));
      const settled = options.status !== "running";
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
    download: `下载 ${artifact.name}`,
    tooLarge: "「oversized.bin」超过单个文件 16 MB 的上限，未添加。",
    offline: "网络已断开，恢复后会自动继续",
    neutral: "正在处理…",
    stopped: "已停止",
    scheduled: "定时任务",
    enabled: "已启用",
    running: "运行中",
    openNavigation: "打开会话导航",
    send: "发送任务",
    uploading: "正在上传附件…",
    uploadFailed: "附件没有上传成功，消息未发送。",
    helpful: "有帮助",
    markedHelpful: "已评有帮助",
    changeToUnhelpful: "改评为没帮助",
    saved: "评价已保存",
    saveError: "反馈没有保存成功，请重试。",
    note: "反馈附言",
    saveNote: "保存附言",
  },
  "en-US": {
    download: `Download ${artifact.name}`,
    tooLarge: '"oversized.bin" is over the 16 MB per-file limit and wasn\'t added.',
    offline: "You're offline. This will continue when you reconnect.",
    neutral: "Working on it…",
    stopped: "Stopped",
    scheduled: "Scheduled tasks",
    enabled: "Scheduled",
    running: "Running",
    openNavigation: "Open conversation navigation",
    send: "Send task",
    uploading: "Uploading attachments…",
    uploadFailed: "The attachments didn't upload, so nothing was sent.",
    helpful: "Helpful",
    markedHelpful: "Marked helpful",
    changeToUnhelpful: "Change to unhelpful",
    saved: "Rating saved",
    saveError: "Your feedback wasn't saved. Try again.",
    note: "Feedback note",
    saveNote: "Save note",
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
      const path = `/app/threads/${thread.id}`;
      const shot = (page: Page, info: TestInfo, name: string) =>
        screenshot(page, info, `${name}-${locale}-${device}.png`);

      test("附件上传期间发送按钮忙碌，失败后保留草稿并说明原因", async ({ page }, info) => {
        const state = await mockWorkspace(page, { status: "succeeded" });
        await page.goto(path);
        await page.locator('.composer input[type="file"]').setInputFiles({
          name: "large.bin",
          mimeType: "application/octet-stream",
          buffer: Buffer.alloc(1024),
        });
        await page.locator("#agent-request").fill("请归纳这些材料");
        await page.locator(".send-button").click();
        await expect(page.locator(".composer-uploading")).toHaveText(text.uploading);
        await expect(page.locator(".send-button")).toHaveAttribute("aria-busy", "true");
        await expect(page.locator(".send-button")).toBeDisabled();
        await shot(page, info, "upload-busy");
        await expect.poll(() => state.releaseUpload !== undefined).toBe(true);
        state.releaseUpload?.();
        await expect(page.locator(".composer-rejected")).toContainText(text.uploadFailed);
        await expect(page.locator("#agent-request")).toHaveValue("请归纳这些材料");
        await expect(page.locator(".composer-files")).toContainText("large.bin");
        await expect(page.locator(".send-button")).toBeEnabled();
        expect(state.submissions).toBe(0);
        await shot(page, info, "upload-failed");
      });

      test("点赞立即保存，附言更新同一条反馈，失败时按钮恢复", async ({ page }, info) => {
        const state = await mockWorkspace(page, { status: "succeeded" });
        await page.goto(path);
        const bar = page.locator(".run-feedback");
        await bar.getByRole("button", { name: text.helpful, exact: true }).click();
        await expect(bar.locator(".rf-panel-title")).toContainText(text.saved);
        expect(state.feedbackWrites).toEqual([{ rating: "up" }]);
        await bar.scrollIntoViewIfNeeded();
        await shot(page, info, "feedback-saved");
        await page.reload();
        await expect(
          bar.getByRole("button", { name: text.markedHelpful, exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await bar.getByRole("button", { name: text.markedHelpful, exact: true }).click();
        await bar.getByRole("textbox", { name: text.note }).fill("note");
        await bar.getByRole("button", { name: text.saveNote }).click();
        await expect(bar.locator(".rf-comment-preview")).toContainText("note");
        expect(state.feedbackWrites).toEqual([{ rating: "up" }, { rating: "up", comment: "note" }]);
        state.failFeedback = true;
        const down = bar.getByRole("button", { name: text.changeToUnhelpful, exact: true });
        await down.click();
        await expect(bar.getByRole("alert")).toHaveText(text.saveError);
        await expect(down).toHaveAttribute("aria-pressed", "false");
        await expect(
          bar.getByRole("button", { name: text.markedHelpful, exact: true }),
        ).toHaveAttribute("aria-pressed", "true");
        await bar.scrollIntoViewIfNeeded();
        await shot(page, info, "feedback-failed");
      });

      test("下载触发 download 事件且不打开新窗口，超限附件在挂载时被拒绝", async ({
        page,
      }, info) => {
        await mockWorkspace(page, { status: "succeeded" });
        const popups: string[] = [];
        page.on("popup", (popup) => popups.push(popup.url()));
        await page.goto(path);
        const button = page.getByRole("button", { name: text.download });
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          device === "mobile" ? button.tap() : button.click(),
        ]);
        expect(download.suggestedFilename()).toBe("请示.docx");
        expect(popups).toEqual([]);
        expect(new URL(page.url()).pathname).toBe(path);

        await page.locator('input[type="file"]').setInputFiles({
          name: "oversized.bin",
          mimeType: "application/octet-stream",
          buffer: Buffer.alloc(16 * 1024 * 1024 + 1),
        });
        await expect(page.locator(".composer-rejected")).toHaveText(text.tooLarge);
        await expect(page.locator(".composer-file")).toHaveCount(0);
        await shot(page, info, "upload-limit");
      });

      test("断网时说明会自动继续，恢复后消失且不重复提交", async ({ context, page }, info) => {
        const state = await mockWorkspace(page, { status: "running" });
        await page.goto(path);
        const dock = page.locator(".run-progress-dock");
        await expect(dock).toContainText(text.neutral);
        await page.locator("#agent-request").fill("补充一条要求");
        await page.getByRole("button", { name: text.send }).click();
        await expect.poll(() => state.submissions).toBe(1);

        state.offline = true;
        await context.setOffline(true);
        await expect(dock).toContainText(text.offline);
        // 超过实时输出的报错阈值，确认不会另外弹出错误或改成失败。
        await page.waitForTimeout(4_000);
        await expect(page.locator(".error[role=alert]")).toHaveCount(0);
        await shot(page, info, "offline");

        state.offline = false;
        await context.setOffline(false);
        await expect(dock).not.toContainText(text.offline);
        await expect(dock).toContainText(text.neutral);
        await expect(page.locator(".error[role=alert]")).toHaveCount(0);
        expect(state.submissions).toBe(1);
      });

      test("刷新恢复阶段未知时使用中性说法", async ({ page }, info) => {
        await mockWorkspace(page, { status: "running", delayStream: true });
        await page.goto(path);
        await expect(page.locator(".run-progress-dock")).toContainText(text.neutral);
        await shot(page, info, "recovery");
      });

      test("停止状态只出现一处", async ({ page }, info) => {
        await mockWorkspace(page, { status: "cancelled" });
        await page.goto(path);
        const conversation = page.locator(".run-area");
        await expect(conversation.getByText(text.stopped, { exact: true })).toHaveCount(1);
        await expect(page.locator(".run-progress-dock")).toHaveCount(0);
        await expect(conversation).not.toContainText("运行已取消");
        await expect(conversation).not.toContainText("The run was stopped.");
        await shot(page, info, "stopped");
      });

      test("定时任务区分已启用与运行中，下拉框日期完整可见", async ({ page }, info) => {
        await mockWorkspace(page, { status: "succeeded" });
        await page.goto(path);
        if (device === "mobile") {
          await page.getByRole("button", { name: text.openNavigation }).click();
        }
        await page.getByRole("button", { name: text.scheduled, exact: true }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.locator(".automation-card-title span")).toHaveText([
          text.enabled,
          text.running,
        ]);
        await expect(dialog).not.toContainText("Sandbox");
        const option = await dialog
          .locator("select")
          .first()
          .evaluate((select: HTMLSelectElement) => select.selectedOptions[0]?.textContent ?? "");
        expect(option.indexOf("2026")).toBeLessThan(option.indexOf(thread.title));
        await shot(page, info, "scheduled");
      });
    });
  }
}
