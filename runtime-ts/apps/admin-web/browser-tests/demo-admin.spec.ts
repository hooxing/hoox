import { expect, type Locator, type Page, test } from "@playwright/test";
import { chooseLanguage } from "./header-controls.js";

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

for (const runOrigin of ["playground", "evaluation"] as const) {
  test(`示例后台用本地应答隐藏 ${runOrigin} 的空产物列表`, async ({ page }) => {
    const observed = await watch(page);
    await page.goto(`${base}/agent-definitions/rider-support?tab=runs&lang=zh-CN`);
    await expect(page.locator(".sample-badge")).toBeVisible();
    const replies = await page.evaluateHandle(
      ({ run, runOrigin }) => {
        const replies: number[] = [];
        const sampleFetch = window.fetch;
        const detail = `/v1/admin/control/${run}`;
        window.fetch = async (input, init) => {
          const response = await sampleFetch(input, init);
          const path = new URL(input instanceof Request ? input.url : String(input), location.href)
            .pathname;
          if (path === `${detail}/artifacts`) replies.push(response.status);
          if (path !== detail && path !== `${detail}/content`) return response;
          const envelope = await response.json();
          envelope.data.run.origin = runOrigin;
          return Response.json(envelope);
        };
        return replies;
      },
      { run, runOrigin },
    );

    await page.getByRole("row", { name: /还车后/u }).click();
    await expect(page.locator(".run-trace")).toBeVisible();
    await expect.poll(() => replies.jsonValue()).toContain(200);
    await expect(page.locator(".playground-artifacts")).toHaveCount(0);
    await expect(page.locator(".run-trace")).not.toContainText("产物读取失败");
    await expectIsolated(page);
    expect(observed).toEqual({ requests: [], errors: [] });
  });
}

test("运行详情的问题标记打开筛查原因与证据", async ({ page }) => {
  const observed = await watch(page);
  await page.goto(`${base}/${run}`);
  // 「只看出错」的勾选框和文字同一中线，大小与搜索行协调。
  const only = page.locator(".trace-tools .ant-checkbox-wrapper");
  const box = await only.locator(".ant-checkbox").boundingBox();
  const label = await only.getByText(/只看出错/u).boundingBox();
  if (!box || !label) throw new Error("缺少只看出错勾选框");
  expect(box.width).toBeLessThanOrEqual(15);
  expect(box.height).toBeLessThanOrEqual(15);
  expect(Math.abs(box.y + box.height / 2 - (label.y + label.height / 2))).toBeLessThanOrEqual(1.5);
  await page.locator(".trace-head button.trace-chip").click();
  await expect(page.getByRole("dialog")).toContainText("缺少依据");
  await expectIsolated(page);
  expect(observed).toEqual({ requests: [], errors: [] });
});

// 打开下拉框并选第一项（兼容 AntD Select 与自定义 AdminDropdownSelect）。
async function pick(page: Page, label: string) {
  await page.getByRole("combobox", { name: label }).click();
  const customPop = page.locator(".admin-dropdown-popover:visible");
  const antPop = page.locator(".ant-select-dropdown:visible:not(.ant-slide-up-leave)");
  await expect(customPop.or(antPop)).toHaveCount(1);
  if ((await customPop.count()) > 0) {
    await customPop.locator('[role="option"]:not([disabled])').first().click();
    await expect(customPop).toHaveCount(0);
    return;
  }
  await expect(antPop.locator(".ant-select-item-option-active")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0);
}

