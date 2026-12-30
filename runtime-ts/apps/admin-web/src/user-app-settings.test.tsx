// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type {
  AdminAgentDefinitionList,
  AgentDefinitionDto,
  AgentRevisionDto,
  IdentityAdminConfigurationDto,
} from "@hoox/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfigProvider } from "antd";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminApiError, type SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import { AgentDefinitionsPage } from "./agent-definitions.js";
import {
  AdminControlApi,
  type AdminControlApiContract,
  type AgentDefinitionApiContract,
} from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  CUSTOM_OIDC_CALLBACK_PATH,
  serializeUserAppUpdatePayload,
  USER_APP_BOUND_ERROR_CODE,
  type UserAppSettingsDto,
} from "./user-app-api.js";
import { UserAppSettingsPage } from "./user-app-settings.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";
import { settle } from "./testing/query-client-registry.js";

const roots: Root[] = [];
const clients: QueryClient[] = [];

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  for (const client of clients.splice(0)) client.clear();
  document.body.replaceChildren();
});

function mount(node: React.ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  document.body.append(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  const root = createRoot(container);
  roots.push(root);
  act(() =>
    root.render(
      <ConfigProvider button={{ autoInsertSpace: false }}>
        <QueryClientProvider client={client}>{node}</QueryClientProvider>
      </ConfigProvider>,
    ),
  );
  return container;
}

function findButton(root: ParentNode, text: string): HTMLButtonElement {
  const match = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.replace(/\s+/gu, " ").trim() === text,
  );
  if (!match) {
    throw new Error(`未找到按钮：${text}`);
  }
  return match;
}

function setInputValue(control: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, value);
  control.dispatchEvent(new Event("input", { bubbles: true }));
}

