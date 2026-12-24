import { expect, type Page, type TestInfo, test } from "@playwright/test";

const date = "2026-12-09T16:00:00.000Z";
const account = { id: "user_fixture", displayName: "Avery Kim", email: "avery@example.invalid" };
const team = { id: "team_fixture", displayName: "Field operations", role: "owner", joinedAt: date };
const thread = {
  id: "thread_fixture",
  title: "December report",
  status: "active",
  createdAt: date,
  updatedAt: date,
};
const run = {
  id: "run_fixture",
  threadId: thread.id,
  status: "running",
  createdAt: date,
  updatedAt: date,
};
const messages = [
  { role: "user", sequence: 1, text: "整理十二月报告。", createdAt: date, runId: run.id },
  { role: "assistant", sequence: 2, text: "这里是草稿。", createdAt: date, runId: run.id },
];
const artifact = {
  id: "artifact_fixture",
  name: "sample.csv",
  mediaType: "text/csv",
  resourceVersionId: "version_fixture",
  status: "published",
  createdAt: date,
  updatedAt: date,
};
const tools = [
  {
    eventId: "event_fixture",
    sequence: 0,
    occurredAt: date,
    type: "tool.started",
    kind: "agent_event",
    payload: {
      name: "write_file",
      callId: "call_fixture",
      presentation: { action: "write", title: "sample.csv" },
    },
  },
];

async function mockBrowserApi(page: Page, signedIn = false) {
  let streamRequests = 0;
  if (signedIn) {
    await page.addInitScript((profile) => {
      localStorage.setItem(
        "hoox.auth-session.v2",
        JSON.stringify({
          accessToken: "fixture-token",
          expiresAt: "2099-12-31T23:59:59.000Z",
          profile,
        }),
      );
    }, account);
  }
  const files = [
    {
      threadId: thread.id,
      threadTitle: thread.title,
      lastFileAt: date,
      fileCount: 1,
      files: [
        {
          threadId: thread.id,
          runId: run.id,
          resourceId: "resource_fixture",
          versionId: "version_fixture",
          entryName: artifact.name,
          mediaType: artifact.mediaType,
          sizeBytes: 1050,
          lastFileAt: date,
        },
      ],
    },
  ];
  const dataByPath: Readonly<Record<string, unknown>> = {
    "/api/v1/installation": { initialized: true },
    "/api/v1/public/branding": {
      productName: "Fieldnote",
      logoDataUrl: null,
      primaryColor: null,
      hiddenModules: [],
      footerLinks: [{ text: "Support", url: "https://example.invalid/support" }],
    },
    "/api/v1/public/user-app": {
      enabled: true,
      agent: {
        id: "agent_fixture",
        displayName: "Hidden assistant name",
        description: "",
        suggestedQuestions: ["Summarize last month's activity"],
      },
    },
    "/api/v1/public/user-app/features": {
      teams: true,
      personalization: true,
      cloudDrive: true,
      scheduledTasks: true,
      skillCenter: true,
    },
    "/api/v1/auth/config": {
      emailPasswordEnabled: true,
      emailVerificationEnabled: true,
      registrationEnabled: true,
      phoneEnabled: true,
      providers: [{ key: "google", enabled: true }],
    },
    "/api/v1/auth/me": account,
    "/api/v1/me/team-capabilities": {
      creation: { canCreate: true },
      limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: 12 },
      emailInvitesAvailable: true,
    },
    "/api/v1/me/teams": { items: [team] },
    "/api/v1/me/team-invitations": { items: [], nextCursor: null },
    "/api/v1/me/history-files": { items: files, range: {}, hasOlder: false },
    "/api/v1/me/personalization": {
      content: "Lead with a short summary.",
      version: 1,
      applyToTeamTasks: false,
    },
    "/api/v1/skills": { items: [] },
    "/api/v1/me/skills": { items: [] },
    "/api/v1/automations": {
      items: [
        {
          id: "automation_fixture",
          targetThreadId: thread.id,
          name: "Daily report",
          instruction: "Send a summary",
          status: "active",
          nextRunAt: date,
          rrule: "FREQ=DAILY;INTERVAL=1",
          timezone: "UTC",
        },
      ],
    },
    "/api/v1/threads": { items: [thread] },
    [`/api/v1/threads/${thread.id}`]: thread,
    [`/api/v1/threads/${thread.id}/runs`]: { items: [run] },
    [`/api/v1/threads/${thread.id}/context`]: { items: messages, hasMore: false },
    [`/api/v1/threads/${thread.id}/continuity`]: {
      queueDepth: 0,
      contextSequence: 2,
      compactionWindow: 0,
    },
    [`/api/v1/threads/${thread.id}/runs/${run.id}`]: run,
    [`/api/v1/threads/${thread.id}/runs/${run.id}/artifacts`]: { items: [artifact] },
    [`/api/v1/threads/${thread.id}/runs/${run.id}/events`]: {
      attemptId: "attempt_fixture",
      items: tools,
      hasMore: false,
    },
    [`/api/v1/teams/${team.id}/members`]: {
      items: [
        {
          membershipId: "member_fixture",
          userId: account.id,
          role: team.role,
          joinedAt: date,
          email: account.email,
          displayName: account.displayName,
          avatarRef: null,
        },
      ],
    },
    [`/api/v1/teams/${team.id}/invitations`]: { items: [], nextCursor: null },
    [`/api/v1/teams/${team.id}/personalization`]: {
      teamId: team.id,
      content: "",
      version: 1,
      canEdit: true,
    },
    "/api/v1/team-invitations/preview": {
      status: "can_accept",
      teamDisplayName: "Research",
      inviterDisplayName: "Robin Lee",
      role: "member",
      expiresAt: "2099-12-31T00:00:00Z",
    },
  };
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith("/events/stream")) {
      streamRequests += 1;
      return route.fulfill({
        contentType: "text/event-stream",
        body: `event: run-events\ndata: ${JSON.stringify({ run, page: { attemptId: "attempt_fixture", items: tools, hasMore: false } })}\n\nevent: end\ndata: {"reason":"settled"}\n\n`,
      });
    }
    if (pathname.endsWith("/artifacts/artifact_fixture/content"))
      return route.fulfill({
        contentType: "text/csv",
        headers: { "x-resource-version-id": artifact.resourceVersionId },
        body: "Region,Total\nWest,17\n",
      });
    if (pathname === "/api/v1/me/personalization" && route.request().method() !== "GET") {
      return route.fulfill({
        status: 500,
        json: { error: { code: "FIXTURE_UNKNOWN", message: "不可对外显示的报错" } },
      });
    }
    if (Object.hasOwn(dataByPath, pathname))
      return route.fulfill({ json: { data: dataByPath[pathname] } });
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });
  return { streamRequests: () => streamRequests };
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  const viewport = page.viewportSize();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    viewport?.width ?? 0,
  );
  await page.screenshot({
    path: info.outputPath(`ui-en-${viewport?.width}-${name}.png`),
    animations: "disabled",
  });
}

