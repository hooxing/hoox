import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type Request, type TestInfo, test } from "@playwright/test";

// 展示内容三档：时间轴、滚动行、点开过程与历史回复。API 全部由夹具应答，内容取自公文起草任务。

type Level = "detailed" | "milestones" | "result";
type Locale = "zh-CN" | "en-US";

const content = {
  "zh-CN": {
    title: "政务服务座谈会通知",
    request:
      "请帮我起草一份正式会议通知，并导出规范排版的 Word（.docx）文件供我下载。发文单位：市人民政府办公室（文号暂用 市政办函〔2026〕118号）；会议名称：2026年度政务服务“高效办成一件事”推进工作座谈会；时间：2026年12月28日上午9:30（请加上正确的星期几）；地点：市行政中心三号楼201会议室；落款日期：2026年12月23日。请确保含规范页码。",
    think:
      "用户要一份会议通知并导出 Word。需要按党政机关公文格式来排版。先看看有没有现成的公文写作规范。",
    purposes: [
      "查阅公文写作规范",
      "核对两个日期的先后和星期",
      "生成 Word 文档",
      "转成 PDF 检查分页",
    ],
    says: [
      "我先加载公文格式规范，并核验材料中的两个具体日期。",
      "日期核验完成：2026年12月28日为星期一，落款日期早于会议日期，时间顺序正常。",
    ],
    nodes: [
      "先按党政机关公文格式起草，并核对会议日期和落款日期",
      "日期核对无误：12月28日是星期一，晚于落款日期",
      "通知全文和版头、版记已排好，共 2 页，页码奇偶页分列",
      "抄送机关和印发日期您没有提供，先标为【待补充】",
    ],
    writing: "（一）传达学习国办发〔2025〕24号文件有关要求；",
    final:
      "文档已生成并交付：《政务服务座谈会通知.docx》（共 2 页，含规范页码）。\n\n### 一、核验结果（优先告知）\n\n2026年12月28日为星期一，已写入会议时间；落款日期 2026年12月23日早于会议日期，时间顺序正常。\n\n### 二、通知全文（供审阅）\n\n各区政务服务管理部门，市直各有关部门：\n\n为深入贯彻落实国办发〔2025〕24号文件有关要求，持续推动政务服务“高效办成一件事”重点任务落地见效，交流工作经验，研究解决堵点问题，定于2026年12月28日召开推进工作座谈会。现将有关事项通知如下：\n\n一、会议时间：2026年12月28日（星期一）上午9:30。\n\n二、会议地点：市行政中心三号楼201会议室。\n\n### 三、定稿前请您核对\n\n- 文号为占位，正式印发前请以机关发文登记为准；\n- 版记中抄送机关、印发机关和印发日期为【待补充】；如无抄送请删除该行。",
    detailLevel: "展示内容",
    personalization: "个性化",
    remaining: "查看其余过程",
    done: /已完成 · 用时 5 分 55 秒 · 查看过程/u,
    caption: "得出这条进展前的过程",
    earlier: "查看更早的进展",
    again: "复核后再次确认：",
    steps: /\d+\s*步/u,
  },
  "en-US": {
    title: "Notice for the public service symposium",
    request:
      "Please draft a formal meeting notice and export it as a properly formatted Word (.docx) file. Issuer: the Municipal People's Government Office. Meeting: 2026 symposium on advancing the one-stop public service initiative. Time: 9:30 a.m., December 28, 2026 (include the correct weekday). Venue: Room 201, Building 3, Municipal Administration Center. Date of issue: December 23, 2026. Page numbers are required.",
    think:
      "The user needs a meeting notice exported to Word. It should follow the official document layout. Let me check the writing guidance first.",
    purposes: [
      "Check the official writing guidance",
      "Verify the order and weekday of both dates",
      "Generate the Word document",
      "Convert to PDF to check pagination",
    ],
    says: [
      "I'll load the layout guidance first and verify the two dates in your request.",
      "Dates verified: December 28, 2026 is a Monday and falls after the date of issue.",
    ],
    nodes: [
      "Drafting in the official layout and checking both dates first",
      "Dates check out: December 28 is a Monday, after the date of issue",
      "Full notice, header and footer are laid out on 2 pages with mirrored page numbers",
      "You didn't give copy recipients or a print date, so both are marked as pending",
    ],
    writing: "一、会议时间：2026年12月28日上午9:30。",
    final:
      "The document is ready: “Public service symposium notice.docx” (2 pages, with page numbers).\n\n### 1. Verification\n\nDecember 28, 2026 is a Monday and is now written into the meeting time. The date of issue, December 23, 2026, comes before it.\n\n### 2. Notice text for review\n\nTo all district service administrations and relevant municipal departments:\n\nTo carry out the State Council's requirements on the one-stop service initiative, share experience and clear bottlenecks, a symposium will be held on December 28, 2026.\n\n### 3. Please confirm before finalizing\n\n- The document number is a placeholder; use the registered number before issuing.\n- Copy recipients and print date are marked as pending.",
    detailLevel: "Display",
    personalization: "Personalization",
    remaining: "View remaining activity",
    done: /Done · 5m 55s · View activity/u,
    caption: "Activity leading to this update",
    earlier: "View earlier updates",
    again: "Rechecked: ",
    steps: /\d+\s*steps?\b/iu,
  },
} as const;

