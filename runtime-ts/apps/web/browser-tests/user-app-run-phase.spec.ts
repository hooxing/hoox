import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// 模型组织工具参数期间的阶段提示，以及有任务清单时保留计时。API 全部由夹具应答。

const now = "2026-12-23T03:30:00.000Z";
const thread = {
  id: "thread_phase",
  title: "政务服务座谈会通知",
  status: "active",
  createdAt: now,
  updatedAt: now,
};
const run = {
  id: "run_phase",
  threadId: thread.id,
  status: "running",
  createdAt: new Date(Date.now() - 252_000).toISOString(),
  updatedAt: now,
};
const events = [
  { type: "thinking.started", payload: {} },
  { type: "thinking.delta", payload: { delta: "先起草。" } },
  { type: "message.delta", payload: { delta: "我来起草通知。" } },
  { type: "activity.preparing", payload: { action: "write" } },
].map((item, index) => ({
  ...item,
  eventId: `event_${index}`,
  kind: "agent_event",
  sequence: index,
  occurredAt: now,
}));

const copy = {
  "zh-CN": { phase: "正在编写内容…", elapsed: "已运行" },
  "en-US": { phase: "Writing content…", elapsed: /elapsed|running|for /iu },
} as const;

const viewports = {
  desktop: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
  mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
} as const;

for (const [locale, text] of Object.entries(copy)) {
  for (const [device, settings] of Object.entries(viewports)) {
    test.describe(`${locale} ${device}`, () => {
      test.use({ locale, ...settings });

      test("组织工具参数时说明正在编写内容，并保留计时", async ({ page }, info) => {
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
            "/api/v1/auth/me": {
              id: "user_fixture",
              displayName: "林知远",
              email: "lin@example.invalid",
              canAccessAdmin: false,
            },
            "/api/v1/me/teams": { items: [] },
            "/api/v1/threads": { items: [thread] },
            [base]: thread,
            [`${base}/runs`]: { items: [run] },
            [`${base}/runs/${run.id}`]: run,
            [`${base}/context`]: {
              items: [
                { sequence: 1, role: "user", text: "请起草通知", createdAt: now, runId: run.id },
              ],
              hasMore: false,
            },
            [`${base}/continuity`]: { queueDepth: 0, contextSequence: 1, compactionWindow: 0 },
            [`${base}/runs/${run.id}/artifacts`]: { items: [] },
          };
          if (pathname in fixed) return data(fixed[pathname]);
          if (pathname === `${base}/runs/${run.id}/events/stream`) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            return route.fulfill({
              contentType: "text/event-stream",
              body: `event: run-events\ndata: ${JSON.stringify({ run, page: { attemptId: "att_1", items: events, hasMore: false } })}\n\nevent: end\ndata: {"reason":"renew"}\n\n`,
            });
          }
          if (pathname === `${base}/runs/${run.id}/events`) {
            return data({ attemptId: "att_1", items: events, hasMore: false });
          }
          return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
        });
        await page.goto(`/app/threads/${thread.id}`);
        const dock = page.locator(".run-progress-dock");
        await expect(dock).toContainText(text.phase);
        await expect(dock).toContainText(text.elapsed);
        const name = `run-phase-${locale}-${device}.png`;
        const path = info.outputPath(name);
        await page.screenshot({ path, animations: "disabled" });
        const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
        if (exportDir) {
          mkdirSync(exportDir, { recursive: true });
          copyFileSync(path, join(exportDir, name));
        }
      });
    });
  }
}
