// @vitest-environment jsdom
import "./testing/track-query-clients.js";
import "./testing/admin-component.js";

import type {
  AdminControlOverviewDto,
  ModelProviderRevisionDto,
  PiModelCatalogProviderDto,
} from "@hoox/protocol";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminApiError } from "./api.js";
import type { AdminControlApiContract } from "./control-api.js";
import {
  buildPinnedModelCatalog,
  formatPriceCompact,
  formatTokenCompact,
  formatTokenEditable,
  parseTokenShorthand,
  validateApiKeyInput,
  validateBaseUrlInput,
} from "./model-config-helpers.js";
import { ModelConfigWorkspace } from "./model-config-workspace.js";
import { settle } from "./testing/query-client-registry.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: ReturnType<typeof createRoot>; container: HTMLElement }[] = [];

afterEach(() => {
  while (mounted.length > 0) {
    const item = mounted.pop();
    if (item === undefined) continue;
    act(() => item.root.unmount());
    item.container.remove();
  }
});

function setControlValue(control: HTMLInputElement | HTMLSelectElement, nextValue: string): void {
  const proto =
    control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(control, nextValue);
  control.dispatchEvent(new Event("input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

function requireEl<T extends Element>(element: T | null | undefined, label: string): T {
  if (element === null || element === undefined) throw new Error(`未找到元素：${label}`);
  return element;
}

function findButton(container: ParentNode, text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  if (match === undefined) throw new Error(`未找到按钮：${text}`);
  return match;
}

const baseOverview: AdminControlOverviewDto = {
  generation: 5,
  statistics: {
    generatedAt: "2026-12-07T00:00:00.000Z",
    users: { total: 1, registered24h: 0, active7d: 1, disabled: 0 },
    conversations: { total: 0, created24h: 0, active24h: 0, archived: 0 },
    runs: { total: 0, queued: 0, running: 0, succeeded24h: 0, failed24h: 0, cancelled24h: 0 },
    dispatch: { pending: 0, claimed: 0 },
    sandboxes: { active: 0, paused: 0, cleanupPending: 0 },
    memory: { pending: 0, failed: 0 },
    automations: { active: 0, failedOccurrences24h: 0 },
    skills: { published: 0, installed: 0 },
    modelUsage24h: {
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      models: [],
      inputTokens: 0,
      outputTokens: 0,
      outputTokensPerSecond: null,
      cacheHitRate: null,
    },
  },
  deploymentSettings: [],
};

const deepseekRevision: ModelProviderRevisionDto = {
  revision: 2,
  versionToken: 4,
  status: "active",
  probeStatus: "healthy",
  createdBy: "user_admin",
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
  configuration: {
    providerKey: "deepseek",
    displayName: "DeepSeek",
    protocol: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    credentialConfigured: true,
    defaultModelId: "deepseek-v4-flash",
    models: [
      {
        id: "deepseek-v4-flash",
        name: "DeepSeek V4 Flash",
        enabled: true,
        reasoning: true,
        input: ["text"],
        contextWindow: 1_000_000,
        maxTokens: 384_000,
        pricing: {
          currency: "USD",
          inputPerMillion: 0.14,
          outputPerMillion: 0.28,
          cacheReadPerMillion: 0.0028,
        },
      },
      {
        id: "deepseek-v4-pro",
        name: "DeepSeek V4 Pro",
        enabled: true,
        reasoning: true,
        input: ["text"],
        contextWindow: 1_000_000,
        maxTokens: 384_000,
        pricing: {
          currency: "USD",
          inputPerMillion: 0.435,
          outputPerMillion: 0.87,
        },
      },
    ],
  },
};

const catalogProviders: readonly PiModelCatalogProviderDto[] = [
  {
    providerId: "deepseek",
    displayName: "DeepSeek",
    protocol: "openai-completions",
    protocols: ["openai-completions"],
    baseUrl: "https://api.deepseek.com",
    modelCount: 2,
  },
  {
    providerId: "fireworks",
    displayName: "Fireworks",
    protocol: "anthropic-messages",
    protocols: ["anthropic-messages", "openai-completions"],
    baseUrl: "https://api.fireworks.ai/inference/v1",
    modelCount: 2,
  },
  {
    providerId: "cloudflare-ai-gateway",
    displayName: "Cloudflare AI Gateway",
    protocol: "openai-responses",
    protocols: ["openai-responses", "anthropic-messages", "openai-completions"],
    baseUrl:
      "https://gateway.ai.cloudflare.com/v1/{CLOUDFLARE_ACCOUNT_ID}/{CLOUDFLARE_GATEWAY_ID}/openai",
    modelCount: 1,
  },
];

function mockApi(): AdminControlApiContract {
  return {
    overview: vi.fn(async () => baseOverview),
    getControlAccess: vi.fn(async () => ({ allowed: true })),
    agentMetrics: vi.fn(async () => []),
    modelUsage: vi.fn(),
    getIdentityConfiguration: vi.fn(),
    updateIdentityConfiguration: vi.fn(),
    listModelProviders: vi.fn(async () => []),
    listPiModelCatalogProviders: vi.fn(async () => catalogProviders),
    findPiModelCatalogModels: vi.fn(async ({ providerId }) =>
      providerId === "fireworks"
        ? [
            {
              providerId: "fireworks",
              providerName: "Fireworks",
              id: "accounts/fireworks/models/deepseek-v4-flash",
              name: "DeepSeek V4 Flash",
              api: "anthropic-messages" as const,
              reasoning: true,
              input: ["text" as const],
              contextWindow: 1_000_000,
              maxTokens: 384_000,
            },
            {
              providerId: "fireworks",
              providerName: "Fireworks",
              id: "accounts/fireworks/models/glm-5p2",
              name: "GLM 5.2",
              api: "openai-completions" as const,
              reasoning: true,
              input: ["text" as const],
              contextWindow: 200_000,
              maxTokens: 128_000,
            },
          ]
        : providerId === "cloudflare-ai-gateway"
          ? [
              {
                providerId: "cloudflare-ai-gateway",
                providerName: "Cloudflare AI Gateway",
                id: "deepseek-v4-flash",
                name: "DeepSeek V4 Flash",
                api: "openai-completions" as const,
                reasoning: true,
                input: ["text" as const],
                contextWindow: 1_000_000,
                maxTokens: 384_000,
              },
            ]
          : [
              {
                providerId: "deepseek",
                providerName: "DeepSeek",
                id: "deepseek-v4-flash",
                name: "DeepSeek V4 Flash",
                api: "openai-completions" as const,
                reasoning: true,
                input: ["text" as const],
                contextWindow: 1_000_000,
                maxTokens: 384_000,
                pricing: { currency: "USD", inputPerMillion: 0.14, outputPerMillion: 0.28 },
              },
            ],
    ),
    listMemoryProviders: vi.fn(async () => []),
    listRuntimeSettings: vi.fn(async () => []),
    listAudits: vi.fn(async () => []),
    listUsers: vi.fn(async () => ({ total: 0, items: [] })),
    updateUserStatus: vi.fn(),
    saveModelConfiguration: vi.fn(async () => deepseekRevision),
    discoverModelProviderModels: vi.fn(async (input) => ({
      protocol: input.protocol ?? "openai-completions",
      items: [
        {
          id: "deepseek-v4-flash",
          name: "DeepSeek V4 Flash",
          reasoning: true,
          input: ["text" as const, "image" as const],
          contextWindow: 1_000_000,
          maxTokens: 384_000,
          pricing: { currency: "USD", inputPerMillion: 0.14, outputPerMillion: 0.28 },
        },
        { id: "internal-finance-32b", name: "内部财务助手 32B" },
      ],
    })),
    saveMemoryConfiguration: vi.fn(),
    createRuntimeSettingsDraft: vi.fn(),
    saveRuntimeSettingsConfiguration: vi.fn(),
    probe: vi.fn(async () => deepseekRevision),
    publish: vi.fn(async () => deepseekRevision),
  };
}

function mountWorkspace(overrides: Partial<Parameters<typeof ModelConfigWorkspace>[0]> = {}) {
  const api = overrides.api ?? mockApi();
  const onSaveProvider =
    overrides.onSaveProvider ?? vi.fn(async () => ({ revision: deepseekRevision }));
  const onProbeProvider = overrides.onProbeProvider ?? vi.fn(async () => deepseekRevision);
  const onActivateProvider = overrides.onActivateProvider ?? vi.fn(async () => deepseekRevision);
  const onRefresh = overrides.onRefresh ?? vi.fn(async () => ({}));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <ModelConfigWorkspace
        api={api}
        revisions={overrides.revisions ?? []}
        revisionsLoaded={overrides.revisionsLoaded ?? true}
        catalogProviders={overrides.catalogProviders ?? catalogProviders}
        overview={overrides.overview ?? baseOverview}
        controlUnavailable={overrides.controlUnavailable ?? false}
        onDismissQueryError={overrides.onDismissQueryError ?? vi.fn()}
        onRefresh={onRefresh}
        onSaveProvider={onSaveProvider}
        onProbeProvider={onProbeProvider}
        onActivateProvider={onActivateProvider}
      />,
    ),
  );
  mounted.push({ root, container });
  return {
    container,
    api,
    onSaveProvider,
    onProbeProvider,
    onActivateProvider,
    onRefresh,
  };
}

describe("model-config-helpers 容量与字段校验", () => {
  it("支持十进制 K/M 简写、失焦无损归一化与紧凑展示", () => {
    expect(parseTokenShorthand("256K")).toEqual({ ok: true, value: 256_000, isDefault: false });
    expect(parseTokenShorthand("1m")).toEqual({ ok: true, value: 1_000_000, isDefault: false });
    expect(parseTokenShorthand("1.5M")).toEqual({ ok: true, value: 1_500_000, isDefault: false });
    expect(parseTokenShorthand("", 128_000)).toEqual({
      ok: true,
      value: 128_000,
      isDefault: true,
    });
    expect(parseTokenShorthand("256x").ok).toBe(false);
    expect(parseTokenShorthand("20M").ok).toBe(false);
    // 精确二进制容量在输入框保持无损，不在保存时静默缩水
    expect(formatTokenEditable(8_192)).toBe("8192");
    expect(formatTokenEditable(131_072)).toBe("131072");
    expect(formatTokenEditable(256_000)).toBe("256K");
    expect(formatTokenEditable(1_000_000)).toBe("1M");
    expect(formatTokenCompact(8_192)).toBe("8K");
    expect(formatTokenCompact(1_048_576)).toBe("1M");
    expect(formatPriceCompact(0.14, "USD")).toBe("$0.14");
    expect(formatPriceCompact(2, "CNY")).toBe("¥2");
  });

  it("API Key 与 Base URL 校验拦截常见误贴和模板占位符", () => {
    expect(validateApiKeyInput('DEEPSEEK_API_KEY="sk-123"', true).ok).toBe(false);
    expect(validateApiKeyInput('"sk-123"', true).ok).toBe(false);
    expect(validateApiKeyInput("sk-123 456", true).ok).toBe(false);
    expect(validateApiKeyInput("sk-中文", true).ok).toBe(false);
    expect(validateApiKeyInput("  sk-valid-key  ", true)).toEqual({
      ok: true,
      value: "sk-valid-key",
    });
    expect(validateApiKeyInput("", false)).toEqual({ ok: true, value: "" });
    expect(
      validateBaseUrlInput("https://gateway.ai.cloudflare.com/v1/{CLOUDFLARE_ACCOUNT_ID}/compat"),
    ).toMatchObject({ ok: false, error: expect.stringContaining("{CLOUDFLARE_ACCOUNT_ID}") });
    expect(validateBaseUrlInput("http://gateway.example.com/v1").ok).toBe(false);
    expect(buildPinnedModelCatalog([deepseekRevision])).toEqual([
      expect.objectContaining({
        providerKey: "deepseek",
        providerDisplayName: "DeepSeek",
        providerRevision: 2,
        modelId: "deepseek-v4-flash",
        modelName: "DeepSeek V4 Flash",
        contextWindow: 1_000_000,
        supportsImages: false,
        inputPricePerMillion: 0.14,
        currency: "USD",
      }),
      expect.objectContaining({
        providerKey: "deepseek",
        modelId: "deepseek-v4-pro",
        inputPricePerMillion: 0.435,
      }),
    ]);
  });
});

describe("ModelConfigWorkspace 改版交互", () => {
  it("自定义接口切换页签保留草稿，获取可用模型弹窗未返回容量默认 128K / 16K", async () => {
    const { container, api, onSaveProvider } = mountWorkspace({
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
    });
    await settle();

    act(() => findButton(container, "添加模型供应商").click());
    act(() => findButton(container, "自定义模型 API").click());

    act(() => {
      setControlValue(
        requireEl(
          container.querySelector<HTMLInputElement>('[data-mc-field="displayName"]'),
          "显示名称",
        ),
        "公司中转站",
      );
      setControlValue(
        requireEl(
          container.querySelector<HTMLInputElement>('[data-mc-field="baseUrl"]'),
          "接口地址",
        ),
        "https://gateway.example.com/v1",
      );
      setControlValue(
        requireEl(container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'), "API Key"),
        "sk-gateway-test-key",
      );
    });

    // 切到内置目录再切回，自定义草稿完整保留
    act(() => findButton(container, "内置供应商目录").click());
    act(() => findButton(container, "自定义模型 API").click());
    expect(container.querySelector<HTMLInputElement>('[data-mc-field="displayName"]')?.value).toBe(
      "公司中转站",
    );

    await act(async () => findButton(container, "获取可用模型").click());
    await settle();
    expect(api.discoverModelProviderModels).toHaveBeenCalledWith({
      protocol: "openai-completions",
      baseUrl: "https://gateway.example.com/v1",
      apiKey: "sk-gateway-test-key",
    });

    const dialog = requireEl(container.querySelector<HTMLElement>('[role="dialog"]'), "弹窗");
    expect(dialog.textContent).toContain("选择可用模型（接口返回 2 个）");
    expect(dialog.textContent).toContain("未返回 · 默认 128K / 16K");
    expect(dialog.textContent).toContain("$0.14 / M");
    act(() => findButton(dialog, "加入列表（2）").click());

    await act(async () => findButton(container, "保存").click());
    await settle();
    expect(onSaveProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        displayName: "公司中转站",
        protocol: "openai-completions",
        models: [
          expect.objectContaining({
            id: "deepseek-v4-flash",
            reasoning: true,
            contextWindow: 1_000_000,
            maxTokens: 384_000,
            input: ["text", "image"],
            pricing: { currency: "USD", inputPerMillion: 0.14, outputPerMillion: 0.28 },
          }),
          expect.objectContaining({
            id: "internal-finance-32b",
            contextWindow: 128_000,
            maxTokens: 16_000,
            input: ["text"],
          }),
        ],
      }),
      { preserveActive: deepseekRevision },
    );
  });

  it("编辑内置供应商时复用原址密钥，只追加选中的模型，改址后提示重填", async () => {
    const api = mockApi();
    const { container, onSaveProvider } = mountWorkspace({
      api,
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
    });
    await settle();
    act(() => findButton(container, "编辑").click());
    await act(async () => findButton(container, "获取可用模型").click());
    expect(api.discoverModelProviderModels).toHaveBeenCalledWith({
      providerKey: "deepseek",
      protocol: "openai-completions",
      baseUrl: "https://api.deepseek.com",
      reuseCredentialFromRevision: 2,
    });
    const dialog = requireEl(container.querySelector<HTMLElement>('[role="dialog"]'), "弹窗");
    const added = requireEl(
      dialog.querySelector<HTMLInputElement>("label.is-added input"),
      "已添加模型",
    );
    expect(added.checked).toBe(true);
    expect(added.disabled).toBe(true);
    expect(dialog.textContent).toContain("已添加");
    act(() => findButton(dialog, "全选当前").click());
    act(() => findButton(dialog, "加入列表（1）").click());
    expect(onSaveProvider).not.toHaveBeenCalled();
    expect(container.querySelectorAll(".mc-model-row-trigger")).toHaveLength(3);

    act(() => {
      requireEl(
        [...container.querySelectorAll("button")].find((button) =>
          button.textContent?.includes("高级设置"),
        ),
        "高级设置",
      ).click();
    });
    act(() => {
      setControlValue(
        requireEl(
          container.querySelector<HTMLInputElement>('[data-mc-field="baseUrl"]'),
          "接口地址",
        ),
        "https://new-gateway.example.invalid/v1",
      );
    });
    await act(async () => findButton(container, "获取可用模型").click());
    expect(api.discoverModelProviderModels).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("接口地址已更改，请重新填写 API Key");
    await act(async () => findButton(container, "保存").click());
    expect(onSaveProvider).not.toHaveBeenCalled();
    act(() => {
      setControlValue(
        requireEl(
          container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'),
          "新 API Key",
        ),
        "placeholder-replacement-key",
      );
    });
    await act(async () => findButton(container, "获取可用模型").click());
    expect(api.discoverModelProviderModels).toHaveBeenLastCalledWith({
      providerKey: "deepseek",
      protocol: "openai-completions",
      baseUrl: "https://new-gateway.example.invalid/v1",
      apiKey: "placeholder-replacement-key",
    });
    const secondDialog = requireEl(container.querySelector<HTMLElement>('[role="dialog"]'), "弹窗");
    expect(secondDialog.querySelectorAll("label.is-added")).toHaveLength(2);
    act(() => findButton(secondDialog, "取消").click());
    await act(async () => findButton(container, "保存").click());
    expect(onSaveProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        models: [
          expect.objectContaining({ id: "deepseek-v4-flash" }),
          expect.objectContaining({ id: "deepseek-v4-pro" }),
          expect.objectContaining({ id: "internal-finance-32b" }),
        ],
      }),
      undefined,
    );
  });

  // 回归：表单里换了密钥但没保存时点「测试连接」，实际发出的是库里的旧密钥，供应商报旧密钥 401。
  it.each([
    ["内置供应商", "deepseek"],
    ["自定义供应商", "my-gateway"],
  ])("编辑%s时，未保存的连接改动不能拿旧配置去测试", async (_label, providerKey) => {
    const revision: ModelProviderRevisionDto = {
      ...deepseekRevision,
      configuration: { ...deepseekRevision.configuration, providerKey },
    };
    const { container, onProbeProvider } = mountWorkspace({
      revisions: [revision],
      overview: { ...baseOverview, activeModel: revision },
    });
    await settle();
    act(() => findButton(container, "编辑").click());
    const testButton = () =>
      findButton(requireEl(container.querySelector("form"), "表单"), "测试连接");
    const input = (field: string) =>
      requireEl(container.querySelector<HTMLInputElement>(`[data-mc-field="${field}"]`), field);
    expect(testButton().disabled).toBe(false);

    // 只展开「更换」而不填写时，保存仍沿用旧密钥，可以照常测试。
    act(() => findButton(container, "更换").click());
    expect(testButton().disabled).toBe(false);

    act(() => setControlValue(input("apiKey"), "placeholder-replacement-key"));
    expect(testButton().disabled).toBe(true);
    expect(container.textContent).toContain("连接测试只检查已保存的配置，请先保存");
    await act(async () => testButton().click());
    expect(onProbeProvider).not.toHaveBeenCalled();

    act(() => findButton(container, "保留原密钥").click());
    expect(testButton().disabled).toBe(false);
    await act(async () => testButton().click());
    expect(onProbeProvider).toHaveBeenCalledWith(revision);
  });

  it("编辑供应商时改地址或模型列表同样需要先保存才能测试", async () => {
    const { container } = mountWorkspace({
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
    });
    await settle();
    const testButton = () =>
      findButton(requireEl(container.querySelector("form"), "表单"), "测试连接");

    act(() => findButton(container, "编辑").click());
    act(() => findButton(container, "添加模型").click());
    expect(testButton().disabled).toBe(true);

    act(() => findButton(container, "取消").click());
    act(() => findButton(container, "编辑").click());
    expect(testButton().disabled).toBe(false);
    act(() => {
      requireEl(
        [...container.querySelectorAll("button")].find((button) =>
          button.textContent?.includes("高级设置"),
        ),
        "高级设置",
      ).click();
    });
    const baseUrl = requireEl(
      container.querySelector<HTMLInputElement>('[data-mc-field="baseUrl"]'),
      "接口地址",
    );
    act(() => setControlValue(baseUrl, "https://gateway.example.invalid/v1"));
    expect(testButton().disabled).toBe(true);
    // 仅末尾斜杠不同视为同一地址。
    act(() => setControlValue(baseUrl, "https://api.deepseek.com/"));
    expect(testButton().disabled).toBe(false);
  });

  it("自定义接口支持切换四种原生协议、拦截缺失 API Key 并展示发现失败且不阻断手动添加", async () => {
    const api = mockApi();
    const discoverMock = api.discoverModelProviderModels;
    if (discoverMock === undefined) throw new Error("discoverModelProviderModels 缺失");
    vi.mocked(discoverMock).mockRejectedValueOnce(
      new AdminApiError("获取模型列表失败：HTTP 401（API Key 无效或未授权）", 503, true),
    );
    const { container } = mountWorkspace({ api });
    await settle();

    act(() => findButton(container, "添加模型供应商").click());
    act(() => findButton(container, "自定义模型 API").click());

    const protocolSelect = requireEl(
      container.querySelector<HTMLSelectElement>("#add-custom-protocol"),
      "接口协议下拉",
    );
    act(() => setControlValue(protocolSelect, "anthropic-messages"));
    const baseUrlInput = requireEl(
      container.querySelector<HTMLInputElement>('[data-mc-field="baseUrl"]'),
      "接口地址",
    );
    expect(baseUrlInput.placeholder).toBe("https://api.anthropic.com");

    act(() => setControlValue(baseUrlInput, "https://api.anthropic.com"));
    // 未填 API Key 时先进行字段级拦截，不发出必败请求
    await act(async () => findButton(container, "获取可用模型").click());
    expect(discoverMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("请先填写 API Key 再获取可用模型");

    act(() => {
      setControlValue(
        requireEl(container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'), "API Key"),
        "sk-ant-invalid-key",
      );
    });
    await act(async () => findButton(container, "获取可用模型").click());
    await settle();

    expect(discoverMock).toHaveBeenCalledWith({
      protocol: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-ant-invalid-key",
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("HTTP 401");
    // 仍可直接手动添加模型
    act(() => findButton(container, "手动添加模型").click());
    expect(container.querySelectorAll(".mc-model-row.is-expanded")).toHaveLength(1);
  });

  it("提交校验自动展开折叠模型行与高级设置并聚焦首个错误字段，修正后即时清除红框", async () => {
    const { container, onSaveProvider } = mountWorkspace({
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
    });
    await settle();

    act(() => findButton(container, "编辑").click());
    // 展开首行填入非法容量后再收起
    const firstRowTrigger = requireEl(
      container.querySelector<HTMLButtonElement>(".mc-model-row-trigger"),
      "首行触发器",
    );
    act(() => firstRowTrigger.click());
    act(() => {
      setControlValue(
        requireEl(
          container.querySelector<HTMLInputElement>('[data-mc-field$=":contextWindow"]'),
          "上下文窗口",
        ),
        "256x",
      );
    });
    act(() => firstRowTrigger.click());
    expect(container.querySelector(".mc-model-row-body")).toBeNull();

    // 更换密钥并误贴整行环境变量赋值
    act(() => findButton(container, "更换").click());
    act(() => {
      setControlValue(
        requireEl(container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'), "API Key"),
        'DEEPSEEK_API_KEY="sk-bad"',
      );
    });

    await act(async () => findButton(container, "保存").click());
    expect(onSaveProvider).not.toHaveBeenCalled();
    expect(container.textContent).toContain("检测到整行环境变量赋值");
    // 折叠的模型行被自动展开
    expect(container.querySelector(".mc-model-row-body")).not.toBeNull();
    expect(container.textContent).toContain("格式无效，请输入正整数或 K/M 简写");
    expect(document.activeElement).toBe(
      container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'),
    );

    // 修正 API Key 后红框即时清除
    act(() => {
      setControlValue(
        requireEl(container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'), "API Key"),
        "sk-good-key-12345678",
      );
    });
    expect(container.textContent).not.toContain("检测到整行环境变量赋值");
  });

  it("同供应商切换平台默认模型调用 saveModelConfiguration 并透出压缩上限冲突", async () => {
    const onSaveProvider = vi
      .fn()
      .mockRejectedValueOnce(
        new AdminApiError(
          "压缩最大输出 Token（8192）超过当前默认模型「deepseek-v4-pro」的最大输出上限（4096）",
          409,
          false,
        ),
      )
      .mockResolvedValueOnce({ revision: deepseekRevision });
    const { container } = mountWorkspace({
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
      onSaveProvider,
    });
    await settle();

    const selectEl = requireEl(
      container.querySelector('[role="combobox"][aria-label="选择平台默认模型"]'),
      "平台默认模型选择器",
    );
    act(() => selectEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await settle();
    const option = requireEl(
      document.querySelector<HTMLElement>('[title="DeepSeek / DeepSeek V4 Pro"]'),
      "DeepSeek V4 Pro 选项",
    );
    expect(option.querySelector(".mc-provider-icon-image")).not.toBeNull();
    await act(async () => option.click());
    await settle();

    expect(onSaveProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        providerKey: "deepseek",
        protocol: "openai-completions",
        defaultModelId: "deepseek-v4-pro",
        reuseCredentialFromRevision: 2,
        expectedGeneration: 5,
      }),
    );
    expect(onSaveProvider.mock.calls[0]?.[0]).not.toHaveProperty("activate");
    expect(container.textContent).toContain("无法切换默认模型：与上下文压缩上限冲突");
    expect(container.textContent).toContain("8192");
  });

  it("混合协议内置目录自动带出主协议并保留模型级协议覆盖", async () => {
    const { container, onSaveProvider } = mountWorkspace({
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
    });
    await settle();

    act(() => findButton(container, "添加模型供应商").click());
    const fwButton = requireEl(
      [...container.querySelectorAll<HTMLButtonElement>(".mc-catalog-item")].find((item) =>
        item.textContent?.includes("Fireworks"),
      ),
      "Fireworks 按钮",
    );
    expect(fwButton.textContent).toContain("混合协议");
    await act(async () => fwButton.click());
    await settle();

    // 异协议模型行在折叠态直接显示协议标签
    const rows = [...container.querySelectorAll<HTMLElement>(".mc-model-row")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).not.toContain("Chat Completions");
    expect(rows[1]?.textContent).toContain("Chat Completions");

    act(() => {
      setControlValue(
        requireEl(container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'), "API Key"),
        "sk-fireworks-test-key",
      );
    });
    await act(async () => findButton(container, "保存").click());
    await settle();

    const payload = vi.mocked(onSaveProvider).mock.calls[0]?.[0];
    expect(payload).toMatchObject({
      providerKey: "fireworks",
      protocol: "anthropic-messages",
    });
    expect(payload?.models[0]).not.toHaveProperty("protocol");
    expect(payload?.models[1]).toMatchObject({
      id: "accounts/fireworks/models/glm-5p2",
      protocol: "openai-completions",
    });
  });

  it("保存备用供应商时若恢复原平台默认失败，顶部明确告警且不丢失已保存配置", async () => {
    const onSaveProvider = vi.fn(async () => ({
      revision: deepseekRevision,
      restoreDefaultError: "原平台默认已被其他管理员更新",
    }));
    const { container } = mountWorkspace({
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
      onSaveProvider,
    });
    await settle();

    act(() => findButton(container, "添加模型供应商").click());
    const fwButton = requireEl(
      [...container.querySelectorAll<HTMLButtonElement>(".mc-catalog-item")].find((item) =>
        item.textContent?.includes("Fireworks"),
      ),
      "Fireworks 按钮",
    );
    await act(async () => fwButton.click());
    await settle();
    act(() => {
      setControlValue(
        requireEl(container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'), "API Key"),
        "sk-fireworks-test-key",
      );
    });
    await act(async () => findButton(container, "保存").click());
    await settle();

    expect(container.textContent).toContain("已保存 Fireworks，但恢复原平台默认失败");
    expect(container.textContent).toContain("原平台默认已被其他管理员更新");
  });

  it("选择含占位符模板地址的内置目录（Cloudflare）时留空地址并自动展开高级设置", async () => {
    const { container } = mountWorkspace({
      revisions: [deepseekRevision],
      overview: { ...baseOverview, activeModel: deepseekRevision },
    });
    await settle();

    act(() => findButton(container, "添加模型供应商").click());
    const cfButton = requireEl(
      [...container.querySelectorAll<HTMLButtonElement>(".mc-catalog-item")].find((item) =>
        item.textContent?.includes("Cloudflare AI Gateway"),
      ),
      "Cloudflare 按钮",
    );
    expect(cfButton.textContent).toContain("需填地址");
    await act(async () => cfButton.click());
    await settle();

    const baseUrlInput = container.querySelector<HTMLInputElement>('[data-mc-field="baseUrl"]');
    expect(baseUrlInput).not.toBeNull();
    expect(baseUrlInput?.value).toBe("");
    expect(container.textContent).toContain("<CLOUDFLARE_ACCOUNT_ID>");
  });

  it("React StrictMode 下首次空状态异步加载 DeepSeek 目录不会卡在加载态或丢失模型", async () => {
    let resolveCatalog:
      | ((value: Awaited<ReturnType<AdminControlApiContract["findPiModelCatalogModels"]>>) => void)
      | undefined;
    const api = mockApi();
    vi.mocked(api.findPiModelCatalogModels).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCatalog = resolve;
        }),
    );

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <StrictMode>
          <ModelConfigWorkspace
            api={api}
            revisions={[]}
            revisionsLoaded={true}
            catalogProviders={catalogProviders}
            overview={baseOverview}
            controlUnavailable={false}
            onDismissQueryError={vi.fn()}
            onRefresh={vi.fn(async () => ({}))}
            onSaveProvider={vi.fn(async () => ({ revision: deepseekRevision }))}
            onProbeProvider={vi.fn(async () => deepseekRevision)}
            onActivateProvider={vi.fn(async () => deepseekRevision)}
          />
        </StrictMode>,
      ),
    );
    mounted.push({ root, container });

    expect(container.textContent).toContain("首次推荐");
    expect(container.textContent).toContain("正在读取目录…");
    expect(resolveCatalog).toBeDefined();

    await act(async () => {
      resolveCatalog?.([
        {
          providerId: "deepseek",
          providerName: "DeepSeek",
          id: "deepseek-v4-flash",
          name: "DeepSeek V4 Flash",
          api: "openai-completions",
          reasoning: true,
          input: ["text"],
          contextWindow: 1_000_000,
          maxTokens: 384_000,
          pricing: { currency: "USD", inputPerMillion: 0.14, outputPerMillion: 0.28 },
        },
      ]);
      await Promise.resolve();
    });
    await settle();

    expect(container.textContent).not.toContain("正在读取目录…");
    expect(container.textContent).toContain("deepseek-v4-flash");
    expect(container.textContent).toContain("DeepSeek V4 Flash");
  });
});
