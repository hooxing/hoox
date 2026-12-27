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

  const assertBrowserInputMatchesForm = async (desktopAligned: boolean) => {
    const templateInput = page.locator('input[name="templateId"]');
    const browserInput = page.locator('input[name="browserTemplateId"]');
    const readInputStyle = (el: HTMLInputElement) => {
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        height: Math.round(rect.height),
        borderRadius: style.borderRadius,
        borderTopWidth: style.borderTopWidth,
        borderTopStyle: style.borderTopStyle,
        borderTopColor: style.borderTopColor,
        backgroundColor: style.backgroundColor,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
      };
    };
    // 等待主题切换后的边框/背景 140ms CSS 过渡收敛，再比较两者的计算样式。
    const waitAnimations = async (el: HTMLInputElement) => {
      await Promise.all(
        el.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
      );
    };
    await expect(async () => {
      await Promise.all([
        templateInput.evaluate(waitAnimations),
        browserInput.evaluate(waitAnimations),
      ]);
      const [templateStyle, browserStyle] = await Promise.all([
        templateInput.evaluate(readInputStyle),
        browserInput.evaluate(readInputStyle),
      ]);
      expect(browserStyle).toEqual(templateStyle);
    }).toPass();

    // 验证键盘聚焦态（:focus-visible）与同表单输入框一致（等待 border-color 140ms 过渡收敛）。
    const focusBorderColor = await templateInput.evaluate((el) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--ink-primary)";
      el.ownerDocument.body.append(probe);
      const resolved = window.getComputedStyle(probe).color;
      probe.remove();
      return resolved;
    });
    const readFocusStyle = async (locator: typeof templateInput) => {
      await locator.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(locator).toHaveCSS("border-top-color", focusBorderColor);
      return locator.evaluate((el) => {
        const style = window.getComputedStyle(el);
        return {
          borderTopColor: style.borderTopColor,
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
        };
      });
    };
    const templateFocus = await readFocusStyle(templateInput);
    const browserFocus = await readFocusStyle(browserInput);
    expect(browserFocus).toEqual(templateFocus);
    await browserInput.evaluate((el) => el.blur());

    const inputBox = await browserInput.boundingBox();
    const checklistBox = await page.locator(".sandbox-browser-checklist").boundingBox();
    const pillBox = await page.locator(".sandbox-browser-requirement-pill").boundingBox();
    const quickActions = page.locator(".sandbox-browser-quick-actions");
    const quickActionsBox = await quickActions.boundingBox();
    const actionButtons = quickActions.locator("button");
    const firstBtnBox = await actionButtons.nth(0).boundingBox();
    const secondBtnBox = await actionButtons.nth(1).boundingBox();

    expect(inputBox).not.toBeNull();
    expect(checklistBox).not.toBeNull();
    expect(pillBox).not.toBeNull();
    expect(quickActionsBox).not.toBeNull();
    expect(firstBtnBox).not.toBeNull();
    expect(secondBtnBox).not.toBeNull();

    if (inputBox && checklistBox && pillBox && quickActionsBox && firstBtnBox && secondBtnBox) {
      const sectionOverflow = await page.locator(".sandbox-browser-section").evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(sectionOverflow.scrollWidth).toBeLessThanOrEqual(sectionOverflow.clientWidth + 1);

      const inputRowBottom = Math.max(
        inputBox.y + inputBox.height,
        quickActionsBox.y + quickActionsBox.height,
      );
      expect(checklistBox.y - inputRowBottom).toBeGreaterThanOrEqual(12);

      if (desktopAligned) {
        expect(Math.abs(firstBtnBox.y - inputBox.y)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(firstBtnBox.height - inputBox.height)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(secondBtnBox.y - inputBox.y)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(secondBtnBox.height - inputBox.height)).toBeLessThanOrEqual(1.5);
        const pillRight = pillBox.x + pillBox.width;
        const actionsRight = quickActionsBox.x + quickActionsBox.width;
        expect(Math.abs(pillRight - actionsRight)).toBeLessThanOrEqual(2);
      } else {
        expect(quickActionsBox.y - (inputBox.y + inputBox.height)).toBeGreaterThanOrEqual(8);
        const rowBox = await page.locator(".sandbox-browser-input-row").boundingBox();
        expect(rowBox).not.toBeNull();
        if (rowBox) {
          expect(
            Math.abs(inputBox.x + inputBox.width - (rowBox.x + rowBox.width)),
          ).toBeLessThanOrEqual(2);
        }
      }
    }
  };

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

  // 1440px 中文浅色：检查对齐与聚焦态。
  await page.setViewportSize({ width: 1440, height: 960 });
  await assertBrowserInputMatchesForm(true);
  await saveScreenshot(page, info, "01-zh-light-1440.png");

  // 1360px 中文浅色与深色。
  await page.setViewportSize({ width: 1360, height: 920 });
  await assertBrowserInputMatchesForm(true);
  await saveScreenshot(page, info, "02-zh-light-1360.png");

  // 触发阿里云探活失败，验证中文人话错误提示与深色主题。
  const aliyunRow = page.locator("tr", { hasText: "阿里云 Agent Sandbox" });
  await aliyunRow.getByRole("button", { name: "验证连接" }).click();
  await expect(page.getByRole("status")).toContainText("连接测试失败");
  await chooseTheme(page, "dark");
  await assertBrowserInputMatchesForm(true);
  await saveScreenshot(page, info, "03-zh-dark-1360.png");

  // 切换英文：验证 1440 浅色、1360 深色及验证列不被裁切。
  await chooseTheme(page, "light");
  await chooseLanguage(page, "English");
  await expect(page.locator("table").getByText("Alibaba Cloud Agent Sandbox")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Connection test failed");
  await expect(
    page.locator('select[name="endpoint"] option', { hasText: "Beijing (cn-beijing)" }),
  ).toHaveCount(1);
  await assertDesktopTableFits("Verify connection");
  await page.setViewportSize({ width: 1440, height: 960 });
  await assertBrowserInputMatchesForm(true);
  await saveScreenshot(page, info, "04-en-light-1440.png");

  await page.setViewportSize({ width: 1360, height: 920 });
  await chooseTheme(page, "dark");
  await assertBrowserInputMatchesForm(true);
  await saveScreenshot(page, info, "05-en-dark-1360.png");

  // 窄屏 412px（英文深色 + 中文浅色）。
  await page.setViewportSize({ width: 412, height: 915 });
  await assertBrowserInputMatchesForm(false);
  await saveScreenshot(page, info, "06-en-dark-412.png");

  await chooseTheme(page, "light");
  await chooseLanguage(page, "中文");
  await assertBrowserInputMatchesForm(false);
  await saveScreenshot(page, info, "07-zh-light-412.png");
});
