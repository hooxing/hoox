import type { Page } from "@playwright/test";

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
