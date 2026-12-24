import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

// 手机体验回归：云盘长文件名、交付时间、中文粗体、发布入口与定时任务卡片。API 全部由夹具应答。

const now = "2026-12-23T03:30:00.000Z";
const thread = {
  id: "thread_mobile",
  title: "国办发〔2025〕24号_窗口学习材料",
  status: "active",
  createdAt: now,
  updatedAt: now,
};
const run = {
  id: "run_mobile",
  threadId: thread.id,
  status: "succeeded",
  createdAt: now,
  updatedAt: now,
};
const fileName = "国办发〔2025〕24号_高效办成一件事常态化推进机制的意见与经费预算明细表.txt";
const historyFile = {
  threadId: thread.id,
  taskName: thread.title,
  resourceId: "resource_drive",
  versionId: "version_drive",
  name: fileName,
  entryName: fileName,
  path: `/resources/resource_drive/version_drive/${fileName}`,
  mediaType: "text/plain",
  sizeBytes: 2048,
  attachedAt: now,
};
const artifact = {
  id: "artifact_mobile",
  name: "政务服务座谈会通知.docx",
  resourceVersionId: "version_mobile",
  sizeBytes: 38_912,
  status: "published",
  createdAt: now,
  updatedAt: now,
};
const task = {
  id: "automation_mobile",
  tenantId: "tenant_personal",
  ownerUserId: "user_fixture",
  sourceThreadId: thread.id,
  targetThreadId: thread.id,
  name: "下班前会议与学习材料核对提醒",
  instruction: "核对当天会议与学习材料",
  timezone: "Asia/Shanghai",
  status: "completed",
  executing: false,
  overlapPolicy: "coalesce",
  nextRunAt: "2026-12-24T02:02:00.000Z",
  currentRevision: 1,
  createdAt: now,
  updatedAt: now,
};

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
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
    const base = `/api/v1/threads/${thread.id}`;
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
      "/api/v1/me/teams": {
        items: [{ id: "tenant_one", displayName: "公文工作组", role: "member", joinedAt: now }],
      },
      "/api/v1/me/team-invitations": { items: [], nextCursor: null },
      "/api/v1/me/history-files": {
        items: [
          {
            threadId: thread.id,
            name: thread.title,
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
      "/api/v1/automations": { items: [task] },
      "/api/v1/threads": { items: [thread] },
      [base]: thread,
      [`${base}/runs`]: { items: [run] },
      [`${base}/runs/${run.id}`]: run,
      [`${base}/context`]: {
        items: [
          { sequence: 1, role: "user", text: "请起草通知", createdAt: now, runId: run.id },
          {
            sequence: 2,
            role: "assistant",
            phase: "final_answer",
            text: "规范文种宜为**“函”**，共需经费**【待确认：34.2万元】**。",
            createdAt: now,
            runId: run.id,
          },
        ],
        hasMore: false,
      },
      [`${base}/continuity`]: { queueDepth: 0, contextSequence: 2, compactionWindow: 0 },
      [`${base}/runs/${run.id}/artifacts`]: { items: [artifact] },
      [`${base}/runs/${run.id}/feedback`]: { feedback: null },
    };
    if (pathname in fixed) return data(fixed[pathname]);
    if (pathname === `${base}/runs/${run.id}/events/stream`) {
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: end\ndata: {"reason":"settled"}\n\n',
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
}

const copy = {
  "zh-CN": {
    openNavigation: "打开会话导航",
    publish: "发布到团队",
    drive: "云盘",
    add: `加入当前输入 ${fileName}`,
    download: `下载 ${fileName}`,
    scheduled: "定时任务",
    open: "打开查看结果",
    time: /12月2[23]日/u,
  },
  "en-US": {
    openNavigation: "Open conversation navigation",
    publish: "Publish to team",
    drive: "Drive",
    add: `Add ${fileName} to your message`,
    download: `Download ${fileName}`,
    scheduled: "Scheduled tasks",
    open: "Open results",
    time: /Dec 2[23]/u,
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
      const shot = (page: Page, info: TestInfo, name: string) =>
        screenshot(page, info, `${name}-${locale}-${device}.png`);
      const openEntry = async (page: Page, name: string) => {
        if (device === "mobile") {
          await page.getByRole("button", { name: text.openNavigation }).click();
        }
        await page.getByRole("button", { name, exact: true }).click();
      };
      const expectInViewport = async (page: Page, name: string) => {
        const box = await page.getByRole("button", { name, exact: true }).boundingBox();
        expect(box).not.toBeNull();
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(settings.viewport.width);
      };

      test("回复粗体、交付时间与发布入口提示", async ({ page }, info) => {
        await mockWorkspace(page);
        await page.goto(`/app/threads/${thread.id}`);
        await expect(page.locator(".assistant-markdown strong")).toHaveText([
          "“函”",
          "【待确认：34.2万元】",
        ]);
        await expect(page.locator(".artifact-details time")).toHaveText(text.time);
        await expect(page.getByRole("button", { name: text.publish })).toHaveAttribute(
          "title",
          text.publish,
        );
        await shot(page, info, "reply-delivery");
      });

      test("云盘长文件名换行，下载与添加按钮留在视口内", async ({ page }, info) => {
        await mockWorkspace(page);
        await page.goto(`/app/threads/${thread.id}`);
        await openEntry(page, text.drive);
        await expectInViewport(page, text.download);
        await expectInViewport(page, text.add);
        await expect(page.locator(".cloud-file-meta time")).toHaveText(text.time);
        await shot(page, info, "drive-long-name");
      });

      test("定时任务卡片徽章单行并可打开执行对话", async ({ page }, info) => {
        await mockWorkspace(page);
        await page.goto(`/app/threads/${thread.id}`);
        await openEntry(page, text.scheduled);
        const card = page.locator(".automation-card");
        await expect(card).toContainText(thread.title);
        const badge = await card.locator(".automation-card-title span").boundingBox();
        expect(badge?.height).toBeLessThan(26);
        await expect(page.locator(".automation-create-form")).not.toContainText(thread.id);
        await expect(page.locator(".automation-time-preview")).toBeVisible();
        await card.scrollIntoViewIfNeeded();
        await shot(page, info, "scheduled-card");
        await card.getByRole("button", { name: text.open }).click();
        await expect(card).toHaveCount(0);
      });
    });
  }
}