const pages: ReadonlyArray<readonly [path: string, zh: string, en: string]> = [
  ["agent-definitions", "车辆调度助理", "Fleet dispatch assistant"],
  [`${agent}?tab=config`, "指令", "Instructions"],
  [`${agent}?tab=verify`, "线上与草稿对比", "Live vs. draft"],
  [`${agent}?tab=delivery`, "API 接入", "API access"],
  ["evaluations", "共享单车复盘报告核验", "Bike-share review checks"],
  ["evaluations/report-checks", "注册用户对增量的贡献", "Growth from registered riders"],
  ["evaluations/report-checks/records", "跑过", "Runs"],
  ["agent-definitions/rider-support?tab=runs", "还车", "returning a bike"],
  [`${agent}?tab=runs&screen=1`, "城市运营部", "City operations"],
  // 旧批次网址转到所属 Agent 里的详情。
  ["evaluations/screening/city-operations/screening-week-49", "问题分类分布", "Category breakdown"],
  ["run-screening", "全平台一份", "One setting for the whole platform"],
  [run, "订单显示只扣费一次", "The trip was charged once"],
  ["user-app", "绑定 Agent", "Connected agent"],
  ["user-app?tab=auth", "邮箱密码", "Email and password"],
  ["user-app?tab=features", "定时任务", "Scheduled tasks"],
  ["user-app?tab=branding", "品牌设置", "Brand settings"],
  ["integrations", "经营看板", "Operations dashboard"],
  ["integrations/webhooks", "报告归档", "Report archive"],
  ["models", "平台默认模型", "Platform default model"],
  ["sandboxes", "新实例分配", "New instance distribution"],
  ["external-tools/http", "查询车辆可用时间", "Check vehicle availability"],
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
  await expect(menu).not.toContainText("管理凭据");
  await menu.getByRole("menuitem", { name: "工具与 Skill" }).click();
  await expect(page.getByRole("heading", { name: "HTTP 工具", exact: true })).toBeVisible();
  await expect(page.getByText("查询车辆可用时间", { exact: true })).toBeVisible();
  await expect(page.locator(".admin-section-nav")).not.toContainText("MCP");

  await expect(menu.getByRole("menuitem", { name: "运行记录" })).toHaveCount(0);
  await page.goto(`${base}/agent-definitions/rider-support?tab=runs&lang=zh-CN`);
  await page.getByRole("button", { name: "全部有问题" }).click();
  await expect(page.locator(".platform-content")).toContainText("还车后");
  await expect(page.locator(".platform-content")).not.toContainText("押金什么时候");

  await page.goto(`${base}/user-app?tab=branding&lang=zh-CN`);
  await page.getByRole("button", { name: "保存品牌设置" }).click();
  await expect(page.locator("#sample-notice")).toHaveText("这是示例后台，改动不会保存。");
  // 同源但不在示例后台范围内的链接（如 /app）会被拦截，停留在当前页并提示。
  await page.evaluate(() => {
    const link = document.createElement("a");
    link.href = "/app";
    document.body.append(link);
    link.click();
    link.remove();
  });
  await expect(page.locator("#sample-notice")).toHaveText("示例后台不包含这个页面。");

  await page.goto(`${base}/settings?lang=zh-CN`);
  await expect(page.locator(".sample-unavailable")).toBeVisible();

  await chooseLanguage(page, "English");
  await expect(page).toHaveURL(/lang=en/u);
  await expect(page.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/en/");
  await expectIsolated(page);
  expect(observed).toEqual({ requests: [], errors: [] });
});

// 页面文字（不含示例说明和下拉浮层）。写操作前后应完全一致：既没有错误提示，也没有成功提示。
// 下拉浮层退场与移除的时机随负载变化，其中只有选项文字。
const visibleText = (page: Page) =>
  page.evaluate(() =>
    [...document.body.children]
      .filter((node) => node.id !== "sample-notice" && !node.querySelector(".ant-select-dropdown"))
      .map((node) => (node as HTMLElement).innerText.trim())
      .filter(Boolean)
      .join("\n"),
  );

type Write = {
  readonly name: string;
  readonly path: string;
  /** 打开表单并填好，返回最后那个会发出写请求的按钮。 */
  readonly prepare: (page: Page, say: (zh: string, en: string) => string) => Promise<Locator>;
};

const button = (scope: Page | Locator, name: string) =>
  // 加载图标退场期间，按钮的可访问名称还带着 "loading " 前缀。
  scope
    .getByRole("button", {
      name: new RegExp(`^(loading )?${name.replace(/[+]/gu, "\\+")}$`, "u"),
    })
    .first();

