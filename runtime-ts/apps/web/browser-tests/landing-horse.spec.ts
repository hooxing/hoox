import { expect, type Page, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const button = (page: Page) => page.locator(".pause");
const still = (page: Page) => page.locator(".is-still .horse-still");

/** 等马开始跑。软件渲染时准备画面可能超过自动起跑的时限，这时点播放。 */
async function waitForRun(page: Page) {
  await expect(async () => {
    if (await page.locator(".is-live, .is-still").count()) return;
    if ((await button(page).getAttribute("aria-label")) === "播放动画") await button(page).click();
    await expect(page.locator(".is-live, .is-still")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 60_000 });
}

/** 统计 WebGL 绘制调用，用来确认播完后不再渲染。 */
async function countDraws(page: Page) {
  await page.addInitScript(() => {
    const counter = window as unknown as { draws: number };
    counter.draws = 0;
    const prototype = WebGL2RenderingContext.prototype;
    const { drawElements } = prototype;
    prototype.drawElements = function (...args) {
      counter.draws++;
      drawElements.apply(this, args);
    };
  });
  return () => page.evaluate(() => (window as unknown as { draws: number }).draws);
}

test("首屏机械马播放一次后停止渲染，上下文丢失时换成静图", async ({ page }) => {
  // CI 用软件渲染，每帧最多推进 100 毫秒，播放时间比实际动画长得多
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Firefox 的控制台文本不含错误正文，由页面自己拼好
  await page.addInitScript(() => {
    const { warn } = console;
    console.warn = (...args) => warn(args.map(String).join(" "));
  });
  page.on("console", (message) => {
    if (message.text().includes("改用静图")) errors.push(message.text());
  });
  const draws = await countDraws(page);
  await page.goto("/");
  await expect(page.locator("h1")).toBeVisible();
  await waitForRun(page);
  // 意外降级时，断言直接显示原因
  expect(errors).toEqual([]);
  await expect(button(page)).toHaveAttribute("aria-label", "播放动画", { timeout: 90_000 });
  const finished = await draws();
  expect(finished).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(await draws()).toBe(finished);

  await page.locator(".horse").evaluate((canvas: HTMLCanvasElement) => {
    canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
  });
  await expect(still(page)).toBeVisible();
  await expect(button(page)).toBeHidden();
  expect(errors).toEqual([expect.stringContaining("WebGL 上下文丢失")]);
});

test("模型下载慢时先放静图，准备好后换成马，两者不同时出现", async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const seen = window as unknown as { overlapped: boolean };
    seen.overlapped = false;
    new MutationObserver(() => {
      seen.overlapped ||= document.querySelector(".is-live .horse-still") !== null;
    }).observe(document, { attributes: true, childList: true, subtree: true });
  });
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => {
    release = done;
  });
  await page.route(/\.glb$/u, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.locator(".horse-still")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".horse-still")).toHaveCSS("opacity", "1");
  await expect(page.locator(".horse")).toBeHidden();
  await expect(button(page)).toBeVisible();
  release();
  await waitForRun(page);
  await expect(page.locator(".is-live .horse")).toBeVisible();
  await expect(page.locator(".horse-still")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { overlapped: boolean }).overlapped)).toBe(
    false,
  );
});

test("模型加载失败时放静图", async ({ page }) => {
  // 只拦模型本身，不拦开发服务器上取地址的 ?url 模块
  await page.route(/\.glb$/u, (route) => route.fulfill({ status: 404 }));
  await page.goto("/");
  await expect(still(page)).toBeVisible({ timeout: 30_000 });
  await expect(button(page)).toBeHidden();
});

test("首屏向第一章过渡时，圆日遮住标题，不与新章节叠字", async ({ page }) => {
  await page.goto("/");
  // 遮罩圆到标题最远一角还差多少；没有遮罩时为 undefined
  const uncovered = () =>
    page.locator("h1").evaluate((element) => {
      const circle = /at ([-\d.]+)px ([-\d.]+)px, .*? ([\d.]+)px/u.exec(
        getComputedStyle(element).maskImage,
      );
      if (!circle) return undefined;
      const [x, y, radius] = circle.slice(1).map(Number) as [number, number, number];
      const { offsetWidth: w, offsetHeight: h } = element as HTMLElement;
      return Math.hypot(Math.max(x, w - x), Math.max(y, h - y)) - radius;
    });
  expect(await uncovered()).toBeUndefined();
  await page.evaluate(() => scrollTo(0, innerHeight * 0.6));
  await expect.poll(uncovered).toBeLessThanOrEqual(0);
  await page.evaluate(() => scrollTo(0, 0));
  await expect.poll(uncovered).toBeUndefined();
});

for (const [locale, path, description] of [
  ["中文", "/", /机械战马/u],
  ["英文", "/en/", /mechanical warhorse/u],
] as const) {
  test(`${locale}首屏的静图和第一章不挡文字，横屏手机上副标题不压标题`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
      [844, 390],
      [667, 375],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(path);
      await expect(still(page)).toBeVisible();
      await expect(still(page)).toHaveAttribute("alt", description);
      const box = async (selector: string) => {
        const value = await page.locator(selector).first().boundingBox();
        if (!value) throw new Error(`${selector} 不可见`);
        return value;
      };
      const title = await box("h1");
      const subtitle = await box(".hero .call .sub");
      expect(title.y + title.height).toBeLessThanOrEqual(subtitle.y);
      expect((await box(".hero .B")).y).toBeGreaterThanOrEqual(height - 2);
    }
  });
}
