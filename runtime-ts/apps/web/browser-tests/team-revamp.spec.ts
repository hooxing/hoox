import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

const SAMPLE_TOKEN = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopA";
const SESSION_KEY = "hoox.auth-session.v2";

async function saveScreenshot(page: Page, info: TestInfo, filename: string): Promise<void> {
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

async function seedSession(
  page: Page,
  profile = { id: "user_lin", displayName: "林知夏", email: "lin.zhixia@qinghe-ops.cn" },
): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_demo",
        expiresAt: "2099-12-31T23:59:59.000Z",
        profile,
      }),
    },
  );
}

test("账号菜单承接团队切换与待处理邀请，侧栏仅展示当前团队对话，支持两步创建与三标签团队设置", async ({
  page,
}, info) => {
  await seedSession(page);

  let teams = [
    {
      id: "team_east",
      displayName: "华东渠道运营部",
      role: "owner" as const,
      joinedAt: "2026-10-12T08:00:00.000Z",
    },
    {
      id: "team_supply",
      displayName: "华南供应链协同组",
      role: "admin" as const,
      joinedAt: "2026-11-01T08:00:00.000Z",
    },
  ];
  let pendingInvitations = [
    {
      id: "inv_south",
      teamDisplayName: "华南零售拓展组",
      inviterDisplayName: "沈青松",
      role: "admin" as const,
      expiresAt: "2026-12-10T08:00:00.000Z",
      status: "can_accept" as const,
    },
  ];
  const members = [
    {
      membershipId: "mem_lin",
      userId: "user_lin",
      role: "owner" as const,
      joinedAt: "2026-10-12T08:00:00.000Z",
      displayName: "林知夏",
      email: "lin.zhixia@qinghe-ops.cn",
      avatarRef: null,
    },
    {
      membershipId: "mem_chen",
      userId: "user_chen",
      role: "admin" as const,
      joinedAt: "2026-10-15T08:00:00.000Z",
      displayName: "陈思语",
      email: "chen.siyu@qinghe-ops.cn",
      avatarRef: null,
    },
    {
      membershipId: "mem_zhou",
      userId: "user_zhou",
      role: "member" as const,
      joinedAt: "2026-10-20T08:00:00.000Z",
      displayName: "周明远",
      email: "zhou.mingyuan@qinghe-ops.cn",
      avatarRef: null,
    },
  ];
  let teamInvitations: unknown[] = [];
  let emailInvitesAvailable = false;
  let teamPreference = "默认按华东六省一市口径拆解经营指标与渠道返利，重要数据附环比变化。";
  let preferenceVersion = 2;

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const tenantId = request.headers()["x-tenant-id"];
    const data = (value: unknown, status = 200) =>
      route.fulfill({ status, json: { version: "v1", requestId: "req_demo", data: value } });

    if (request.method() === "GET" && pathname === "/api/v1/installation") {
      return data({ initialized: true });
    }
    if (request.method() === "GET" && pathname === "/api/v1/public/branding") {
      return data({});
    }
    if (request.method() === "GET" && pathname === "/api/v1/public/user-app") {
      return data({
        enabled: true,
        agent: {
          id: "agent_ops",
          displayName: "内部默认助手名",
          description: "内部说明",
          suggestedQuestions: ["整理本季度华东门店返利与冷链履约成本"],
        },
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/public/user-app/features") {
      return data({
        teams: true,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/auth/me") {
      return data({
        id: "user_lin",
        displayName: "林知夏",
        email: "lin.zhixia@qinghe-ops.cn",
        canAccessAdmin: false,
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/me/teams") {
      return data({ items: teams });
    }
    if (request.method() === "GET" && pathname === "/api/v1/me/team-capabilities") {
      return data({
        creation: { canCreate: true },
        limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: 20 },
        emailInvitesAvailable,
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/me/team-invitations") {
      return data({ items: pendingInvitations, nextCursor: null });
    }
    if (request.method() === "GET" && pathname === "/api/v1/threads") {
      if (tenantId === "team_east") {
        return data({
          items: [
            {
              id: "thread_east_1",
              tenantId: "team_east",
              title: "华东 Q4 经销商返利核对",
              status: "active",
              createdAt: "2026-12-01T08:00:00.000Z",
              updatedAt: "2026-12-02T08:00:00.000Z",
            },
          ],
        });
      }
      if (tenantId === "team_supply") {
        return data({
          items: [
            {
              id: "thread_supply_1",
              tenantId: "team_supply",
              title: "华南冷链干线运力排班",
              status: "active",
              createdAt: "2026-12-01T08:00:00.000Z",
              updatedAt: "2026-12-02T08:00:00.000Z",
            },
          ],
        });
      }
      return data({ items: [] });
    }
    if (request.method() === "POST" && pathname === "/api/v1/teams") {
      const body = request.postDataJSON() as { displayName: string };
      const created = {
        id: "team_north",
        displayName: body.displayName,
        role: "owner" as const,
        joinedAt: "2026-12-03T08:00:00.000Z",
      };
      teams = [...teams, created];
      return data(created);
    }
    if (request.method() === "PATCH" && pathname === "/api/v1/teams/team_east") {
      const body = request.postDataJSON() as { displayName: string };
      teams = teams.map((item) =>
        item.id === "team_east" ? { ...item, displayName: body.displayName } : item,
      );
      return data(teams.find((item) => item.id === "team_east"));
    }
    if (request.method() === "GET" && pathname.endsWith("/members")) {
      return data({ items: members });
    }
    if (request.method() === "GET" && pathname.endsWith("/personalization")) {
      return data({
        teamId: tenantId ?? "team_east",
        content: teamPreference,
        version: preferenceVersion,
        canEdit: true,
      });
    }
    if (request.method() === "PUT" && pathname.endsWith("/personalization")) {
      const body = request.postDataJSON() as { content: string };
      teamPreference = body.content;
      preferenceVersion += 1;
      return data({
        teamId: tenantId ?? "team_east",
        content: teamPreference,
        version: preferenceVersion,
        canEdit: true,
      });
    }
    if (request.method() === "GET" && pathname.endsWith("/invitations")) {
      return data({ items: teamInvitations, nextCursor: null });
    }
    if (request.method() === "POST" && pathname.endsWith("/invitations")) {
      const body = request.postDataJSON() as { role: "admin" | "member" };
      const invitation = {
        id: `inv_link_${teamInvitations.length + 1}`,
        kind: "link" as const,
        role: body.role,
        status: "active" as const,
        createdAt: "2026-12-03T08:00:00.000Z",
        expiresAt: "2026-12-10T08:00:00.000Z",
      };
      teamInvitations = [invitation, ...teamInvitations];
      return data({ invitation, token: SAMPLE_TOKEN }, 201);
    }
    if (request.method() === "DELETE" && pathname.includes("/invitations/")) {
      const id = pathname.split("/").at(-1);
      teamInvitations = teamInvitations.filter((item) => (item as { id?: string }).id !== id);
      return data({ revoked: true });
    }
    if (request.method() === "POST" && pathname === "/api/v1/team-invitations/accept") {
      pendingInvitations = [];
      const joined = {
        id: "team_south_expand",
        displayName: "华南零售拓展组",
        role: "admin" as const,
        joinedAt: "2026-12-03T08:00:00.000Z",
      };
      teams = [...teams, joined];
      return data({ team: joined, membership: members[0] });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.goto("/app");

  // 侧栏默认折叠成单行小条，只展示当前团队名与对话数，不展开「我的团队」列表、不显示个人角色标签、不展示内部助手名或用户 ID
  const sidebarTeam = page.locator(".team-sidebar-section");
  const sidebarTeamToggle = sidebarTeam.locator(".team-sidebar-toggle");
  await expect(sidebarTeam).toContainText("华东渠道运营部");
  await expect(sidebarTeam.locator(".team-sidebar-count")).toHaveText("1");
  await expect(sidebarTeamToggle).toHaveAttribute("aria-expanded", "false");
  await expect(sidebarTeam).not.toContainText("华东 Q4 经销商返利核对");
  await sidebarTeamToggle.click();
  await expect(sidebarTeamToggle).toHaveAttribute("aria-expanded", "true");
  await expect(sidebarTeam).toContainText("华东 Q4 经销商返利核对");
  await expect(sidebarTeam).not.toContainText("负责人");
  await expect(sidebarTeam).not.toContainText("管理员");
  await expect(sidebarTeam.locator("select")).toHaveCount(0);
  await expect(page.getByText("待处理的团队邀请")).toHaveCount(0);
  await expect(page.getByText("内部默认助手名")).toHaveCount(0);
  await expect(page.getByText("user_lin")).toHaveCount(0);
  await expect(page.getByText("刷新")).toHaveCount(0);

  // 打开左下角账号菜单：待处理邀请仅在此提示，我的团队不展示个人角色标签，无团队中心
  const accountTrigger = page.locator(".account-menu-trigger");
  await expect(accountTrigger).toContainText("1 邀请");
  await accountTrigger.click();
  const menu = page.locator(".account-menu-popover");
  await expect(menu.locator(".account-menu-pending-block")).toContainText("待处理邀请");
  await expect(menu.locator(".account-menu-pending-block")).toContainText("华南零售拓展组");
  await expect(menu.locator(".account-menu-pending-block")).toContainText("管理员");
  await expect(menu).toContainText("我的团队");
  const teamList = menu.locator(".account-menu-team-list");
  await expect(teamList).toContainText("华东渠道运营部");
  await expect(teamList).toContainText("华南供应链协同组");
  await expect(teamList).not.toContainText("负责人");
  await expect(teamList).not.toContainText("管理员");
  await expect(menu).not.toContainText("团队中心");
  await saveScreenshot(page, info, "01-web-sidebar-and-account-menu.png");

  // 两步创建团队流程
  await menu.getByRole("button", { name: "创建团队" }).click();
  const createDialog = page.getByRole("dialog", { name: "创建团队" });
  await expect(createDialog).toBeVisible();
  await createDialog.locator("input").fill("华北重点客户运营组");
  await saveScreenshot(page, info, "02-web-create-team-step1.png");

  await createDialog.getByRole("button", { name: "创建并邀请成员" }).click();
  const step2Dialog = page.getByRole("dialog", { name: "邀请成员" });
  await expect(step2Dialog).toContainText("「华北重点客户运营组」已创建");
  await expect(step2Dialog).toContainText(`/join#invite=${SAMPLE_TOKEN}`);
  await saveScreenshot(page, info, "03-web-create-team-step2-invite.png");

  // 检查邮箱邀请不可用态
  await step2Dialog.getByRole("tab", { name: /邮箱邀请/u }).click();
  await expect(step2Dialog).toContainText("邮箱邀请当前不可用");
  await expect(step2Dialog).toContainText("发信服务尚未配置");
  await saveScreenshot(page, info, "07-web-invite-dialog-email-disabled.png");

  await step2Dialog.getByRole("button", { name: /完成，进入/u }).click();

  // 从账号菜单切回「华东渠道运营部」并打开三标签团队设置
  await accountTrigger.click();
  await page.getByRole("button", { name: "打开「华东渠道运营部」设置" }).click();
  const settingsDialog = page.getByRole("dialog", { name: "团队设置" });
  await expect(settingsDialog).toContainText("林知夏");
  await expect(settingsDialog).toContainText("lin.zhixia@qinghe-ops.cn");
  await expect(settingsDialog).toContainText("陈思语");
  await expect(settingsDialog).toContainText("周明远");
  await expect(settingsDialog).not.toContainText("user_lin");
  await expect(settingsDialog).not.toContainText("user_chen");
  await saveScreenshot(page, info, "04-web-team-settings-members.png");

  await settingsDialog.getByRole("tab", { name: "团队偏好" }).click();
  await expect(settingsDialog.locator("textarea")).toHaveValue(teamPreference);
  await saveScreenshot(page, info, "05-web-team-settings-preference.png");

  await settingsDialog.getByRole("tab", { name: "设置" }).click();
  await expect(settingsDialog.getByRole("button", { name: "退出团队" })).toBeDisabled();
  await expect(settingsDialog.getByRole("button", { name: "解散团队" })).toBeVisible();
  await saveScreenshot(page, info, "06-web-team-settings-general-danger.png");

  await settingsDialog.getByRole("button", { name: "关闭团队设置" }).click();

  // 直接在账号菜单接受待处理邀请，无需手动刷新
  await accountTrigger.click();
  await menu.getByRole("button", { name: "接受并加入" }).click();
  await expect(page.locator(".team-sidebar-section")).toContainText("华南零售拓展组");
  emailInvitesAvailable = true;
  expect(emailInvitesAvailable).toBe(true);
});

test("侧栏团队区块默认折叠为单行小条，展开/折叠状态刷新保留且小条可直接发起团队对话", async ({
  page,
}, info) => {
  await seedSession(page);

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const tenantId = request.headers()["x-tenant-id"];
    const data = (value: unknown, status = 200) =>
      route.fulfill({ status, json: { version: "v1", requestId: "req_collapsible", data: value } });

    if (request.method() === "GET" && pathname === "/api/v1/installation") {
      return data({ initialized: true });
    }
    if (request.method() === "GET" && pathname === "/api/v1/public/branding") {
      return data({});
    }
    if (request.method() === "GET" && pathname === "/api/v1/public/user-app") {
      return data({
        enabled: true,
        agent: {
          id: "agent_ops",
          displayName: "内部默认助手名",
          description: "内部说明",
          suggestedQuestions: [],
        },
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/public/user-app/features") {
      return data({
        teams: true,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/auth/me") {
      return data({
        id: "user_lin",
        displayName: "林知夏",
        email: "lin.zhixia@qinghe-ops.cn",
        canAccessAdmin: true,
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/me/teams") {
      return data({
        items: [
          {
            id: "team_east",
            displayName: "华东渠道运营部",
            role: "owner",
            joinedAt: "2026-10-12T08:00:00.000Z",
          },
        ],
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/me/team-capabilities") {
      return data({
        creation: { canCreate: true },
        limits: { maxTeamsPerCreator: 3, maxMembersPerTeam: 20 },
        emailInvitesAvailable: false,
      });
    }
    if (request.method() === "GET" && pathname === "/api/v1/me/team-invitations") {
      return data({ items: [], nextCursor: null });
    }
    if (request.method() === "GET" && pathname === "/api/v1/threads") {
      if (tenantId === "team_east") {
        return data({
          items: [
            {
              id: "thread_east_1",
              tenantId: "team_east",
              title: "华东 Q4 经销商返利核对",
              status: "active",
              createdAt: "2026-12-01T08:00:00.000Z",
              updatedAt: "2026-12-02T08:00:00.000Z",
            },
            {
              id: "thread_east_2",
              tenantId: "team_east",
              title: "双十二重点门店备货复盘",
              status: "active",
              createdAt: "2026-12-02T08:00:00.000Z",
              updatedAt: "2026-12-03T08:00:00.000Z",
            },
          ],
        });
      }
      return data({
        items: [
          {
            id: "thread_personal_1",
            title: "今晚 22:00 计划上线 billing 账单核对",
            status: "active",
            createdAt: "2026-12-01T08:00:00.000Z",
            updatedAt: "2026-12-03T08:00:00.000Z",
          },
          {
            id: "thread_personal_2",
            title: "华东区支付回调服务排查记录",
            status: "active",
            createdAt: "2026-12-01T09:00:00.000Z",
            updatedAt: "2026-12-02T09:00:00.000Z",
          },
          {
            id: "thread_personal_3",
            title: "帮我调研一下云端 Agent 能力边界",
            status: "active",
            createdAt: "2026-12-01T10:00:00.000Z",
            updatedAt: "2026-12-02T10:00:00.000Z",
          },
        ],
      });
    }
    if (request.method() === "GET" && pathname.endsWith("/context")) {
      return data({ messages: [] });
    }
    if (request.method() === "GET" && pathname.endsWith("/runs")) {
      return data({ items: [] });
    }
    if (request.method() === "GET" && pathname.endsWith("/continuity")) {
      return data({ state: "idle", waitingRunId: null, sandboxState: null });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.goto("/app");

  const sidebarTeam = page.locator(".team-sidebar-section");
  const toggle = sidebarTeam.locator(".team-sidebar-toggle");
  await expect(sidebarTeam).toContainText("华东渠道运营部");
  await expect(sidebarTeam.locator(".team-sidebar-count")).toHaveText("2");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(sidebarTeam).not.toContainText("华东 Q4 经销商返利核对");
  await saveScreenshot(page, info, "team-sidebar-collapsed.png");

  // 折叠态可直接点击 + 发起团队对话
  await sidebarTeam.getByRole("button", { name: "在「华东渠道运营部」新建对话" }).click();
  await expect(page.getByText("当前将在「华东渠道运营部」中创建新会话")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  // 点击小条展开并截图
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(sidebarTeam).toContainText("华东 Q4 经销商返利核对");
  await expect(sidebarTeam).toContainText("双十二重点门店备货复盘");
  await expect(
    sidebarTeam.getByRole("button", { name: "打开「华东渠道运营部」团队设置" }),
  ).toBeVisible();
  await page.mouse.move(0, 0);
  await saveScreenshot(page, info, "team-sidebar-expanded.png");

  // 刷新后仍保持展开态
  await page.reload();
  await expect(page.locator(".team-sidebar-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".team-sidebar-section")).toContainText("华东 Q4 经销商返利核对");

  // 再次折叠并刷新，仍保持折叠态
  await page.locator(".team-sidebar-toggle").click();
  await expect(page.locator(".team-sidebar-toggle")).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(page.locator(".team-sidebar-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".team-sidebar-section")).not.toContainText("华东 Q4 经销商返利核对");
});

test("邀请确认页清理地址栏令牌并正确处理正常加入、过期、作废、功能关闭与策略不可用", async ({
  page,
}, info) => {
  await seedSession(page, {
    id: "user_chen",
    displayName: "陈思语",
    email: "chen.siyu@qinghe-ops.cn",
  });

  let previewMode: "can_accept" | "expired" | "revoked" | "disabled" | "unavailable" = "can_accept";

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_join", data: value } });

    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") return data({});
    if (pathname === "/api/v1/public/user-app/features") {
      if (previewMode === "unavailable") {
        return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
      }
      return data({
        teams: previewMode !== "disabled",
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      });
    }
    if (pathname === "/api/v1/team-invitations/preview") {
      if (previewMode === "expired") {
        return route.fulfill({
          status: 410,
          json: { error: { code: "TEAM_INVITATION_EXPIRED", message: "expired" } },
        });
      }
      if (previewMode === "revoked") {
        return route.fulfill({
          status: 410,
          json: { error: { code: "TEAM_INVITATION_REVOKED", message: "revoked" } },
        });
      }
      return data({
        teamDisplayName: "华东渠道运营部",
        inviterDisplayName: "林知夏",
        role: "member",
        expiresAt: "2026-12-10T08:00:00.000Z",
        status: "can_accept",
      });
    }
    if (pathname === "/api/v1/team-invitations/accept") {
      return data({
        team: {
          id: "team_east",
          displayName: "华东渠道运营部",
          role: "member",
          joinedAt: "2026-12-03T08:00:00.000Z",
        },
        membership: {
          membershipId: "mem_chen",
          userId: "user_chen",
          role: "member",
          joinedAt: "2026-12-03T08:00:00.000Z",
          displayName: "陈思语",
          email: "chen.siyu@qinghe-ops.cn",
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.goto(`/join#invite=${SAMPLE_TOKEN}`);
  // 浏览器取出片段令牌后立即清理地址栏
  await expect(page).toHaveURL(/\/join$/u);
  await expect(page.getByText("华东渠道运营部")).toBeVisible();
  await expect(page.getByText("林知夏")).toBeVisible();
  await expect(page.getByText("陈思语")).toBeVisible();
  await saveScreenshot(page, info, "08-web-join-page-confirm.png");

  await page.getByRole("button", { name: "确认加入团队" }).click();
  await expect(page.getByText("已加入「华东渠道运营部」")).toBeVisible();

  // 过期态
  previewMode = "expired";
  await page.goto(`/join#invite=${SAMPLE_TOKEN}`);
  await expect(page.getByText("邀请链接已过期")).toBeVisible();
  await saveScreenshot(page, info, "09-web-join-page-expired.png");

  // 作废态
  previewMode = "revoked";
  await page.goto(`/join#invite=${SAMPLE_TOKEN}`);
  await expect(page.getByText("邀请链接已作废")).toBeVisible();

  // 团队功能关闭态
  previewMode = "disabled";
  await page.goto(`/join#invite=${SAMPLE_TOKEN}`);
  await expect(page.getByText("团队功能当前未开启")).toBeVisible();
  await saveScreenshot(page, info, "web-join-team-disabled.png");

  previewMode = "unavailable";
  await page.goto(`/join#invite=${SAMPLE_TOKEN}`);
  await expect(page.getByText("暂时无法确认邀请")).toBeVisible();
  await expect(page.getByText("团队功能当前未开启")).toHaveCount(0);
  await saveScreenshot(page, info, "web-join-policy-unavailable.png");
});

test("五个功能开关全部关闭时用户端隐藏所有对应入口", async ({ page }, info) => {
  await seedSession(page);

  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_off", data: value } });

    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") return data({});
    if (pathname === "/api/v1/public/user-app") {
      return data({
        enabled: true,
        agent: {
          id: "agent_ops",
          displayName: "内部默认助手名",
          description: "",
          suggestedQuestions: ["汇总本周华东大区销售周报要点"],
        },
      });
    }
    if (pathname === "/api/v1/public/user-app/features") {
      return data({
        teams: false,
        personalization: false,
        cloudDrive: false,
        scheduledTasks: false,
        skillCenter: false,
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_lin",
        displayName: "林知夏",
        email: "lin.zhixia@qinghe-ops.cn",
        canAccessAdmin: false,
      });
    }
    if (pathname === "/api/v1/threads") return data({ items: [] });
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.goto("/app");
  await expect(page.getByRole("heading", { name: "准备好协作了吗？" })).toBeVisible();
  await expect(page.locator(".personalization-entry")).toHaveCount(0);
  await expect(page.locator(".skill-center-entry")).toHaveCount(0);
  await expect(page.locator(".automation-entry")).toHaveCount(0);
  await expect(page.locator(".cloud-drive-entry")).toHaveCount(0);
  await expect(page.locator(".team-sidebar-section")).toHaveCount(0);
  await page.locator(".account-menu-trigger").click();
  await expect(page.locator(".account-menu-teams")).toHaveCount(0);
  await saveScreenshot(page, info, "10-web-features-disabled.png");
});