type Item = readonly [string, Record<string, unknown>?];

function eventList(items: readonly Item[], startedAt: number, lastSecond: number) {
  return items.map(([type, payload], index) => ({
    eventId: `event_${index}`,
    kind: "agent_event",
    sequence: index,
    occurredAt: new Date(
      startedAt + Math.round((lastSecond * 1_000 * index) / Math.max(1, items.length - 1)),
    ).toISOString(),
    type,
    payload: payload ?? {},
  }));
}

const think = (text: string): Item[] => [
  ["thinking.started"],
  ["thinking.delta", { delta: text }],
  ["thinking.completed"],
];
const say = (text: string): Item[] => [
  ["message.delta", { delta: text }],
  ["message.completed", { stopReason: "toolUse" }],
];
const command = (callId: string, title: string): Item[] => [
  ["tool.started", { callId, name: "exec_command", presentation: { action: "command", title } }],
  ["tool.completed", { callId, name: "exec_command", isError: false }],
];
const milestone = (id: string, text: string): Item => ["milestone.recorded", { id, text }];

function taskItems(locale: Locale, done: boolean): Item[] {
  const copy = content[locale];
  const items: Item[] = [
    ...think(copy.think),
    ...command("c1", copy.purposes[0]),
    ...say(`${copy.says[0]}\n${copy.nodes[0]}`),
    milestone("m1", copy.nodes[0]),
    ...think(copy.think),
    ...command("c2", copy.purposes[1]),
    ...say(`${copy.says[1]}\n${copy.nodes[1]}`),
    milestone("m2", copy.nodes[1]),
    ["activity.preparing", { action: "write" }],
    ["tool.arguments.preview", { text: copy.writing }],
  ];
  if (!done) return items;
  return [
    ...items,
    ...command("c3", copy.purposes[2]),
    ...say(copy.nodes[2]),
    milestone("m3", copy.nodes[2]),
    ...command("c4", copy.purposes[3]),
    ...say(copy.nodes[3]),
    milestone("m4", copy.nodes[3]),
    [
      "tool.started",
      {
        callId: "d1",
        name: "deliver_file",
        presentation: { action: "deliver", title: "notice.docx" },
      },
    ],
    ["tool.completed", { callId: "d1", name: "deliver_file", isError: false }],
    ["message.delta", { delta: copy.final }],
    ["message.completed", { stopReason: "stop" }],
  ];
}

type Scenario = {
  readonly locale: Locale;
  readonly level: Level;
  readonly done: boolean;
  /** 覆盖默认任务事件。 */
  readonly items?: readonly Item[];
  /** 回复带交付文件和反馈入口。 */
  readonly delivered?: boolean;
  /** 追加一轮已经结束的旧对话，节点与过程按需读取。 */
  readonly history?: boolean;
  /** 旧对话的最终回复；同时作为一条没有运行记录的回复（团队副本）再出现一次。 */
  readonly historyReply?: string;
  /** 抢在默认夹具前应答个别请求；返回 undefined 时走默认。 */
  readonly intercept?: (request: Request, pathname: string) => unknown;
  /** 页面地址的查询串，团队对话用 `?team=`。 */
  readonly query?: string;
};

function finalText(items: readonly Item[] | undefined) {
  return items?.findLast(([type]) => type === "message.delta")?.[1]?.delta as string | undefined;
}

