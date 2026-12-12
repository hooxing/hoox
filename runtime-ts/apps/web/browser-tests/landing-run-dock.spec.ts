import { expect, test } from "@playwright/test";

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`官网任务展示 ${viewport.width}px 的进度栏与输入框相接`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/landing-preview/workspace.html?surface=run&lang=zh-CN");
    const dock = page.locator(".run-progress-dock");
    const details = dock.locator("details");
    const summary = details.locator("summary");
    const assertJoined = async () => {
      const gap = await dock.evaluate((element) => {
        const composer = element.nextElementSibling;
        if (!composer?.matches(".composer")) throw new Error("进度栏后缺少输入框");
        return composer.getBoundingClientRect().top - element.getBoundingClientRect().bottom;
      });
      expect(Math.abs(gap)).toBeLessThan(1);
    };

    await expect(summary).toContainText("3/3");
    await expect(details).toHaveJSProperty("open", false);
    await assertJoined();
    await summary.click();
    await expect(details).toHaveJSProperty("open", true);
    await assertJoined();

    await page.getByRole("button", { name: "重放处理过程" }).click();
    await expect(dock.locator(".run-progress")).toHaveClass(/is-active/u);
    await expect(details).toHaveJSProperty("open", true);
    await assertJoined();
    await summary.click();
    await expect(details).toHaveJSProperty("open", false);
    await assertJoined();
  });
}
