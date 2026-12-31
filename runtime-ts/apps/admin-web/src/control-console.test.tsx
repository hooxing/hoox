// @vitest-environment jsdom
import "./testing/track-query-clients.js";
import "./testing/admin-component.js";

import type {
  MemoryProviderRevisionDto,
  ModelProviderRevisionDto,
  PiModelCatalogModelDto,
  RuntimeSettingsRevisionDto,
  RuntimeToolName,
} from "@hoox/protocol";
import { RUNTIME_TOOL_CATALOG } from "@hoox/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminApiError, SkillAdminApi } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import { AdminControlConsole } from "./control-console.js";
import { settle } from "./testing/query-client-registry.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";

const overview = {
  generation: 3,
  statistics: {
    generatedAt: "2026-08-19T00:00:00.000Z",
    users: { total: 7, registered24h: 2, active7d: 5, disabled: 1 },
    conversations: { total: 23, created24h: 4, active24h: 9, archived: 3 },
    runs: { total: 12, queued: 1, running: 2, succeeded24h: 8, failed24h: 1, cancelled24h: 0 },
    dispatch: { pending: 1, claimed: 2 },
    sandboxes: { active: 2, paused: 1, cleanupPending: 0 },
    memory: { pending: 3, failed: 0 },
    automations: { active: 4, failedOccurrences24h: 0 },
    skills: { published: 5, installed: 6 },
    modelUsage24h: {
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      models: [],
      inputTokens: 12_500,
      outputTokens: 2_500,
      outputTokensPerSecond: 62.5,
      cacheHitRate: 0.8,
    },
  },
  deploymentSettings: [
    {
      key: "MODEL_API_KEY",
      category: "secret" as const,
      source: "environment" as const,
      configured: true,
      mutable: false as const,
      description: "模型 Provider 部署秘密，页面只保存引用",
    },
    {
      key: "MEM0_API_KEY",
      category: "secret" as const,
      source: "environment" as const,
      configured: true,
      mutable: false as const,
      description: "Mem0 API Key",
    },
    {
      key: "MEM0_SCOPE_HMAC_KEY",
      category: "secret" as const,
      source: "environment" as const,
      configured: false,
      mutable: false as const,
      description: "Mem0 scope key",
    },
  ],
};

function fixture(): AdminControlApiContract {
  return {
    getControlAccess: vi.fn(async () => ({ allowed: true })),
    overview: vi.fn(async () => overview),
    agentMetrics: vi.fn(async () => []),
    modelUsage: vi.fn(),
    getIdentityConfiguration: vi.fn(async () => ({
      versionToken: 0,
      emailPasswordEnabled: true,
      emailVerificationEnabled: false,
      smtpPort: 465,
      smtpSecure: true,
      smtpPasswordConfigured: false,
      registrationEnabled: true,
      phoneEnabled: false,
      smsWebhookSecretConfigured: false,
      providers: [
        { key: "google" as const, enabled: false, clientId: "", secretConfigured: false },
        { key: "github" as const, enabled: false, clientId: "", secretConfigured: false },
        { key: "wechat" as const, enabled: false, clientId: "", secretConfigured: false },
        { key: "qq" as const, enabled: false, clientId: "", secretConfigured: false },
      ],
    })),
    updateIdentityConfiguration: vi.fn(),
    listModelProviders: vi.fn(async () => []),
    listPiModelCatalogProviders: vi.fn(async () => [
      {
        providerId: "deepseek",
        displayName: "DeepSeek",
        protocol: "openai-completions" as const,
        protocols: ["openai-completions" as const],
        baseUrl: "https://api.deepseek.com",
        modelCount: 2,
      },
    ]),
    findPiModelCatalogModels: vi.fn(async () => []),
    listMemoryProviders: vi.fn(async () => []),
    listRuntimeSettings: vi.fn(async () => []),
    listAudits: vi.fn(async () => []),
    listUsers: vi.fn(async () => ({
      total: 1,
      items: [
        {
          userId: "user_customer",
          email: "customer@example.com",
          displayName: "测试用户",
          status: "active" as const,
          createdAt: "2026-08-18T00:00:00.000Z",
          lastActiveAt: "2026-08-20T00:00:00.000Z",
          activeSessions: 1,
          conversationCount: 3,
          runCount: 9,
        },
      ],
    })),
    updateUserStatus: vi.fn(async (_userId, input) => ({
      userId: "user_customer",
      email: "customer@example.com",
      displayName: "测试用户",
      status: input.status,
      createdAt: "2026-08-18T00:00:00.000Z",
      lastActiveAt: "2026-08-20T00:00:00.000Z",
      activeSessions: input.status === "active" ? 1 : 0,
      conversationCount: 3,
      runCount: 9,
    })),
    saveModelConfiguration: vi.fn(
      async (input: Parameters<AdminControlApiContract["saveModelConfiguration"]>[0]) => ({
        revision: 1,
        versionToken: 2,
        status: "active" as const,
        probeStatus: "untested" as const,
        createdBy: "user_admin",
        createdAt: "2026-08-25T00:00:00.000Z",
        updatedAt: "2026-08-25T00:00:00.000Z",
        configuration: {
          providerKey: input.providerKey,
          displayName: input.displayName,
          protocol: input.protocol ?? "openai-completions",
          baseUrl: input.baseUrl,
          credentialConfigured: true,
          defaultModelId: input.defaultModelId,
          models: input.models,
        },
      }),
    ),
    discoverModelProviderModels: vi.fn(async () => ({
      protocol: "openai-completions" as const,
      items: [],
    })),
    saveMemoryConfiguration: vi.fn(),
    saveRuntimeSettingsConfiguration: vi.fn(),
    createRuntimeSettingsDraft: vi.fn(),
    probe: vi.fn(async (_kind, providerKey, revision) => ({
      ...modelRevision(providerKey, "healthy"),
      revision,
      versionToken: 3,
    })),
    publish: vi.fn(async (_kind, providerKey, revision) => ({
      ...modelRevision(providerKey, "healthy"),
      revision,
      status: "active" as const,
      versionToken: 3,
    })),
  };
}

function modelRevision(
  providerKey: string,
  probeStatus: ModelProviderRevisionDto["probeStatus"],
): ModelProviderRevisionDto {
  return {
    revision: 1,
    versionToken: 2,
    status: "draft",
    probeStatus,
    createdBy: "user_admin",
    createdAt: "2026-08-25T00:00:00.000Z",
    updatedAt: "2026-08-25T00:01:00.000Z",
    configuration: {
      providerKey,
      displayName: providerKey === "openrouter" ? "OpenRouter" : "DeepSeek",
      protocol: "openai-completions",
      baseUrl: "https://model.example.com/v1",
      credentialConfigured: true,
      defaultModelId: "model-a",
      models: [
        {
          id: "model-a",
          name: "Model A",
          enabled: true,
          reasoning: false,
          input: ["text"],
          contextWindow: 128_000,
          maxTokens: 8_192,
        },
      ],
    },
  };
}

function changeControl(
  control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const prototype =
    control instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : control instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, value);
  control.dispatchEvent(new Event("input", { bubbles: true }));
  if (control instanceof HTMLSelectElement) {
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

function requiredControl<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
  control: T | null | undefined,
  name: string,
): T {
  if (control === null || control === undefined) throw new Error(`${name}字段缺失`);
  return control;
}

async function navigateAdmin(container: HTMLElement, label: string): Promise<void> {
  const groups: Record<string, string> = {
    用户: "运营",
    审计: "运营",
    执行策略: "运行环境",
    记忆服务: "运行环境",
  };
  const group = groups[label];
  const link = () =>
    [...container.querySelectorAll<HTMLElement>(".admin-section-nav a")].find(
      (candidate) => candidate.textContent?.trim() === label,
    );
  if (group) {
    if (!link()) await navigateAdmin(container, group);
    const tab = link();
    if (!tab) throw new Error(`未找到页签：${label}`);
    act(() => tab.click());
    return;
  }
  const findItem = () =>
    [...container.querySelectorAll<HTMLElement>(".ant-menu-item")].find(
      (candidate) =>
        candidate.textContent?.trim() === label ||
        candidate
          .querySelector(".platform-nav-user-app-label > span:first-child")
          ?.textContent?.trim() === label,
    );
  const direct = findItem();
  if (direct !== undefined) {
    act(() => direct.click());
    return;
  }
  const platformTrigger = [
    ...container.querySelectorAll<HTMLElement>(".ant-menu-submenu-title"),
  ].find((candidate) => candidate.textContent?.trim() === "平台管理");
  if (platformTrigger !== undefined) {
    act(() => platformTrigger.click());
    const nested = findItem();
    if (nested !== undefined) {
      act(() => nested.click());
      return;
    }
  }
  throw new Error(`${label}导航缺失`);
}

function runtimeSettingsRevision(enabledTools?: RuntimeToolName[]): RuntimeSettingsRevisionDto {
  return {
    revision: 1,
    versionToken: 1,
    status: "active",
    probeStatus: "untested",
    createdBy: "user_admin",
    createdAt: "2026-10-08T00:00:00.000Z",
    updatedAt: "2026-10-08T00:00:00.000Z",
    configuration: {
      workerMaxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      compactionSoftLimitPercent: 80,
      compactionTargetPercent: 55,
      compactionRecentUserTokens: 4096,
      compactionMaxOutputTokens: 4096,
      compactionTimeoutMs: 60000,
      ...(enabledTools === undefined ? {} : { enabledTools }),
    },
  };
}

async function mountRuntimeSettings(api: AdminControlApiContract) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<App controlApi={api} />));
  await settle();
  await navigateAdmin(container, "执行策略");
  await settle();
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function runtimeToolCheckboxes(container: HTMLElement): HTMLInputElement[] {
  return [...container.querySelectorAll<HTMLInputElement>('input[name="enabledTools"]')];
}

function selectedRuntimeTools(container: HTMLElement): string[] {
  return runtimeToolCheckboxes(container)
    .filter((checkbox) => checkbox.checked)
    .map((checkbox) => checkbox.value);
}

function runtimeToolAction(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button[type="button"]')].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (button === undefined) throw new Error(`${label}按钮缺失`);
  return button;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.spyOn(SkillAdminApi.prototype, "getPublicationAccess").mockResolvedValue({
    role: "admin",
    namespaces: [],
  });
});