async function open(page: Page, scenario: Scenario) {
  const copy = content[scenario.locale];
  const startedAt = Date.now() - (scenario.done ? 400_000 : 190_000);
  const at = (second: number) => new Date(startedAt + second * 1_000).toISOString();
  const thread = {
    id: "thread_detail",
    title: copy.title,
    status: "active",
    createdAt: at(0),
    updatedAt: at(0),
  };
  const run = {
    id: "run_detail",
    threadId: thread.id,
    status: scenario.done ? "succeeded" : "running",
    createdAt: at(0),
    updatedAt: at(scenario.done ? 355 : 190),
  };
  const events = eventList(
    scenario.items ?? taskItems(scenario.locale, scenario.done),
    startedAt,
    scenario.done ? 355 : 190,
  );
  const old = scenario.history === true;
  const context = [
    ...(old
      ? [
          { sequence: 1, role: "user", text: copy.request, createdAt: at(-900), runId: "run_old" },
          {
            sequence: 2,
            role: "assistant",
            phase: "commentary",
            text: copy.nodes[1],
            milestones: [
              {
                id: "old_1",
                text: copy.nodes[1],
                process: { runId: "run_old", attemptId: "att_old", after: -1, before: 2 },
              },
            ],
            createdAt: at(-800),
            runId: "run_old",
          },
          {
            sequence: 3,
            role: "assistant",
            phase: "final_answer",
            text: scenario.historyReply ?? copy.says[1],
            createdAt: at(-700),
            runId: "run_old",
          },
        ]
      : []),
    ...(scenario.historyReply
      ? [
          {
            sequence: 100,
            role: "assistant",
            phase: "final_answer",
            text: scenario.historyReply,
            createdAt: at(-600),
          },
        ]
      : []),
    { sequence: 4, role: "user", text: copy.request, createdAt: at(-1), runId: run.id },
    ...(scenario.done
      ? [
          {
            sequence: 5,
            role: "assistant",
            phase: "final_answer",
            text: finalText(scenario.items) ?? copy.final,
            createdAt: at(356),
            runId: run.id,
          },
        ]
      : []),
  ];
  let stored: Level = scenario.level;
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
    const url = new URL(request.url());
    const { pathname } = url;
    const data = (value: unknown) => route.fulfill({ json: { data: value } });
    const base = `/api/v1/threads/${thread.id}`;
    const intercepted = scenario.intercept?.(request, pathname);
    if (intercepted !== undefined) return data(intercepted);
    if (pathname === "/api/v1/me/display-preferences") {
      if (request.method() === "PUT") stored = request.postDataJSON().displayDetail;
      return data({ displayDetail: stored });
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
      "/api/v1/auth/me": {
        id: "user_fixture",
        displayName: "林知远",
        email: "lin@example.invalid",
        canAccessAdmin: false,
      },
      "/api/v1/me/teams": { items: [] },
      "/api/v1/me/personalization": { content: "", applyToTeamTasks: true, version: 1 },
      "/api/v1/threads": { items: [thread] },
      [base]: thread,
      [`${base}/runs`]: { items: [run] },
      [`${base}/runs/${run.id}`]: run,
      [`${base}/context`]: { items: context, hasMore: false },
      [`${base}/continuity`]: { queueDepth: 0, contextSequence: 1, compactionWindow: 0 },
      [`${base}/runs/${run.id}/artifacts`]: { items: scenario.delivered ? [delivered] : [] },
      [`${base}/runs/${run.id}/feedback`]: { feedback: null },
      [`${base}/runs/run_old/artifacts`]: { items: [] },
    };
    if (pathname in fixed) return data(fixed[pathname]);
    if (pathname === `${base}/runs/run_old/events`) {
      const items = eventList(
        [...command("old", copy.purposes[1]), milestone("old_1", copy.nodes[1])],
        startedAt - 900_000,
        60,
      );
      const after = Number(url.searchParams.get("after") ?? -1);
      return data({
        attemptId: "att_old",
        items: items.filter((item) => item.sequence > after),
        hasMore: false,
      });
    }
    if (pathname === `${base}/runs/${run.id}/events/stream`) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return route.fulfill({
        contentType: "text/event-stream",
        body: `event: run-events\ndata: ${JSON.stringify({ run, page: { attemptId: "att_1", items: events, hasMore: false } })}\n\nevent: end\ndata: {"reason":"${scenario.done ? "settled" : "renew"}"}\n\n`,
      });
    }
    if (pathname === `${base}/runs/${run.id}/events`) {
      const after = Number(url.searchParams.get("after") ?? -1);
      return data({
        attemptId: "att_1",
        items: events.filter((item) => item.sequence > after),
        hasMore: false,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  await page.goto(`/app/threads/${thread.id}${scenario.query ?? ""}`);
}

const delivered = {
  id: "artifact_notice",
  runId: "run_detail",
  name: "政务服务“高效办成一件事”推进工作座谈会通知.docx",
  mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  sizeBytes: 38_912,
  status: "published",
  createdAt: "2026-12-23T08:34:00.000Z",
};

/** 长文件名、长链接、代码块和表格，都是容易把版面撑宽的内容。 */
function longItems(locale: Locale, done: boolean): Item[] {
  const extra = [
    "https://www.example.invalid/notices/2026/12/public-service-symposium-attachment-list",
    "| 责任单位 | 完成时限 | 报送材料 | 联系方式 | 备注 |\n| --- | --- | --- | --- | --- |\n| 市政务服务管理局办公室 | 2027年1月31日 | 工作总结与问题清单 | 0000-0000000 | 电子版同步报送 |",
    "```\n市政办函〔2026〕118号 政务服务“高效办成一件事”推进工作座谈会参会回执（单位、姓名、职务、联系电话）\n```",
  ].join("\n\n");
  const items = taskItems(locale, done);
  const longCommand = command(
    "long",
    `${content[locale].purposes[1]}-政务服务高效办成一件事推进工作座谈会参会单位与人员名单汇总表`,
  );
  if (!done) {
    // 放在参数预览之前，让滚动行仍停在长句上。
    const preview = items.findIndex(([type]) => type === "activity.preparing");
    return [...items.slice(0, preview), ...longCommand, ...items.slice(preview)];
  }
  return [
    ...items.slice(0, -2),
    ...longCommand,
    ["message.delta", { delta: `${content[locale].final}\n\n${extra}` }],
    ["message.completed", { stopReason: "stop" }],
  ];
}

const wideTable = [
  "改动说明如下。",
  "| 原文 | 改后 | 改动理由 |\n| --- | --- | --- |\n| 大家 | 各位值班人员 | 口语泛称改为明确受文对象，避免责任主体不清、执行时互相推诿 |\n| 交上来 | 报送 | 口语动词改为公文规范用语，与前句动词保持用词一致 |",
  "以上两处请结合实际情况确认后再印发，如另有固定表述以本单位惯例为准。",
].join("\n\n");

/** 超出屏幕的元素；代码块和表格自己的横向滚动区内的内容除外。 */
function overflowing(page: Page) {
  return page.locator(".assistant-transcript").evaluate((root) => {
    const limit = document.documentElement.clientWidth + 0.5;
    const scrollsItself = (element: Element) => {
      const block = element.parentElement?.closest("pre, table");
      return !!block && /auto|scroll/u.test(getComputedStyle(block).overflowX);
    };
    return [root, ...root.querySelectorAll("*")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 1 && box.right > limit && !scrollsItself(element);
      })
      .map(
        (element) =>
          `${element.tagName.toLowerCase()}.${element.getAttribute("class") ?? ""} ${Math.round(element.getBoundingClientRect().width)}px→${Math.round(element.getBoundingClientRect().right)}`,
      );
  });
}

async function shot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name);
  await page.screenshot({ path, animations: "disabled" });
  const directory = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    copyFileSync(path, join(directory, name));
  }
}

