import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

const now = "2026-12-08T03:30:00.000Z";

async function saveScreenshot(page: Page, info: TestInfo, filename: string): Promise<void> {
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

function ev(sequence: number, type: string, payload: Readonly<Record<string, unknown>>) {
  return {
    eventId: `ev_${sequence}_${type}`,
    sequence,
    occurredAt: now,
    kind: "agent_event",
    type,
    payload,
  };
}

test("用户端区分 web_fetch 与 web_search 文案、展示成功网页工具摘要并截断裸 URL 中文标点", async ({
  page,
}, info) => {
  const searchThread = {
    id: "thread_web_search",
    title: "查一下最近一周关于 DeepSeek 的新闻",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
  const fetchFailThread = {
    id: "thread_fetch_fail",
    title: "对比 Vue 与 Vite 中文文档",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
  const fetchOkThread = {
    id: "thread_fetch_ok",
    title: "串行读取两个中文文档页面",
    status: "active",
    createdAt: now,
    updatedAt: now,
  };

  const searchRun = {
    id: "run_web_search",
    threadId: searchThread.id,
    status: "succeeded",
    createdAt: now,
    updatedAt: now,
  };
  const fetchFailRun = {
    id: "run_fetch_fail",
    threadId: fetchFailThread.id,
    status: "failed",
    createdAt: now,
    updatedAt: now,
  };
  const fetchOkRun = {
    id: "run_fetch_ok",
    threadId: fetchOkThread.id,
    status: "succeeded",
    createdAt: now,
    updatedAt: now,
  };

  const searchEvents = [
    ev(0, "thinking.delta", {
      delta:
        "参考来源 https://www.bjnews.com.cn/detail-1796294049168943.html、搜狐 以及 https://www.ndtv.com/topic/deepseek-ai（这个只是聚合页）。",
    }),
    ev(1, "thinking.completed", {}),
    ev(2, "tool.started", { name: "web_search", callId: "call_s1" }),
    ev(3, "tool.completed", { name: "web_search", callId: "call_s1", isError: false }),
    ev(4, "thinking.delta", { delta: "已取得检索结果，整理 3 条重点并附上出处链接。" }),
    ev(5, "thinking.completed", {}),
    ev(6, "message.delta", {
      delta: "已完成网页搜索，整理重点如下：\n\n1. 新安全政策发布。\n2. 推理代码开源。",
    }),
    ev(7, "message.completed", { stopReason: "stop" }),
  ];

  const fetchFailEvents = [
    ev(0, "thinking.delta", { delta: "准备分别读取 Vue 与 Vite 中文文档首页。" }),
    ev(1, "thinking.completed", {}),
    ev(2, "tool.started", { name: "web_fetch", callId: "call_f1" }),
    ev(3, "tool.started", { name: "web_fetch", callId: "call_f2" }),
    ev(4, "tool.completed", {
      name: "web_fetch",
      callId: "call_f1",
      isError: true,
      failure: {
        code: "EFFECT_REJECTED",
        message: "工具调用失败，请根据任务状态检查后再决定是否重试",
      },
    }),
    ev(5, "tool.completed", {
      name: "web_fetch",
      callId: "call_f2",
      isError: true,
      failure: {
        code: "EFFECT_REJECTED",
        message: "工具调用失败，请根据任务状态检查后再决定是否重试",
      },
    }),
    ev(6, "runtime.notice", {
      level: "error",
      code: "IDEMPOTENCY_CONFLICT",
      message: "结果未能确认，本次运行已结束。",
    }),
  ];

  const fetchOkEvents = [
    ev(0, "tool.started", { name: "web_fetch", callId: "call_ok1" }),
    ev(1, "tool.completed", { name: "web_fetch", callId: "call_ok1", isError: false }),
    ev(2, "tool.started", { name: "web_fetch", callId: "call_ok2" }),
    ev(3, "tool.completed", { name: "web_fetch", callId: "call_ok2", isError: false }),
    ev(4, "thinking.delta", { delta: "两份文档均已读取，开始对比。" }),
    ev(5, "thinking.completed", {}),
    ev(6, "message.delta", { delta: "Vue 聚焦前端视图框架，Vite 聚焦现代构建与开发服务器。" }),
    ev(7, "message.completed", { stopReason: "stop" }),
  ];

  const recoveryThread = { ...fetchOkThread, id: "thread_recovery", title: "整理工作区报告" };
  const recoveryRun = {
    ...fetchOkRun,
    id: "run_recovery",
    threadId: recoveryThread.id,
    status: "running",
  };
  let resumed = false;
  const runsByThread = new Map([
    [
      searchThread.id,
      {
        thread: searchThread,
        run: searchRun,
        events: searchEvents,
        prompt: "请只做一次网页搜索，查一下最近一周关于 DeepSeek 的新闻。",
      },
    ],
    [
      fetchFailThread.id,
      {
        thread: fetchFailThread,
        run: fetchFailRun,
        events: fetchFailEvents,
        prompt: "请分别阅读 Vue 和 Vite 的中文文档页面并对比。",
      },
    ],
    [
      fetchOkThread.id,
      {
        thread: fetchOkThread,
        run: fetchOkRun,
        events: fetchOkEvents,
        prompt: "请按顺序逐个读取 Vue 和 Vite 文档并对比。",
      },
    ],
    [
      recoveryThread.id,
      {
        thread: recoveryThread,
        run: recoveryRun,
        events: [
          {
            ...ev(0, "attempt_state_changed", {
              status: "abandoned",
              stage: "model_execution_started",
              code: "WORKER_LOST",
            }),
            kind: "attempt_state_changed",
          },
        ],
        prompt: "请核对工作区里已保存的报告，并告诉我结果。",
      },
    ],
  ]);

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
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") return data({});
    if (pathname === "/api/v1/public/user-app") {
      return data({
        enabled: true,
        agent: {
          id: "agent_default",
          displayName: "Hoox 默认助手",
          description: "",
          suggestedQuestions: [],
        },
      });
    }
    if (pathname === "/api/v1/public/user-app/features") {
      return data({
        teams: false,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_fixture",
        displayName: "林知行",
        email: "lin@example.invalid",
        canAccessAdmin: false,
      });
    }
    if (pathname === "/api/v1/me/teams") return data({ items: [] });
    // 本用例核对逐条过程里的网页工具文案，固定使用详细档。
    if (pathname === "/api/v1/me/display-preferences") return data({ displayDetail: "detailed" });
    if (pathname === "/api/v1/me/team-invitations") return data({ items: [], nextCursor: null });
    if (pathname === "/api/v1/me/history-files")
      return data({ items: [], range: {}, hasOlder: false });
    if (pathname === "/api/v1/threads") {
      return data({ items: [searchThread, fetchFailThread, fetchOkThread, recoveryThread] });
    }
    for (const entry of runsByThread.values()) {
      const base = `/api/v1/threads/${entry.thread.id}`;
      const run =
        entry.thread.id === recoveryThread.id && resumed
          ? { ...entry.run, status: "succeeded" }
          : entry.run;
      if (pathname === base) return data(entry.thread);
      if (pathname === `${base}/runs`) return data({ items: [run] });
      if (pathname === `${base}/runs/${entry.run.id}`) return data(run);
      if (pathname === `${base}/context`) {
        return data({
          items: [
            {
              sequence: 1,
              role: "user",
              text: entry.prompt,
              createdAt: now,
              runId: entry.run.id,
            },
          ],
          hasMore: false,
        });
      }
      if (pathname === `${base}/continuity`) {
        return data({ queueDepth: 0, contextSequence: 1, compactionWindow: 0 });
      }
      if (pathname === `${base}/runs/${entry.run.id}/artifacts`) return data({ items: [] });
      if (pathname === `${base}/runs/${entry.run.id}/feedback`) return data({ feedback: null });
      if (pathname === `${base}/runs/${entry.run.id}/events`) {
        return data({ attemptId: "att_1", items: entry.events, hasMore: false });
      }
      if (pathname === `${base}/runs/${entry.run.id}/events/stream`) {
        if (entry.thread.id === recoveryThread.id) {
          const items = resumed
            ? [
                ev(0, "message.delta", { delta: "报告已核对，内容完整。" }),
                ev(1, "message.completed", { stopReason: "stop" }),
              ]
            : entry.events;
          const attemptId = resumed ? "attempt_replacement" : "attempt_interrupted";
          const reason = resumed ? "settled" : "renew";
          if (!resumed) await new Promise((resolve) => setTimeout(resolve, 200));
          return route.fulfill({
            contentType: "text/event-stream",
            body: `event: run-events\ndata: ${JSON.stringify({ run, page: { attemptId, items, hasMore: false } })}\n\nevent: end\ndata: ${JSON.stringify({ reason })}\n\n`,
          });
        }
        return route.fulfill({
          contentType: "text/event-stream",
          body: `event: run-events\ndata: ${JSON.stringify({ run: entry.run, page: { attemptId: "att_1", items: entry.events, hasMore: false } })}\n\nevent: end\ndata: {"reason":"settled"}\n\n`,
        });
      }
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  // 1. 单次 web_search 成功：折叠摘要展示「已搜索网页 · 思考完成」
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app/threads/thread_web_search");
  const searchSummary = page.locator(".activity-group > summary");
  await expect(searchSummary).toHaveText("已搜索网页 · 思考完成");
  await saveScreenshot(page, info, "11-user-app-search-summary-desktop.png");

  // 展开活动组与思考块：验证「已搜索网页」步骤与裸 URL 不吞入中文标点
  await searchSummary.click();
  await expect(page.locator(".tool-activity")).toContainText("已搜索网页");
  await page.locator(".thinking-activity > summary").first().click();
  const links = page.locator(".thinking-activity a");
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAttribute(
    "href",
    "https://www.bjnews.com.cn/detail-1796294049168943.html",
  );
  await expect(links.nth(1)).toHaveAttribute("href", "https://www.ndtv.com/topic/deepseek-ai");
  await saveScreenshot(page, info, "12-user-app-thinking-url-expanded-desktop.png");

  // 已接受的 Run 由回复收尾，失败的工具步骤不在用户视图突出显示。
  await page.getByRole("button", { name: fetchFailThread.title, exact: true }).click();
  await expect(page.locator(".tool-activity.is-failed")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("读取网页未完成");
  await saveScreenshot(page, info, "13-user-app-fetch-failed-desktop.png");

  // 3. 串行 web_fetch ×2 成功：展示「已读取 2 个网页 · 思考完成」
  await page.getByRole("button", { name: fetchOkThread.title, exact: true }).click();
  await expect(page.locator(".activity-group > summary")).toHaveText("已读取 2 个网页 · 思考完成");
  await saveScreenshot(page, info, "14-user-app-multi-fetch-summary-desktop.png");

  await page.getByRole("button", { name: recoveryThread.title, exact: true }).click();
  const progress = page.locator(".run-progress-dock .run-progress-primary strong");
  await expect(progress).toHaveText("正在恢复");
  await saveScreenshot(page, info, "15-user-app-recovering.png");
  resumed = true;
  await expect(progress).toHaveText("已完成");
  await expect(page.getByText("报告已核对，内容完整。", { exact: true })).toBeVisible();
  await saveScreenshot(page, info, "16-user-app-recovered.png");
});
