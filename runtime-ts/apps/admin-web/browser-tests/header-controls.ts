import { expect, type Page } from "@playwright/test";

export async function chooseLanguage(page: Page, language: "中文" | "English") {
  await page.locator(".ui-language-trigger").click();
  await page.getByRole("menuitemradio", { name: language, exact: true }).click();
}

export async function chooseTheme(page: Page, theme: string) {
  const toggle = page.locator(".platform-theme-toggle");
  for (let step = 0; step < 2; step++) {
    if ((await toggle.getAttribute("data-preference")) === theme) break;
    await toggle.click();
  }
  // 移开指针，避免主题提示进入随后的截图。
  await page.mouse.move(0, 0);
}

/**
 * 等下拉浮层进场结束再点选项。动画期间点击会被判为不稳定，Playwright 重试时改用别的滚动对齐方式，
 * 页面一滚动浮层就在按下与抬起之间重新定位，点击落空且浮层保持打开。
 */
export async function clickSelectOption(page: Page, text: string) {
  const option = page.locator(".ant-select-item-option", { hasText: text });
  const dropdown = page.locator(".ant-select-dropdown:visible", { has: option });
  await expect(dropdown).not.toHaveClass(/ant-slide-(up|down)/u);
  await option.click();
}