const legalDefinition: AgentDefinitionDto = {
  id: "agent_legal_compliance",
  status: "published",
  currentRevisionId: "arev_legal_3",
  generation: 5,
  createdAt: "2026-11-20T09:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

const supportDefinition: AgentDefinitionDto = {
  id: "agent_support_engineer",
  status: "published",
  currentRevisionId: "arev_support_2",
  generation: 3,
  createdAt: "2026-11-22T09:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z",
};

const draftDefinition: AgentDefinitionDto = {
  id: "agent_bid_proposal",
  status: "draft",
  generation: 1,
  createdAt: "2026-11-30T09:00:00.000Z",
  updatedAt: "2026-12-01T08:00:00.000Z",
};

const legalRevision: AgentRevisionDto = {
  id: "arev_legal_3",
  definitionId: legalDefinition.id,
  revision: 3,
  status: "published",
  digest: "a".repeat(64),
  createdAt: "2026-11-30T10:00:00.000Z",
  createdBy: "林致远",
  versionNotes: "补充数据跨境传输与违约责任上限审阅口径",
  content: {
    displayName: "法务合规顾问",
    description: "审阅采购、SaaS 与保密协议条款，输出风险评级与修订建议。",
    welcomeMessage: "你好，发来合同文本或合规问题，我会按公司审阅口径标出风险条款。",
    suggestedQuestions: ["核查这份补充协议里的违约责任上限"],
    operatorInstructions: "按高风险、中风险、提示项分级输出审阅结论。",
    model: { mode: "platform_default" },
    tools: { mode: "platform_default" },
    skillVersions: [],
    includeTenantSkills: true,
    sandboxIdleAction: "pause",
    memory: { mode: "platform_default" },
  },
};

function makeAgentList(): AdminAgentDefinitionList {
  return {
    canManage: true,
    defaultHarnessPrompt: "平台默认规则",
    builtinToolLimit: ["read", "write"],
    pinnedModelOptions: [],
    externalToolOptions: [],
    skillOptions: [],
    items: [
      {
        definition: legalDefinition,
        description: "审阅采购、SaaS 与保密协议条款，输出风险评级与修订建议。",
        pendingDraftRevisionId: null,
        pendingDraftRevision: null,
        revision: {
          id: "arev_legal_3",
          definitionId: legalDefinition.id,
          revision: 3,
          status: "published",
          displayName: "法务合规顾问",
          versionNotes: "补充数据跨境传输与违约责任上限审阅口径",
          digest: "a".repeat(64),
          createdAt: "2026-11-30T10:00:00.000Z",
          createdBy: "林致远",
        },
      },
      {
        definition: supportDefinition,
        description: "排查工单状态、日志错误码并给出分步处置方案。",
        pendingDraftRevisionId: null,
        pendingDraftRevision: null,
        revision: {
          id: "arev_support_2",
          definitionId: supportDefinition.id,
          revision: 2,
          status: "published",
          displayName: "客户支持工程师",
          versionNotes: "接入工单状态查询与错误码排查知识库",
          digest: "b".repeat(64),
          createdAt: "2026-11-29T10:00:00.000Z",
          createdBy: "陈嘉豪",
        },
      },
      {
        definition: draftDefinition,
        description: "起草政企投标方案与技术应答目录。",
        pendingDraftRevisionId: "arev_bid_1",
        pendingDraftRevision: 1,
        revision: {
          id: "arev_bid_1",
          definitionId: draftDefinition.id,
          revision: 1,
          status: "draft",
          displayName: "招投标方案助手",
          versionNotes: "初版草稿，待补充行业案例",
          digest: "c".repeat(64),
          createdAt: "2026-12-01T08:00:00.000Z",
          createdBy: "林致远",
        },
      },
    ],
  };
}

function makeIdentity(extra?: Record<string, unknown>): IdentityAdminConfigurationDto {
  return {
    versionToken: 4,
    emailPasswordEnabled: true,
    emailVerificationEnabled: false,
    smtpPort: 465,
    smtpSecure: true,
    smtpPasswordConfigured: false,
    registrationEnabled: true,
    phoneEnabled: false,
    smsWebhookSecretConfigured: false,
    providers: [
      { key: "google", enabled: false, clientId: "", secretConfigured: false },
      { key: "github", enabled: false, clientId: "", secretConfigured: false },
      { key: "wechat", enabled: true, clientId: "wx8f21a904c3b1e72d", secretConfigured: true },
      { key: "qq", enabled: false, clientId: "", secretConfigured: false },
    ],
    ...extra,
  } as IdentityAdminConfigurationDto;
}

describe("P3 后台用户端设置与导航收敛", () => {
  it("CLI 预览须经后台确认并按预览的发布版本启用入口", async () => {
    const updateUserAppSettings = vi.fn(async () => ({
      enabled: true,
      boundAgentDefinitionId: supportDefinition.id,
      generation: 3,
    }));
    const onDismissBindingProposal = vi.fn();
    const controlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: false,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 2,
      })),
      updateUserAppSettings,
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;
    mount(
      <UserAppSettingsPage
        controlApi={controlApi}
        agentApi={agentApi}
        bindingProposal={{
          definitionId: supportDefinition.id,
          revisionId: "arev_support_2",
          generation: "2",
        }}
        onDismissBindingProposal={onDismissBindingProposal}
      />,
    );
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) throw new Error("未显示改绑确认");
    expect(dialog.textContent).toContain("此操作将开启用户端并绑定所选 Agent");
    expect(dialog.textContent).not.toContain(supportDefinition.id);
    expect(dialog.textContent).not.toContain("第 2 版");
    expect(dialog.textContent).not.toContain("第 3 版");
    expect(updateUserAppSettings).not.toHaveBeenCalled();
    act(() => findButton(dialog, "确认切换为「客户支持工程师」").click());
    await settle();
    expect(updateUserAppSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        enabled: true,
        boundAgentDefinitionId: supportDefinition.id,
        expectedGeneration: 2,
        expectedRevisionId: "arev_support_2",
      }),
    );
    expect(onDismissBindingProposal).toHaveBeenCalledOnce();
  });

  it("支持关闭用户端二次确认与改绑 Agent 确认弹窗", async () => {
    const initialUserApp: UserAppSettingsDto = {
      enabled: true,
      boundAgentDefinitionId: legalDefinition.id,
      generation: 2,
      agent: {
        id: legalDefinition.id,
        displayName: "法务合规顾问",
        description: "合同审阅",
        suggestedQuestions: [],
      },
    };
    const updateUserAppSettings = vi.fn(async (input) => ({
      enabled: input.enabled,
      boundAgentDefinitionId: input.boundAgentDefinitionId,
      generation: input.expectedGeneration + 1,
    }));
    const onUserAppChanged = vi.fn();
    const controlApi = {
      getUserAppSettings: vi.fn(async () => initialUserApp),
      updateUserAppSettings,
      getIdentityConfiguration: vi.fn(async () => makeIdentity()),
      updateIdentityConfiguration: vi.fn(async () => makeIdentity()),
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    const container = mount(
      <UserAppSettingsPage
        controlApi={controlApi}
        agentApi={agentApi}
        onUserAppChanged={onUserAppChanged}
      />,
    );
    await settle();

    expect(container.textContent).toContain("法务合规顾问");
    expect(container.textContent).toContain("用户端使用中");
    expect(container.textContent).toContain(
      "审阅采购、SaaS 与保密协议条款，输出风险评级与修订建议。",
    );
    expect(container.textContent).not.toContain("第 3 版");
    expect(container.textContent).not.toContain("客户支持工程师");
    expect(container.textContent).not.toContain("补充数据跨境传输");

    // 点击「更换」弹出选择弹窗，支持搜索与选择共用小卡片（不显示版本号与未发布草稿）
    act(() => findButton(container, "更换").click());
    await settle();
    const rebindDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!rebindDialog) throw new Error("未打开更换绑定 Agent 弹窗");
    expect(rebindDialog.textContent).toContain("更换绑定 Agent");
    expect(rebindDialog.textContent).toContain(
      "换绑后所有对话将由新 Agent 继续，聊天记录保留。仅展示已发布的 Agent。",
    );
    expect(rebindDialog.textContent).toContain("排查工单状态、日志错误码并给出分步处置方案。");
    expect(rebindDialog.textContent).not.toContain("第 2 版");
    expect(rebindDialog.textContent).not.toContain("招投标方案助手");
    expect(findButton(rebindDialog, "确认更换").disabled).toBe(true);

    const searchInput = rebindDialog.querySelector<HTMLInputElement>('input[type="search"]');
    if (!searchInput) throw new Error("弹窗缺少搜索框");
    act(() => setInputValue(searchInput, "错误码"));
    await settle();
    expect(rebindDialog.querySelectorAll('input[type="radio"]')).toHaveLength(1);
    const supportCard = [
      ...rebindDialog.querySelectorAll<HTMLLabelElement>("label.agent-card-picker"),
    ].find((el) => el.textContent?.includes("客户支持工程师"));
    const supportRadio = supportCard?.querySelector<HTMLInputElement>('input[type="radio"]');
    if (!supportRadio) throw new Error("未找到候选单选框：客户支持工程师");
    act(() => supportRadio.click());
    await settle();
    expect(rebindDialog.textContent).toContain("法务合规顾问 → 客户支持工程师");
    expect(findButton(rebindDialog, "确认更换").disabled).toBe(false);
    act(() => findButton(rebindDialog, "确认更换").click());
    await settle();
    expect(updateUserAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedGeneration: 2,
        enabled: true,
        boundAgentDefinitionId: supportDefinition.id,
      }),
    );
    expect(onUserAppChanged).toHaveBeenCalledWith(
      expect.objectContaining({ boundAgentDefinitionId: supportDefinition.id, generation: 3 }),
    );

    // 关闭用户端弹出 404 影响确认窗
    const switchBtn = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="关闭自带用户端"]',
    );
    expect(switchBtn).not.toBeNull();
    act(() => switchBtn?.click());
    await settle();
    const disableDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!disableDialog) throw new Error("未打开关闭用户端确认弹窗");
    expect(disableDialog.textContent).toContain("关闭后 /app 与首页将返回 404");
    act(() => findButton(disableDialog, "确认关闭用户端").click());
    await settle();
    expect(updateUserAppSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        expectedGeneration: 3,
        enabled: false,
        boundAgentDefinitionId: supportDefinition.id,
      }),
    );
  });

  it("账号方式页签支持自带注册登录与自定义 OIDC / OAuth 2.0 表单提交", async () => {
    const updateIdentityConfiguration = vi.fn(async () =>
      makeIdentity({
        customOidc: {
          enabled: true,
          displayName: "青禾统一账号登录",
          protocol: "oidc",
          issuerUrl: "https://sso.qinghe-legal.cn",
          clientId: "hoox-legal-web",
          secretConfigured: true,
          scopes: ["openid", "profile", "email"],
          disableBuiltinLogin: true,
        },
      }),
    );
    const controlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 1,
      })),
      getIdentityConfiguration: vi.fn(async () => makeIdentity()),
      updateIdentityConfiguration,
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    const container = mount(
      <UserAppSettingsPage controlApi={controlApi} agentApi={agentApi} initialTab="auth" />,
    );
    await settle();

    // 默认在自带注册登录模式，复用现有 IdentityConfigurationPanel
    expect(container.textContent).toContain("登录与注册");

    // 切换到「接开发者自己的登录」
    const externalToggle = [
      ...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
    ].find((btn) => btn.textContent?.includes("接开发者自己的登录"));
    expect(externalToggle).toBeDefined();
    act(() => externalToggle?.click());
    await settle();

    // 启用自定义 OIDC 并填写字段
    const enableToggle = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="开启自定义 OIDC / OAuth 2.0 登录"]',
    );
    expect(enableToggle).not.toBeNull();
    expect(container.querySelector('input[placeholder="填写身份源 Client ID"]')).toBeNull();
    const showSettings = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "查看或编辑连接设置",
    );
    expect(showSettings).toBeDefined();
    act(() => showSettings?.click());
    expect(container.querySelector('input[placeholder="填写身份源 Client ID"]')).not.toBeNull();
    act(() => showSettings?.click());
    act(() => enableToggle?.click());
    await settle();
    expect(container.textContent).toContain("首次登录新员工需开启「开放注册」");

    const issuerInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="https://sso.company.cn"]',
    );
    const clientIdInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="填写身份源 Client ID"]',
    );
    const secretInput = container.querySelector<HTMLInputElement>('input[type="password"]');
    if (!issuerInput || !clientIdInput || !secretInput) {
      throw new Error("自定义 OIDC 表单字段缺失");
    }

    act(() => {
      setInputValue(issuerInput, "https://sso.qinghe-legal.cn");
      setInputValue(clientIdInput, "hoox-legal-web");
      setInputValue(secretInput, "oidc_secret_value_2026");
    });

    const form = container.querySelector<HTMLFormElement>("form.user-app-oidc-form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();

    expect(updateIdentityConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedVersionToken: 4,
        customOidc: expect.objectContaining({
          enabled: true,
          protocol: "oidc",
          issuerUrl: "https://sso.qinghe-legal.cn",
          clientId: "hoox-legal-web",
          clientSecret: "oidc_secret_value_2026",
          scopes: ["openid", "profile", "email"],
          disableBuiltinLogin: true,
        }),
      }),
    );
  });

  it("导航将用户端放在上线与运行首位，/identity 与 /branding 兼容重定向，关闭态顶栏不指向 /app", async () => {
    const controlApi = {
      getControlAccess: vi.fn(async () => ({ allowed: true })),
      getUserAppSettings: vi.fn(async () => ({
        enabled: false,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 1,
      })),
      getIdentityConfiguration: vi.fn(async () => makeIdentity()),
      updateIdentityConfiguration: vi.fn(async () => makeIdentity()),
    } as unknown as AdminControlApiContract;
    const skillApi = {
      listSubmissions: vi.fn(async () => ({ items: [] })),
      getSubmission: vi.fn(),
      createSubmission: vi.fn(),
      submitSubmission: vi.fn(),
      reviewSubmission: vi.fn(),
      publishSubmission: vi.fn(),
      revokeSubmission: vi.fn(),
      getPublicationAccess: vi.fn(async () => ({ role: "admin", namespaces: [] })),
    } as unknown as SkillAdminApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    act(() =>
      root.render(
        <App
          apiClient={skillApi}
          controlApi={controlApi}
          agentApi={agentApi}
          initialPath="/identity"
        />,
      ),
    );
    await settle();

    // /identity 已重定向到 /user-app?tab=auth，菜单中展示「用户端 · 已关闭」且顶栏不再提供 /app 链接
    expect(container.querySelector(".platform-menu")?.textContent).toContain("用户端");
    expect(container.querySelector(".platform-menu")?.textContent).toContain("已关闭");
    expect(container.querySelector(".platform-header a[href='/app']")).toBeNull();
    expect(container.querySelector(".platform-header")?.textContent).toContain("用户端已关闭");
    expect(container.textContent).toContain("自带注册登录");
  });

  it("停用正被用户端绑定的 Agent 返回 409 时提示先改绑或关闭用户端", async () => {
    const onOpenUserAppSettings = vi.fn();
    const api = {
      getAgentAccess: vi.fn(async () => ({ canRead: true, canWrite: true, canPublish: true })),
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
      listAgentRevisions: vi.fn(async () => ({
        definition: legalDefinition,
        items: [
          {
            id: legalRevision.id,
            definitionId: legalDefinition.id,
            revision: 3,
            status: "published" as const,
            displayName: "法务合规顾问",
            digest: legalRevision.digest,
            createdAt: legalRevision.createdAt,
            createdBy: legalRevision.createdBy,
            hasEvaluations: false,
          },
        ],
      })),
      readAgentRevision: vi.fn(async () => legalRevision),
      createAgentDefinition: vi.fn(),
      saveAgentRevision: vi.fn(),
      restoreAgentDefinition: vi.fn(),
      deactivateAgentDefinition: vi.fn(async () => {
        throw new AdminApiError(
          "该 Agent 正被自带用户端使用，请先在「用户端设置」更换绑定或关闭用户端。",
          409,
          false,
          USER_APP_BOUND_ERROR_CODE,
        );
      }),
      revokeAgentRevision: vi.fn(),
      exportAgentConfiguration: vi.fn(async () => "schemaVersion: 1\n"),
      validateAgentConfiguration: vi.fn(async () => ({ valid: true })),
      importAgentConfiguration: vi.fn(),
    } satisfies AgentDefinitionApiContract;
    const evaluationApi = {
      listSuites: vi.fn(async () => ({ canCreate: true, items: [] })),
      listBatches: vi.fn(async () => ({ items: [] })),
    } as unknown as EvaluationRedesignApiContract;

    const container = mount(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationApi}
        destination={{ kind: "detail", id: legalDefinition.id, initialTab: "delivery" }}
        userAppSettings={{
          enabled: true,
          boundAgentDefinitionId: legalDefinition.id,
          generation: 3,
        }}
        onOpenUserAppSettings={onOpenUserAppSettings}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await waitForAssertion(() => {
      expect(container.querySelector(".agent-delivery-channels")?.textContent).toContain("使用中");
      const moreBtn = container.querySelector<HTMLButtonElement>('[aria-label="更多操作"]');
      if (!moreBtn) throw new Error("未找到更多操作按钮");
    });
    const moreBtn = container.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!;
    act(() => moreBtn.click());
    await waitForAssertion(() => {
      const disableItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (el) => el.textContent?.includes("停用 Agent"),
      );
      if (!disableItem) throw new Error("未找到菜单项：停用 Agent");
      act(() => disableItem.click());
    });

    // 提交前的预警（warning）本就包含同样的文字，因此只能用 error 级别的提示证明 409 已返回。
    await waitForAssertion(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      if (!dialog) throw new Error("未打开停用确认弹窗");
      expect(dialog.querySelector(".ant-alert-warning")?.textContent).toContain(
        "该 Agent 正被自带用户端使用",
      );
      expect(dialog.querySelector(".ant-alert-error")).toBeNull();
      findButton(dialog, "确认停用");
    });
    const confirmDialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!confirmDialog) throw new Error("未打开停用确认弹窗");
    act(() => findButton(confirmDialog, "确认停用").click());

    await waitForAssertion(() => {
      expect(api.deactivateAgentDefinition).toHaveBeenCalledTimes(1);
      expect(api.deactivateAgentDefinition).toHaveBeenCalledWith(legalDefinition.id, {
        expectedGeneration: legalDefinition.generation,
      });
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      const error = dialog?.querySelector(".ant-alert-error");
      expect(error?.textContent).toContain("请先在「用户端设置」更换绑定或关闭用户端。");
    });
    const errorAlert = document.querySelector<HTMLElement>('[role="dialog"] .ant-alert-error');
    if (!errorAlert) throw new Error("409 之后应展示错误提示");
    act(() => findButton(errorAlert, "前往用户端设置").click());
    expect(onOpenUserAppSettings).toHaveBeenCalledOnce();
  });

  it("后台绑定适配器只消费现行字段，缺可选 Agent 时不填默认绑定", async () => {
    const binding = { enabled: false, agentDefinitionId: "agent_legal", generation: 2 };
    const agent = {
      id: "agent_legal",
      displayName: "顾问",
      description: "",
      suggestedQuestions: [],
    };
    const reply = (data: unknown) => Response.json({ version: "v1", requestId: "req_1", data });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(binding))
      .mockResolvedValueOnce(reply({ ...binding, agent }))
      .mockResolvedValueOnce(
        reply({
          ...binding,
          agentDefinitionId: undefined,
          boundAgentDefinitionId: binding.agentDefinitionId,
        }),
      )
      .mockResolvedValueOnce(reply({ ...binding, agent: { ...agent, revision: 3 } }));
    const api = new AdminControlApi(fetcher, undefined, undefined, () => undefined);
    const expected = { enabled: false, boundAgentDefinitionId: "agent_legal", generation: 2 };
    await expect(api.getUserAppSettings()).resolves.toEqual(expected);
    await expect(api.getUserAppSettings()).resolves.toEqual({ ...expected, agent });
    await expect(api.getUserAppSettings()).rejects.toMatchObject({ status: 502 });
    await expect(api.getUserAppSettings()).rejects.toMatchObject({ status: 502 });
  });

  it("控制面适配器正确处理 404 优雅降级与 409 AGENT_BOUND_TO_USER_APP 错误码", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: USER_APP_BOUND_ERROR_CODE, message: "bound", retryable: false },
          }),
          { status: 409 },
        ),
      );
    const controlApi = new AdminControlApi(fetcher, undefined, undefined, () => undefined);
    const degraded = await controlApi.getUserAppSettings();
    expect(degraded).toMatchObject({
      enabled: true,
      boundAgentDefinitionId: "agent_default",
      degraded: true,
    });
    expect(
      serializeUserAppUpdatePayload({
        expectedGeneration: 3,
        requestId: "req_contract_check",
        enabled: true,
        boundAgentDefinitionId: "agent_legal_compliance",
      }),
    ).toEqual({
      expectedGeneration: 3,
      requestId: "req_contract_check",
      enabled: true,
      agentDefinitionId: "agent_legal_compliance",
    });
    expect(CUSTOM_OIDC_CALLBACK_PATH).toBe("/api/auth/callback/custom");
    await expect(
      controlApi.deactivateAgentDefinition("agent_legal_compliance", { expectedGeneration: 5 }),
    ).rejects.toMatchObject({
      status: 409,
      code: USER_APP_BOUND_ERROR_CODE,
      message: "该 Agent 正被自带用户端使用，请先在「用户端设置」更换绑定或关闭用户端。",
    });
  });

  it("功能标签页支持五个功能开关、团队细项、team-creators 选人器与未配置发信跳转", async () => {
    const featureSettings = {
      generation: 2,
      features: {
        teams: true,
        personalization: true,
        cloudDrive: true,
        scheduledTasks: true,
        skillCenter: true,
      },
      team: {
        creationMode: "all" as const,
        creatorUserIds: [],
        maxTeamsPerCreator: 3,
        maxMembersPerTeam: null,
      },
      mail: {
        configured: false,
        configurationPath: "/user-app?tab=auth" as const,
      },
    };
    const updateUserAppFeatureSettings = vi.fn(async (input) => ({
      generation: input.expectedGeneration + 1,
      features: input.features,
      team: input.team,
      mail: featureSettings.mail,
    }));
    const listTeamCreatorCandidates = vi.fn(async () => [
      { userId: "user_lin", displayName: "林知夏", email: "lin.zhixia@qinghe-ops.cn" },
      { userId: "user_shen", displayName: "沈青松", email: "shen.qingsong@qinghe-ops.cn" },
    ]);
    const listUsers = vi.fn();
    const controlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 1,
      })),
      updateUserAppSettings: vi.fn(),
      getUserAppFeatureSettings: vi.fn(async () => featureSettings),
      updateUserAppFeatureSettings,
      listTeamCreatorCandidates,
      listUsers,
      getIdentityConfiguration: vi.fn(async () => makeIdentity()),
      updateIdentityConfiguration: vi.fn(async () => makeIdentity()),
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    const container = mount(
      <UserAppSettingsPage controlApi={controlApi} agentApi={agentApi} initialTab="features" />,
    );
    await settle();

    // 发信未配置提示与五项开关默认全开
    expect(container.textContent).not.toContain("5 / 5 已开启");
    expect(container.textContent).toContain("按邮箱邀请需要先配置发信服务才能使用");

    // 切换到「只有指定用户能创建」并通过 team-creators 接口选人，不调用 /users
    const allowlistCard = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("只有指定用户能创建"),
    );
    act(() => allowlistCard?.click());
    await waitForAssertion(() => expect(listTeamCreatorCandidates).toHaveBeenCalled());
    expect(listUsers).not.toHaveBeenCalled();
    expect(container.textContent).toContain("林知夏");

    const addButtons = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).filter(
      (btn) => btn.textContent?.trim() === "添加",
    );
    act(() => addButtons[0]?.click());
    expect(container.textContent).toContain("已选 1 人");

    // 关闭定时任务开关并修改成员上限，然后保存
    const scheduledSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="关闭定时任务"]',
    );
    act(() => scheduledSwitch?.click());
    const maxMembersInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="留空表示不限制"]',
    );
    if (maxMembersInput === null) throw new Error("expected max members input");
    act(() => setInputValue(maxMembersInput, "25"));

    const saveBtn = findButton(container, "保存功能设置");
    await act(async () => saveBtn.click());
    await settle();

    expect(updateUserAppFeatureSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedGeneration: 2,
        features: expect.objectContaining({ teams: true, scheduledTasks: false }),
        team: expect.objectContaining({
          creationMode: "allowlist",
          creatorUserIds: ["user_lin"],
          maxTeamsPerCreator: 3,
          maxMembersPerTeam: 25,
        }),
      }),
    );

    // 点击「前往配置发信服务」跳转到账号方式并高亮发信设置
    const goMailBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => btn.textContent?.includes("前往配置发信服务"),
    );
    act(() => goMailBtn?.click());
    await settle();
    expect(container.querySelector("#identity-mail-settings.is-highlighted")).not.toBeNull();
  });

  it("技能中心开着但绑定 Agent 不使用空间 Skill 时提示并给出修改入口", async () => {
    const controlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 1,
        agentUsesTenantSkills: false,
      })),
      getIdentityConfiguration: vi.fn(async () => makeIdentity()),
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;
    const container = mount(
      <MemoryRouter>
        <UserAppSettingsPage controlApi={controlApi} agentApi={agentApi} initialTab="features" />
      </MemoryRouter>,
    );
    await settle();
    expect(container.textContent).toContain("用户端不会展示技能中心");
    expect(
      container.querySelector(`a[href="/agent-definitions/${legalDefinition.id}"]`),
    ).not.toBeNull();
  });

  it("品牌外观页签不再保留旧的「隐藏工作台模块」复选框", async () => {
    const controlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 1,
      })),
      getUserAppFeatureSettings: vi.fn(async () => ({
        generation: 1,
        features: {
          teams: true,
          personalization: true,
          cloudDrive: true,
          scheduledTasks: true,
          skillCenter: true,
        },
        team: {
          creationMode: "all" as const,
          creatorUserIds: [],
          maxTeamsPerCreator: 3,
          maxMembersPerTeam: null,
        },
        mail: { configured: true, configurationPath: "/user-app?tab=auth" as const },
      })),
      getBranding: vi.fn(async () => ({
        generation: 1,
        configuration: {
          productName: "青禾工作台",
          logoDataUrl: null,
          primaryColor: null,
          footerLinks: [],
          hiddenModules: [],
        },
      })),
      saveBranding: vi.fn(),
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    const container = mount(
      <UserAppSettingsPage controlApi={controlApi} agentApi={agentApi} initialTab="branding" />,
    );
    await settle();

    expect(container.textContent).not.toContain("隐藏工作台模块");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  it("功能开关接口降级（例如 404）时禁止保存且不误报发信服务未配置", async () => {
    const updateUserAppFeatureSettings = vi.fn();
    const controlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 1,
      })),
      getUserAppFeatureSettings: vi.fn(async () => ({
        generation: 0,
        features: {
          teams: true,
          personalization: true,
          cloudDrive: true,
          scheduledTasks: true,
          skillCenter: true,
        },
        team: {
          creationMode: "all" as const,
          creatorUserIds: [],
          maxTeamsPerCreator: 3,
          maxMembersPerTeam: null,
        },
        mail: { configured: false, configurationPath: "/user-app?tab=auth" as const },
        degraded: true as const,
      })),
      updateUserAppFeatureSettings,
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    const container = mount(
      <UserAppSettingsPage controlApi={controlApi} agentApi={agentApi} initialTab="features" />,
    );
    await settle();

    expect(container.textContent).toContain("暂不支持保存");
    expect(container.textContent).not.toContain("按邮箱邀请需要先配置发信服务才能使用");
    const saveBtn = findButton(container, "保存功能设置");
    expect(saveBtn.disabled).toBe(true);
    expect(updateUserAppFeatureSettings).not.toHaveBeenCalled();
  });

  it("改绑收到过期 generation（409）后自动刷新配置、保留目标选择并允许重试成功，保存中锁定候选", async () => {
    const staleError = new AdminApiError(
      "用户端设置已被其他管理员更新，请刷新后重试。",
      409,
      false,
    );
    let resolveFirstSave: ((reason?: unknown) => void) | undefined;
    const getUserAppSettings = vi
      .fn<NonNullable<AdminControlApiContract["getUserAppSettings"]>>()
      .mockResolvedValueOnce({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 2,
      })
      .mockResolvedValueOnce({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 3,
      });
    const updateUserAppSettings = vi
      .fn<NonNullable<AdminControlApiContract["updateUserAppSettings"]>>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            resolveFirstSave = reject;
          }),
      )
      .mockResolvedValueOnce({
        enabled: true,
        boundAgentDefinitionId: supportDefinition.id,
        generation: 4,
      });
    const onUserAppChanged = vi.fn();
    const controlApi = {
      getUserAppSettings,
      updateUserAppSettings,
      getIdentityConfiguration: vi.fn(async () => makeIdentity()),
      updateIdentityConfiguration: vi.fn(async () => makeIdentity()),
    } as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    const container = mount(
      <UserAppSettingsPage
        controlApi={controlApi}
        agentApi={agentApi}
        onUserAppChanged={onUserAppChanged}
      />,
    );

    await waitForAssertion(() => {
      expect(container.textContent).toContain("法务合规顾问");
      findButton(container, "更换");
    });

    act(() => findButton(container, "更换").click());
    await waitForAssertion(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      if (!dialog) throw new Error("未打开更换绑定 Agent 弹窗");
      const label = [...dialog.querySelectorAll<HTMLLabelElement>("label.agent-card-picker")].find(
        (el) => el.textContent?.includes("客户支持工程师"),
      );
      const radio = label?.querySelector<HTMLInputElement>('input[type="radio"]');
      if (!radio) throw new Error("未找到候选单选框");
      act(() => radio.click());
    });

    const confirmClick = () => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      if (!dialog) throw new Error("更换绑定弹窗不应关闭");
      act(() => findButton(dialog, "确认更换").click());
    };

    // 提交进行中锁定候选单选框，防止改选其他目标
    confirmClick();
    await waitForAssertion(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      const radio = dialog?.querySelector<HTMLInputElement>('input[type="radio"]');
      expect(radio?.disabled).toBe(true);
    });

    // 首次提交收到 409：弹窗保持打开、保留所选目标并自动重新读取最新 generation=3
    act(() => resolveFirstSave?.(staleError));
    await waitForAssertion(() => {
      expect(updateUserAppSettings).toHaveBeenCalledTimes(1);
      expect(getUserAppSettings).toHaveBeenCalledTimes(2);
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.textContent).toContain("法务合规顾问 → 客户支持工程师");
      expect(dialog?.querySelector(".ant-alert-error")?.textContent).toContain(
        "用户端设置已被其他管理员更新",
      );
    });
    const firstPayload = updateUserAppSettings.mock.calls[0]?.[0];
    expect(firstPayload).toMatchObject({
      expectedGeneration: 2,
      enabled: true,
      boundAgentDefinitionId: supportDefinition.id,
    });

    // 再次点击确认，使用自动刷新后的 generation=3 与新 requestId 提交成功
    confirmClick();
    await waitForAssertion(() => {
      expect(updateUserAppSettings).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain("用户端已切换绑定为「客户支持工程师」");
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
    const secondPayload = updateUserAppSettings.mock.calls[1]?.[0];
    expect(secondPayload).toMatchObject({
      expectedGeneration: 3,
      enabled: true,
      boundAgentDefinitionId: supportDefinition.id,
    });
    expect(secondPayload?.requestId).not.toBe(firstPayload?.requestId);
    expect(onUserAppChanged).toHaveBeenLastCalledWith({
      enabled: true,
      boundAgentDefinitionId: supportDefinition.id,
      generation: 4,
    });
  });

  it("用户端配置降级时不误标「用户端使用中」，换绑弹窗区分加载中、失败重试与无其他已发布 Agent", async () => {
    let resolveAgents: ((value: AdminAgentDefinitionList) => void) | undefined;
    const onlyCurrentList: AdminAgentDefinitionList = {
      ...makeAgentList(),
      items: [makeAgentList().items[0]!],
    };
    const listAgentDefinitions = vi
      .fn<AgentDefinitionApiContract["listAgentDefinitions"]>()
      .mockResolvedValueOnce(makeAgentList())
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAgents = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("agent list failed"))
      .mockResolvedValueOnce(onlyCurrentList);
    const controlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        boundAgentDefinitionId: "agent_default",
        generation: 0,
        degraded: true as const,
      })),
    } as unknown as AdminControlApiContract;
    const agentApi = { listAgentDefinitions } as unknown as AgentDefinitionApiContract;

    // 1. 降级配置不标「用户端使用中」
    const degradedContainer = mount(
      <UserAppSettingsPage controlApi={controlApi} agentApi={agentApi} />,
    );
    await settle();
    expect(degradedContainer.textContent).not.toContain("用户端使用中");

    // 2. 列表延迟加载 -> 弹窗展示加载中；加载完成后展示候选
    const liveControlApi = {
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        boundAgentDefinitionId: legalDefinition.id,
        generation: 1,
      })),
    } as unknown as AdminControlApiContract;
    const container = mount(
      <UserAppSettingsPage controlApi={liveControlApi} agentApi={agentApi} />,
    );
    await settle();
    act(() => findButton(container, "更换").click());
    await waitForAssertion(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.querySelector('[aria-label="正在读取 Agent 列表"]')).not.toBeNull();
    });
    act(() => resolveAgents?.(makeAgentList()));
    await waitForAssertion(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.textContent).toContain("客户支持工程师");
    });
    act(() => findButton(document.querySelector('[role="dialog"]')!, "取消").click());
    await settle();

    // 3. 列表加载失败 -> 弹窗展示错误与重试；重试后只有当前已绑定项 -> 提示「没有其他已发布的 Agent」
    const retryContainer = mount(
      <UserAppSettingsPage controlApi={liveControlApi} agentApi={agentApi} />,
    );
    await settle();
    act(() => findButton(retryContainer, "更换").click());
    await waitForAssertion(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.querySelector(".ant-alert-error")).not.toBeNull();
      findButton(dialog!, "重试");
    });
    act(() => findButton(document.querySelector('[role="dialog"]')!, "重试").click());
    await waitForAssertion(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.textContent).toContain("没有其他已发布的 Agent");
      expect(findButton(dialog!, "确认更换").disabled).toBe(true);
    });
  });

  it("账号方式卡片的「使用中」按服务端已保存配置显示，双开时同时标记且不随切换表单变化", async () => {
    const makeControl = (identityValue: IdentityAdminConfigurationDto) =>
      ({
        getUserAppSettings: vi.fn(async () => ({
          enabled: true,
          boundAgentDefinitionId: legalDefinition.id,
          generation: 1,
        })),
        getIdentityConfiguration: vi.fn(async () => identityValue),
      }) as unknown as AdminControlApiContract;
    const agentApi = {
      listAgentDefinitions: vi.fn(async () => makeAgentList()),
    } as unknown as AgentDefinitionApiContract;

    // 仅自定义登录开启（disableBuiltinLogin: true）：切到自带登录表单也不把自带登录标成「使用中」
    const externalOnly = mount(
      <UserAppSettingsPage
        controlApi={makeControl(
          makeIdentity({
            customOidc: {
              enabled: true,
              displayName: "企业统一登录",
              protocol: "oidc",
              issuerUrl: "https://sso.example.com",
              clientId: "cid",
              secretConfigured: true,
              scopes: ["openid"],
              disableBuiltinLogin: true,
            },
          }),
        )}
        agentApi={agentApi}
        initialTab="auth"
      />,
    );
    await settle();
    const cards1 = [...externalOnly.querySelectorAll<HTMLButtonElement>(".user-app-mode-card")];
    expect(cards1[0]?.textContent).not.toContain("使用中");
    expect(cards1[1]?.textContent).toContain("使用中");
    act(() => cards1[0]?.click());
    await settle();
    expect(cards1[0]?.textContent).not.toContain("使用中");
    expect(cards1[1]?.textContent).toContain("使用中");

    // 两种登录同时开启（disableBuiltinLogin: false）：两张卡片均标「使用中」
    const bothEnabled = mount(
      <UserAppSettingsPage
        controlApi={makeControl(
          makeIdentity({
            customOidc: {
              enabled: true,
              displayName: "企业统一登录",
              protocol: "oidc",
              issuerUrl: "https://sso.example.com",
              clientId: "cid",
              secretConfigured: true,
              scopes: ["openid"],
              disableBuiltinLogin: false,
            },
          }),
        )}
        agentApi={agentApi}
        initialTab="auth"
      />,
    );
    await settle();
    const cards2 = [...bothEnabled.querySelectorAll<HTMLButtonElement>(".user-app-mode-card")];
    expect(cards2[0]?.textContent).toContain("使用中");
    expect(cards2[1]?.textContent).toContain("使用中");
  });
});