const viewports = {
  1440: { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false },
  390: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
} as const;

for (const locale of ["zh-CN", "en-US"] as const) {
  for (const [width, settings] of Object.entries(viewports)) {
    const copy = content[locale];
    const suffix = locale === "zh-CN" ? "" : "-en";
    const name = (label: string) => `${width}-A-${label}${suffix}.png`;

    test.describe(`展示内容 ${locale} ${width}`, () => {
      test.use({ locale, ...settings, deviceScaleFactor: 2 });

      test("重要节点：节点并成时间轴，只有末尾一行在滚动，点开看过程", async ({ page }, info) => {
        await open(page, { locale, level: "milestones", done: false });
        const timeline = page.locator(".process-timeline");
        await expect(timeline.locator('.pt-row[data-kind="node"]')).toHaveCount(2);
        await expect(timeline.locator('.pt-row[data-kind="live"]')).toHaveCount(1);
        await expect(timeline.locator(".pt-ticker")).toContainText(copy.writing);
        await shot(page, info, name("nodes-running"));

        const second = timeline.locator('.pt-row[data-kind="node"] button').nth(1);
        await second.focus();
        await page.keyboard.press("Enter");
        await expect(timeline.locator(".pt-panel")).toContainText(copy.caption);
        // 展开后箭头朝下，键盘聚焦时也一样。
        await expect(second.locator(".pt-chevron")).toHaveCSS(
          "transform",
          "matrix(0, 1, -1, 0, 0, 0)",
        );
        await expect(timeline.locator(".pt-panel")).toContainText(copy.purposes[1]);
        // 面板里不再重复节点本身。
        await expect(timeline.locator(".pt-panel")).not.toContainText(copy.nodes[1]);
        await shot(page, info, name("nodes-open"));
        await page.keyboard.press("Escape");
        await expect(timeline.locator(".pt-panel")).toHaveCount(0);
        expect(await page.locator("main, body").first().innerText()).not.toMatch(copy.steps);
      });

      test("重要节点完成后：过程退后，回复与其余过程清楚分开", async ({ page }, info) => {
        await open(page, { locale, level: "milestones", done: true });
        const timeline = page.locator(".process-timeline");
        await expect(timeline.locator('.pt-row[data-kind="node"]')).toHaveCount(4);
        await expect(timeline).toContainText(copy.remaining);
        await expect(timeline.locator(".pt-ticker")).toHaveCount(0);
        await expect(page.locator(".agent-turn .agent-answer-block")).toHaveCount(1);
        await timeline.evaluate((element) => element.closest("article")?.scrollIntoView());
        await shot(page, info, name("nodes-done"));
      });

      test("只看结果：运行中一行滚动，完成后一行加回复", async ({ page }, info) => {
        await open(page, { locale, level: "result", done: false });
        const rows = page.locator(".process-timeline .pt-row");
        await expect(rows).toHaveCount(1);
        await expect(page.locator(".pt-ticker")).toContainText(copy.writing);
        await shot(page, info, name("result-running"));

        // 先离开页面，旧页面的重连不会落到未拦截的代理上。
        await page.goto("about:blank");
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await open(page, { locale, level: "result", done: true });
        await expect(rows).toHaveCount(1);
        await expect(rows).toHaveText(copy.done);
        await page
          .locator(".process-timeline")
          .evaluate((element) => element.closest("article")?.scrollIntoView());
        await shot(page, info, name("result-done"));
      });

      test("详细：过程逐条显示，不收进时间轴", async ({ page }, info) => {
        await open(page, { locale, level: "detailed", done: false });
        await expect(page.locator(".activity-group, .activity-item").first()).toBeVisible();
        await expect(page.locator(".process-timeline")).toHaveCount(0);
        await shot(page, info, name("detail-running"));
        // 先离开页面，旧页面的重连不会落到未拦截的代理上。
        await page.goto("about:blank");
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await open(page, { locale, level: "detailed", done: true });
        await expect(page.locator(".final-answer-process")).toHaveCount(0);
        await expect(page.locator(".agent-turn")).toContainText(copy.nodes[3]);
        await page.locator(".agent-turn").evaluate((element) => element.scrollIntoView());
        await shot(page, info, name("detail-done"));
      });

      test("在个性化里换档，保存后立即生效", async ({ page }, info) => {
        await open(page, { locale, level: "milestones", done: true });
        await expect(page.locator(".process-timeline")).toBeVisible();
        if (width === "390") await page.locator(".mobile-nav-toggle").click();
        await page.getByRole("button", { name: copy.personalization, exact: true }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByRole("radio")).toHaveCount(3);
        await expect(dialog.getByRole("radio").nth(1)).toBeChecked();
        await expect(dialog.locator('button[type="submit"]')).toBeInViewport({ ratio: 1 });
        await shot(page, info, name("settings"));
        await dialog.getByRole("radio").nth(0).check();
        await dialog.locator('button[type="submit"]').click();
        await expect(page.locator(".process-timeline")).toHaveCount(0);
      });

      test("旧对话与很多节点：过程点开才读，更早的节点收起", async ({ page }, info) => {
        const many: Item[] = Array.from({ length: 8 }, (_, index) => [
          ...command(`many_${index}`, copy.purposes[index % 4] as string),
          milestone(`n_${index}`, `${index < 4 ? "" : copy.again}${copy.nodes[index % 4]}`),
        ]).flat();
        await open(page, { locale, level: "milestones", done: false, items: many, history: true });
        const timelines = page.locator(".process-timeline");
        await expect(timelines).toHaveCount(2);
        const old = timelines.first();
        await old.locator('.pt-row[data-kind="node"] button').click();
        await expect(old.locator(".pt-panel")).toContainText(copy.purposes[1]);
        const current = timelines.nth(1);
        await expect(current.getByRole("button", { name: copy.earlier })).toBeVisible();
        await expect(current.locator('.pt-row[data-kind="node"]:not([hidden])')).toHaveCount(4);
        await shot(page, info, name("history-many"));
      });
    });
  }
}

