import { expect, type Page, test } from "@playwright/test";

const origin = "http://127.0.0.1:4190";
const base = `${origin}/admin-demo`;
const run = "runs/city-operations/run-double-charge";
const agent = "agent-definitions/operations-review";

// 记录对浏览器真实存储的访问与一切页面发起的请求。
async function watch(page: Page) {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return;
    const type = request.resourceType();
    const allowed =
      url.origin === origin &&
      url.pathname.startsWith("/admin-demo/") &&
      request.method() === "GET" &&
      ["document", "script", "stylesheet", "image", "font", "manifest", "other"].includes(type);
    if (!allowed) requests.push(`${request.method()} ${type} ${request.url()}`);
  });
  page.on("websocket", (socket) => requests.push(`websocket ${socket.url()}`));
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const touched: string[] = [];
    Object.assign(window, { touchedStorage: touched });
    for (const method of ["getItem", "setItem", "removeItem", "clear"] as const) {
      const original = Storage.prototype[method] as (...args: string[]) => unknown;
      Object.assign(Storage.prototype, {
        [method](this: Storage, ...args: string[]) {
          touched.push(`${method} ${args[0] ?? ""}`);
          return original.apply(this, args);
        },
      });
    }
  });
  return { requests, errors };
}

async function expectIsolated(page: Page) {
  expect(
    await page.evaluate(() => (window as unknown as { touchedStorage: string[] }).touchedStorage),
  ).toEqual([]);
}

const pages: ReadonlyArray<readonly [path: string, zh: string, en: string]> = [
  ["agent-definitions", "车辆调度助理", "Fleet dispatch assistant"],
  [`${agent}?tab=config`, "Agent 指令", "Agent instructions"],
  [`${agent}?tab=verify`, "就地发起评测", "Run evaluation here"],
  [`${agent}?tab=delivery`, "API 接入", "API access"],
  ["evaluations", "共享单车复盘报告核验", "Bike-share review checks"],
  ["evaluations/report-checks", "注册用户对增量的贡献", "Growth from registered riders"],
  ["evaluations/report-checks/cases", "编辑断言", "Edit assertions"],
  ["evaluations/screening", "城市运营部", "City operations"],
  ["evaluations/screening/city-operations/screening-week-49", "问题分类分布", "Category breakdown"],
  ["runs", "还车", "returning a bike"],
  [run, "缺少依据", "without evidence"],
  ["user-app", "绑定 Agent", "Connected agent"],
  ["user-app?tab=auth", "邮箱密码", "Email and password"],
  ["user-app?tab=features", "定时任务", "Scheduled tasks"],
  ["user-app?tab=branding", "品牌设置", "Brand settings"],
  ["integrations", "经营看板", "Operations dashboard"],
  ["integrations/webhooks", "报告归档", "Report archive"],
  ["models", "平台默认模型", "Platform default model"],
  ["sandboxes", "新实例分配", "New instance distribution"],
  ["operations", "累计对话", "Total conversations"],
];

for (const lang of ["zh-CN", "en"] as const) {
  test(`示例后台各页可用且只请求静态资源（${lang}）`, async ({ page }) => {
    test.setTimeout(90_000);
    const observed = await watch(page);
    for (const [path, chinese, english] of pages) {
      await page.goto(`${base}/${path}${path.includes("?") ? "&" : "?"}lang=${lang}`);
      await expect(page.locator(".platform-content")).toContainText(
        lang === "en" ? english : chinese,
      );
      await expect(page.locator(".sample-badge")).toBeVisible();
      await expectIsolated(page);
    }
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/u);
    expect(observed).toEqual({ requests: [], errors: [] });
  });
}

test("写操作只给出说明，筛选可用，未开放页面不进导航", async ({ page }) => {
  const observed = await watch(page);
  await page.goto(`${base}/?lang=zh-CN`);
  await expect(page).toHaveURL(/\/admin-demo\/agent-definitions\?lang=zh-CN$/u);
  await page.locator(".ant-menu-submenu-title", { hasText: "平台管理" }).click();
  const menu = page.locator(".platform-menu");
  await expect(menu.getByRole("menuitem", { name: "运行环境" })).toBeVisible();
  for (const hidden of ["工具与 Skill", "管理凭据"]) await expect(menu).not.toContainText(hidden);

  await menu.getByRole("menuitem", { name: "运行记录" }).click();
  await page.getByRole("button", { name: "全部有问题" }).click();
  await expect(page.locator(".platform-content")).toContainText("还车后");
  await expect(page.locator(".platform-content")).not.toContainText("押金什么时候");

  await page.goto(`${base}/user-app?tab=branding&lang=zh-CN`);
  await page.getByRole("button", { name: "保存品牌设置" }).click();
  await expect(page.locator("#sample-notice")).toHaveText("这是示例后台，改动不会保存。");

  await page.goto(`${base}/user-app?lang=zh-CN`);
  await page.getByRole("link", { name: "打开用户端" }).first().click();
  await expect(page.locator("#sample-notice")).toHaveText("示例后台不包含这个页面。");

  await page.goto(`${base}/settings?lang=zh-CN`);
  await expect(page.locator(".sample-unavailable")).toBeVisible();

  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page).toHaveURL(/lang=en/u);
  await expect(page.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/en/");
  await expectIsolated(page);
  expect(observed).toEqual({ requests: [], errors: [] });
});

test("手机尺寸下示例后台不横向溢出", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/agent-definitions?lang=zh-CN`);
  await expect(page.locator(".sample-badge")).toBeVisible();
  await expect(page.locator(".platform-content")).toContainText("运营复盘助理");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
