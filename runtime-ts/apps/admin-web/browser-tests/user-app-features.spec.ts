import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";

const SESSION_KEY = "hoox.admin-session.v1";

async function saveScreenshot(page: Page, info: TestInfo, filename: string): Promise<void> {
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath, fullPage: true });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

test("管理后台用户端「功能」页签支持五项开关、team-creators 选人器与未配置发信跳转", async ({
  page,
}, info) => {
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_local-placeholder",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  let featureState = {
    generation: 2,
    features: {
      teams: true,
      personalization: true,
      cloudDrive: true,
      scheduledTasks: true,
      skillCenter: true,
    },
    team: {
      creationMode: "all" as "all" | "allowlist",
      creatorUserIds: [] as string[],
      maxTeamsPerCreator: 3,
      maxMembersPerTeam: null as number | null,
    },
    mail: {
      configured: false,
      configurationPath: "/user-app?tab=auth" as const,
    },
  };

  const creatorsDirectory = [
    { userId: "user_lin", displayName: "林知夏", email: "lin.zhixia@qinghe-ops.cn" },
    { userId: "user_shen", displayName: "沈青松", email: "shen.qingsong@qinghe-ops.cn" },
    { userId: "user_chen", displayName: "陈思语", email: "chen.siyu@qinghe-ops.cn" },
  ];

  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_admin_api", data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return data({
        productName: "青禾工作台",
        logoDataUrl: null,
        primaryColor: "#176b4d",
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") {
      return data({
        userId: "user_admin_lin",
        displayName: "林致远",
        email: "lin.zhiyuan@qinghe-ops.cn",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_admin_lin",
        displayName: "林致远",
        email: "lin.zhiyuan@qinghe-ops.cn",
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_ctrl", data: value } });

    if (pathname === "/v1/admin/control/access") {
      return data({
        allowed: true,
        actor: { displayName: "林致远", email: "lin.zhiyuan@qinghe-ops.cn" },
      });
    }
    if (pathname === "/v1/admin/control/agent-access") {
      return data({ canRead: true, canWrite: true, canPublish: true });
    }
    if (pathname === "/v1/admin/control/user-app" && request.method() === "GET") {
      return data({
        enabled: true,
        agentDefinitionId: "agent_legal_compliance",
        generation: 1,
        agent: {
          id: "agent_legal_compliance",
          displayName: "法务合规顾问",
          description: "审阅合同与合规条款",
          suggestedQuestions: [],
        },
      });
    }
    if (pathname === "/v1/admin/control/user-app/features" && request.method() === "GET") {
      return data(featureState);
    }
    if (pathname === "/v1/admin/control/user-app/features" && request.method() === "PUT") {
      const body = request.postDataJSON() as {
        features: typeof featureState.features;
        team: typeof featureState.team;
        expectedGeneration: number;
      };
      featureState = {
        ...featureState,
        generation: body.expectedGeneration + 1,
        features: body.features,
        team: body.team,
      };
      return data(featureState);
    }
    if (pathname === "/v1/admin/control/user-app/features/team-creators") {
      const q = (url.searchParams.get("query") ?? "").trim().toLowerCase();
      const filtered = creatorsDirectory.filter(
        (item) =>
          q === "" ||
          item.displayName.toLowerCase().includes(q) ||
          item.email.toLowerCase().includes(q),
      );
      return data({ items: filtered });
    }
    if (pathname === "/v1/admin/control/agent-definitions") {
      return data({
        canManage: true,
        defaultHarnessPrompt: "",
        builtinToolLimit: [],
        pinnedModelOptions: [],
        externalToolOptions: [],
        skillOptions: [],
        items: [],
      });
    }
    if (pathname === "/v1/admin/control/identity") {
      return data({
        versionToken: 3,
        emailPasswordEnabled: true,
        emailVerificationEnabled: false,
        smtpPort: 465,
        smtpSecure: true,
        smtpPasswordConfigured: false,
        registrationEnabled: true,
        phoneEnabled: false,
        smsWebhookSecretConfigured: false,
        providers: [
          { key: "google", enabled: false, clientId: "", secretConfigured: false },
          { key: "github", enabled: false, clientId: "", secretConfigured: false },
          { key: "wechat", enabled: false, clientId: "", secretConfigured: false },
          { key: "qq", enabled: false, clientId: "", secretConfigured: false },
        ],
      });
    }
    if (pathname === "/v1/admin/control/branding") {
      return data({
        generation: 1,
        configuration: {
          productName: "青禾工作台",
          logoDataUrl: null,
          primaryColor: "#176b4d",
          footerLinks: [],
          hiddenModules: [],
        },
      });
    }
    return data({});
  });

  await page.goto("/admin/user-app?tab=features");
  await expect(page.getByRole("button", { name: "保存功能设置" })).toBeVisible();
  await expect(page.getByText("按邮箱邀请需要先配置发信服务才能使用")).toBeVisible();
  await saveScreenshot(page, info, "11-admin-features-default-no-smtp.png");

  // 切换到「只有指定用户能创建」并选择创建人
  await page.getByText("团队创建权限与人数上限", { exact: true }).click();
  await page.getByRole("button", { name: /只有指定用户能创建/u }).click();
  await expect(page.getByText("林知夏")).toBeVisible();
  await page.getByRole("button", { name: "添加" }).first().click();
  await expect(page.getByText("已选 1 人")).toBeVisible();
  await saveScreenshot(page, info, "12-admin-features-allowlist-picker.png");

  // 保存功能设置
  await page.getByRole("button", { name: "保存功能设置" }).click();
  await expect(page.getByText("功能设置已保存并立即生效。")).toBeVisible();

  // 点击「前往配置发信服务」跳转到「账号方式」并高亮发信设置
  await page.getByRole("button", { name: /前往配置发信服务/u }).click();
  await expect(page.locator("#identity-mail-settings.is-highlighted")).toBeVisible();
  await expect(page.getByText("已定位至「发信邮箱与 SMTP」")).toBeVisible();
  await saveScreenshot(page, info, "13-admin-auth-smtp-highlighted.png");
  await page.setViewportSize({ width: 390, height: 844 });
  const authTab = page.getByRole("tab", { name: "账号方式" });
  await authTab.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "功能", exact: true })).toBeFocused();
  await expect(page.locator(".user-app-mail-callout-copy")).toBeVisible();
  await expect
    .poll(async () => (await page.locator(".user-app-mail-callout-copy").boundingBox())?.width)
    .toBeGreaterThan(100);
  await page.keyboard.press("ArrowLeft");
  await page.getByRole("button", { name: /接开发者自己的登录/ }).click();
  await expect(page.getByRole("button", { name: "保存开发者登录配置" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
