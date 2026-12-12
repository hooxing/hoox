import { expect, test } from "@playwright/test";

const cases = [
  {
    locale: "zh-CN",
    width: 390,
    height: 844,
    tabs: ["配置", "验证", "发布与交付"],
    liveVersion: "第 3 版线上",
    history: "全部版本 →",
    liveDelivery: "用户端已使用本 Agent 的最新已发布版本。",
    apiTitle: "月度复盘",
    evaluation: "去评测",
    tryRun: "试跑",
    message: "用户消息",
    startRun: "发起运行",
    offlineNotice: "此处为离线展示，未执行该操作。",
  },
  {
    locale: "en",
    width: 1440,
    height: 900,
    tabs: ["Configuration", "Verify", "Publish & deliver"],
    liveVersion: "Version 3 live",
    history: "All versions →",
    liveDelivery: "The user app is using the latest published version of this agent.",
    apiTitle: "Monthly review",
    evaluation: "Run evaluation",
    tryRun: "Playground",
    message: "User message",
    startRun: "Start run",
    offlineNotice: "This action is disabled in the offline demo.",
  },
] as const;

for (const copy of cases) {
  test(`${copy.locale} 官网演示支持后台详情的浏览流程，试跑保持离线`, async ({ page }) => {
    await page.setViewportSize({ width: copy.width, height: copy.height });
    const apiRequests: string[] = [];
    await page.route(/\/(?:api\/)?v1\//u, (route) => {
      apiRequests.push(route.request().url());
      return route.abort();
    });
    await page.goto(`/admin/landing-preview/admin.html?surface=agent&lang=${copy.locale}`);

    const tabs = page.getByRole("tablist").getByRole("tab");
    await expect(tabs).toHaveText([...copy.tabs]);
    await expect(page.getByText(copy.liveVersion, { exact: true })).toBeVisible();
    await expect(page.locator(".agent-summary-grid")).toBeVisible();
    const version = page.getByRole("tabpanel").getByRole("combobox");
    expect((await version.boundingBox())?.width).toBeGreaterThan(150);

    await page.getByRole("button", { name: copy.history, exact: true }).click();
    await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(copy.liveDelivery, { exact: true })).toBeVisible();
    await expect(page.getByText("https://app.rideops.example/", { exact: true })).toBeVisible();
    const apiExample = page.locator(".agent-delivery-example");
    await expect(apiExample).toContainText("POST https://admin.rideops.example/api/v1/threads");
    await expect(apiExample).toContainText(`"title":"${copy.apiTitle}"`);
    await expect(page.locator("body")).not.toContainText("0".repeat(64));

    await page.getByRole("button", { name: copy.evaluation, exact: true }).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("heading", { name: copy.tryRun, exact: true })).toBeVisible();
    await page.getByRole("textbox", { name: copy.message, exact: true }).fill("Bike-share review");
    await page.getByRole("button", { name: copy.startRun, exact: true }).click();
    await expect(page.locator("#preview-notice")).toHaveText(copy.offlineNotice);

    await tabs.nth(2).click();
    await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
    expect(apiRequests).toEqual([]);
  });
}

test("中文模型服务演示使用验证连接文案", async ({ page }) => {
  await page.goto("/admin/landing-preview/admin.html?surface=model&lang=zh-CN");
  await expect(page.getByRole("heading", { name: "模型服务", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "验证连接", exact: true }).first().click();
  await expect(page.locator("#preview-notice")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("测试");
});