for (const locale of ["zh-CN", "en-US"] as const) {
  for (const width of [360, 390]) {
    test.describe(`消息区不超出屏幕 ${locale} ${width}`, () => {
      test.use({ locale, viewport: { width, height: 844 }, isMobile: true, hasTouch: true });

      for (const level of ["detailed", "milestones", "result"] as const) {
        test(`${level} 历史回复里的宽表格自己横向滑动`, async ({ page }) => {
          await open(page, { locale, level, done: true, history: true, historyReply: wideTable });
          const tables = page.locator(".assistant-markdown table");
          await expect(tables).toHaveCount(2);
          expect(await overflowing(page)).toEqual([]);
          for (const table of await tables.all()) {
            expect(
              await table.evaluate((element) => element.scrollWidth > element.clientWidth),
            ).toBe(true);
          }
        });

        for (const done of [false, true]) {
          test(`${level} ${done ? "完成后" : "运行中"}`, async ({ page }, info) => {
            await open(page, {
              locale,
              level,
              done,
              delivered: done,
              items: longItems(locale, done),
            });
            await expect(page.locator(".agent-turn")).toBeVisible();
            if (done) await expect(page.locator(".inline-artifact-delivery")).toBeVisible();
            expect(await overflowing(page)).toEqual([]);
            await shot(page, info, `${width}-${level}-${done ? "done" : "running"}-${locale}.png`);
            // 展开过程面板和里面的每一层，同样不能撑宽。
            const toggle = page.locator(".agent-turn button.pt-line[aria-expanded]").first();
            if ((await toggle.count()) > 0) {
              await toggle.click();
              await expect(page.locator(".pt-panel")).toBeVisible();
            }
            for (let depth = 0; depth < 2; depth += 1) {
              await page.locator(".agent-turn details").evaluateAll((all) => {
                for (const element of all) (element as HTMLDetailsElement).open = true;
              });
            }
            expect(await overflowing(page)).toEqual([]);
          });
        }
      }
    });
  }
}