// 交付页分几批读取：最近评测与版本对比都出来后页面才不再变化。
async function deliveryReady(page: Page, say: (zh: string, en: string) => string) {
  await expect(page.locator(".platform-content")).toContainText(
    say("最近评测：", "Latest evaluation:"),
  );
  await expect(page.locator("#agent-revision-comparison")).toContainText(
    say("详情与对比", "details and comparison"),
  );
}

const writes: readonly Write[] = [
  {
    name: "保存配置",
    path: `${agent}?tab=config`,
    prepare: async (page, say) => {
      await page.getByLabel(say("显示名称", "Display name")).fill("Sample edit");
      return button(page, say("保存", "Save"));
    },
  },
  {
    name: "发布",
    path: `${agent}?tab=delivery`,
    prepare: async (page, say) => {
      await deliveryReady(page, say);
      await button(page, say("发布此版本", "Publish this version")).click();
      return button(page, say("确认发布", "Publish"));
    },
  },
  {
    name: "带原因发布",
    path: `${agent}?tab=delivery`,
    prepare: async (page, say) => {
      await deliveryReady(page, say);
      await button(page, say("发布此版本", "Publish this version")).click();
      await page
        .getByRole("textbox", { name: say("原因（选填）", "Reason (optional)") })
        .fill("sample");
      return button(page, say("确认发布", "Publish"));
    },
  },
  {
    name: "导出配置",
    path: `${agent}?tab=delivery`,
    prepare: async (page, say) => {
      await deliveryReady(page, say);
      return button(page, say("导出此版本 YAML", "Export this version as YAML"));
    },
  },
  {
    name: "Agent 页内发起评测",
    path: `${agent}?tab=verify&suite=report-checks&launch=1`,
    prepare: async (page, say) => {
      await expect(page.locator(".ev-launch-pills")).toBeVisible();
      return page.getByRole("button", { name: say("开始运行", "Start") });
    },
  },
  {
    name: "发起评测",
    path: "evaluations/report-checks/launch",
    prepare: async (page, say) => {
      await pick(page, say("目标 Agent", "Target agent"));
      await pick(page, say("目标版本", "Target version"));
      await button(page, say("+ 加入目标", "+ Add target")).click();
      // 只跑一次时发起按钮不等预检，预检结果出来后页面才不再变化。
      await expect(page.locator(".ev-launch-pills")).toBeVisible();
      return page.getByRole("button", { name: say("开始运行", "Start") });
    },
  },
  {
    name: "按重复次数发起评测",
    path: "evaluations/report-checks/launch",
    prepare: async (page, say) => {
      await pick(page, say("目标 Agent", "Target agent"));
      await pick(page, say("目标版本", "Target version"));
      await button(page, say("+ 加入目标", "+ Add target")).click();
      await page.getByText(say("高级设置", "Advanced settings")).click();
      await page
        .getByRole("spinbutton", { name: say("每题运行次数", "Runs per test case") })
        .fill("3");
      // 预检按次数算出总运行数后才能发起。
      await expect(page.locator(".ev-launch-summary .ev-big strong")).toHaveText("9");
      return page.getByRole("button", { name: say("开始运行", "Start") });
    },
  },
  {
    name: "发起筛查",
    path: `${agent}?tab=runs&screen=1`,
    prepare: async (page, say) => {
      await button(page, say("发起筛查", "Start screening")).click();
      return button(page.locator(".ant-drawer"), say("开始筛查", "Start screening"));
    },
  },
  {
    name: "保存筛查配置",
    path: "run-screening",
    prepare: async (page, say) => {
      // 保存按钮不等费用估算。
      await expect(page.locator(".screening-estimate-grid")).toBeVisible();
      return button(page, say("保存配置", "Save settings"));
    },
  },
  {
    name: "应用沙箱分配",
    path: "sandboxes",
    prepare: async (page, say) => button(page, say("应用分配", "Apply distribution")),
  },
  {
    name: "验证沙箱连接",
    path: "sandboxes",
    prepare: async (page, say) => button(page, say("验证连接", "Verify connection")),
  },
  {
    name: "更换用户端 Agent",
    path: "agent-definitions",
    prepare: async (page, say) => {
      await page
        .locator(".agent-card", { hasText: say("车辆调度助理", "Fleet dispatch assistant") })
        .locator(".agent-card-menu button")
        .click();
      await page
        .getByRole("menuitem", { name: say("设为用户端", "Set as user app agent") })
        .click();
      await expect(page.locator(".ant-dropdown:visible")).toHaveCount(0);
      return page.locator(".ant-modal-footer .ant-btn-primary:visible");
    },
  },
  {
    name: "保存品牌设置",
    path: "user-app?tab=branding",
    prepare: async (page, say) => {
      // 保存会顺带刷新预览；先点预览，保存前后的页面才可直接比较。
      await button(page, say("预览", "Preview")).click();
      return button(page, say("保存品牌设置", "Save brand settings"));
    },
  },
  {
    name: "保存模型",
    path: "models",
    prepare: async (page, say) => {
      await button(page, say("编辑", "Edit")).click();
      return button(page, say("保存", "Save"));
    },
  },
  {
    name: "测试模型连接",
    path: "models",
    prepare: async (page, say) => button(page, say("测试连接", "Test connection")),
  },
  {
    name: "新建 API Key",
    path: "integrations",
    prepare: async (page, say) => {
      await button(page, say("新建 API Key", "New API key")).click();
      await page.locator('input[id$="-name"]').fill("sample-key");
      return button(page, say("创建 API Key", "Create API key"));
    },
  },
  {
    name: "注册 Webhook",
    path: "integrations/webhooks",
    prepare: async (page, say) => {
      await button(page, say("添加 Webhook", "Add webhook")).click();
      await page.locator('input[id$="-name"]').fill("sample-hook");
      await page.locator('input[id$="-endpoint"]').fill("https://example.com/hook");
      return button(page, say("注册 Webhook", "Register webhook"));
    },
  },
  {
    name: "保存功能设置",
    path: "user-app?tab=features",
    prepare: async (page, say) => button(page, say("保存功能设置", "Save feature settings")),
  },
  {
    name: "试用 HTTP 工具",
    path: "external-tools/http?draft=vehicle-availability",
    prepare: async (page, say) => {
      await page.getByLabel(/branch/u).fill("HZ-WEST-02");
      return button(page, say("试一次", "Try once"));
    },
  },
];