const toChinese = { name: "中文", exact: true } as const;
const toEnglish = { name: "English", exact: true } as const;

// 登录页用下拉菜单，账号菜单里仍是两段按钮。
async function chooseOnSignIn(page: Page, option: typeof toChinese | typeof toEnglish) {
  await page.locator(".ui-language-trigger").click();
  await page.getByRole("menuitemradio", option).click();
}

for (const locale of ["zh-CN", "en-US"]) {
  test.describe(`团队对话 (${locale})`, () => {
    test.use({ locale });

    test("接受邀请后，新对话的地址、请求和任务列表使用同一个团队", async ({ page }, info) => {
      const english = locale === "en-US";
      const language = english ? "en" : "zh";
      const title = english ? "Prepare the monthly report" : "准备月度运营报告";
      const workspaceUrl = `/app?team=${team.id}`;
      const created = {
        ...thread,
        title,
        tenantId: team.id,
        createdByUserId: account.id,
      };
      const firstRun = { ...run, status: "succeeded" };
      const threadPath = `/api/v1/threads/${created.id}`;
      const runPath = `${threadPath}/runs/${firstRun.id}`;
      let joined = false;
      let threadCreated = false;
      const writeScopes: (string | undefined)[] = [];
      await mockBrowserApi(page, true);
      await page.route("**/api/v1/team-invitations/accept", async (route) => {
        joined = true;
        return route.fulfill({ json: { data: { team: { ...team, role: "member" } } } });
      });
      await page.route("**/api/v1/me/teams", (route) =>
        route.fulfill({ json: { data: { items: joined ? [{ ...team, role: "member" }] : [] } } }),
      );
      await page.route(/\/api\/v1\/threads(?:[/?]|$)/u, async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const scope = request.headers()["x-tenant-id"];
        const data = (value: unknown) => route.fulfill({ json: { data: value } });
        if (pathname === "/api/v1/threads") {
          if (request.method() === "POST") {
            writeScopes.push(scope);
            threadCreated = true;
            return data(created);
          }
          return data({ items: threadCreated && scope === team.id ? [created] : [] });
        }
        if (pathname === `${threadPath}/inputs` && request.method() === "POST") {
          writeScopes.push(scope);
          return data({
            receiptId: "receipt_fixture",
            inputSequence: 1,
            queueSequence: 1,
            requestedMode: "auto",
            disposition: "queued",
            queuedRunId: firstRun.id,
            queuedRun: firstRun,
            createdAt: date,
            updatedAt: date,
          });
        }
        if (pathname === threadPath) return data(created);
        if (pathname === `${threadPath}/runs`) return data({ items: [firstRun] });
        if (pathname === runPath) return data(firstRun);
        if (pathname === `${threadPath}/context`) {
          return data({
            items: [
              { ...messages[0], text: title },
              { ...messages[1], text: english ? "I’ll prepare the report." : "我会准备这份报告。" },
            ],
            hasMore: false,
          });
        }
        if (pathname === `${runPath}/artifacts`) return data({ items: [] });
        if (pathname === `${runPath}/feedback`) return data({ feedback: null });
        if (pathname === `${runPath}/events/stream`) {
          const frame = { run: firstRun, page: { items: [], hasMore: false } };
          return route.fulfill({
            contentType: "text/event-stream",
            body: `event: run-events\ndata: ${JSON.stringify(frame)}\n\nevent: end\ndata: {"reason":"settled"}\n\n`,
          });
        }
        return route.fallback();
      });

      await page.goto("/join#invite=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopA");
      await page.getByRole("button", { name: english ? "Join team" : "确认加入团队" }).click();
      await page
        .getByRole("button", { name: english ? "Go to team workspace" : "进入团队空间" })
        .click();
      const teamWelcome = page.getByText(
        english
          ? /starting a conversation in Field operations/u
          : /当前将在「Field operations」中创建新会话/u,
      );
      await expect(teamWelcome).toBeVisible({ timeout: 3_000 });
      await expect(page).toHaveURL(workspaceUrl);
      await page.reload();
      await expect(teamWelcome).toBeVisible();
      await page.screenshot({ path: info.outputPath(`ui-${language}-joined-team-workspace.png`) });

      await page.locator("textarea").fill(title);
      await page.getByRole("button", { name: english ? "Send task" : "发送任务" }).click();
      await expect(page).toHaveURL(`/app/threads/${created.id}?team=${team.id}`);
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /Publish to team|发布到团队/u })).toHaveCount(
        0,
      );
      const teamSidebar = page.locator(".team-sidebar-section");
      const teamToggle = teamSidebar.locator(".team-sidebar-toggle");
      if ((await teamToggle.getAttribute("aria-expanded")) === "false") await teamToggle.click();
      await expect(teamSidebar.getByRole("button", { name: title, exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: title, exact: true })).toHaveCount(1);
      expect(writeScopes).toEqual([team.id, team.id]);
      await page.screenshot({
        path: info.outputPath(`ui-${language}-first-team-conversation.png`),
      });
    });

    for (const scope of ["personal", "team", "colleague"] as const) {
      test(`运行结束后直接显示交付文件 (${scope})`, async ({ page }, info) => {
        const english = locale === "en-US";
        const fileName = english ? "monthly-report.csv" : "月度运营报告.csv";
        const reply = english ? "The monthly report is ready." : "月度运营报告已生成。";
        const owner = scope === "colleague" ? "user_colleague" : account.id;
        const teamId = scope === "personal" ? undefined : team.id;
        const entry = { ...thread, createdByUserId: owner };
        const finished = { ...run, status: "succeeded", updatedAt: "2026-12-09T16:00:01.000Z" };
        const complete = Promise.withResolvers<void>();
        const continuityStarted = Promise.withResolvers<void>();
        const releaseContinuity = Promise.withResolvers<void>();
        let completed = false;
        const artifactScopes: (string | undefined)[] = [];
        const base = `/api/v1/threads/${entry.id}`;
        const runPath = `${base}/runs/${run.id}`;
        const finalEvents = [
          {
            type: "todo.updated",
            payload: {
              snapshot: {
                schemaVersion: 1,
                version: 1,
                todos: Array.from({ length: 5 }, (_, index) => ({
                  id: `task_${index}`,
                  content: `${english ? "Report step" : "报告步骤"} ${index + 1}`,
                  status: "completed",
                })),
              },
            },
          },
          { type: "tool.completed", payload: { name: "deliver_file", callId: "deliver" } },
          { type: "message.delta", payload: { delta: reply } },
          { type: "message.completed", payload: { stopReason: "stop" } },
        ].map((event, sequence) => ({
          ...event,
          eventId: `attempt_delivery-${sequence}`,
          sequence,
          kind: "agent_event",
          occurredAt: finished.updatedAt,
        }));

        await mockBrowserApi(page, true);
        await page.route(/\/api\/v1\/threads(?:[/?]|$)/u, async (route) => {
          const request = route.request();
          const { pathname } = new URL(request.url());
          const tenant = request.headers()["x-tenant-id"];
          const data = (value: unknown) => route.fulfill({ json: { data: value } });
          if (pathname === "/api/v1/threads")
            return data({ items: tenant === teamId ? [entry] : [] });
          if (pathname === base) return data(entry);
          if (pathname === `${base}/runs`) return data({ items: [completed ? finished : run] });
          if (pathname === runPath) return data(completed ? finished : run);
          if (pathname === `${base}/context`) return data({ items: [messages[0]], hasMore: false });
          if (pathname === `${base}/continuity`) {
            continuityStarted.resolve();
            await releaseContinuity.promise;
            return data({ queueDepth: 0, contextSequence: 1, compactionWindow: 0 });
          }
          if (pathname === `${runPath}/artifacts`) {
            artifactScopes.push(tenant);
            return data({ items: completed ? [{ ...artifact, name: fileName }] : [] });
          }
          if (pathname === `${runPath}/feedback`) return data({ feedback: null });
          if (pathname === `${runPath}/events/stream`) {
            await complete.promise;
            const frame = {
              run: finished,
              page: { attemptId: "attempt_delivery", items: finalEvents, hasMore: false },
            };
            return route.fulfill({
              contentType: "text/event-stream",
              body: `event: run-events\ndata: ${JSON.stringify(frame)}\n\nevent: end\ndata: {"reason":"settled"}\n\n`,
            });
          }
          return route.fallback();
        });

        const path = `/app/threads/${entry.id}${teamId === undefined ? "" : `?team=${teamId}`}`;
        try {
          await page.goto(path);
          await expect(page.locator(".conversation-header h1")).toBeVisible();
          await continuityStarted.promise;
          const heading = page.getByRole("heading", {
            name: english ? "Deliverable files" : "交付文件",
          });
          await expect(heading).toHaveCount(0);
          completed = true;
          complete.resolve();
          await expect(page.getByText(reply, { exact: true })).toBeVisible();
          await expect(page.getByText("5/5", { exact: true }).first()).toBeVisible();
          await expect(heading).toBeVisible({ timeout: 3_000 });
          await expect(
            page.getByRole("button", { name: `${english ? "Preview" : "预览"} ${fileName}` }),
          ).toBeEnabled();
          await expect(
            page.getByRole("button", { name: `${english ? "Download" : "下载"} ${fileName}` }),
          ).toBeEnabled();
          expect(artifactScopes).toContain(teamId);
          expect(artifactScopes.every((tenant) => tenant === teamId)).toBe(true);
          await expect(page).toHaveURL(path);
          await page.screenshot({
            path: info.outputPath(`ui-${english ? "en" : "zh"}-delivery-${scope}.png`),
          });
        } finally {
          complete.resolve();
          releaseContinuity.resolve();
        }
      });
    }

    test("阅读同事回复并新建沿用源标题的分支", async ({ page }, info) => {
      const english = locale === "en-US";
      const language = english ? "en" : "zh";
      const title = english ? "Monthly operations report" : "月度运营报告";
      const reply = english ? "The monthly figures are ready." : "月度数据已汇总。";
      const source = { ...thread, title, createdByUserId: "user_colleague" };
      const child = { ...source, id: "thread_branch", createdByUserId: account.id };
      const finished = { ...run, status: "succeeded" };
      let branched = false;
      let feedbackReads = 0;
      await mockBrowserApi(page, true);
      await page.route(/\/api\/v1\/threads(?:[/?]|$)/u, async (route) => {
        const { pathname } = new URL(route.request().url());
        const base = `/api/v1/threads/${source.id}`;
        const data = (value: unknown) => route.fulfill({ json: { data: value } });
        if (pathname === "/api/v1/threads") {
          const isTeam = route.request().headers()["x-tenant-id"] === team.id;
          return data({ items: isTeam ? (branched ? [child, source] : [source]) : [] });
        }
        if (pathname === `${base}/forks`) {
          expect(route.request().method()).toBe("POST");
          expect(route.request().postDataJSON()).toEqual({});
          branched = true;
          return data(child);
        }
        if (pathname === base) return data(source);
        if (pathname === `${base}/runs`) return data({ items: [finished] });
        if (pathname === `${base}/runs/${run.id}`) return data(finished);
        if (pathname === `${base}/runs/${run.id}/artifacts`) return data({ items: [] });
        if (pathname === `${base}/context`)
          return data({ items: [{ ...messages[1], text: reply }], hasMore: false });
        if (pathname === `${base}/runs/${run.id}/feedback`) feedbackReads += 1;
        const childBase = `/api/v1/threads/${child.id}`;
        if (pathname === childBase) return data(child);
        if (pathname === `${childBase}/runs`) return data({ items: [] });
        if (pathname === `${childBase}/context`)
          return data({
            items: [{ role: "assistant", sequence: 1, text: reply, createdAt: date }],
            hasMore: false,
          });
        return route.fallback();
      });

      await page.goto("/app");
      await page.locator(".team-sidebar-toggle").click();
      await page.getByRole("button", { name: title, exact: true }).click();
      await expect(page.getByText(reply, { exact: true })).toBeVisible();
      await expect(page.locator(".run-feedback")).toHaveCount(0);
      expect(feedbackReads).toBe(0);
      await page.screenshot({ path: info.outputPath(`ui-${language}-colleague-feedback.png`) });

      await page.getByRole("button", { name: english ? "New branch" : "新建分支" }).click();
      await expect(page).toHaveURL(new RegExp(`/threads/${child.id}\\?team=`));
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      await expect(page.getByText(reply, { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`ui-${language}-branch-title.png`) });
    });
  });
}