test.describe("思考里没有可显示的句子", () => {
  for (const width of [390, 1440] as const) {
    test.describe(`${width}`, () => {
      test.use({ locale: "zh-CN", ...viewports[width] });
      test("滚动行给出已用时和已经做过的事，不露英文，也不撑宽页面", async ({ page }, info) => {
        await open(page, {
          locale: "zh-CN",
          level: "milestones",
          done: false,
          items: [
            ...command("c1", "核对各窗口三个月的办件量合计"),
            ["thinking.started"],
            ["thinking.delta", { delta: "Let me lay out the sheet structure first.\n" }],
          ],
        });
        const ticker = page.locator(".pt-ticker-line.is-now, .pt-ticker-line").last();
        await expect(ticker).toHaveText(
          /^正在思考 · (?:\d 分 )?\d+ 秒 · 上一步：核对各窗口三个月的办件量合计$/u,
        );
        await expect(page.locator(".process-timeline")).not.toContainText("Let me");
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
        await shot(page, info, `waiting-${width}.png`);
      });
    });
  }
});

/** 多步任务完成后追问：上一轮变成历史回复，模型全程没有调用收起标志。 */
async function followUp(page: Page, level: Level, team = false) {
  const copy = content["zh-CN"];
  const now = new Date().toISOString();
  const next = {
    id: "run_next",
    threadId: "thread_detail",
    status: "succeeded",
    createdAt: now,
    updatedAt: now,
  };
  let asked = false;
  const receipt = {
    receiptId: "receipt_next",
    inputSequence: 20,
    requestedMode: "auto",
    disposition: "queued",
    queuedRunId: next.id,
    createdAt: now,
    updatedAt: now,
  };
  const reply = (sequence: number, text: string, extra: Record<string, unknown> = {}) => ({
    sequence,
    role: "assistant",
    runId: "run_detail",
    text,
    hasProcess: true,
    createdAt: now,
    ...extra,
  });
  const node = (index: number) => ({
    milestones: [{ id: `m${index + 1}`, text: copy.nodes[index] }],
  });
  const context = [
    { sequence: 1, role: "user", runId: "run_detail", text: copy.request, createdAt: now },
    reply(2, `${copy.says[0]}\n${copy.nodes[0]}`, node(0)),
    reply(3, `${copy.says[1]}\n${copy.nodes[1]}`, node(1)),
    reply(4, copy.nodes[2] as string, node(2)),
    reply(5, copy.nodes[3] as string, node(3)),
    reply(6, copy.final, { finalReply: true }),
    { sequence: 7, role: "user", runId: next.id, text: "把会议时间改到下午", createdAt: now },
    { sequence: 8, role: "assistant", runId: next.id, text: "已改到下午。", createdAt: now },
  ];
  await open(page, {
    locale: "zh-CN",
    level,
    done: true,
    ...(team ? { query: "?team=tenant_one" } : {}),
    intercept: (request, pathname) => {
      const base = "/api/v1/threads/thread_detail";
      if (team && pathname === "/api/v1/public/user-app/features")
        return {
          teams: true,
          personalization: true,
          cloudDrive: true,
          scheduledTasks: true,
          skillCenter: true,
        };
      if (team && pathname === "/api/v1/me/teams")
        return {
          items: [{ id: "tenant_one", displayName: "公文组", role: "member", joinedAt: now }],
        };
      if (request.method() === "POST" && pathname === `${base}/inputs`) {
        asked = true;
        return receipt;
      }
      if (!asked) return undefined;
      if (pathname === `${base}/inputs/${receipt.receiptId}`) return receipt;
      if (pathname === `${base}/context`) return { items: context, hasMore: false };
      if (pathname === `${base}/runs`) return { items: [next] };
      if (pathname === `${base}/runs/${next.id}`) return next;
      if (pathname === `${base}/runs/${next.id}/events`)
        return { attemptId: "att_next", items: [], hasMore: false };
      if (pathname === `${base}/runs/${next.id}/artifacts`) return { items: [] };
      if (pathname === `${base}/runs/${next.id}/feedback`) return { feedback: null };
      return undefined;
    },
  });
  await expect(page.getByText("一、核验结果（优先告知）")).toBeVisible();
  await page.getByRole("textbox").last().fill("把会议时间改到下午");
  await page.getByRole("button", { name: "发送任务" }).click();
  await expect(page.getByText("已改到下午。")).toBeVisible();
}