for (const lang of ["zh-CN", "en"] as const) {
  test(`写操作只出现示例说明，不显示错误或成功（${lang}）`, async ({ page }) => {
    test.setTimeout(120_000);
    const say = (zh: string, en: string) => (lang === "en" ? en : zh);
    const observed = await watch(page);
    for (const write of writes) {
      await test.step(write.name, async () => {
        const separator = write.path.includes("?") ? "&" : "?";
        await page.goto(`${base}/${write.path}${separator}lang=${lang}`);
        const submit = await write.prepare(page, say);
        await expect(submit).toBeEnabled();
        await page.waitForLoadState("networkidle");
        // 示例应答在页内完成，networkidle 等不到晚到的数据；各项的 prepare 要等到页面就绪。
        const before = await visibleText(page);
        await submit.click();
        await expect(page.locator("#sample-notice")).toHaveText(
          say("这是示例后台，改动不会保存。", "This is a sample console. Changes aren’t saved."),
        );
        // 按钮回到可用状态，页面没有停在加载中。
        await expect(page.locator(".ant-btn-loading")).toHaveCount(0);
        await expect(submit).toBeEnabled();
        await expect.poll(() => visibleText(page)).toBe(before);
      });
    }
    await expectIsolated(page);
    expect(observed).toEqual({ requests: [], errors: [] });
  });
}

