import { expect, test } from "@playwright/test";

for (const [language, url] of [
  ["zh", "/"],
  ["en", "/en/"],
] as const) {
  test(`首页 ${language} 的 npm 安装命令在手机上完整可见`, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(url);
    const tip = page.locator("#publish .small");
    await tip.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.evaluate(() => document.fonts.ready);
    await expect(tip.locator("code")).toBeInViewport({ ratio: 1 });
    expect(await tip.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await tip.screenshot({ path: info.outputPath(`ui-${language}-landing-install.png`) });
  });
}
