import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { chooseLanguage, chooseTheme } from "./header-controls.js";

const SESSION_KEY = "hoox.admin-session.v1";

async function saveScreenshot(
  page: Page,
  info: TestInfo,
  filename: string,
  fullPage = true,
): Promise<void> {
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
  const localPath = info.outputPath(filename);
  await page.screenshot({ path: localPath, fullPage, animations: "disabled" });
  const exportDir = process.env.HOOX_IMPL_SCREENSHOT_DIR;
  if (exportDir) {
    mkdirSync(exportDir, { recursive: true });
    copyFileSync(localPath, join(exportDir, filename));
  }
}

test("阿里云 Agent Sandbox 后台配置、中英文、深浅色与窄屏检查", async ({ page }, info) => {
  await page.setViewportSize({ width: 1360, height: 920 });
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
      window.localStorage.setItem("hoox.admin-theme.v1", "light");
    },
    {
      key: SESSION_KEY,
      value: JSON.stringify({
        accessToken: "hoox_session_local-placeholder",
        expiresAt: "2099-12-31T23:59:59.000Z",
      }),
    },
  );

  const sandboxControl = {
    generation: 5,
    routing: {
      mode: "weighted" as const,
      targets: [
        { providerKey: "e2b" as const, profileRevision: 1, weight: 1 },
        { providerKey: "tencent-ags" as const, profileRevision: 2, weight: 2 },
        { providerKey: "aliyun" as const, profileRevision: 1, weight: 3 },
      ],
    },
    profiles: [
      {
        revision: 1,
        createdAt: "2026-12-26T08:00:00.000Z",
        probeStatus: "healthy" as const,
        browserProbe: { ready: true, memoryMb: 4096 },
        configuration: {
          providerKey: "aliyun" as const,
          displayName: "阿里云 Agent Sandbox · 北京",
          endpoint: "cn-beijing.sandbox.aliyuncs.com",
          credentialConfigured: true,
          policy: {
            templateId: "template-office-placeholder",
            browserTemplateId: "template-browser-placeholder",
            sessionTtlSeconds: 3600,
            operationTimeoutMs: 60000,
            lifecycleTimeoutMs: 90000,
            pausedRetentionSeconds: 86400,
            idleAction: "pause" as const,
          },
        },
      },
      {
        revision: 2,
        createdAt: "2026-12-25T09:00:00.000Z",
        probeStatus: "healthy" as const,
        browserProbe: { ready: true, memoryMb: 2048 },
        configuration: {
          providerKey: "tencent-ags" as const,
          displayName: "腾讯云 AGS · 上海",
          endpoint: "ap-shanghai.tencentags.com",
          credentialConfigured: true,
          policy: {
            templateId: "hoox-office-base",
            browserTemplateId: "hoox-office-browser",
            sessionTtlSeconds: 3600,
            operationTimeoutMs: 60000,
            lifecycleTimeoutMs: 90000,
            pausedRetentionSeconds: 86400,
            idleAction: "pause" as const,
          },
        },
      },
      {
        revision: 1,
        createdAt: "2026-12-24T14:20:00.000Z",
        probeStatus: "healthy" as const,
        configuration: {
          providerKey: "e2b" as const,
          displayName: "E2B",
          endpoint: "e2b.app",
          credentialConfigured: true,
          policy: {
            templateId: "hoox-office-base",
            sessionTtlSeconds: 3600,
            operationTimeoutMs: 60000,
            lifecycleTimeoutMs: 90000,
            pausedRetentionSeconds: 86400,
            idleAction: "pause" as const,
          },
        },
      },
      {
        revision: 1,
        createdAt: "2026-12-23T10:15:00.000Z",
        probeStatus: "untested" as const,
        configuration: {
          providerKey: "cube" as const,
          displayName: "CubeSandbox",
          endpoint: "https://cube.example.test",
          credentialConfigured: false,
          policy: {
            templateId: "hoox-office-base-cube",
            sessionTtlSeconds: 1800,
            operationTimeoutMs: 60000,
            lifecycleTimeoutMs: 60000,
            pausedRetentionSeconds: 43200,
            idleAction: "pause" as const,
          },
        },
      },
    ],
  };

  await page.route("**/api/v1/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_api", data: value } });
    if (pathname === "/api/v1/installation") return data({ initialized: true });
    if (pathname === "/api/v1/public/branding") {
      return data({
        productName: "Hoox 管理后台",
        logoDataUrl: null,
        primaryColor: "#176b4d",
        footerLinks: [],
        hiddenModules: [],
      });
    }
    if (pathname === "/api/v1/auth/admin-principal") {
      return data({
        userId: "user_lin",
        displayName: "林涛",
        email: "lin.tao@hoox.local",
        role: "admin",
      });
    }
    if (pathname === "/api/v1/auth/me") {
      return data({
        id: "user_lin",
        displayName: "林涛",
        email: "lin.tao@hoox.local",
        canAccessAdmin: true,
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } });
  });

  await page.route("**/v1/admin/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const data = (value: unknown) =>
      route.fulfill({ json: { version: "v1", requestId: "req_ctrl", data: value } });

    if (pathname === "/v1/admin/control/access") {
      return data({ allowed: true, actor: { displayName: "林涛", email: "lin.tao@hoox.local" } });
    }
    if (pathname === "/v1/admin/control/agent-access") {
      return data({ canRead: true, canWrite: true, canPublish: true });
    }
    if (pathname === "/v1/admin/control/sandbox" && request.method() === "GET") {
      return data(sandboxControl);
    }
    if (pathname === "/v1/admin/control/sandbox/profiles/aliyun/1/probe") {
      return data({ healthy: false, durationMs: 1200 });
    }
    return data({});
  });

  await page.goto("/admin/sandboxes");
  await expect(page.locator("table").getByText("阿里云 Agent Sandbox")).toBeVisible();
  await expect(page.locator(".sandbox-provider-icon")).toBeVisible();

  const assertDesktopTableFits = async (verifyLabel: string) => {
    const scrollContainer = page.locator(".sandbox-configuration .table-scroll");
    const overflow = await scrollContainer.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
    const containerBox = await scrollContainer.boundingBox();
    const verifyButton = page
      .locator(".sandbox-configuration tbody tr")
      .last()
      .getByRole("button", { name: verifyLabel });
    const buttonBox = await verifyButton.boundingBox();
    expect(containerBox).not.toBeNull();
    expect(buttonBox).not.toBeNull();
    if (containerBox && buttonBox) {
      expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(
        containerBox.x + containerBox.width + 1,
      );
    }
  };
  await assertDesktopTableFits("验证连接");

  await page.locator("details > summary").click();
  await page.getByLabel("编辑供应商").selectOption("aliyun");
  const regionSelect = page.locator('select[name="endpoint"]');
  const apiKeyInput = page.locator('input[name="apiKey"]');
  await expect(regionSelect).toHaveValue("cn-beijing.sandbox.aliyuncs.com");
  // 同地域沿用上一版密钥，非必填；换地域清空并变必填；换回原地域恢复沿用。
  await expect(apiKeyInput).not.toHaveAttribute("required", "");
  await regionSelect.selectOption("cn-shanghai.sandbox.aliyuncs.com");
  await expect(apiKeyInput).toHaveAttribute("required", "");
  await regionSelect.selectOption("cn-beijing.sandbox.aliyuncs.com");
  await expect(apiKeyInput).not.toHaveAttribute("required", "");
  await saveScreenshot(page, info, "01-zh-light-desktop.png");

  // 触发阿里云探活失败，验证中文人话错误提示与深色主题。
  const aliyunRow = page.locator("tr", { hasText: "阿里云 Agent Sandbox" });
  await aliyunRow.getByRole("button", { name: "验证连接" }).click();
  await expect(page.getByRole("status")).toContainText("连接测试失败");
  await chooseTheme(page, "dark");
  await saveScreenshot(page, info, "02-zh-dark-desktop.png");

  // 切换英文与浅色主题，验证英文文案、地域列表且 1360px 下验证列不被裁切。
  await chooseTheme(page, "light");
  await chooseLanguage(page, "English");
  await expect(page.locator("table").getByText("Alibaba Cloud Agent Sandbox")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Connection test failed");
  await expect(
    page.locator('select[name="endpoint"] option', { hasText: "Beijing (cn-beijing)" }),
  ).toHaveCount(1);
  await assertDesktopTableFits("Verify connection");
  await saveScreenshot(page, info, "03-en-light-desktop.png");

  // 窄屏（英文深色 + 中文浅色）。
  await chooseTheme(page, "dark");
  await page.setViewportSize({ width: 412, height: 915 });
  await saveScreenshot(page, info, "04-en-dark-narrow.png");

  await chooseTheme(page, "light");
  await chooseLanguage(page, "中文");
  await saveScreenshot(page, info, "05-zh-light-narrow.png");
});
