import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

// 搜索历史对话：面板、键盘、定位到靠后分页里的消息。API 全部由夹具应答。

const now = new Date().toISOString();
const longTitle =
  "关于印发《2026年全市政务服务大厅冬季窗口作风建设及“高效办成一件事”专项督查实施方案（征求意见稿）》并征求各科室修改意见的通知";
const thread = (id: string, title: string) => ({
  id,
  title,
  status: "active",
  createdAt: now,
  updatedAt: now,
});
const current = thread("thread_current", "关于开展政务服务窗口作风自查的通知");
const target = thread("thread_target", longTitle);
const gone = thread("thread_gone", "关于召开第四季度12345政务服务便民热线高频诉求分析调度会的通知");
const run = (threadId: string) => ({
  id: `run_${threadId}`,
  threadId,
  status: "succeeded",
  createdAt: now,
  updatedAt: now,
});
const sentence =
  "请把各科室反馈按“原文条款、修改建议、说明理由”三栏整理成征求意见汇总表，重点对照窗口作风与“高效办成一件事”考核权重，周五下班前报办公室。";

// 目标消息排在第二页开头，之后还有很多条，定位必须读完分页并离开底部。
const filler = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => ({
    sequence: from + index,
    role: (from + index) % 2 ? "user" : "assistant",
    ...((from + index) % 2 ? {} : { phase: "final_answer" }),
    text: `第 ${from + index} 条记录：核对值班值守、台账报送和办理时限。`,
    createdAt: now,
    runId: run(target.id).id,
  }));
const targetSequence = 41;
const pages = [
  filler(1, 40),
  [
    { sequence: targetSequence, role: "user", text: sentence, createdAt: now, runId: "run_hit" },
    ...filler(42, 30),
  ],
];

function mark(text: string, word: string) {
  const start = text.indexOf(word);
  return { start, end: start + word.length };
}

