// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type { WebToolsConfiguration } from "@hoox/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminApiError, type SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract, WebToolsApiContract } from "./control-api.js";
import { settle } from "./testing/query-client-registry.js";
import {
  countBuiltinToolAvailability,
  formatBuiltinToolsLegend,
  formatWebProviderKeyOptionStatus,
  formatWebTestErrorBadge,
  formatWebToolsActiveSummary,
  validateDefaultResultCount,
  validateWebApiKeyInput,
} from "./web-tools-helpers.js";
import { WebToolsWorkspace } from "./web-tools-workspace.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    const entry = mounted.pop();
    if (entry === undefined) continue;
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function setControlValue(control: HTMLInputElement | HTMLSelectElement, nextValue: string): void {
  const proto =
    control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(control, nextValue);
  control.dispatchEvent(new Event("input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

function findButton(root: ParentNode, text: string): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  if (match === undefined) throw new Error(`未找到按钮：${text}`);
  return match;
}

function providerCard(root: ParentNode, displayName: string): HTMLElement {
  const card = root.querySelector<HTMLElement>(`article[aria-label="${displayName} 网页工具配置"]`);
  if (card === null) throw new Error(`未找到供应商卡片：${displayName}`);
  return card;
}

function mountWorkspace(api: Partial<WebToolsApiContract>): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const root = createRoot(container);
  mounted.push({ root, container });
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <WebToolsWorkspace api={api} />
      </QueryClientProvider>,
    ),
  );
  return container;
}

const defaultDisabledConfig: WebToolsConfiguration = {
  enabled: false,
  searchProvider: null,
  fetchProvider: null,
  defaultResultCount: 5,
  configuredProviders: { deepseek: false, baidu: false, tavily: false },
};

describe("网页工具纯函数校验", () => {
  it("校验 API Key 长度、环境变量赋值与空白字符", () => {
    expect(validateWebApiKeyInput("sk-valid-key-123", true)).toEqual({
      ok: true,
      value: "sk-valid-key-123",
    });
    expect(validateWebApiKeyInput("DEEPSEEK_API_KEY=sk-123", true).ok).toBe(false);
    expect(validateWebApiKeyInput("sk with space", true).ok).toBe(false);
    expect(validateWebApiKeyInput("a".repeat(4097), true)).toEqual({
      ok: false,
      error: "API Key 长度不能超过 4096 个字符。",
    });
  });

  it("校验默认搜索结果数范围 1–10 与状态摘要", () => {
    expect(validateDefaultResultCount("5")).toEqual({ ok: true, value: 5 });
    expect(validateDefaultResultCount("0").ok).toBe(false);
    expect(validateDefaultResultCount("11").ok).toBe(false);
    expect(validateDefaultResultCount("3.5").ok).toBe(false);

    expect(formatWebToolsActiveSummary(defaultDisabledConfig)).toBe("已关闭");
    expect(
      formatWebToolsActiveSummary({
        ...defaultDisabledConfig,
        enabled: true,
        searchProvider: null,
        fetchProvider: null,
      }),
    ).toBe("仅网页抓取（内置抓取）");
    expect(
      formatWebToolsActiveSummary({
        ...defaultDisabledConfig,
        enabled: true,
        searchProvider: "baidu",
        fetchProvider: "tavily",
      }),
    ).toBe("搜索：百度千帆 · 抓取：Tavily");
    expect(formatWebTestErrorBadge("UPSTREAM_HTTP", 401)).toBe("HTTP 401");
    expect(formatWebTestErrorBadge("UPSTREAM_HTTP", 200)).toBe("HTTP 200 业务错误");
    expect(formatWebTestErrorBadge("UPSTREAM_TIMEOUT")).toBe("请求超时");

    expect(formatWebProviderKeyOptionStatus(false, "", false)).toBe("未配 Key");
    expect(formatWebProviderKeyOptionStatus(false, "sk-temp", false)).toBe("待保存 Key");
    expect(formatWebProviderKeyOptionStatus(true, "", false)).toBe("已配 Key");
    expect(formatWebProviderKeyOptionStatus(true, "sk-new", false)).toBe("待替换 Key");
    expect(formatWebProviderKeyOptionStatus(true, "", true)).toBe("待清除 Key");

    const disabledCounts = countBuiltinToolAvailability(
      ["read", "edit", "web_search", "web_fetch"],
      ["read", "edit", "web_search", "web_fetch"],
      defaultDisabledConfig,
    );
    expect(disabledCounts).toEqual({
      effectiveLimit: 2,
      inactiveLimit: 2,
      effectiveSelected: 2,
      preselectedInactive: 2,
    });
    expect(formatBuiltinToolsLegend(disabledCounts)).toBe(
      "内置工具（已选 2 / 2 平台可用，另预选 2 项未生效）",
    );
  });
});