for (const width of [1440, 390]) {
  test.describe(`English workspace at ${width}px`, () => {
    test.use({
      locale: "en-US",
      timezoneId: "UTC",
      viewport: { width, height: width === 390 ? 844 : 960 },
    });

    test("sign-in, registration, language persistence and input retention", async ({
      page,
    }, info) => {
      await mockBrowserApi(page);
      await page.goto("/app");
      await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
      await expect(page).toHaveTitle("Fieldnote workspace");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
      await screenshot(page, info, "sign-in");
      const email = page.getByRole("textbox", { name: "Email", exact: true });
      await email.fill("avery@example.invalid");
      await chooseOnSignIn(page, toChinese);
      await expect(page.getByRole("heading", { name: "欢迎回来" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "邮箱", exact: true })).toHaveValue(
        "avery@example.invalid",
      );
      await expect(page).toHaveTitle("Fieldnote 工作台");
      await page.reload();
      await expect(page.getByRole("heading", { name: "欢迎回来" })).toBeVisible();
      await chooseOnSignIn(page, toEnglish);
      await page.getByRole("tab", { name: "Sign up" }).click();
      await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
      await expect(page.getByPlaceholder("Enter your password again")).toBeVisible();
      await expect(page.getByRole("button", { name: "Create account", exact: true })).toBeVisible();
      await screenshot(page, info, "registration");
    });

    test("conversation, account menu, dialogs, file preview and team invitation", async ({
      page,
    }, info) => {
      const api = await mockBrowserApi(page, true);
      await page.goto("/app/threads/thread_fixture");
      const composer = page.getByRole("textbox", { name: "Task for Fieldnote" });
      await expect(composer).toBeVisible();
      await expect(page.getByText("Writing", { exact: false }).first()).toBeVisible();
      await expect(page.getByText("整理十二月报告。")).toBeVisible();
      await expect(page.getByText("Hidden assistant name")).toHaveCount(0);
      await screenshot(page, info, "conversation");
      await composer.fill("A draft that must survive a language change");
      if (width === 390)
        await page.getByRole("button", { name: "Open conversation navigation" }).click();
      const menuTrigger = page.getByRole("button", { name: /Avery Kim/ });
      await menuTrigger.click();
      await screenshot(page, info, "account-menu");
      // 防止语言切换的选择器抬高 .account-menu-section button 的优先级而盖掉其他菜单项样式。
      const styles = await page.evaluate(() => {
        const css = (element: Element | null, ...names: string[]) => {
          if (!element) return null;
          const computed = getComputedStyle(element);
          return Object.fromEntries(names.map((name) => [name, computed.getPropertyValue(name)]));
        };
        const probe = document.createElement("span");
        probe.style.color = "var(--status-error-text)";
        document.body.append(probe);
        const danger = getComputedStyle(probe).color;
        probe.remove();
        const monogram = document.querySelector(".account-menu .team-monogram");
        const box = monogram?.getBoundingClientRect();
        return {
          danger,
          monogram: box ? { width: box.width, height: box.height } : null,
          create: css(
            document.querySelector(".account-menu-create-btn"),
            "border-top-width",
            "border-top-style",
          ),
          signOut: css(document.querySelector(".account-menu-session button"), "color"),
        };
      });
      expect(styles.monogram?.width).toBeGreaterThan(0);
      expect(styles.monogram?.width).toBe(styles.monogram?.height);
      expect(styles.create).toEqual({ "border-top-width": "1px", "border-top-style": "solid" });
      expect(styles.signOut).toEqual({ color: styles.danger });
      const requests = api.streamRequests();
      await page.getByRole("button", toChinese).click();
      await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible();
      await screenshot(page, info, "account-menu-zh");
      await page.getByRole("button", toEnglish).click();
      await expect(page.getByRole("button", { name: /Sign out/ })).toBeVisible();
      expect(api.streamRequests()).toBe(requests);
      await page.getByRole("button", { name: "Close account menu" }).click();

      for (const [entry, close, image] of [
        ["Personalization", "Close personalization", "personalization"],
        ["Skills", "Close skills", "skills"],
        ["Scheduled tasks", "Close scheduled tasks", "scheduled-tasks"],
        ["Drive", "Close drive", "drive"],
      ]) {
        await page.getByRole("button", { name: entry, exact: true }).click();
        if (entry === "Scheduled tasks") await expect(page.getByText(/Every 1 day$/)).toBeVisible();
        if (entry === "Drive")
          await expect(page.getByText("1 file", { exact: true })).toBeVisible();
        if (entry === "Personalization")
          await expect(page.getByRole("textbox", { name: "Custom instructions" })).toBeVisible();
        if (entry === "Skills")
          await expect(page.getByText("No skills available to install.")).toBeVisible();
        await screenshot(page, info, image ?? "");
        if (entry === "Personalization") {
          await page
            .getByRole("textbox", { name: "Custom instructions" })
            .fill("Keep the summary short.");
          await page.getByRole("button", { name: "Save", exact: true }).click();
          await expect(page.getByText("Something went wrong. Please try again.")).toBeVisible();
          await expect(page.getByText("不可对外显示的报错")).toHaveCount(0);
        }
        await page.getByRole("button", { name: close }).click();
        if (width === 390) {
          const open = page.getByRole("button", { name: "Open conversation navigation" });
          if (await open.isVisible()) await open.click();
        }
      }

      await menuTrigger.click();
      await page.getByRole("button", { name: "Create team", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Team name" })).toBeVisible();
      await screenshot(page, info, "create-team");
      await page.getByRole("button", { name: "Close create team" }).click();
      if (width === 390) {
        const open = page.getByRole("button", { name: "Open conversation navigation" });
        if (await open.isVisible()) await open.click();
      }
      await page.getByRole("button", { name: /Field operations, .* team conversation/ }).click();
      await page
        .getByRole("button", { name: "Open team settings for Field operations", exact: true })
        .click();
      await expect(page.getByRole("dialog", { name: "Team settings" })).toBeVisible();
      await expect(page.getByText("Members 1 / 12", { exact: true })).toBeVisible();
      await screenshot(page, info, "team-members");
      await page.getByRole("tab", { name: "Team preferences" }).click();
      await screenshot(page, info, "team-preferences");
      await page.getByRole("tab", { name: "Settings", exact: true }).click();
      await screenshot(page, info, "team-settings");
      await page.getByRole("button", { name: "Dissolve team", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Dissolve team" })).toBeVisible();
      await screenshot(page, info, "confirm");
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.getByRole("button", { name: "Close team settings" }).click();
      if (width === 390) {
        const close = page.getByRole("button", { name: "Close conversation navigation" });
        if (await close.isVisible()) await close.click();
      }
      await expect(composer).toHaveValue("A draft that must survive a language change");

      await page.getByRole("button", { name: "Preview sample.csv" }).click();
      await expect(page.getByRole("table", { name: "Data" })).toBeVisible();
      await screenshot(page, info, "file-preview");
      await page.getByRole("button", { name: "Close file preview" }).click();
      await page.goto("/join#invite=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopA");
      await expect(page.getByRole("button", { name: "Join team" })).toBeVisible();
      await screenshot(page, info, "team-invitation");
    });
  });
}