test("版本原因与重复采样使用示例数据", async ({ page }) => {
  const observed = await watch(page);
  await page.goto(`${base}/${agent}?tab=delivery&lang=zh-CN`);
  const content = page.locator(".platform-content");
  await expect(content).toContainText("发布原因：月度对照图和 Word 交付通过复核");

  // 上一版每题跑了 3 次：展开历史记录逐次列出，点进一次能切到另外两次。
  await page.goto(`${base}/${agent}?tab=verify&lang=zh-CN`);
  await content.locator(".ev-history-toggle").click();
  await expect(content.getByTitle("连跑", { exact: true })).toHaveCount(3);
  await content.locator(".ev-history-row").filter({ hasText: "1/3" }).click();
  await expect(content.locator(".ev-samples button")).toHaveCount(3);
  await content.getByRole("button", { name: /第 3 次/u }).click();
  await expect(content.locator(".ev-big")).toContainText("3");
  await expectIsolated(page);
  expect(observed).toEqual({ requests: [], errors: [] });
});

test("手机尺寸下示例后台保留主题按钮，点击区域不低于 40px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/?lang=zh-CN`);
  const toggle = page.getByRole("button", { name: "切换主题，当前：跟随系统" });
  const language = page.getByRole("button", { name: "语言：中文" });
  for (const button of [toggle, language]) {
    const box = (await button.boundingBox())!;
    // 可点区域超出可见按钮：上下各多 3px 处仍应命中按钮本身。
    for (const y of [box.y - 3, box.y + box.height + 3]) {
      expect(
        await button.evaluate(
          (element, point) => element.contains(document.elementFromPoint(point.x, point.y)),
          { x: box.x + box.width / 2, y },
        ),
      ).toBe(true);
    }
  }
  await language.click();
  const menu = (await page.locator(".ui-switch-menu").boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(390);
  // 菜单项两端都要能点到，不能被侧栏盖住。
  for (const item of await page.getByRole("menuitemradio").all()) {
    expect(
      await item.evaluate((element) => {
        const { left, right, top, height } = element.getBoundingClientRect();
        return [left + 2, right - 2].every((x) =>
          element.contains(document.elementFromPoint(x, top + height / 2)),
        );
      }),
    ).toBe(true);
  }
  await page.keyboard.press("Escape");
  await toggle.click();
  await expect(page.locator(".platform-theme-toggle")).toHaveAttribute("data-preference", "light");
});

test("手机尺寸下示例后台不横向溢出", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/agent-definitions?lang=zh-CN`);
  await expect(page.locator(".sample-badge")).toBeVisible();
  await expect(page.locator(".platform-content")).toContainText("运营复盘助理");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

for (const [lang, tab, compareTwo, startCompare, latestScore, verdict] of [
  ["zh-CN", "评测", "对比两次", "开始对比", "通过 3/3", "持平"],
  ["en", "Evaluations", "Compare two", "Compare", "Passed 3/3", "Same"],
] as const) {
  test(`手机尺寸下 Agent 评测记录与对比不超出屏幕（${lang}）`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base}/${agent}?lang=${lang}`);
    await page.getByRole("tab", { name: tab }).click();
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth);
    const compareRow = page.locator(".ev-compare-section tbody tr").first();
    await expect(compareRow).toBeVisible();
    // 线上最新是第 3 次连跑（3/3），与草稿（3/3）持平。
    await expect(compareRow.locator("td").nth(1)).toContainText(latestScore);
    await expect(compareRow.locator("td").nth(2)).toContainText(latestScore);
    await expect(compareRow.locator(".ev-verdict")).toHaveText(verdict);
    expect(await fits()).toBeLessThanOrEqual(390);
    await page.locator(".ev-history-toggle").click();
    await page.getByRole("button", { name: compareTwo, exact: true }).click();
    const rows = page.locator(".ev-history-row");
    await expect(rows.first()).toBeVisible();
    await rows.nth(0).getByRole("checkbox").check();
    await rows.nth(1).getByRole("checkbox").check();
    await page.getByRole("button", { name: startCompare, exact: true }).click();
    await expect(page.locator(".ev-compare-card")).toHaveCount(2);
    expect(await fits()).toBeLessThanOrEqual(390);
  });
}