describe("网页工具后台配置界面", () => {
  it("展示开关、供应商选择（百度仅出现在搜索中）与三家密钥卡片，并拦截缺失密钥的启用保存", async () => {
    const saveWebToolsConfiguration = vi.fn<WebToolsApiContract["saveWebToolsConfiguration"]>();
    const api: WebToolsApiContract = {
      getWebToolsConfiguration: vi.fn(async () => defaultDisabledConfig),
      saveWebToolsConfiguration,
      testWebToolsProvider: vi.fn(async () => ({ ok: true as const })),
    };

    const container = mountWorkspace(api);
    await settle();

    const searchSelect = container.querySelector<HTMLSelectElement>("#wt-search-provider");
    const fetchSelect = container.querySelector<HTMLSelectElement>("#wt-fetch-provider");
    expect(searchSelect).not.toBeNull();
    expect(fetchSelect).not.toBeNull();

    const searchOptionValues = [...(searchSelect?.options ?? [])].map((option) => option.value);
    const fetchOptionValues = [...(fetchSelect?.options ?? [])].map((option) => option.value);
    expect(searchOptionValues).toEqual(["", "deepseek", "baidu", "tavily"]);
    expect(fetchOptionValues).toEqual(["", "deepseek", "tavily"]);

    // 百度卡片只有「测试搜索」，没有「测试抓取」；未配 Key 时测试按钮禁用且 DeepSeek 占位符含示例
    const baiduCard = providerCard(container, "百度千帆");
    const deepseekCard = providerCard(container, "DeepSeek");
    const tavilyCard = providerCard(container, "Tavily");
    expect(baiduCard.textContent).toContain("测试搜索");
    expect(baiduCard.textContent).not.toContain("测试抓取");
    expect(findButton(baiduCard, "测试搜索").disabled).toBe(true);
    expect(findButton(deepseekCard, "测试搜索").disabled).toBe(true);
    expect(findButton(deepseekCard, "测试抓取").disabled).toBe(true);
    expect(findButton(tavilyCard, "测试抓取").disabled).toBe(true);
    expect(
      deepseekCard.querySelector<HTMLInputElement>("#wt-key-deepseek")?.getAttribute("placeholder"),
    ).toContain("sk-...");

    // 启用并同时将搜索与抓取都选为 DeepSeek 且未填密钥时，提示同时涵盖搜索与抓取
    const enableToggle = container.querySelector<HTMLInputElement>('input[role="switch"]');
    if (enableToggle === null || searchSelect === null || fetchSelect === null) {
      throw new Error("缺少核心控件");
    }
    act(() => enableToggle.click());
    act(() => setControlValue(searchSelect, "deepseek"));
    act(() => setControlValue(fetchSelect, "deepseek"));
    await act(async () => {
      findButton(container, "保存并生效").click();
    });

    expect(saveWebToolsConfiguration).not.toHaveBeenCalled();
    expect(deepseekCard.textContent).toContain(
      "启用状态下已选「DeepSeek」用于网页搜索与网页抓取，请先填写 API Key。",
    );

    // 仅保留搜索选择 DeepSeek 时，提示仅提及网页搜索
    act(() => setControlValue(fetchSelect, ""));
    await act(async () => {
      findButton(container, "保存并生效").click();
    });
    expect(deepseekCard.textContent).toContain(
      "启用状态下已选「DeepSeek」用于网页搜索，请先填写 API Key。",
    );

    // 切换搜索供应商后，原未选中供应商的缺失密钥校验提示自动清除
    act(() => setControlValue(searchSelect, ""));
    expect(deepseekCard.textContent).not.toContain(
      "启用状态下已选「DeepSeek」用于网页搜索，请先填写 API Key。",
    );
  });

  it("测试连接进行中修改密钥时立即解除加载态并忽略过期响应", async () => {
    let resolvePending: ((value: { readonly ok: true }) => void) | undefined;
    const testWebToolsProvider = vi.fn<WebToolsApiContract["testWebToolsProvider"]>(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );
    const container = mountWorkspace({
      getWebToolsConfiguration: vi.fn(async () => defaultDisabledConfig),
      saveWebToolsConfiguration: vi.fn(async () => defaultDisabledConfig),
      testWebToolsProvider,
    });
    await settle();

    const deepseekCard = providerCard(container, "DeepSeek");
    const keyInput = deepseekCard.querySelector<HTMLInputElement>("#wt-key-deepseek");
    if (!keyInput) throw new Error("缺少 DeepSeek 密钥输入框");

    act(() => setControlValue(keyInput, "sk-old-key"));
    act(() => findButton(deepseekCard, "测试搜索").click());
    expect(findButton(deepseekCard, "正在测试搜索…").disabled).toBe(true);

    // 请求尚未返回时修改密钥：按钮应恢复可点击，且过期响应返回后不会污染结果
    act(() => setControlValue(keyInput, "sk-new-key"));
    expect(findButton(deepseekCard, "测试搜索").disabled).toBe(false);

    await act(async () => {
      resolvePending?.({ ok: true });
    });
    await settle();
    expect(deepseekCard.textContent).not.toContain("搜索连接测试通过");
  });

  it("支持测试未保存密钥并展示真实上游报错，测试通过后保存并切换为已加密保存状态", async () => {
    const savedState: WebToolsConfiguration = {
      enabled: true,
      searchProvider: "deepseek",
      fetchProvider: null,
      defaultResultCount: 8,
      configuredProviders: { deepseek: true, baidu: false, tavily: false },
    };
    const testWebToolsProvider = vi
      .fn<WebToolsApiContract["testWebToolsProvider"]>()
      .mockResolvedValueOnce({
        ok: false,
        code: "UPSTREAM_HTTP",
        upstreamStatus: 401,
        message: "网页服务返回 HTTP 401：Invalid API key",
      })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true });
    const saveWebToolsConfiguration = vi
      .fn<WebToolsApiContract["saveWebToolsConfiguration"]>()
      .mockResolvedValue(savedState);

    const api: WebToolsApiContract = {
      getWebToolsConfiguration: vi.fn(async () => defaultDisabledConfig),
      saveWebToolsConfiguration,
      testWebToolsProvider,
    };

    const container = mountWorkspace(api);
    await settle();

    const enableToggle = container.querySelector<HTMLInputElement>('input[role="switch"]');
    const searchSelect = container.querySelector<HTMLSelectElement>("#wt-search-provider");
    const deepseekCard = providerCard(container, "DeepSeek");
    const keyInput = deepseekCard.querySelector<HTMLInputElement>("#wt-key-deepseek");
    if (!enableToggle || !searchSelect || !keyInput) throw new Error("缺少控件");

    act(() => enableToggle.click());
    act(() => setControlValue(searchSelect, "deepseek"));
    act(() => findButton(container, "8 条").click());
    act(() => setControlValue(keyInput, "sk-bad-deepseek-key"));
    // 未保存前顶部下拉选项应显示「待保存 Key」，而非误标「已配 Key」
    expect(searchSelect.selectedOptions[0]?.textContent).toBe("DeepSeek（待保存 Key）");
    expect(findButton(deepseekCard, "测试搜索").disabled).toBe(false);

    // 先测试坏密钥：展示真实上游 401 报错且不触发保存
    await act(async () => {
      findButton(deepseekCard, "测试搜索").click();
    });
    await settle();
    expect(testWebToolsProvider).toHaveBeenNthCalledWith(1, {
      operation: "search",
      provider: "deepseek",
      apiKey: "sk-bad-deepseek-key",
    });
    expect(saveWebToolsConfiguration).not.toHaveBeenCalled();
    expect(deepseekCard.textContent).toContain("HTTP 401");
    expect(deepseekCard.textContent).toContain("网页服务返回 HTTP 401：Invalid API key");

    // 换正确密钥依次测试搜索与抓取：两项结果同时保留，互不覆盖
    act(() => setControlValue(keyInput, "sk-good-deepseek-key"));
    await act(async () => {
      findButton(deepseekCard, "测试搜索").click();
    });
    await settle();
    await act(async () => {
      findButton(deepseekCard, "测试抓取").click();
    });
    await settle();
    expect(deepseekCard.textContent).toContain("搜索连接测试通过");
    expect(deepseekCard.textContent).toContain("抓取连接测试通过");
    expect(deepseekCard.querySelectorAll(".wt-test-result")).toHaveLength(2);
    expect(deepseekCard.textContent).toContain("未保存密钥");

    // 保存并生效：密文不回显，下拉选项变为「已配 Key」，两项测试结果均移除「未保存密钥」
    await act(async () => {
      findButton(container, "保存并生效").click();
    });
    await settle();
    expect(saveWebToolsConfiguration).toHaveBeenCalledWith({
      enabled: true,
      searchProvider: "deepseek",
      fetchProvider: null,
      defaultResultCount: 8,
      apiKeys: { deepseek: "sk-good-deepseek-key" },
    });
    expect(searchSelect.selectedOptions[0]?.textContent).toBe("DeepSeek（已配 Key）");
    expect(deepseekCard.textContent).toContain("已加密保存（••••••••）");
    expect(deepseekCard.textContent).toContain("搜索连接测试通过");
    expect(deepseekCard.textContent).toContain("抓取连接测试通过");
    expect(deepseekCard.textContent).not.toContain("未保存密钥");
    expect(deepseekCard.textContent).not.toContain("sk-good-deepseek-key");
    expect(container.querySelector(".mc-toast")?.textContent).toContain("已保存并生效");
  });

  it("已保存密钥支持更换、保留原密钥、清除与测试已保存密钥", async () => {
    const initial: WebToolsConfiguration = {
      enabled: false,
      searchProvider: "tavily",
      fetchProvider: "tavily",
      defaultResultCount: 5,
      configuredProviders: { deepseek: true, baidu: false, tavily: true },
    };
    const testWebToolsProvider = vi.fn<WebToolsApiContract["testWebToolsProvider"]>(async () => ({
      ok: true,
    }));
    const saveWebToolsConfiguration = vi.fn<WebToolsApiContract["saveWebToolsConfiguration"]>(
      async () => ({
        ...initial,
        configuredProviders: { deepseek: false, baidu: false, tavily: true },
      }),
    );

    const container = mountWorkspace({
      getWebToolsConfiguration: vi.fn(async () => initial),
      saveWebToolsConfiguration,
      testWebToolsProvider,
    });
    await settle();

    const tavilyCard = providerCard(container, "Tavily");
    expect(tavilyCard.textContent).toContain("已加密保存（••••••••）");

    // 直接测试抓取：不传 apiKey，复用服务端已保存密钥
    await act(async () => {
      findButton(tavilyCard, "测试抓取").click();
    });
    await settle();
    expect(testWebToolsProvider).toHaveBeenCalledWith({
      operation: "fetch",
      provider: "tavily",
    });
    expect(tavilyCard.textContent).toContain("抓取连接测试通过");

    // 点更换后可点「保留原密钥」撤回
    act(() => findButton(tavilyCard, "更换").click());
    expect(tavilyCard.querySelector("#wt-key-tavily")).not.toBeNull();
    act(() => findButton(tavilyCard, "保留原密钥").click());
    expect(tavilyCard.textContent).toContain("已加密保存（••••••••）");

    // 清除 DeepSeek 密钥并保存：测试按钮随即禁用，下拉显示「待清除 Key」，保存发送 apiKeys: { deepseek: null }
    const deepseekCard = providerCard(container, "DeepSeek");
    act(() => findButton(deepseekCard, "清除").click());
    expect(deepseekCard.textContent).toContain("将在点击「保存并生效」后清除已保存密钥");
    expect(findButton(deepseekCard, "测试搜索").disabled).toBe(true);
    expect(findButton(deepseekCard, "测试抓取").disabled).toBe(true);
    expect(
      container.querySelector<HTMLOptionElement>('#wt-search-provider option[value="deepseek"]')
        ?.textContent,
    ).toBe("DeepSeek（待清除 Key）");
    await act(async () => {
      findButton(container, "保存并生效").click();
    });
    await settle();
    expect(saveWebToolsConfiguration).toHaveBeenCalledWith({
      enabled: false,
      searchProvider: "tavily",
      fetchProvider: "tavily",
      defaultResultCount: 5,
      apiKeys: { deepseek: null },
    });
  });

  it("非平台管理员返回 403 时展示清晰权限提示，不显示无意义表单", async () => {
    const container = mountWorkspace({
      getWebToolsConfiguration: vi.fn(async () => {
        throw new AdminApiError("当前账号没有访问控制面的权限。", 403, false);
      }),
    });
    await settle();

    expect(container.textContent).toContain("需要平台管理员权限");
    expect(container.querySelector("form")).toBeNull();
  });

  it("App 路由 /web-tools 挂载网页工具配置页并在侧栏高亮", async () => {
    const controlApi = {
      getControlAccess: vi.fn(async () => ({ allowed: true })),
      getWebToolsConfiguration: vi.fn(async () => defaultDisabledConfig),
      saveWebToolsConfiguration: vi.fn(async () => defaultDisabledConfig),
      testWebToolsProvider: vi.fn(async () => ({ ok: true as const })),
    } as unknown as AdminControlApiContract;
    const apiClient = {
      getPublicationAccess: vi.fn(async () => {
        throw new AdminApiError("无 Skill 权限", 404, false);
      }),
    } as unknown as SkillAdminApiContract;

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    act(() =>
      root.render(<App apiClient={apiClient} controlApi={controlApi} initialPath="/web-tools" />),
    );
    await settle();

    expect(container.querySelector(".ant-menu-item-selected")?.textContent).toContain(
      "工具与 Skill",
    );
    expect(container.querySelector('.admin-section-nav [aria-current="page"]')?.textContent).toBe(
      "网页工具",
    );
    expect(container.querySelector("h1")?.textContent).toBe("网页工具");
    expect(container.textContent).toContain("平台网页工具");
  });
});
