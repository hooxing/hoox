import { expect, test } from "@playwright/test";

const cases = [
  {
    locale: "zh-CN",
    // 600px 以下的演示收起版本历史，这里取仍显示它的窄屏宽度。
    width: 700,
    height: 844,
    tabs: ["配置", "评测", "运行记录", "发布与交付"],
    liveVersion: "第 3 版线上",
    liveDelivery: "使用中",
    apiTitle: "月度复盘",
    evaluation: "去评测",
    messagePlaceholder: "发一条消息试跑…（Enter 发送，Shift+Enter 换行）",
    sendRun: "发送",
    offlineNotice: "此处为离线展示，未执行该操作。",
    narrowChat: "试跑",
  },
  {
    locale: "en",
    width: 1440,
    height: 900,
    tabs: ["Configuration", "Evaluations", "Runs", "Publish & deliver"],
    liveVersion: "Version 3live",
    liveDelivery: "In use",
    apiTitle: "Monthly review",
    evaluation: "Run evaluation",
    messagePlaceholder: "Send a message to test… (Enter to send, Shift+Enter for newline)",
    sendRun: "Send",
    offlineNotice: "This action is disabled in the offline demo.",
    narrowChat: "Playground",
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
    await expect(page.locator(".agent-ebar-versions")).toContainText(
      copy.locale === "en" ? "Version 3" : "第 3 版",
    );
    await expect(page.locator(".agent-split-cfg")).toBeVisible();

    if (copy.width < 1100) {
      await page.getByRole("button", { name: copy.narrowChat, exact: true }).click();
    }
    await page.locator(".agent-chat-inbox textarea").fill("Bike-share review");
    await page.getByRole("button", { name: copy.sendRun, exact: true }).click();
    await expect(page.locator("#preview-notice")).toHaveText(copy.offlineNotice);

    await tabs.nth(2).click();
    await expect(page.locator(".runs-table tbody tr").first()).toBeVisible();

    await tabs.nth(3).click();
    await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText(copy.liveDelivery, { exact: true })).toBeVisible();
    await expect(page.getByText("https://app.rideops.example/", { exact: true })).toBeVisible();
    await page
      .getByRole("button", { name: copy.locale === "en" ? "API example" : "调用示例", exact: true })
      .click();
    const apiExample = page.locator(".agent-delivery-example");
    await expect(apiExample).toContainText("POST https://admin.rideops.example/api/v1/threads");
    await expect(apiExample).toContainText(`"title":"${copy.apiTitle}"`);
    await expect(page.locator("body")).not.toContainText("0".repeat(64));

    await page.getByRole("button", { name: copy.evaluation, exact: true }).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

    await tabs.nth(3).click();
    await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true");
    expect(apiRequests).toEqual([]);
  });
}