test.describe("追问后上一轮的显示", () => {
  test.use({ locale: "zh-CN", ...viewports[1440] });

  const cases = (["detailed", "milestones", "result"] as const).flatMap((level) =>
    [false, true].map((team) => ({ level, team })),
  );
  for (const { level, team } of cases) {
    const space = team ? "团队" : "个人";
    test(`${space} ${level}：中间说明不在正文，最终回复只出现一次`, async ({ page }, info) => {
      const copy = content["zh-CN"];
      await followUp(page, level, team);
      const previous = page.locator(".agent-turn").first();
      const body = previous.locator(".agent-answer-block:visible");
      await expect(body).toHaveCount(1);
      await expect(body).toContainText("文档已生成并交付");
      await expect(body).not.toContainText(copy.says[0]);
      await expect(previous.getByText(copy.says[0])).toBeHidden();
      await expect(previous.getByText("一、核验结果（优先告知）")).toHaveCount(1);
      await expect(previous.locator('.pt-row[data-kind="node"]')).toHaveCount(
        level === "milestones" ? 4 : 0,
      );
      await previous.scrollIntoViewIfNeeded();
      await shot(page, info, `follow-up-${level}${team ? "-team" : ""}.png`);
      const toggle =
        level === "detailed"
          ? previous.locator(".final-answer-process > summary")
          : previous.getByRole("button", { name: /查看(其余)?过程/u });
      await toggle.click();
      // 重要节点档的其余过程从最后一个节点之后读起，只剩交付。
      await expect(previous).toContainText(
        level === "milestones" ? "notice.docx" : copy.purposes[3],
      );
      await expect(previous.getByText("一、核验结果（优先告知）")).toHaveCount(1);
    });
  }
});