describe("统一平台管理导航", () => {
  it("标题模型复用已保存供应商，压缩开关和关闭标题可以保存往返", async () => {
    const api = fixture();
    vi.mocked(api.listModelProviders).mockResolvedValue([modelRevision("titles", "healthy")]);
    let active: RuntimeSettingsRevisionDto | undefined;
    vi.mocked(api.overview).mockImplementation(async () => ({
      ...overview,
      ...(active ? { activeRuntimeSettings: active } : {}),
    }));
    vi.mocked(api.saveRuntimeSettingsConfiguration).mockImplementation(async (input) => {
      const { expectedGeneration: _generation, ...configuration } = input;
      active = {
        revision: (active?.revision ?? 0) + 1,
        versionToken: 1,
        status: "active",
        probeStatus: "untested",
        createdBy: "admin",
        createdAt: "2026-11-15T00:00:00.000Z",
        updatedAt: "2026-11-15T00:00:00.000Z",
        configuration,
      };
      return active;
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "执行策略");
    await settle();
    const title = { enabled: true, providerKey: "titles", providerRevision: 1, modelId: "model-a" };
    for (const [selection, compactionEnabled] of [
      [JSON.stringify(title), false],
      ["disabled", true],
    ] as const) {
      act(() => {
        const select = requiredControl(
          container.querySelector<HTMLSelectElement>('select[name="titleGeneration"]'),
          "标题模型",
        );
        select.value = selection;
        const checkbox = requiredControl(
          container.querySelector<HTMLInputElement>('input[name="compactionEnabled"]'),
          "压缩开关",
        );
        checkbox.checked = compactionEnabled;
        container
          .querySelector("form")
          ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await settle();
      expect(api.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
        expect.objectContaining({
          titleGeneration: selection === "disabled" ? { enabled: false } : title,
          compactionEnabled,
        }),
      );
      expect(
        container.querySelector<HTMLSelectElement>('select[name="titleGeneration"]')?.value,
      ).toBe(selection);
      expect(
        container.querySelector<HTMLInputElement>('input[name="compactionEnabled"]')?.checked,
      ).toBe(compactionEnabled);
    }
    expect(container.querySelector('input[name="apiKey"]')).toBeNull();
    act(() => root.unmount());
    container.remove();
  });

  it("运行设置从默认值直接保存，没有变更原因或发布步骤", async () => {
    const api = fixture();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "执行策略");
    await settle();
    expect(container.textContent).toContain("保存后仅对新任务生效");
    expect(container.textContent).not.toContain("变更原因");
    expect(container.querySelector('input[name="workerMaxConcurrentRuns"]')).toHaveProperty(
      "value",
      "20",
    );
    const form = container.querySelector("form");
    act(() => form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    expect(api.saveRuntimeSettingsConfiguration).toHaveBeenCalledOnce();
    expect(vi.mocked(api.saveRuntimeSettingsConfiguration).mock.calls[0]?.[0]).toMatchObject({
      workerMaxConcurrentRuns: 20,
      userMaxConcurrentRunsPerTenant: 2,
      compactionSoftLimitPercent: 80,
      compactionTargetPercent: 55,
      compactionRecentUserTokens: 4096,
      compactionMaxOutputTokens: 4096,
      compactionTimeoutMs: 60000,
      enabledTools: RUNTIME_TOOL_CATALOG.map((tool) => tool.name),
    });
    expect(vi.mocked(api.saveRuntimeSettingsConfiguration).mock.calls[0]?.[0].toolCallingMode).toBe(
      "native",
    );
    expect(api.createRuntimeSettingsDraft).not.toHaveBeenCalled();
    expect(api.publish).not.toHaveBeenCalled();
    act(() => root.unmount());
    container.remove();
  });
  it.each(["native", "ptc", undefined] as const)(
    "运行设置读取模式 %s，并支持正常与 PTC 保存往返",
    async (initialMode) => {
      const api = fixture();
      let active: RuntimeSettingsRevisionDto = {
        revision: 1,
        versionToken: 1,
        status: "active",
        probeStatus: "untested",
        createdBy: "user_admin",
        createdAt: "2026-10-04T00:00:00.000Z",
        updatedAt: "2026-10-04T00:00:00.000Z",
        configuration: {
          workerMaxConcurrentRuns: 20,
          userMaxConcurrentRunsPerTenant: 2,
          compactionSoftLimitPercent: 80,
          compactionTargetPercent: 55,
          compactionRecentUserTokens: 4096,
          compactionMaxOutputTokens: 4096,
          compactionTimeoutMs: 60000,
          ...(initialMode === undefined ? {} : { toolCallingMode: initialMode }),
        },
      };
      vi.mocked(api.overview).mockImplementation(async () => ({
        ...overview,
        generation: active.revision,
        activeRuntimeSettings: active,
      }));
      vi.mocked(api.saveRuntimeSettingsConfiguration).mockImplementation(async (input) => {
        const { expectedGeneration: _generation, ...configuration } = input;
        active = { ...active, revision: active.revision + 1, configuration };
        return active;
      });
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      act(() => root.render(<App controlApi={api} />));
      await settle();
      await navigateAdmin(container, "执行策略");
      await settle();
      const modeSelect = () =>
        requiredControl(
          container.querySelector<HTMLSelectElement>('select[name="toolCallingMode"]'),
          "工具调用模式",
        );
      expect(modeSelect().value).toBe(initialMode ?? "native");
      expect(container.querySelector('label[for="runtime-tool-calling-mode"]')?.textContent).toBe(
        "工具调用模式",
      );
      expect(
        Array.from(modeSelect().options).map((option) => [option.value, option.textContent]),
      ).toEqual([
        ["native", "正常模式"],
        ["ptc", "PTC 模式（实验）"],
      ]);
      for (const toolCallingMode of ["ptc", "native"] as const) {
        const expectedGeneration = active.revision;
        act(() => {
          modeSelect().value = toolCallingMode;
          modeSelect().dispatchEvent(new Event("change", { bubbles: true }));
          container
            .querySelector("form")
            ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        });
        await settle();
        expect(api.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
          expect.objectContaining({ toolCallingMode, expectedGeneration }),
        );
        expect(modeSelect().value).toBe(toolCallingMode);
        expect(modeSelect().disabled).toBe(false);
        expect(modeSelect().closest("fieldset")?.disabled).toBe(false);
      }
      expect(api.saveRuntimeSettingsConfiguration).toHaveBeenCalledTimes(2);
      expect(api.createRuntimeSettingsDraft).not.toHaveBeenCalled();
      expect(api.publish).not.toHaveBeenCalled();
      act(() => root.unmount());
      container.remove();
    },
  );

  it.each<{ label: string; enabledTools: RuntimeToolName[] | undefined }>([
    { label: "旧配置缺省时全选", enabledTools: undefined },
    { label: "部分工具", enabledTools: ["read", "todo_write", "wait_agent"] },
    { label: "显式空名单全部关闭", enabledTools: [] },
  ])("运行工具读取并保存：$label", async ({ enabledTools }) => {
    const api = fixture();
    let active = runtimeSettingsRevision(enabledTools);
    vi.mocked(api.overview).mockImplementation(async () => ({
      ...overview,
      generation: active.revision,
      activeRuntimeSettings: active,
    }));
    vi.mocked(api.saveRuntimeSettingsConfiguration).mockImplementation(async (input) => {
      const { expectedGeneration: _generation, ...configuration } = input;
      active = { ...active, revision: active.revision + 1, configuration };
      return active;
    });
    const { container, unmount } = await mountRuntimeSettings(api);
    const expected = RUNTIME_TOOL_CATALOG.filter(
      (tool) => enabledTools === undefined || enabledTools.includes(tool.name),
    ).map((tool) => tool.name);
    expect(selectedRuntimeTools(container)).toEqual(expected);
    expect(runtimeToolCheckboxes(container).map((checkbox) => checkbox.value)).toEqual([
      "exec_command",
      "read",
      "edit",
      "write",
      "skill",
      "todo_write",
      "deliver_file",
      "automation_update",
      "spawn_agent",
      "send_message",
      "followup_task",
      "wait_agent",
      "interrupt_agent",
      "list_agents",
    ]);
    expect(
      [...container.querySelectorAll(".runtime-tool-group legend")].map(
        (legend) => legend.textContent,
      ),
    ).toEqual(["文件与命令", "任务与交付", "智能体协作"]);
    for (const tool of RUNTIME_TOOL_CATALOG) {
      const checkbox = requiredControl(
        runtimeToolCheckboxes(container).find((item) => item.value === tool.name),
        tool.name,
      );
      expect(checkbox.closest("label")?.textContent).toContain(tool.label);
      expect(checkbox.closest("label")?.textContent).toContain(tool.name);
      expect(
        document.getElementById(checkbox.getAttribute("aria-describedby") ?? "")?.textContent,
      ).toBe(tool.name === "list_agents" ? "查看本次运行的子任务。" : tool.description);
    }
    expect(container.querySelector('input[value="run_code"]')).toBeNull();
    expect(container.querySelector('input[value="collapse_process_for_final_answer"]')).toBeNull();
    const description = container.querySelector(".runtime-tool-selection")?.textContent ?? "";
    expect(description).toContain("关闭 read 不限制 exec_command 读写文件");
    const form = container.querySelector("form");
    act(() => form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    expect(api.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabledTools: expected, expectedGeneration: 1 }),
    );
    expect(selectedRuntimeTools(container)).toEqual(expected);
    expect(container.querySelector("form")).not.toBe(form);
    unmount();
  });

  it.each(["native", "ptc"] as const)("%s 模式勾选部分工具并保存", async (toolCallingMode) => {
    const api = fixture();
    const { container, unmount } = await mountRuntimeSettings(api);
    act(() => runtimeToolAction(container, "全部关闭").click());
    expect(selectedRuntimeTools(container)).toEqual([]);
    for (const name of ["read", "deliver_file", "spawn_agent"]) {
      act(() =>
        requiredControl(
          runtimeToolCheckboxes(container).find((checkbox) => checkbox.value === name),
          name,
        ).click(),
      );
    }
    const readCheckbox = requiredControl(
      runtimeToolCheckboxes(container).find((checkbox) => checkbox.value === "read"),
      "read",
    );
    act(() => readCheckbox.click());
    expect(selectedRuntimeTools(container)).toEqual(["deliver_file", "spawn_agent"]);
    act(() => readCheckbox.click());
    const mode = requiredControl(
      container.querySelector<HTMLSelectElement>('select[name="toolCallingMode"]'),
      "工具调用模式",
    );
    act(() => {
      mode.value = toolCallingMode;
      mode.dispatchEvent(new Event("change", { bubbles: true }));
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(api.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        toolCallingMode,
        enabledTools: ["read", "deliver_file", "spawn_agent"],
      }),
    );
    unmount();
  });

  it("运行工具支持全部关闭与全选，提交空数组而不是省略名单", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      activeRuntimeSettings: runtimeSettingsRevision(["read"]),
    });
    const { container, unmount } = await mountRuntimeSettings(api);
    act(() => runtimeToolAction(container, "全选").click());
    expect(selectedRuntimeTools(container)).toEqual(RUNTIME_TOOL_CATALOG.map((tool) => tool.name));
    expect(api.saveRuntimeSettingsConfiguration).not.toHaveBeenCalled();
    act(() => runtimeToolAction(container, "全部关闭").click());
    expect(selectedRuntimeTools(container)).toEqual([]);
    expect(api.saveRuntimeSettingsConfiguration).not.toHaveBeenCalled();
    act(() =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await settle();
    expect(api.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabledTools: [] }),
    );
    unmount();
  });

  it("运行工具保存失败保留选择与并发检查值，不自动刷新", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      activeRuntimeSettings: runtimeSettingsRevision(["read"]),
    });
    vi.mocked(api.saveRuntimeSettingsConfiguration).mockRejectedValue(
      new AdminApiError("配置已被更新，请刷新后重试。", 409, false),
    );
    const { container, unmount } = await mountRuntimeSettings(api);
    act(() => runtimeToolAction(container, "全部关闭").click());
    act(() =>
      requiredControl(
        runtimeToolCheckboxes(container).find((checkbox) => checkbox.value === "edit"),
        "edit",
      ).click(),
    );
    const form = container.querySelector("form");
    const reads = vi.mocked(api.overview).mock.calls.length;
    act(() => form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    expect(api.saveRuntimeSettingsConfiguration).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabledTools: ["edit"], expectedGeneration: 3 }),
    );
    expect(api.overview).toHaveBeenCalledTimes(reads);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("配置已被更新");
    expect(container.querySelector("form")).toBe(form);
    expect(selectedRuntimeTools(container)).toEqual(["edit"]);
    expect(container.querySelector('input[name="expectedGeneration"]')).toHaveProperty(
      "value",
      "3",
    );
    expect(
      runtimeToolCheckboxes(container).every((checkbox) => !checkbox.matches(":disabled")),
    ).toBe(true);
    unmount();
  });

  it.each<{ label: string; enabledTools: RuntimeToolName[] | undefined }>([
    { label: "部分名单", enabledTools: ["write", "list_agents"] },
    { label: "全部关闭", enabledTools: [] },
    { label: "旧配置全选", enabledTools: undefined },
  ])("运行工具刷新新 revision 回显：$label", async ({ enabledTools }) => {
    const api = fixture();
    let active = runtimeSettingsRevision(["read"]);
    vi.mocked(api.overview).mockImplementation(async () => ({
      ...overview,
      generation: active.revision,
      activeRuntimeSettings: active,
    }));
    const { container, unmount } = await mountRuntimeSettings(api);
    act(() => runtimeToolAction(container, "全部关闭").click());
    const previousForm = container.querySelector("form");
    active = { ...runtimeSettingsRevision(enabledTools), revision: 2 };
    await act(async () => runtimeToolAction(container, "刷新").click());
    await settle();
    expect(container.querySelector("form")).not.toBe(previousForm);
    expect(selectedRuntimeTools(container)).toEqual(
      RUNTIME_TOOL_CATALOG.filter(
        (tool) => enabledTools === undefined || enabledTools.includes(tool.name),
      ).map((tool) => tool.name),
    );
    expect(container.querySelector('input[name="expectedGeneration"]')).toHaveProperty(
      "value",
      "2",
    );
    expect(api.saveRuntimeSettingsConfiguration).not.toHaveBeenCalled();
    unmount();
  });

  it("运行工具在概览不可用或保存中禁用勾选与批量操作", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockRejectedValue(new AdminApiError("概览暂不可用", 503, false));
    const { container, unmount } = await mountRuntimeSettings(api);
    const assertDisabled = (disabled: boolean) => {
      expect(
        runtimeToolCheckboxes(container).every(
          (checkbox) => checkbox.matches(":disabled") === disabled,
        ),
      ).toBe(true);
      for (const label of ["全选", "全部关闭"]) {
        expect(runtimeToolAction(container, label).matches(":disabled")).toBe(disabled);
      }
    };
    assertDisabled(true);
    act(() => runtimeToolAction(container, "全部关闭").click());
    expect(selectedRuntimeTools(container)).toEqual(RUNTIME_TOOL_CATALOG.map((tool) => tool.name));
    vi.mocked(api.overview).mockResolvedValue(overview);
    await act(async () => runtimeToolAction(container, "刷新").click());
    await settle();
    assertDisabled(false);
    let rejectSave: ((reason: unknown) => void) | undefined;
    vi.mocked(api.saveRuntimeSettingsConfiguration).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    act(() => runtimeToolAction(container, "全部关闭").click());
    act(() =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    assertDisabled(true);
    act(() => runtimeToolAction(container, "全选").click());
    expect(selectedRuntimeTools(container)).toEqual([]);
    await act(async () => rejectSave?.(new AdminApiError("保存失败", 503, false)));
    await settle();
    assertDisabled(false);
    expect(selectedRuntimeTools(container)).toEqual([]);
    unmount();
  });

  it("概览驾驶舱展示带千分位的指标，隐藏内部配置和版本信息", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      statistics: { ...overview.statistics, users: { ...overview.statistics.users, total: 1248 } },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} initialPath="/overview" />));
    await settle();
    expect(container.querySelectorAll(".platform-statistics article")).toHaveLength(4);
    expect(container.querySelector(".platform-statistics strong")?.textContent).toBe("1,248");
    expect(container.textContent).not.toContain("Generation");
    expect(container.textContent).not.toContain("部署配置地图");
    expect(container.textContent).not.toContain("MODEL_API_KEY");
    act(() => root.unmount());
    container.remove();
  });

  it.each([
    ["有记录时写明次数最多的一类", 1_240, 1_180, "失败 1,240 次，其中余额或额度不足 1,180 次"],
    ["没有记录时不写原因", 3, undefined, undefined],
    ["没有失败时不写原因", 0, 2, undefined],
  ])("24 小时成功率卡片：%s", async (_name, failed24h, count, line) => {
    const api = fixture();
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      statistics: {
        ...overview.statistics,
        runs: {
          ...overview.statistics.runs,
          failed24h,
          ...(count === undefined
            ? {}
            : { topModelFailure24h: { category: "quota_exhausted" as const, count } }),
        },
      },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} initialPath="/overview" />));
    await settle();
    const card = [...container.querySelectorAll(".platform-statistics article")].find((node) =>
      node.textContent?.includes("24 小时成功率"),
    );
    expect([...(card?.querySelectorAll("small") ?? [])].map((node) => node.textContent)).toEqual([
      `8 次成功 · ${failed24h.toLocaleString("zh-CN")} 次失败`,
      ...(line === undefined ? [] : [line]),
    ]);
    act(() => root.unmount());
    container.remove();
  });

  it("审计显示操作者与操作结果，不展示内部版本", async () => {
    const api = fixture();
    vi.mocked(api.listAudits).mockResolvedValue([
      {
        auditId: "audit_one",
        actorUserId: "user_operator",
        objectKind: "model_provider",
        objectKey: "deepseek",
        revision: 1234,
        action: "publish",
        reason: "使用模型配置",
        outcome: "succeeded",
        createdAt: "2026-08-25T00:00:00.000Z",
      },
    ]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "审计");
    await settle();
    expect(api.listAudits).toHaveBeenCalledWith(100);
    expect(container.textContent).toContain("未知用户");
    expect(container.textContent).not.toContain("user_operator");
    expect(container.querySelector('button[aria-label="复制用户标识"]')).toBeNull();
    expect(container.querySelector('button[aria-label="复制配置标识"]')).toBeNull();
    expect(container.textContent).toContain("使用配置");
    expect(container.textContent).toContain("成功");
    expect(container.textContent).not.toContain("1234");
    act(() => root.unmount());
    container.remove();
  });

  it("审计长报错默认截断并支持展开收起全文", async () => {
    const api = fixture();
    const longReason =
      "模型连接测试失败：HTTP 401（API Key 无效或未授权）：Authentication Fails, Your api key is invalid (request_id: 1d4c1515-2842-4454-85cd-6259ac6b13aa)";
    vi.mocked(api.listAudits).mockResolvedValue([
      {
        auditId: "audit_long",
        actorUserId: "user_operator",
        actorName: "HooxDemo",
        objectKind: "model_provider",
        objectKey: "deepseek",
        revision: 2,
        action: "probe",
        reason: longReason,
        outcome: "failed",
        createdAt: "2026-08-25T00:00:00.000Z",
      },
    ]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "审计");
    await settle();
    expect(container.textContent).not.toContain("1d4c1515-2842-4454-85cd-6259ac6b13aa");
    const toggle = container.querySelector<HTMLButtonElement>(".audit-reason-toggle");
    if (!toggle) throw new Error("缺少长报错展开按钮");
    expect(toggle.textContent).toBe("展开");
    act(() => toggle.click());
    expect(container.textContent).toContain("1d4c1515-2842-4454-85cd-6259ac6b13aa");
    expect(toggle.textContent).toBe("收起");
    act(() => toggle.click());
    expect(container.textContent).not.toContain("1d4c1515-2842-4454-85cd-6259ac6b13aa");
    act(() => root.unmount());
    container.remove();
  });

  it("审计里其他操作人的记录显示服务端给出的姓名", async () => {
    const api = fixture();
    vi.mocked(api.listAudits).mockResolvedValue([
      {
        auditId: "audit_two",
        actorUserId: "user_colleague",
        actorName: "周雨桐",
        objectKind: "model_provider",
        objectKey: "deepseek",
        revision: 1,
        action: "probe",
        reason: "连接测试",
        outcome: "succeeded",
        createdAt: "2026-08-25T00:00:00.000Z",
      },
    ]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "审计");
    await settle();
    expect(container.textContent).toContain("周雨桐");
    expect(container.textContent).not.toContain("未知用户");
    act(() => root.unmount());
    container.remove();
  });

  it("在身份与登录模块分区配置访问策略和第三方身份源", async () => {
    const api = fixture();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "用户端");
    await settle();
    const authTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("账号方式"),
    );
    if (authTab === undefined) throw new Error("账号方式页签缺失");
    act(() => authTab.click());
    await settle();

    expect(api.getIdentityConfiguration).toHaveBeenCalledOnce();
    expect(container.querySelector(".identity-hero")).toBeNull();
    expect(container.textContent).toContain("登录与注册");
    expect(container.textContent).toContain("第三方登录");
    expect(container.textContent).toContain("发信邮箱与 SMTP");
    expect(container.querySelectorAll(".identity-provider-card")).toHaveLength(4);

    const emailVerificationToggle = container.querySelector<HTMLButtonElement>(
      '[aria-label="开启邮箱验证码"]',
    );
    if (emailVerificationToggle === null) throw new Error("邮箱验证码开关缺失");
    act(() => {
      emailVerificationToggle.click();
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('input[placeholder="no-reply@example.com"]'),
          "发件人邮箱",
        ),
        "no-reply@example.com",
      );
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('input[placeholder="smtp.example.com"]'),
          "SMTP 主机",
        ),
        "smtp.example.com",
      );
      const smtpUsers = container.querySelectorAll<HTMLInputElement>(
        'input[placeholder="no-reply@example.com"]',
      );
      changeControl(requiredControl(smtpUsers[1], "SMTP 用户名"), "mailer@example.com");
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('input[placeholder="输入密码或授权码"]'),
          "SMTP 密码",
        ),
        "smtp-secret",
      );
    });

    const github = container.querySelector<HTMLElement>('[data-provider="github"]');
    if (github === null) throw new Error("GitHub 身份源缺失");
    const fields = github.querySelectorAll<HTMLInputElement>("input");
    act(() => {
      changeControl(requiredControl(fields[0], "GitHub Client ID"), "github-client");
      changeControl(requiredControl(fields[1], "GitHub Client Secret"), "github-secret");
      github.querySelector<HTMLButtonElement>('[role="switch"]')?.click();
    });
    const publish = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "保存并立即生效",
    );
    if (publish === undefined) throw new Error("身份策略发布按钮缺失");
    expect(publish.disabled).toBe(false);
    expect(container.textContent).not.toContain("变更原因");
    expect(container.textContent).not.toContain("当前版本");
    await act(async () => publish.click());
    await settle();

    expect(api.updateIdentityConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersionToken: 0,
        emailPasswordEnabled: true,
        emailVerificationEnabled: true,
        emailFromAddress: "no-reply@example.com",
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "mailer@example.com",
        smtpPassword: "smtp-secret",
        registrationEnabled: true,
        phoneEnabled: false,
        providers: expect.arrayContaining([
          expect.objectContaining({
            key: "github",
            enabled: true,
            clientId: "github-client",
            clientSecret: "github-secret",
          }),
        ]),
      }),
    );

    expect(vi.mocked(api.updateIdentityConfiguration).mock.calls[0]?.[0]).not.toHaveProperty(
      "reason",
    );
    act(() => root.unmount());
    container.remove();
  });

  it.each([false, true])("身份通道保存后展示实际开关 %s，不引入发布阶段", async (enabled) => {
    const api = fixture();
    const base = await api.getIdentityConfiguration();
    let current = {
      ...base,
      emailVerificationEnabled: enabled,
      phoneEnabled: enabled,
      emailFromAddress: "no-reply@example.com",
      smtpHost: "smtp.example.com",
      smtpUsername: "mailer",
      smtpPasswordConfigured: true,
      smsWebhookUrl: "https://sms.example.com/otp",
    };
    vi.mocked(api.getIdentityConfiguration).mockResolvedValue(current);
    vi.mocked(api.updateIdentityConfiguration).mockImplementation(async (input) => {
      current = {
        ...current,
        emailVerificationEnabled: input.emailVerificationEnabled,
        phoneEnabled: input.phoneEnabled,
      };
      vi.mocked(api.getIdentityConfiguration).mockResolvedValue(current);
      return current;
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "用户端");
    await settle();
    const authTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("账号方式"),
    );
    if (authTab === undefined) throw new Error("账号方式页签缺失");
    act(() => authTab.click());
    await settle();
    const status = () =>
      [
        ...container.querySelectorAll(
          ".identity-mail-settings .identity-state, .identity-sms-settings .identity-state",
        ),
      ].map((item) => item.textContent);
    expect(status()).toEqual([enabled ? "已开启" : "已关闭", enabled ? "已开启" : "已关闭"]);
    act(() => {
      container
        .querySelector<HTMLButtonElement>(`[aria-label="${enabled ? "关闭" : "开启"}邮箱验证码"]`)
        ?.click();
      container
        .querySelector<HTMLButtonElement>(`[aria-label="${enabled ? "关闭" : "开启"}手机验证码"]`)
        ?.click();
    });
    expect(status()).toEqual([enabled ? "已开启" : "已关闭", enabled ? "已开启" : "已关闭"]);
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[form="identity-settings-form"]')?.click(),
    );
    await settle();
    expect(status()).toEqual([enabled ? "已关闭" : "已开启", enabled ? "已关闭" : "已开启"]);
    expect(container.textContent).not.toContain("待发布");
    expect(container.textContent).not.toContain("发布前");
    act(() => root.unmount());
    container.remove();
  });

  it.each([false, true])("无后台模型时仍可独立配置记忆，现有配置存在 %s", async (hasMemory) => {
    const api = fixture();
    const activeMemory: MemoryProviderRevisionDto = {
      revision: 1,
      versionToken: 2,
      status: "active",
      probeStatus: "healthy",
      createdBy: "user_admin",
      createdAt: "2026-08-25T00:00:00.000Z",
      updatedAt: "2026-08-25T00:00:00.000Z",
      configuration: {
        providerKey: "mem0",
        displayName: "Mem0",
        providerKind: "mem0",
        enabled: true,
        baseUrl: "https://memory.example.com/",
        apiSecretRef: "deployment:memory-api",
        scopeSecretRef: "deployment:memory-scope",
        requestTimeoutMs: 10000,
      },
    };
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      ...(hasMemory ? { activeMemory } : {}),
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} initialPath="/overview" />));
    await settle();
    expect(
      container.querySelector(".overview-ops-stack button:nth-child(2) strong")?.textContent,
    ).toBe(hasMemory ? "Mem0" : "由部署配置管理");
    await navigateAdmin(container, "记忆服务");
    await settle();
    const memorySwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="开启长期记忆"]',
    );
    expect(memorySwitch?.getAttribute("aria-checked")).toBe(String(hasMemory));
    expect(container.querySelector(".memory-control-form")?.textContent).not.toContain(
      "请先在模型服务中接入后台模型",
    );
    expect(
      container.querySelector<HTMLFieldSetElement>(".memory-configuration-fields")?.disabled,
    ).toBe(false);
    const save = container.querySelector<HTMLButtonElement>('button[form="memory-settings-form"]');
    expect(save?.disabled).toBe(false);
    const secret = container.querySelector<HTMLInputElement>('input[name="apiKey"]');
    if (secret === null) throw new Error("记忆密钥输入缺失");
    expect(secret.type).toBe("password");
    expect(secret.value).toBe("");
    act(() => changeControl(secret, "unit-memory-new-key"));
    await act(async () => save?.click());
    expect(api.saveMemoryConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "unit-memory-new-key",
        apiSecretRef: "managed:memory-api",
        scopeSecretRef: "platform:memory-scope",
      }),
    );
    act(() => root.unmount());
    container.remove();
  });

  it("已接入后台模型但没有记忆配置时显示关闭，并允许首次保存", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      activeModel: { ...modelRevision("deepseek", "healthy"), status: "active" },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "记忆服务");
    await settle();
    expect(
      container
        .querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启长期记忆"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");
    const save = container.querySelector<HTMLButtonElement>('button[form="memory-settings-form"]');
    expect(save?.disabled).toBe(false);
    await act(async () => save?.click());
    await settle();
    expect(api.saveMemoryConfiguration).toHaveBeenCalledOnce();
    expect(vi.mocked(api.saveMemoryConfiguration).mock.calls[0]?.[0]).toMatchObject({
      expectedGeneration: 3,
      enabled: false,
    });
    act(() => root.unmount());
    container.remove();
  });

  it.each([false, true])("记忆表单带入当前配置和启用状态 %s，一次保存直接生效", async (enabled) => {
    const api = fixture();
    const activeMemory: MemoryProviderRevisionDto = {
      revision: 9,
      versionToken: 3,
      status: "active",
      probeStatus: "healthy",
      createdBy: "user_admin",
      createdAt: "2026-08-25T00:00:00.000Z",
      updatedAt: "2026-08-25T00:00:00.000Z",
      configuration: {
        providerKey: "memory-main",
        displayName: "企业记忆",
        providerKind: "mem0",
        baseUrl: "https://memory.example.com/",
        apiSecretRef: "managed:memory-api",
        scopeSecretRef: "platform:memory-scope",
        requestTimeoutMs: 12345,
        enabled,
      },
    };
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      activeMemory,
      activeModel: { ...modelRevision("deepseek", "healthy"), status: "active" },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "记忆服务");
    await settle();
    const memorySwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="开启长期记忆"]',
    );
    expect(memorySwitch?.getAttribute("aria-checked")).toBe(String(enabled));
    expect(container.querySelector<HTMLInputElement>('input[name="displayName"]')?.value).toBe(
      "企业记忆",
    );
    expect(container.querySelector<HTMLInputElement>('input[name="baseUrl"]')?.value).toBe(
      "https://memory.example.com/",
    );
    expect(container.querySelector<HTMLInputElement>('input[name="requestTimeoutMs"]')?.value).toBe(
      "12345",
    );
    expect(container.querySelector('input[name="providerKey"]')).toBeNull();
    for (const label of [
      "变更原因",
      "Revision",
      "版本记录",
      "待启用",
      "Secret Ref",
      "HMAC",
      "探测连接",
    ]) {
      expect(container.textContent).not.toContain(label);
    }
    const save = container.querySelector<HTMLButtonElement>('button[form="memory-settings-form"]');
    if (save === null) throw new Error("记忆保存按钮缺失");
    act(() => memorySwitch?.click());
    await act(async () => save.click());
    await settle();
    expect(api.saveMemoryConfiguration).toHaveBeenCalledExactlyOnceWith({
      expectedGeneration: 3,
      ...activeMemory.configuration,
      reuseCredentialFromRevision: activeMemory.revision,
      enabled: !enabled,
    });
    expect(api.probe).not.toHaveBeenCalled();
    expect(api.publish).not.toHaveBeenCalled();
    act(() => root.unmount());
    container.remove();
  });

  it("记忆状态未读到时禁止保存，避免用默认值覆盖现有配置", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockRejectedValue(new Error("unavailable"));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "记忆服务");
    await settle();
    expect(
      container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启长期记忆"]')
        ?.disabled,
    ).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('button[form="memory-settings-form"]')?.disabled,
    ).toBe(true);
    expect(api.saveMemoryConfiguration).not.toHaveBeenCalled();
    act(() => root.unmount());
    container.remove();
  });

  it("记忆保存失败保留未保存输入，等待显式刷新", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      activeModel: { ...modelRevision("deepseek", "healthy"), status: "active" },
    });
    vi.mocked(api.saveMemoryConfiguration).mockRejectedValue(
      new AdminApiError("配置已被更新，请刷新后重试。", 409, false),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "记忆服务");
    await settle();
    const name = requiredControl(
      container.querySelector<HTMLInputElement>('input[name="displayName"]'),
      "记忆名称",
    );
    const url = requiredControl(
      container.querySelector<HTMLInputElement>('input[name="baseUrl"]'),
      "记忆地址",
    );
    act(() => {
      changeControl(name, "待保存的记忆连接");
      changeControl(url, "https://memory.example.com/");
      container
        .querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启长期记忆"]')
        ?.click();
    });
    const reads = vi.mocked(api.overview).mock.calls.length;
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[form="memory-settings-form"]')?.click(),
    );
    await waitForAssertion(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "请输入 Mem0 API Key",
      ),
    );
    await settle();
    expect(api.saveMemoryConfiguration).not.toHaveBeenCalled();
    const key = requiredControl(
      container.querySelector<HTMLInputElement>('input[name="apiKey"]'),
      "记忆密钥",
    );
    act(() => changeControl(key, "unit-unsaved-memory-key"));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[form="memory-settings-form"]')?.click(),
    );
    await settle();
    expect(api.overview).toHaveBeenCalledTimes(reads);
    expect(name.value).toBe("待保存的记忆连接");
    expect(key.value).toBe("unit-unsaved-memory-key");
    expect(url.value).toBe("https://memory.example.com/");
    expect(
      container
        .querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启长期记忆"]')
        ?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("请刷新后重试");
    expect(vi.mocked(api.saveMemoryConfiguration).mock.calls[0]?.[0].expectedGeneration).toBe(3);
    act(() => root.unmount());
    container.remove();
  });

  it("身份保存失败不重载配置或清空输入", async () => {
    const api = fixture();
    vi.mocked(api.updateIdentityConfiguration).mockRejectedValue(
      new AdminApiError("配置内容不符合要求。", 400, false),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "用户端");
    await settle();
    const authTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("账号方式"),
    );
    if (authTab === undefined) throw new Error("账号方式页签缺失");
    act(() => authTab.click());
    await settle();
    const name = requiredControl(
      container.querySelector<HTMLInputElement>('input[placeholder="Hoox"]'),
      "发件人名称",
    );
    act(() => changeControl(name, "待保存的发件人"));
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[form="identity-settings-form"]')?.click(),
    );
    await settle();
    expect(api.getIdentityConfiguration).toHaveBeenCalledOnce();
    expect(name.value).toBe("待保存的发件人");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("配置内容不符合要求");
    act(() => root.unmount());
    container.remove();
  });

  it("分开显示产品账号和对话创建者，并提供可审计用户状态治理", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      statistics: {
        ...overview.statistics,
        users: { total: 1, registered24h: 0, active7d: 2, disabled: 0 },
      },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "运营");
    await settle();
    const accounts = container.querySelector('[aria-labelledby="user-metrics-title"]');
    const conversations = container.querySelector('[aria-labelledby="conversation-metrics-title"]');
    expect(accounts?.textContent).toContain("累计产品账号1");
    expect(accounts?.textContent).not.toContain("对话创建者");
    expect(conversations?.textContent).toContain("7 日活跃对话创建者2");
    expect(conversations?.textContent).toContain("含 API 身份");
    expect(container.textContent).toContain("待写入");
    expect(container.textContent).toContain("Tokens/s");
    expect(container.textContent).toContain("62.5");
    expect(container.textContent).toContain("80%");
    expect(container.textContent).toContain("12,500");
    expect(container.textContent).toContain("2,500");
    expect(container.textContent).toContain("Agent 运营指标");
    expect(api.agentMetrics).toHaveBeenCalled();
    const metricForm = container.querySelector<HTMLFormElement>(".platform-metric-filters");
    expect(metricForm?.querySelector('button[type="submit"]')?.textContent).toContain("应用筛选");
    if (metricForm === null) throw new Error("Agent 指标筛选表单缺失");
    const metricInputs = metricForm.querySelectorAll<HTMLInputElement>("input");
    const metricRows = [
      {
        windowStart: "2026-11-19T00:00:00.000Z",
        agentName: "出行助手",
        revisionLabel: "第 3 版 · 增加预报",
        tenantName: "林晓的个人空间",
        agentDefinitionId: "agent_alpha",
        agentRevisionId: "revision_alpha",
        tenantId: "tenant_alpha",
        origin: "api",
        currency: "USD",
        runCount: 2,
        succeededCount: 1,
        failedCount: 1,
        resultUnknownCount: 0,
        successRate: 0.5,
        failureRate: 0.5,
        resultUnknownRate: 0,
        feedbackUpCount: 1,
        feedbackDownCount: 1,
        feedbackUpRate: 0.5,
        feedbackDownRate: 0.5,
        toolFailureRate: null,
        latencyP50Ms: 396965,
        latencyP90Ms: 100,
        latencyP99Ms: 100,
        averageModelRounds: 1,
        toolCalls: 0,
        failedToolCalls: 0,
        inputTokens: 10,
        outputTokens: 10,
        cacheReadTokens: 0,
        cost: 0,
      },
    ];
    // 第二行没有所属 Agent，不给运行记录链接。
    vi.mocked(api.agentMetrics).mockResolvedValue([
      ...metricRows,
      ...metricRows.map((row) => ({ ...row, agentDefinitionId: null, origin: "playground" })),
    ]);
    act(() => metricForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    for (const [label, name] of [
      ["Agent", "出行助手"],
      ["版本", "第 3 版 · 增加预报"],
      ["空间", "林晓的个人空间"],
    ]) {
      const input = metricForm.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (!input || !name) throw new Error("缺少指标搜索框");
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          name,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle();
      const option = [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find(
        (item) => item.textContent === name,
      );
      if (!option) throw new Error("没有匹配名称的选项");
      act(() => option.click());
      await settle();
    }
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      const fromInput = metricInputs[0];
      if (fromInput === undefined) throw new Error("开始时间输入框缺失");
      setValue?.call(fromInput, "2026-11-19T00:30");
      fromInput.dispatchEvent(new Event("change", { bubbles: true }));
      const source = metricForm.querySelector<HTMLSelectElement>('select[aria-label="来源"]');
      if (source === null) throw new Error("来源筛选缺失");
      source.value = "evaluation";
      source.dispatchEvent(new Event("change", { bubbles: true }));
      metricForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(api.agentMetrics).toHaveBeenLastCalledWith(
      expect.objectContaining({
        from: new Date("2026-11-19T00:30").toISOString(),
        agentDefinitionId: "agent_alpha",
        agentRevisionId: "revision_alpha",
        tenantId: "tenant_alpha",
        origin: "evaluation",
      }),
    );
    const groupToggle = container.querySelector<HTMLButtonElement>(".metric-group-trigger");
    if (!groupToggle) throw new Error("Agent 汇总行入口缺失");
    expect(groupToggle.textContent).toContain("出行助手");
    act(() => groupToggle.click());
    expect(container.querySelector(".metric-version-row")?.textContent).toContain("6 分 37 秒");
    const rowToggle = container.querySelector<HTMLButtonElement>(".metric-row-toggle");
    if (!rowToggle) throw new Error("指标明细入口缺失");
    expect(rowToggle.textContent).toContain("查看明细");
    expect(rowToggle.getAttribute("aria-expanded")).toBe("false");
    act(() => rowToggle.click());
    expect(rowToggle.textContent).toContain("收起明细");
    expect(rowToggle.getAttribute("aria-expanded")).toBe("true");
    expect(
      rowToggle.parentElement?.querySelector('[title="第 3 版 · 增加预报"]')?.textContent,
    ).toContain("第 3 版 · 增加预报");
    expect(container.querySelector(".metric-row-details")?.textContent).toContain("林晓的个人空间");
    const runBrowserLink = container.querySelector<HTMLAnchorElement>(
      '.platform-agent-metrics a[href*="/agent-definitions/"]',
    );
    if (runBrowserLink === null) throw new Error("指标下钻链接缺失");
    expect(container.querySelectorAll(".metric-group-trigger")).toHaveLength(2);
    expect(
      container.querySelectorAll('.platform-agent-metrics a[href*="/agent-definitions/"]'),
    ).toHaveLength(1);
    const runBrowserQuery = new URLSearchParams(runBrowserLink.search);
    expect(runBrowserQuery.get("tab")).toBe("runs");
    expect(runBrowserQuery.get("createdFrom")).toBe(new Date("2026-11-19T00:30").toISOString());
    expect(runBrowserQuery.get("createdTo")).toBe("2026-11-19T00:59:59.999Z");
    const appliedCallCount = vi.mocked(api.agentMetrics).mock.calls.length;
    act(() => {
      const fromInput = metricInputs[0];
      if (fromInput === undefined) throw new Error("开始时间输入框缺失");
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setValue?.call(fromInput, "");
      fromInput.dispatchEvent(new Event("change", { bubbles: true }));
      metricForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(container.textContent).toContain("请输入有效的开始和结束时间");
    expect(api.agentMetrics).toHaveBeenCalledTimes(appliedCallCount);
    expect(container.querySelector(".trajectory-viewer-link")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();

    await navigateAdmin(container, "用户");
    await settle();
    expect(api.listUsers).toHaveBeenCalledWith({ limit: 100 });
    expect(container.textContent).toContain("customer@example.com");
    expect(container.querySelector(".user-management h2")?.textContent).toBe("用户目录");

    const disable = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "停用",
    );
    if (disable === undefined) throw new Error("停用按钮缺失");
    act(() => disable.click());
    expect(api.updateUserStatus).not.toHaveBeenCalled();
    expect(container.querySelector(".user-status-confirm input")).toBeNull();
    expect(container.textContent).toContain("停用后立即踢出登录，无法再登录");
    const confirm = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "确认停用",
    );
    if (confirm === undefined) throw new Error("确认停用按钮缺失");
    await act(async () => confirm.click());
    await settle();
    expect(api.updateUserStatus).toHaveBeenCalledWith("user_customer", {
      status: "disabled",
    });

    act(() => root.unmount());
    container.remove();
  });

  it("用户管理标注 API 映射来源，且不显示虚构登录邮箱", async () => {
    const api = fixture();
    const page = await api.listUsers();
    const user = page.items[0];
    if (user === undefined) throw new Error("用户夹具缺失");
    api.listUsers = vi.fn(async () => ({
      ...page,
      items: [{ ...user, email: "", displayName: "customer:42", source: "api_mapping" as const }],
    }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "用户");
    await settle();
    expect(container.textContent).toContain("customer:42");
    expect(container.textContent).toContain("API 映射 · 无工作台登录身份");
    const disable = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "停用",
    );
    if (disable === undefined) throw new Error("停用按钮缺失");
    act(() => disable.click());
    expect(container.textContent).toContain("停用后拒绝后续 API 请求");
    act(() => root.unmount());
    container.remove();
  });

  it("恢复用户直接执行，停用失败时保留后果确认", async () => {
    const api = fixture();
    const userPage = await api.listUsers();
    const user = userPage.items[0];
    if (user === undefined) throw new Error("用户夹具缺失");
    vi.mocked(api.listUsers).mockResolvedValue({
      ...userPage,
      items: [{ ...user, status: "disabled" }],
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "用户");
    await settle();
    const restore = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "恢复",
    );
    if (restore === undefined) throw new Error("恢复按钮缺失");
    await act(async () => restore.click());
    await settle();
    expect(api.updateUserStatus).toHaveBeenCalledExactlyOnceWith("user_customer", {
      status: "active",
    });
    expect(container.querySelector(".user-status-confirm")).toBeNull();

    vi.mocked(api.listUsers).mockResolvedValue(userPage);
    vi.mocked(api.updateUserStatus).mockRejectedValue(
      new AdminApiError("账号状态更新失败。", 503, true),
    );
    const refresh = container.querySelector<HTMLButtonElement>(".refresh-button");
    await act(async () => refresh?.click());
    await settle();
    const disable = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "停用",
    );
    if (disable === undefined) throw new Error("停用按钮缺失");
    act(() => disable.click());
    const confirm = container.querySelector<HTMLButtonElement>(
      '.user-status-confirm button[type="submit"]',
    );
    await act(async () => confirm?.click());
    await settle();
    expect(container.querySelector(".user-status-confirm")).not.toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("账号状态更新失败");
    act(() => root.unmount());
    container.remove();
  });

  it("自定义供应商可填写完整模型信息并保存后立即使用（留空容量默认 128K / 16K）", async () => {
    const api = fixture();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();
    const addProvider = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "添加模型供应商",
    );
    if (addProvider === undefined) throw new Error("添加模型供应商按钮缺失");
    act(() => addProvider.click());
    const customTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (item) => item.textContent?.trim() === "自定义模型 API",
    );
    if (customTab === undefined) throw new Error("自定义模型 API 页签缺失");
    act(() => customTab.click());

    const addModel = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "手动添加模型",
    );
    if (addModel === undefined) throw new Error("手动添加模型按钮缺失");
    act(() => addModel.click());
    act(() => addModel.click());

    const rows = [...container.querySelectorAll<HTMLElement>(".mc-model-row")];
    expect(rows).toHaveLength(2);
    act(() => {
      changeControl(
        requiredControl(
          rows[0]?.querySelector<HTMLInputElement>('[data-mc-field$=":id"]'),
          "首个模型 ID",
        ),
        "model-a",
      );
      changeControl(
        requiredControl(
          rows[0]?.querySelector<HTMLInputElement>('[data-mc-field$=":name"]'),
          "首个模型名称",
        ),
        "Model A",
      );
      changeControl(
        requiredControl(
          rows[1]?.querySelector<HTMLInputElement>('[data-mc-field$=":id"]'),
          "第二个模型 ID",
        ),
        "model-b",
      );
      changeControl(
        requiredControl(
          rows[1]?.querySelector<HTMLInputElement>('[data-mc-field$=":name"]'),
          "第二个模型名称",
        ),
        "Model B",
      );
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('[data-mc-field="displayName"]'),
          "显示名称",
        ),
        "主模型",
      );
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('[data-mc-field="baseUrl"]'),
          "Base URL",
        ),
        "https://model.example.com/v1",
      );
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'),
          "API Key",
        ),
        "test-provider-key",
      );
    });
    const save = container.querySelector<HTMLButtonElement>('form button[type="submit"]');
    if (save === null) throw new Error("保存按钮缺失");
    expect(save.textContent?.trim()).toBe("保存");
    await act(async () => save.click());
    await settle();

    const request = vi.mocked(api.saveModelConfiguration).mock.calls[0]?.[0];
    expect(request).toEqual(
      expect.objectContaining({
        providerKey: expect.stringMatching(/^custom-/u),
        protocol: "openai-completions",
        defaultModelId: "model-a",
        models: [
          expect.objectContaining({
            id: "model-a",
            enabled: true,
            contextWindow: 128_000,
            maxTokens: 16_000,
          }),
          expect.objectContaining({
            id: "model-b",
            enabled: true,
            contextWindow: 128_000,
            maxTokens: 16_000,
          }),
        ],
      }),
    );
    expect(request).not.toHaveProperty("reason");
    expect(request).not.toHaveProperty("activate");
    expect(request?.expectedGeneration).toBe(3);
    expect(api.saveModelConfiguration).toHaveBeenCalledOnce();
    expect(api.publish).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("变更原因");

    act(() => root.unmount());
    container.remove();
  });

  it("编辑模型复用已有密钥并保留零值并发检查，冲突后展示刷新提示且保留编辑态", async () => {
    const api = fixture();
    const activeModel = {
      ...modelRevision("deepseek", "healthy"),
      status: "active" as const,
    };
    vi.mocked(api.overview).mockResolvedValue({ ...overview, generation: 0, activeModel });
    vi.mocked(api.listModelProviders).mockResolvedValue([activeModel]);
    vi.mocked(api.saveModelConfiguration).mockRejectedValue(
      new AdminApiError("配置已被更新，请刷新后重试。", 409, false),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    await navigateAdmin(container, "模型");
    await settle();

    const editButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "编辑",
    );
    if (editButton === undefined) throw new Error("编辑按钮缺失");
    act(() => editButton.click());
    expect(container.textContent).toContain("已保存（••••••••）");

    const advToggle = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
      item.textContent?.includes("高级设置"),
    );
    if (advToggle === undefined) throw new Error("高级设置按钮缺失");
    act(() => advToggle.click());

    act(() =>
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('[data-mc-field="displayName"]'),
          "显示名称",
        ),
        "修改后的供应商",
      ),
    );
    const save = container.querySelector<HTMLButtonElement>('form button[type="submit"]');
    if (save === null) throw new Error("模型保存按钮缺失");
    await act(async () => save.click());
    await settle();
    expect(api.saveModelConfiguration).toHaveBeenCalledOnce();
    expect(api.overview).toHaveBeenCalledOnce();
    expect(vi.mocked(api.saveModelConfiguration).mock.calls[0]?.[0]).toMatchObject({
      expectedGeneration: 0,
      displayName: "修改后的供应商",
      reuseCredentialFromRevision: 1,
    });
    expect(vi.mocked(api.saveModelConfiguration).mock.calls[0]?.[0]).not.toHaveProperty("activate");
    expect(vi.mocked(api.saveModelConfiguration).mock.calls[0]?.[0]).not.toHaveProperty("apiKey");
    expect(api.publish).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("配置已被他人更新");
    expect(container.textContent).toContain("刷新此卡片");
    expect(container.querySelector('form button[type="submit"]')).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  });

  it("直接展示平台默认模型和新任务边界，不暴露内部版本", async () => {
    const api = fixture();
    const activeModel = { ...modelRevision("deepseek", "healthy"), status: "active" as const };
    vi.mocked(api.overview).mockResolvedValue({ ...overview, activeModel });
    vi.mocked(api.listModelProviders).mockResolvedValue([activeModel]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();

    const defaultBar = container.querySelector<HTMLElement>(".mc-default-model-bar");
    if (defaultBar === null) throw new Error("平台默认模型状态栏缺失");
    expect(defaultBar.textContent).toContain("平台默认模型");
    expect(defaultBar.textContent).toContain("DeepSeek / Model A");
    expect(defaultBar.textContent).toContain("仅对新任务生效");
    expect(defaultBar.textContent).not.toContain("Revision");
    expect(defaultBar.textContent).not.toContain("Generation");
    expect(defaultBar.textContent).not.toContain("版本");

    act(() => root.unmount());
    container.remove();
  });

  it("供应商列表可直接测试和通过顶部选择器切换平台默认且不要求填写原因", async () => {
    const api = fixture();
    const deepseek = modelRevision("deepseek", "failed");
    const openrouter = {
      ...modelRevision("openrouter", "healthy"),
      status: "active" as const,
    };
    vi.mocked(api.overview).mockResolvedValue({ ...overview, activeModel: openrouter });
    vi.mocked(api.listModelProviders).mockResolvedValue([deepseek, openrouter]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();

    expect(container.querySelectorAll(".mc-provider-card")).toHaveLength(2);
    expect(container.textContent).toContain("DeepSeek");
    expect(container.textContent).toContain("OpenRouter");
    expect(container.textContent).toContain("上次测试失败");
    expect(container.textContent).toContain("测试通过");
    expect(container.textContent).not.toContain("版本记录");
    expect(container.textContent).not.toContain("变更原因");

    const retest = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "重新测试",
    );
    if (retest === undefined) throw new Error("重新测试按钮缺失");
    await act(async () => retest.click());
    await settle();
    expect(api.probe).toHaveBeenCalledWith("model-providers", "deepseek", 1, {
      expectedVersionToken: 2,
    });

    const selectEl = requiredControl(
      container.querySelector<HTMLInputElement>('[role="combobox"][aria-label="选择平台默认模型"]'),
      "平台默认模型选择器",
    );
    act(() => selectEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    await settle();
    const option = [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find(
      (item) => item.textContent?.startsWith("DeepSeek / "),
    );
    if (!option) throw new Error("缺少 DeepSeek 选项");
    await act(async () => option.click());
    await settle();
    expect(api.publish).toHaveBeenCalledWith("model-providers", "deepseek", 1, {
      expectedVersionToken: 2,
    });

    act(() => root.unmount());
    container.remove();
  });

  it("不回显历史疑似密钥并隔离操作，自定义供应商由系统生成非敏感标识", async () => {
    const secretLikeIdentifier = `sk-${"a".repeat(32)}`;
    const api = fixture();
    vi.mocked(api.listModelProviders).mockResolvedValue([
      modelRevision(secretLikeIdentifier, "failed"),
    ]);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();
    expect(container.textContent).not.toContain(secretLikeIdentifier);
    expect(container.textContent).toContain("疑似密钥");
    expect(container.textContent).toContain("已隔离");

    const addProvider = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "添加模型供应商",
    );
    if (addProvider === undefined) throw new Error("添加模型供应商按钮缺失");
    act(() => addProvider.click());
    const customTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (item) => item.textContent?.trim() === "自定义模型 API",
    );
    if (customTab === undefined) throw new Error("自定义模型 API 页签缺失");
    act(() => customTab.click());
    expect(container.textContent).not.toContain("Provider 内部标识");
    act(() => root.unmount());
    container.remove();
  });

  it("自定义供应商支持展开编辑模型能力字段并选择四种原生协议", async () => {
    const api = fixture();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();
    const addProvider = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "添加模型供应商",
    );
    if (addProvider === undefined) throw new Error("添加模型供应商按钮缺失");
    act(() => addProvider.click());
    const customTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (item) => item.textContent?.trim() === "自定义模型 API",
    );
    if (customTab === undefined) throw new Error("自定义模型 API 页签缺失");
    act(() => customTab.click());

    expect(container.querySelector('[data-mc-field="displayName"]')).not.toBeNull();
    expect(container.querySelector('[data-mc-field="baseUrl"]')).not.toBeNull();
    expect(container.querySelector('[data-mc-field="apiKey"]')).not.toBeNull();
    const protocolSelect = container.querySelector<HTMLSelectElement>("#add-custom-protocol");
    expect(protocolSelect).not.toBeNull();
    expect(protocolSelect?.value).toBe("openai-completions");
    expect(Array.from(protocolSelect?.options ?? [], (option) => option.value)).toEqual([
      "openai-completions",
      "openai-responses",
      "anthropic-messages",
      "google-generative-ai",
    ]);

    const addModel = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "手动添加模型",
    );
    if (addModel === undefined) throw new Error("手动添加模型按钮缺失");
    act(() => addModel.click());
    expect(container.querySelector(".mc-model-row.is-expanded")).not.toBeNull();
    expect(container.textContent).toContain("上下文窗口");
    expect(container.textContent).toContain("最大输出 Token");
    expect(container.textContent).toContain("图片输入");
    expect(container.textContent).toContain("推理模型");

    act(() => root.unmount());
    container.remove();
  });

  it("首次空态自动展开 DeepSeek 并带入目录能力与 USD 参考单价，支持 K/M 简写保存", async () => {
    const api = fixture();
    const piModels: readonly PiModelCatalogModelDto[] = [
      {
        providerId: "deepseek",
        providerName: "DeepSeek",
        id: "deepseek-chat",
        name: "DeepSeek Chat",
        api: "openai-completions",
        reasoning: false,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 8_192,
        pricing: {
          currency: "USD",
          inputPerMillion: 0.14,
          outputPerMillion: 0.28,
          cacheReadPerMillion: 0.0028,
        },
      },
      {
        providerId: "deepseek",
        providerName: "DeepSeek",
        id: "deepseek-reasoner",
        name: "DeepSeek Reasoner",
        api: "openai-completions",
        reasoning: true,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 8_192,
        pricing: {
          currency: "USD",
          inputPerMillion: 0.435,
          outputPerMillion: 0.87,
        },
      },
    ];
    vi.mocked(api.findPiModelCatalogModels).mockResolvedValueOnce(piModels);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();

    expect(api.findPiModelCatalogModels).toHaveBeenCalledWith({
      providerId: "deepseek",
      limit: 100,
    });
    expect(container.textContent).toContain("首次推荐");
    const rows = [...container.querySelectorAll<HTMLElement>(".mc-model-row")];
    expect(rows).toHaveLength(2);
    // 默认折叠为单行摘要并显示参考单价
    expect(container.querySelectorAll(".mc-model-row-body")).toHaveLength(0);
    expect(rows[0]?.textContent).toContain("128K · $0.14");
    expect(rows[1]?.textContent).toContain("128K · $0.435");
    expect(container.textContent).not.toContain("变更原因");

    // 展开首行并用 256K 简写修改上下文窗口
    const expandFirst = rows[0]?.querySelector<HTMLButtonElement>(".mc-model-row-trigger");
    if (expandFirst === null || expandFirst === undefined) throw new Error("展开触发器缺失");
    act(() => expandFirst.click());
    act(() => {
      changeControl(
        requiredControl(
          rows[0]?.querySelector<HTMLInputElement>('[data-mc-field$=":contextWindow"]'),
          "上下文窗口",
        ),
        "256K",
      );
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'),
          "API Key",
        ),
        "test-deepseek-key",
      );
    });
    const save = container.querySelector<HTMLButtonElement>('form button[type="submit"]');
    if (save === null) throw new Error("保存按钮缺失");
    await act(async () => save.click());
    await settle();

    const request = vi.mocked(api.saveModelConfiguration).mock.calls[0]?.[0];
    expect(request).toEqual(
      expect.objectContaining({
        providerKey: "deepseek",
        protocol: "openai-completions",
        apiKey: "test-deepseek-key",
        defaultModelId: "deepseek-chat",
        models: [
          expect.objectContaining({
            id: "deepseek-chat",
            enabled: true,
            contextWindow: 256_000,
            maxTokens: 8_192,
            pricing: {
              currency: "USD",
              inputPerMillion: 0.14,
              outputPerMillion: 0.28,
              cacheReadPerMillion: 0.0028,
            },
          }),
          expect.objectContaining({
            id: "deepseek-reasoner",
            enabled: true,
            pricing: {
              currency: "USD",
              inputPerMillion: 0.435,
              outputPerMillion: 0.87,
            },
          }),
        ],
      }),
    );
    expect(request).not.toHaveProperty("reason");
    expect(request).not.toHaveProperty("activate");
    expect(request?.expectedGeneration).toBe(3);
    expect(api.publish).not.toHaveBeenCalled();

    act(() => root.unmount());
    container.remove();
  });

  it("大目录支持按需搜索勾选弹窗、折叠模型行并可单独停用模型", async () => {
    const api = fixture();
    const existing = { ...modelRevision("deepseek", "healthy"), status: "active" as const };
    vi.mocked(api.overview).mockResolvedValue({ ...overview, activeModel: existing });
    vi.mocked(api.listModelProviders).mockResolvedValue([existing]);
    vi.mocked(api.listPiModelCatalogProviders).mockResolvedValue([
      {
        providerId: "deepseek",
        displayName: "DeepSeek",
        protocol: "openai-completions",
        protocols: ["openai-completions"],
        baseUrl: "https://api.deepseek.com",
        modelCount: 2,
      },
      {
        providerId: "openrouter",
        displayName: "OpenRouter",
        protocol: "openai-completions",
        protocols: ["openai-completions"],
        baseUrl: "https://openrouter.ai/api/v1",
        modelCount: 276,
      },
    ]);
    const bigCatalog: PiModelCatalogModelDto[] = Array.from({ length: 25 }, (_, index) => ({
      providerId: "openrouter",
      providerName: "OpenRouter",
      id: `vendor/model-${index + 1}`,
      name: `Model ${index + 1}`,
      api: "openai-completions",
      reasoning: false,
      input: ["text"],
      contextWindow: 128_000,
      maxTokens: 8_192,
      ...(index === 0
        ? { pricing: { currency: "USD", inputPerMillion: 1.5, outputPerMillion: 3 } }
        : {}),
    }));
    vi.mocked(api.findPiModelCatalogModels).mockResolvedValueOnce(bigCatalog);

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();
    const addProvider = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "添加模型供应商",
    );
    if (addProvider === undefined) throw new Error("添加模型供应商按钮缺失");
    act(() => addProvider.click());
    const openrouter = [...container.querySelectorAll<HTMLButtonElement>(".mc-catalog-item")].find(
      (item) => item.textContent?.includes("OpenRouter"),
    );
    if (openrouter === undefined) throw new Error("OpenRouter 按钮缺失");
    await act(async () => openrouter.click());
    await settle();

    // 大目录自动打开可搜索勾选弹窗
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("从 OpenRouter 目录勾选模型（共 276 个）");
    const selectAll = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (item) => item.textContent?.trim() === "全选当前",
    );
    if (selectAll === undefined) throw new Error("全选当前按钮缺失");
    act(() => selectAll.click());
    const apply = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((item) =>
      item.textContent?.includes("更新列表（25）"),
    );
    if (apply === undefined) throw new Error("更新列表按钮缺失");
    act(() => apply.click());

    const rows = [...container.querySelectorAll<HTMLElement>(".mc-model-row")];
    expect(rows).toHaveLength(25);
    expect(container.querySelectorAll(".mc-model-row-body")).toHaveLength(0);
    expect(rows[0]?.textContent).toContain("128K · $1.5");

    // 停用第 2 个模型；新增备用供应商保存后通过 publish 保持原平台默认不变
    const secondSwitch = rows[1]?.querySelector<HTMLInputElement>(
      'input[aria-label="启用模型 vendor/model-2"]',
    );
    if (secondSwitch === null || secondSwitch === undefined) throw new Error("启用开关缺失");
    act(() => secondSwitch.click());
    act(() => {
      changeControl(
        requiredControl(
          container.querySelector<HTMLInputElement>('[data-mc-field="apiKey"]'),
          "API Key",
        ),
        "test-openrouter-key",
      );
    });
    const save = container.querySelector<HTMLButtonElement>('form button[type="submit"]');
    if (save === null) throw new Error("保存按钮缺失");
    await act(async () => save.click());
    await settle();

    const request = vi.mocked(api.saveModelConfiguration).mock.calls[0]?.[0];
    expect(request).not.toHaveProperty("activate");
    expect(request?.protocol).toBe("openai-completions");
    expect(request?.models).toHaveLength(25);
    expect(request?.models[0]).toMatchObject({
      id: "vendor/model-1",
      enabled: true,
      pricing: { currency: "USD", inputPerMillion: 1.5, outputPerMillion: 3 },
    });
    expect(request?.models[1]).toMatchObject({ id: "vendor/model-2", enabled: false });
    expect(request?.models[2]).toMatchObject({ id: "vendor/model-3", enabled: true });
    expect(api.publish).toHaveBeenCalledWith("model-providers", "deepseek", 1, {
      expectedVersionToken: 2,
    });

    act(() => root.unmount());
    container.remove();
  });

  it("测试连接失败时展示具体错误原因并刷新供应商列表", async () => {
    const api = fixture();
    let probed = false;
    vi.mocked(api.listModelProviders).mockImplementation(async () => [
      {
        ...modelRevision("deepseek", probed ? "failed" : "untested"),
        versionToken: probed ? 3 : 2,
      },
    ]);
    vi.mocked(api.probe).mockImplementationOnce(async () => {
      probed = true;
      throw new AdminApiError(
        "模型连接测试失败：HTTP 401（API Key 无效或未授权）：Incorrect API key",
        503,
        true,
        "DEPENDENCY_UNAVAILABLE",
      );
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();
    const beforeCalls = vi.mocked(api.listModelProviders).mock.calls.length;
    const beforeOverviewCalls = vi.mocked(api.overview).mock.calls.length;
    const testButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "测试连接",
    );
    if (testButton === undefined) throw new Error("测试按钮缺失");
    await act(async () => testButton.click());
    await settle();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("HTTP 401");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Incorrect API key");
    expect(vi.mocked(api.listModelProviders).mock.calls.length).toBeGreaterThan(beforeCalls);
    expect(vi.mocked(api.overview).mock.calls.length).toBeGreaterThan(beforeOverviewCalls);

    act(() => root.unmount());
    container.remove();
  });

  it("模块切换后忽略晚到的驾驶舱响应，不覆盖模型目录", async () => {
    const api = fixture();
    let resolveInitialOverview: ((value: typeof overview) => void) | undefined;
    const initialOverview = new Promise<typeof overview>((resolve) => {
      resolveInitialOverview = resolve;
    });
    vi.mocked(api.overview)
      .mockImplementationOnce(() => initialOverview)
      .mockResolvedValue(overview);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await act(async () => Promise.resolve());

    await navigateAdmin(container, "模型");
    await settle();
    const addProvider = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "添加模型供应商",
    );
    if (addProvider === undefined) throw new Error("添加模型供应商按钮缺失");
    act(() => addProvider.click());
    expect(container.querySelectorAll(".mc-catalog-item")).toHaveLength(1);

    await act(async () => {
      resolveInitialOverview?.(overview);
      await initialOverview;
    });
    await settle();
    expect(container.querySelectorAll(".mc-catalog-item")).toHaveLength(1);
    expect(container.textContent).toContain("DeepSeek");

    act(() => root.unmount());
    container.remove();
  });

  it("控制 API 暂不可用时仍可查看模型目录表单且禁止保存", async () => {
    const api: AdminControlApiContract = {
      ...fixture(),
      overview: vi.fn(async () => {
        throw new Error("database unavailable");
      }),
      listPiModelCatalogProviders: vi.fn(async () => {
        throw new Error("control api unavailable");
      }),
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();

    expect(container.textContent).toContain("无法确认当前实际使用的模型");
    expect(container.textContent).toContain("暂时无法读取或保存模型配置");
    const addProvider = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "添加模型供应商",
    );
    if (addProvider === undefined) throw new Error("添加模型供应商按钮缺失");
    act(() => addProvider.click());
    expect(container.textContent).toContain("DeepSeek");
    expect(container.querySelectorAll(".mc-catalog-item")).toHaveLength(32);

    const customTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (item) => item.textContent?.trim() === "自定义模型 API",
    );
    if (customTab === undefined) throw new Error("自定义模型 API 页签缺失");
    act(() => customTab.click());

    expect(container.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled).toBe(
      true,
    );

    act(() => root.unmount());
    container.remove();
  });

  it("侧栏图标全局唯一、平台管理默认折叠并在访问概览时自动展开，顶栏展示真实操作人与工作台入口", async () => {
    const api: AdminControlApiContract = {
      ...fixture(),
      getControlAccess: vi.fn(async () => ({
        allowed: true,
        actor: { displayName: "林晓", email: "linxiao@example.com" },
      })),
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    // 默认进入开始使用页，动态更新文档标题
    expect(container.querySelector(".ant-menu-item-selected")?.textContent).toBe("Agent");
    expect(document.title).toContain("Agent 管理");
    expect(document.title).toContain("管理后台");

    // 顶栏移除部署类型噪音标签，展示工作台直达入口与真实操作人
    expect(container.textContent).not.toContain("部署类型见服务端检测");
    const workbenchLink = container.querySelector<HTMLAnchorElement>('a[href="/app"]');
    expect(workbenchLink).not.toBeNull();
    expect(workbenchLink?.textContent).toContain("打开用户端");
    expect(container.textContent).toContain("林晓");

    // 平台管理默认折叠，点击展开后核验所有导航项图标唯一
    const platformSubmenu = container.querySelector<HTMLElement>(".ant-menu-submenu-title");
    expect(platformSubmenu?.textContent).toContain("平台管理");
    expect(container.querySelector(".ant-menu-submenu-open")).toBeNull();
    act(() => platformSubmenu?.click());
    await settle();
    expect(container.querySelector(".ant-menu-submenu-open")).not.toBeNull();

    const menuIcons = [
      ...container.querySelectorAll<HTMLElement>(
        ".platform-sider .ant-menu-item .anticon, .platform-sider .ant-menu-submenu-title .anticon",
      ),
    ]
      .map((icon) => icon.getAttribute("aria-label") ?? icon.className)
      .filter((value) => value.length > 0);
    expect(menuIcons.length).toBe(11);
    expect(new Set(menuIcons).size).toBe(menuIcons.length);

    // 进入概览驾驶舱：展示 4×2 指标、可点击状态芯片并支持跳转
    await navigateAdmin(container, "运营");
    await settle();
    expect(document.title).toContain("运营");
    expect(container.textContent).toContain("24 小时成功率");
    expect(container.textContent).toContain("24 小时 Token");

    const modelChip = [...container.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
      node.textContent?.includes("默认模型"),
    );
    expect(modelChip).toBeDefined();
    act(() => modelChip?.click());
    await settle();
    expect(document.title).toContain("模型服务");

    act(() => root.unmount());
    container.remove();
  });

  it("access 接口省略 actor 时顶栏优雅降级显示「管理员」", async () => {
    const api: AdminControlApiContract = {
      ...fixture(),
      getControlAccess: vi.fn(async () => ({ allowed: true })),
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    const actorPill = container.querySelector(".platform-operator");
    expect(actorPill?.textContent).toContain("管理员");

    act(() => root.unmount());
    container.remove();
  });

  it("用户搜索不清空当前列表、不触发概览请求，且状态更新仅刷新一次用户列表", async () => {
    const api = fixture();
    const initialPage = await api.listUsers();
    vi.mocked(api.listUsers).mockClear();
    let resolveSearch:
      | ((value: Awaited<ReturnType<AdminControlApiContract["listUsers"]>>) => void)
      | undefined;
    const aliceUser = {
      userId: "user_alice",
      email: "alice@example.com",
      displayName: "林知夏",
      status: "active" as const,
      createdAt: "2026-08-19T00:00:00.000Z",
      lastActiveAt: "2026-08-21T00:00:00.000Z",
      activeSessions: 1,
      conversationCount: 2,
      runCount: 4,
    };
    const filteredPage = {
      total: 1,
      items: [aliceUser],
    };
    vi.mocked(api.listUsers).mockImplementation(async (input) => {
      if (input?.query === "alice") {
        return new Promise((resolve) => {
          resolveSearch = resolve;
        });
      }
      return initialPage;
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "运营");
    await settle();
    const overviewAfterOverviewTab = vi.mocked(api.overview).mock.calls.length;
    const auditsAfterOverviewTab = vi.mocked(api.listAudits).mock.calls.length;

    await navigateAdmin(container, "用户");
    await settle();
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterOverviewTab);
    expect(vi.mocked(api.listUsers)).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("customer@example.com");

    const searchInput = requiredControl(
      container.querySelector<HTMLInputElement>('input[aria-label="搜索用户"]'),
      "搜索用户",
    );
    act(() => {
      changeControl(searchInput, "alice");
      container
        .querySelector<HTMLFormElement>(".user-search")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => Promise.resolve());

    // 搜索进行中保留上一份用户列表，不退回空态占位，也不重拉 overview。
    expect(container.textContent).toContain("customer@example.com");
    expect(container.textContent).not.toContain("连接后台控制服务后显示真实用户目录");
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterOverviewTab);

    await act(async () => {
      resolveSearch?.(filteredPage);
      await Promise.resolve();
    });
    await settle();
    expect(container.textContent).toContain("alice@example.com");
    expect(vi.mocked(api.listUsers)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.listUsers)).toHaveBeenLastCalledWith({ query: "alice", limit: 100 });
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterOverviewTab);

    // 停用用户只触发一次 users 失效刷新，不立刻拉取非当前视图的 overview/audits。
    vi.mocked(api.listUsers).mockResolvedValueOnce({
      ...filteredPage,
      items: [{ ...aliceUser, status: "disabled", activeSessions: 0 }],
    });
    const disableButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "停用",
    );
    if (disableButton === undefined) throw new Error("停用按钮缺失");
    act(() => disableButton.click());
    const confirmButton = container.querySelector<HTMLButtonElement>(
      '.user-status-confirm button[type="submit"]',
    );
    if (confirmButton === null) throw new Error("确认停用按钮缺失");
    await act(async () => confirmButton.click());
    await settle();

    expect(vi.mocked(api.updateUserStatus)).toHaveBeenCalledExactlyOnceWith("user_alice", {
      status: "disabled",
    });
    expect(vi.mocked(api.listUsers)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterOverviewTab);
    expect(vi.mocked(api.listAudits)).toHaveBeenCalledTimes(auditsAfterOverviewTab);
    expect(container.textContent).toContain("已停用");

    // 清除搜索词回到空查询时，先前缓存的空搜索键已随前缀失效并按需重拉，仍不触发 overview。
    const clearButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "清除",
    );
    if (clearButton === undefined) throw new Error("清除按钮缺失");
    act(() => clearButton.click());
    await settle();
    expect(vi.mocked(api.listUsers)).toHaveBeenCalledTimes(4);
    expect(vi.mocked(api.listUsers)).toHaveBeenLastCalledWith({ limit: 100 });
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterOverviewTab);

    // 切回概览驾驶舱时，先前失效的 overview 与 audits 按需各刷新一次。
    await navigateAdmin(container, "运营");
    await settle();
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterOverviewTab + 1);
    expect(vi.mocked(api.listAudits)).toHaveBeenCalledTimes(auditsAfterOverviewTab + 1);

    act(() => root.unmount());
    container.remove();
  });

  it("控制面各标签页切换复用缓存，操作后仅刷新受影响查询不二次拉取", async () => {
    const api = fixture();
    const revision = modelRevision("deepseek", "untested");
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      activeModel: { ...revision, status: "active" },
    });
    vi.mocked(api.listModelProviders).mockResolvedValue([revision]);

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();
    const overviewAfterStart = vi.mocked(api.overview).mock.calls.length;

    await navigateAdmin(container, "运营");
    await settle();
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterStart + 1);
    expect(vi.mocked(api.listAudits)).toHaveBeenCalledTimes(1);

    // 切换数据运营、记忆服务、运行设置、模型服务均复用 fresh overview 缓存。
    await navigateAdmin(container, "运营");
    await settle();
    await navigateAdmin(container, "记忆服务");
    await settle();
    await navigateAdmin(container, "执行策略");
    await settle();
    await navigateAdmin(container, "模型");
    await settle();

    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterStart + 1);
    expect(vi.mocked(api.listModelProviders)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.listPiModelCatalogProviders)).toHaveBeenCalledTimes(1);

    // 在模型服务执行测试连接：仅刷新 overview 与 model-providers 各一次，不二次拉取也不重拉模型目录。
    const probeButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "测试连接",
    );
    if (probeButton === undefined) throw new Error("测试连接按钮缺失");
    await act(async () => probeButton.click());
    await settle();

    expect(vi.mocked(api.probe)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterStart + 2);
    expect(vi.mocked(api.listModelProviders)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.listPiModelCatalogProviders)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.listAudits)).toHaveBeenCalledTimes(1);

    // 切到运行设置并保存：只刷新 overview 一次，不重拉 model-providers。
    await navigateAdmin(container, "执行策略");
    await settle();
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterStart + 2);
    expect(vi.mocked(api.listModelProviders)).toHaveBeenCalledTimes(2);
    const saveSettingsButton = container.querySelector<HTMLButtonElement>(
      'button[form="runtime-settings-form"]',
    );
    if (saveSettingsButton === null) throw new Error("运行设置保存按钮缺失");
    await act(async () => saveSettingsButton.click());
    await settle();

    expect(vi.mocked(api.saveRuntimeSettingsConfiguration)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterStart + 3);
    expect(vi.mocked(api.listModelProviders)).toHaveBeenCalledTimes(2);

    // 切到操作审计：拉取 100 条审计，不触发 overview 请求。
    await navigateAdmin(container, "审计");
    await settle();
    expect(vi.mocked(api.listAudits)).toHaveBeenLastCalledWith(100);
    expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterStart + 3);

    act(() => root.unmount());
    container.remove();
  });

  it("identity 视图走标准 useQuery，保存与显式刷新均不二次拉取且不触发 overview", async () => {
    const api = fixture();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 10_000 },
      },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <AdminControlConsole view="identity" api={api} />
        </QueryClientProvider>,
      ),
    );
    await settle();

    expect(vi.mocked(api.getIdentityConfiguration)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.overview)).not.toHaveBeenCalled();

    const saveButton = container.querySelector<HTMLButtonElement>(
      'button[form="identity-settings-form"]',
    );
    if (saveButton === null) throw new Error("身份配置保存按钮缺失");
    await act(async () => saveButton.click());
    await settle();

    expect(vi.mocked(api.updateIdentityConfiguration)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.getIdentityConfiguration)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.overview)).not.toHaveBeenCalled();

    const refreshButton = container.querySelector<HTMLButtonElement>(".refresh-button");
    if (refreshButton === null) throw new Error("刷新按钮缺失");
    await act(async () => refreshButton.click());
    await settle();

    expect(vi.mocked(api.getIdentityConfiguration)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(api.overview)).not.toHaveBeenCalled();

    act(() => root.unmount());
    container.remove();
  });

  it("错误横幅支持关闭，并在手动刷新后重新拉取恢复", async () => {
    const api = fixture();
    vi.mocked(api.overview).mockRejectedValue(new AdminApiError("控制服务暂不可用。", 503, true));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "记忆服务");
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("控制服务暂不可用");

    const closeButton = [
      ...container.querySelectorAll<HTMLButtonElement>(".error-banner button"),
    ].find((item) => item.textContent?.trim() === "关闭");
    if (closeButton === undefined) throw new Error("错误横幅关闭按钮缺失");
    act(() => closeButton.click());
    expect(container.querySelector(".error-banner")).toBeNull();

    vi.mocked(api.overview).mockResolvedValue(overview);
    const refreshButton = container.querySelector<HTMLButtonElement>(".refresh-button");
    if (refreshButton === null) throw new Error("刷新按钮缺失");
    await act(async () => refreshButton.click());
    await settle();
    expect(container.querySelector(".error-banner")).toBeNull();
    expect(
      container
        .querySelector<HTMLButtonElement>('button[role="switch"][aria-label="开启长期记忆"]')
        ?.getAttribute("aria-checked"),
    ).toBe("false");

    act(() => root.unmount());
    container.remove();
  });

  it("共享 overview 与 model-providers 的视图间切换，在超过 staleTime 或曾失败时自动重拉", async () => {
    const realNow = Date.now;
    let offsetMs = 0;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offsetMs);
    try {
      const api = fixture();
      vi.mocked(api.listModelProviders).mockResolvedValue([modelRevision("deepseek", "healthy")]);
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      act(() => root.render(<App controlApi={api} />));
      await settle();

      await navigateAdmin(container, "运营");
      await settle();
      const overviewCalls = vi.mocked(api.overview).mock.calls.length;

      // 超过 10s staleTime 后切回指标页，重新读取共享概览数据。
      await navigateAdmin(container, "用户");
      await settle();
      offsetMs += 15_000;
      vi.mocked(api.overview).mockResolvedValue({
        ...overview,
        generation: 4,
        statistics: {
          ...overview.statistics,
          users: { ...overview.statistics.users, total: 19 },
        },
      });
      await navigateAdmin(container, "运营");
      await settle();
      expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewCalls + 1);
      expect(container.textContent).toContain("累计产品账号19");

      // 在「模型服务」加载 model-providers 后超过 10s，再直接切到「运行设置」，两者均自动重拉。
      await navigateAdmin(container, "模型");
      await settle();
      const overviewAfterModels = vi.mocked(api.overview).mock.calls.length;
      const providersAfterModels = vi.mocked(api.listModelProviders).mock.calls.length;
      expect(providersAfterModels).toBe(1);

      offsetMs += 15_000;
      await navigateAdmin(container, "执行策略");
      await settle();
      expect(vi.mocked(api.overview)).toHaveBeenCalledTimes(overviewAfterModels + 1);
      expect(vi.mocked(api.listModelProviders)).toHaveBeenCalledTimes(providersAfterModels + 1);

      act(() => root.unmount());
      container.remove();

      // 概览页瞬态 503 失败后，直接切换到同共享 overview 的「模型服务」，应自动重试并恢复。
      const retryApi = fixture();
      vi.mocked(retryApi.overview).mockRejectedValue(
        new AdminApiError("概览暂不可用。", 503, true),
      );
      const retryContainer = document.createElement("div");
      document.body.append(retryContainer);
      const retryRoot = createRoot(retryContainer);
      act(() => retryRoot.render(<App controlApi={retryApi} />));
      await settle();

      await navigateAdmin(retryContainer, "运营");
      await settle();
      expect(retryContainer.textContent).toContain("运营数据暂不可用");
      const failedOverviewCalls = vi.mocked(retryApi.overview).mock.calls.length;

      vi.mocked(retryApi.overview).mockResolvedValue(overview);
      await navigateAdmin(retryContainer, "模型");
      await settle();
      expect(vi.mocked(retryApi.overview)).toHaveBeenCalledTimes(failedOverviewCalls + 1);
      expect(retryContainer.querySelector(".mc-inline-alert")).toBeNull();
      expect(retryContainer.textContent).toContain("当前使用部署环境变量");

      act(() => retryRoot.unmount());
      retryContainer.remove();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("写操作失败后切换视图再切回，旧操作错误横幅不重现", async () => {
    const api = fixture();
    const activeModel = { ...modelRevision("deepseek", "healthy"), status: "active" as const };
    vi.mocked(api.overview).mockResolvedValue({ ...overview, generation: 0, activeModel });
    vi.mocked(api.listModelProviders).mockResolvedValue([activeModel]);
    vi.mocked(api.saveModelConfiguration).mockRejectedValue(
      new AdminApiError("配置已被更新，请刷新后重试。", 409, false),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    await navigateAdmin(container, "模型");
    await settle();
    const edit = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "编辑",
    );
    if (edit === undefined) throw new Error("编辑按钮缺失");
    act(() => edit.click());
    const save = container.querySelector<HTMLButtonElement>('form button[type="submit"]');
    if (save === null) throw new Error("模型保存按钮缺失");
    await act(async () => save.click());
    await settle();
    expect(container.querySelector(".mc-inline-alert.is-warning")?.textContent).toContain(
      "配置已被他人更新",
    );

    await navigateAdmin(container, "运营");
    await waitForAssertion(() => expect(container.textContent).toContain("运营"));
    expect(container.querySelector(".mc-inline-alert")).toBeNull();
    await settle();
    expect(container.querySelector(".error-banner")).toBeNull();

    await navigateAdmin(container, "模型");
    await waitForAssertion(() =>
      expect(container.querySelector(".mc-default-model-bar")).not.toBeNull(),
    );
    await settle();
    expect(container.querySelector(".mc-inline-alert")).toBeNull();

    act(() => root.unmount());
    container.remove();
  });

  it("运行设置复用已缓存 overview 且 model-providers 晚到时，会话标题模型仍正确回显", async () => {
    const api = fixture();
    const title = { enabled: true, providerKey: "titles", providerRevision: 1, modelId: "model-a" };
    vi.mocked(api.overview).mockResolvedValue({
      ...overview,
      activeRuntimeSettings: {
        ...runtimeSettingsRevision(),
        configuration: {
          ...runtimeSettingsRevision().configuration,
          titleGeneration: title,
        },
      },
    });
    let resolveProviders: ((value: readonly ModelProviderRevisionDto[]) => void) | undefined;
    vi.mocked(api.listModelProviders).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProviders = resolve;
        }),
    );

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<App controlApi={api} />));
    await settle();

    // 先访问概览使 overview 命中缓存，再切到运行设置模拟 model-providers 异步晚到。
    await navigateAdmin(container, "运营");
    await settle();
    await navigateAdmin(container, "执行策略");
    await act(async () => Promise.resolve());

    const pendingSelect = container.querySelector<HTMLSelectElement>(
      'select[name="titleGeneration"]',
    );
    expect(pendingSelect?.value).toBe("deployment");

    await act(async () => {
      resolveProviders?.([modelRevision("titles", "healthy")]);
      await Promise.resolve();
    });
    await settle();

    expect(
      container.querySelector<HTMLSelectElement>('select[name="titleGeneration"]')?.value,
    ).toBe(JSON.stringify(title));

    act(() => root.unmount());
    container.remove();
  });
});
