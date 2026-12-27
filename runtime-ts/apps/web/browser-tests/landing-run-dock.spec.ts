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

const replayCases = [
  {
    lang: "zh-CN",
    replay: "重放处理过程",
    readStep: "共享单车月度数据.csv",
    analyzeStep: "汇总租借次数与同比数据",
    chartStep: "绘制月度趋势图，整理 Word 报告",
    elapsedPattern: /已运行\s+(\d+)\s+秒/u,
    bogusDuration: /\d+\s*(?:分|秒)/u,
    deliverable: "共享单车运营复盘报告.docx",
  },
  {
    lang: "en",
    replay: "Replay the run",
    readStep: "Monthly bike-share rentals.csv",
    analyzeStep: "Summarize rentals and year-over-year growth",
    chartStep: "Chart monthly rentals and assemble the Word report",
    elapsedPattern: /Elapsed:\s+(\d+)s/u,
    bogusDuration: /\d+m\s+\d+s|\d+s/u,
    deliverable: "Bike-share operations review.docx",
  },
] as const;

for (const item of replayCases) {
  test(`系统时间调到一个月后，${item.lang} 官网运行演示各步耗时仍与动画一致`, async ({ page }) => {
    const oneMonthLater = new Date(Date.now() + 31 * 86_400_000);
    await page.clock.install({ time: oneMonthLater });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/landing-preview/workspace.html?surface=run&lang=${item.lang}`);

    const dock = page.locator(".run-progress-dock");
    await expect(dock.locator("summary")).toContainText("3/3");

    const nowMs = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(new Date(nowMs + 1_000));
    await page.getByRole("button", { name: item.replay }).click();
    await expect(dock.locator(".run-progress")).toHaveClass(/is-active/u);

    const ticker = page
      .locator(".process-timeline .pt-row[data-kind='live'] .pt-ticker-line")
      .last();
    const expectElapsedWithin = async (minSeconds: number, maxSeconds: number) => {
      const text = (await dock.locator("summary").textContent()) ?? "";
      const match = text.match(item.elapsedPattern);
      expect(match, `进度栏应显示合理秒数，实际：${text}`).not.toBeNull();
      const seconds = Number(match?.[1]);
      expect(seconds).toBeGreaterThanOrEqual(minSeconds);
      expect(seconds).toBeLessThanOrEqual(maxSeconds);
    };

    // 第 1 步（0s - 2.6s）：读取月度数据。
    await expect(ticker).toContainText(item.readStep);
    await expect(ticker).not.toContainText(item.bogusDuration);
    await expectElapsedWithin(0, 1);

    // 第 2 步（2.6s - 5.5s）：汇总租借次数与同比数据。
    await page.clock.runFor(3_700);
    await expect(ticker).toContainText(item.analyzeStep);
    await expect(ticker).not.toContainText(item.bogusDuration);
    await expectElapsedWithin(3, 4);

    // 第 3 步（5.5s - 9.2s）：绘制趋势图并整理 Word 报告。
    await page.clock.runFor(2_400);
    await expect(ticker).toContainText(item.chartStep);
    await expect(ticker).not.toContainText(item.bogusDuration);
    await expectElapsedWithin(5, 7);

    // 完成（9.2s 后）：任务结束并展示交付物。
    await page.clock.runFor(3_600);
    await expect(dock.locator("summary")).toContainText("3/3");
    await expect(page.locator(".inline-artifact-delivery")).toContainText(item.deliverable);
  });
}