function results(query: string) {
  const excerpt = "…三栏整理成征求意见汇总表，重点对照窗口作风与“高效办成一件事”考核权重。";
  const oldExcerpt = "帮我把去年第四季度的窗口作风自查通知精简成一页纸的晨会口头传达提纲。";
  return [
    {
      threadId: target.id,
      space: { kind: "team", teamId: "tenant_one", displayName: "政务服务协同办公组" },
      title: target.title,
      titleHighlight: mark(target.title, query),
      updatedAt: now,
      hasActiveRun: false,
      message: {
        excerpt,
        highlight: mark(excerpt, query),
        anchor: { runId: "run_hit", sequence: targetSequence },
      },
    },
    {
      threadId: current.id,
      space: { kind: "personal" },
      title: current.title,
      titleHighlight: mark(current.title, query),
      updatedAt: now,
      hasActiveRun: true,
    },
    {
      threadId: gone.id,
      space: { kind: "personal" },
      title: gone.title,
      updatedAt: "2026-01-05T08:00:00.000Z",
      hasActiveRun: false,
      message: {
        excerpt: oldExcerpt,
        highlight: mark(oldExcerpt, query),
        anchor: { runId: "run_gone" },
      },
    },
  ];
}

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
  const queries: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem(
      "hoox.auth-session.v2",
      JSON.stringify({
        accessToken: "workspace-mock-token",
        expiresAt: "2099-12-31T23:59:59.000Z",
        profile: { id: "user_fixture", displayName: "周雨桐", email: "zhou@example.invalid" },
      }),
    );
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const { pathname } = url;
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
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
        displayName: "周雨桐",
        email: "zhou@example.invalid",
        canAccessAdmin: false,
      },
      "/api/v1/me/teams": {
        items: [
          { id: "tenant_one", displayName: "政务服务协同办公组", role: "member", joinedAt: now },
        ],
      },
      "/api/v1/me/team-invitations": { items: [], nextCursor: null },
    };
    if (pathname in fixed) return data(fixed[pathname]);
    if (pathname === "/api/v1/user-app/threads/search") {
      const { q } = route.request().postDataJSON() as { q: string };
      queries.push(q);
      return data({ items: q === "窗口作风" ? results(q) : [], hasMore: false });
    }
    const team = route.request().headers()["x-tenant-id"] === "tenant_one";
    if (pathname === "/api/v1/threads") return data({ items: team ? [target] : [current, gone] });
    const match = /^\/api\/v1\/threads\/([^/]+)(.*)$/u.exec(pathname);
    const found = [current, target].find((item) => item.id === match?.[1]);
    if (!match || !found) {
      return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
    }
    const rest = match[2] ?? "";
    if (rest === "") return data(found);
    if (rest === "/runs") return data({ items: [run(found.id)] });
    if (rest === `/runs/${run(found.id).id}`) return data(run(found.id));
    if (rest === "/context") {
      if (found.id !== target.id) {
        return data({
          items: [{ sequence: 1, role: "user", text: sentence, createdAt: now, runId: "run_x" }],
          hasMore: false,
        });
      }
      const second = url.searchParams.get("after") !== "0";
      return data({ items: pages[second ? 1 : 0], hasMore: !second });
    }
    if (rest === "/continuity") {
      return data({ queueDepth: 0, contextSequence: 71, compactionWindow: 0 });
    }
    if (rest.endsWith("/artifacts")) return data({ items: [] });
    if (rest.endsWith("/feedback")) return data({ feedback: null });
    if (rest.endsWith("/events/stream")) {
      return route.fulfill({
        contentType: "text/event-stream",
        body: 'event: end\ndata: {"reason":"settled"}\n\n',
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  return queries;
}

const copy = {
  "zh-CN": {
    openNavigation: "打开会话导航",
    entry: "搜索历史对话",
    recent: "最近的对话",
    empty: "没有找到相关对话",
    gone: "这个对话打不开了",
  },
  "en-US": {
    openNavigation: "Open conversation navigation",
    entry: "Search conversations",
    recent: "Recent conversations",
    empty: "No matching conversations",
    gone: "This conversation can't be opened",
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

      test("搜索、键盘选择并定位到靠后分页里的消息", async ({ page }, info) => {
        const shot = (name: string) => screenshot(page, info, `${name}-${locale}-${device}.png`);
        const queries = await mockWorkspace(page);
        await page.goto(`/app/threads/${current.id}`);
        if (device === "mobile") {
          await page.getByRole("button", { name: text.openNavigation }).click();
        }
        const entry = page.getByRole("button", { name: text.entry, exact: true });
        await expect(entry).toBeVisible();
        await shot("search-entry");
        await entry.click();
        const dialog = page.getByRole("dialog", { name: text.entry });
        const input = dialog.getByRole("combobox");
        await expect(input).toBeFocused();
        await expect(dialog.getByText(text.recent).first()).toBeVisible();
        await expect(dialog.getByRole("option")).toHaveCount(3);
        await shot("search-recent");

        // Esc 关闭后焦点回到入口。
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(entry).toBeFocused();
        await entry.click();

        await input.fill("防汛应急演练预案");
        await expect(dialog.getByText(text.empty).first()).toBeVisible();
        await shot("search-empty");

        await input.fill("窗口作风");
        await expect(dialog.getByRole("option")).toHaveCount(3);
        await expect(dialog.locator("mark").first()).toHaveText("窗口作风");
        const box = await dialog.boundingBox();
        expect(box?.width).toBeLessThanOrEqual(settings.viewport.width);
        if (device === "mobile") expect(box?.height).toBe(settings.viewport.height);
        await shot("search-results");

        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("Enter");
        await expect(dialog.getByRole("alert")).toContainText(text.gone);
        await shot("search-gone");

        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await expect(dialog).toHaveCount(0);
        const message = page.locator(`[data-context-sequence="${targetSequence}"]`);
        await expect(message).toHaveClass(/is-marked/u);
        await expect(message).toBeInViewport();
        await shot("search-located");
        await expect(message).not.toHaveClass(/is-marked/u);
        await expect(message).toBeInViewport();
        expect(queries).toEqual(["防汛应急演练预案", "窗口作风"]);
      });

      test("快捷键在输入框里打开面板，焦点不跑出面板", async ({ page }) => {
        test.skip(device === "mobile", "手机没有实体键盘");
        await mockWorkspace(page);
        await page.goto(`/app/threads/${current.id}`);
        const composer = page.locator(".composer textarea, textarea").first();
        await composer.focus();
        const apple = await page.evaluate(() => /Mac/u.test(navigator.platform));
        await page.keyboard.press(apple ? "Meta+K" : "Control+K");
        const dialog = page.getByRole("dialog", { name: text.entry });
        await expect(dialog.getByRole("combobox")).toBeFocused();
        for (let index = 0; index < 4; index += 1) await page.keyboard.press("Tab");
        expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
        await page.keyboard.press("Escape");
        await expect(composer).toBeFocused();
      });
    });
  }
}
