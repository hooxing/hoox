import { expect, type Page, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const button = (page: Page) => page.locator(".pause");
const still = (page: Page) => page.locator(".is-still .horse-still");

const horse = (page: Page) => page.locator(".is-live .horse");

/** 统计 WebGL 绘制调用，用来确认播完后不再渲染。 */
async function countDraws(page: Page) {
  await page.addInitScript(() => {
    const counter = window as unknown as { draws: number };
    counter.draws = 0;
    const prototype = WebGLRenderingContext.prototype;
    const { drawArrays } = prototype;
    prototype.drawArrays = function (...args) {
      counter.draws++;
      drawArrays.apply(this, args);
    };
  });
  return () => page.evaluate(() => (window as unknown as { draws: number }).draws);
}

/** 记录画面里依次出现的马（静图或画布）和第一匹出现的时刻，以页面首次绘制为 0。 */
async function recordHorses(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    const record = { seen, first: 0 };
    (window as unknown as { horses: typeof record }).horses = record;
    const look = () => {
      const image = document.querySelector<HTMLImageElement>(".horse-still");
      const style = image && getComputedStyle(image);
      const now = [
        // 开发服务器由脚本注入样式，样式生效前不算
        image?.naturalWidth &&
          style?.position === "absolute" &&
          style.visibility === "visible" &&
          style.display !== "none" &&
          "静图",
        document.querySelector(".ride.is-live") && "画布",
      ]
        .filter(Boolean)
        .join("+");
      if (now !== (seen.at(-1) ?? "")) seen.push(now);
      const paint = performance.getEntriesByName("first-contentful-paint")[0];
      if (now && !record.first && paint) record.first = performance.now() - paint.startTime;
      requestAnimationFrame(look);
    };
    look();
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { horses: { seen: string[]; first: number } }).horses,
    );
}

test("首屏机械马直接跑入，播完停止渲染并可重播，上下文丢失时换成静图", async ({ page }) => {
  test.setTimeout(60_000);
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
  const films: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "fetch" && request.url().includes(".mp4"))
      films.push(new URL(request.url()).pathname);
  });
  const draws = await countDraws(page);
  const horses = await recordHorses(page);
  await page.goto("/");
  await expect(page.locator("h1")).toBeVisible();
  await expect(horse(page).or(still(page))).toBeVisible({ timeout: 20_000 });
  // 意外降级时，断言直接显示原因
  expect(errors).toEqual([]);
  await expect(button(page)).toHaveAttribute("aria-label", "播放动画", { timeout: 30_000 });
  // 从头到尾只有画布上的一匹马
  expect((await horses()).seen).toEqual(["画布"]);
  expect(films.length).toBe(1);
  expect(films[0]).toContain("film-phone");
  await page.waitForTimeout(800);
  const finished = await draws();
  expect(finished).toBeGreaterThan(0);
  await page.waitForTimeout(500);
  expect(await draws()).toBe(finished);

  await button(page).click();
  await expect(button(page)).toHaveAttribute("aria-label", "暂停动画");
  await expect.poll(draws).toBeGreaterThan(finished);

  await page.locator(".horse").evaluate((canvas: HTMLCanvasElement) => {
    canvas.getContext("webgl")?.getExtension("WEBGL_lose_context")?.loseContext();
  });
  await expect(still(page)).toBeVisible();
  await expect(button(page)).toBeHidden();
  expect(errors).toEqual([expect.stringContaining("WebGL 上下文丢失")]);
});

test("影片来不及时约 2.5 秒放静图并一直留着，点播放后跑入", async ({ page }) => {
  const horses = await recordHorses(page);
  await page.route(/\.mp4$/u, async (route) => {
    await new Promise((done) => setTimeout(done, 4000));
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.locator(".horse-still")).toBeVisible();
  await expect(button(page)).toHaveAttribute("aria-label", "播放动画");
  await page.waitForTimeout(4000);
  const { seen, first } = await horses();
  expect(seen).toEqual(["静图"]);
  // CI 机器绘制可能推迟，上限留得宽
  expect(first).toBeGreaterThan(1500);
  expect(first).toBeLessThan(4000);
  await button(page).click();
  await expect(horse(page)).toBeVisible();
  await expect(page.locator(".horse-still")).toBeHidden();
});

test("展示页等马停下再加载，访客先滚动则立即加载", async ({ page }) => {
  const slot = page.locator("#slot-agent iframe");
  await page.goto("/");
  await expect(horse(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(500);
  await expect(slot).toHaveCount(0);
  await expect(button(page)).toHaveAttribute("aria-label", "播放动画", { timeout: 20_000 });
  await expect(slot).toHaveCount(1);

  await page.goto("/");
  await expect(horse(page)).toBeVisible({ timeout: 20_000 });
  await page.mouse.wheel(0, 40);
  await expect(slot).toHaveCount(1, { timeout: 2000 });
  await expect(button(page)).toHaveAttribute("aria-label", "暂停动画");
});

test("脚本没到时，静图照样按时出现", async ({ page }) => {
  await page.route(/\/(?:page|hero)[^/]*\.js/u, () => undefined);
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.locator(".horse-still")).toBeVisible();
});

test("浏览器拒绝自动播放视频时照样跑入", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = () =>
      Promise.reject(new DOMException("低电量模式", "NotAllowedError"));
  });
  const horses = await recordHorses(page);
  await page.goto("/");
  await expect(horse(page)).toBeVisible({ timeout: 20_000 });
  expect((await horses()).seen).toEqual(["画布"]);
});

test("浏览器不支持 WebCodecs 时放静图", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(globalThis, "VideoDecoder");
  });
  await page.goto("/");
  await expect(still(page)).toBeVisible();
  await expect(button(page)).toBeHidden();
});

test("播放中打开「减少动态效果」立即换成静图，关闭后不自动起跑", async ({ page }) => {
  await page.goto("/");
  await expect(horse(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(800);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(still(page)).toBeVisible();
  await expect(horse(page)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(button(page)).toHaveAttribute("aria-label", "播放动画");
  await expect(page.locator(".horse-still")).toBeVisible();
  await button(page).click();
  await expect(horse(page)).toBeVisible();
});

test("影片加载失败时放静图", async ({ page }) => {
  await page.route(/\.mp4$/u, (route) => route.fulfill({ status: 404 }));
  await page.goto("/");
  await expect(still(page)).toBeVisible({ timeout: 30_000 });
  await expect(button(page)).toBeHidden();
});

for (const [locale, path, description] of [
  ["中文", "/", /机械战马/u],
  ["英文", "/en/", /mechanical warhorse/u],
] as const) {
  test(`${locale}首屏的静图和第一节不挡文字，横屏手机上副标题不压标题`, async ({ page }) => {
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
      expect((await box("#create")).y).toBeGreaterThanOrEqual(height - 2);
    }
  });
}
