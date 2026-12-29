// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type { AgentDefinitionDto, AgentRevisionDto, WebToolsConfiguration } from "@hoox/protocol";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { AgentDefinitionsPage } from "./agent-definitions.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { button, render, settle } from "./testing/admin-component.js";

const timestamp = "2026-12-07T00:00:00.000Z";
const definition: AgentDefinitionDto = {
  id: "agent_web_demo",
  status: "published",
  currentRevisionId: "rev_1",
  generation: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const revision: AgentRevisionDto = {
  id: "rev_1",
  definitionId: definition.id,
  revision: 1,
  status: "published",
  digest: "c".repeat(64),
  createdAt: timestamp,
  createdBy: "user_admin",
  versionNotes: "初始版本",
  content: {
    displayName: "调研助手",
    description: "联网检索并整理公开资料",
    operatorInstructions: "按来源核对公开信息。",
    suggestedQuestions: [],
    model: { mode: "platform_default" },
    tools: { mode: "platform_default" },
    skillVersions: [],
    includeTenantSkills: true,
    sandboxIdleAction: "pause",
    memory: { mode: "platform_default" },
  },
};

function agentApiFixture(customRevision: AgentRevisionDto = revision): AgentDefinitionApiContract {
  return {
    getAgentAccess: vi.fn(async () => ({ canRead: true, canWrite: true, canPublish: true })),
    listAgentDefinitions: vi.fn(async () => ({
      canManage: true,
      defaultHarnessPrompt: "",
      builtinToolLimit: ["read", "exec_command", "web_search", "web_fetch"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [
        {
          definition,
          description: revision.content.description,
          pendingDraftRevisionId: null,
          pendingDraftRevision: null,
          revision: {
            id: customRevision.id,
            definitionId: definition.id,
            revision: 1,
            status: "published" as const,
            digest: customRevision.digest,
            displayName: customRevision.content.displayName,
            createdBy: "user_admin",
            createdAt: timestamp,
            changedSections: ["display" as const],
          },
        },
      ],
    })),
    listAgentRevisions: vi.fn(async () => ({
      definition,
      items: [
        {
          id: customRevision.id,
          definitionId: definition.id,
          revision: 1,
          status: "published" as const,
          digest: customRevision.digest,
          displayName: customRevision.content.displayName,
          createdBy: "user_admin",
          hasEvaluations: false,
          createdAt: timestamp,
          changedSections: ["display" as const],
        },
      ],
    })),
    readAgentRevision: vi.fn(async () => customRevision),
    createAgentDefinition: vi.fn(async () => ({ definition, revision: customRevision })),
    saveAgentRevision: vi.fn(async () => ({
      ...customRevision,
      id: "rev_2",
      revision: 2,
      status: "draft" as const,
    })),
    restoreAgentDefinition: vi.fn(async () => ({
      ...definition,
      status: "published" as const,
      currentRevisionId: customRevision.id,
    })),
    deactivateAgentDefinition: vi.fn(async () => definition),
    revokeAgentRevision: vi.fn(async () => definition),
    exportAgentConfiguration: vi.fn(async () => "schemaVersion: 1\n"),
    validateAgentConfiguration: vi.fn(async () => ({ valid: true })),
    importAgentConfiguration: vi.fn(async () => ({ definition, revision: customRevision })),
  };
}

function evalFixture(): EvaluationRedesignApiContract {
  return {
    listSuites: vi.fn(async () => ({ canCreate: true, items: [] })),
    listBatches: vi.fn(async () => ({ items: [] })),
  } as unknown as EvaluationRedesignApiContract;
}

function drawerCheckbox(toolName: string): HTMLInputElement {
  const drawer = document.querySelector(".agent-drawer");
  if (!drawer) throw new Error("内置工具面板未打开");
  const opt = [...drawer.querySelectorAll<HTMLLabelElement>(".agent-drawer-opt")].find((label) =>
    label.textContent?.includes(toolName),
  );
  const input = opt?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) throw new Error(`未找到勾选框：${toolName}`);
  return input;
}

function drawerRadio(labelText: string): HTMLInputElement {
  const drawer = document.querySelector(".agent-drawer");
  if (!drawer) throw new Error("内置工具面板未打开");
  const opt = [...drawer.querySelectorAll<HTMLLabelElement>(".agent-drawer-opt")].find((label) =>
    label.textContent?.includes(labelText),
  );
  const input = opt?.querySelector<HTMLInputElement>('input[type="radio"]');
  if (!input) throw new Error(`未找到单选框：${labelText}`);
  return input;
}

const disabledWebTools: WebToolsConfiguration = {
  enabled: false,
  searchProvider: null,
  fetchProvider: null,
  defaultResultCount: 5,
  configuredProviders: { deepseek: false, baidu: false, tavily: false },
};

const enabledWebTools: WebToolsConfiguration = {
  enabled: true,
  searchProvider: "deepseek",
  fetchProvider: null,
  defaultResultCount: 5,
  configuredProviders: { deepseek: true, baidu: false, tavily: false },
};

describe("Agent 编辑页网页工具配置", () => {
  it("平台未启用网页工具时提供配置入口，切换显式模式不会新增未生效的工具", async () => {
    const api = agentApiFixture();
    const onOpenWebTools = vi.fn();
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalFixture()}
        destination={{ kind: "detail", id: definition.id, initialTab: "tools" }}
        loadWebToolsConfiguration={vi.fn(async () => disabledWebTools)}
        onOpenWebTools={onOpenWebTools}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    // 默认打开内置工具面板即可看到平台未启用提示与配置入口
    const drawer = document.querySelector<HTMLElement>(".agent-drawer")!;
    expect(drawer.textContent).toContain("平台尚未启用网页工具");
    act(() => button(drawer, "配置网页工具").click());
    expect(onOpenWebTools).toHaveBeenCalledOnce();

    // 重新打开面板并切到显式选择模式：只默认勾选当前可用工具
    const builtinRow = [...view.querySelectorAll(".agent-cap-row")].find((el) =>
      el.textContent?.includes("内置工具"),
    )!;
    act(() => builtinRow.querySelector<HTMLButtonElement>(".agent-cap-act")!.click());
    await settle();

    act(() => drawerRadio("显式选择工具").click());
    await settle();

    expect(drawerCheckbox("web_search").disabled).toBe(true);
    expect(drawerCheckbox("web_search").checked).toBe(false);
    expect(drawerCheckbox("web_fetch").disabled).toBe(true);
    expect(drawerCheckbox("web_fetch").checked).toBe(false);

    act(() => button(document.body, "完成").click());
    await settle();
    act(() => button(view, "保存").click());
    await settle();

    const saved = vi.mocked(api.saveAgentRevision).mock.calls[0]?.[1];
    expect(saved?.content.tools).toEqual({
      mode: "configured",
      builtinTools: ["read", "exec_command"],
      externalTools: [],
      clientTools: [],
      toolCallingMode: "native",
    });
  });

  it("平台已启用搜索与抓取供应商时，展示生效供应商并支持独立勾选网页工具", async () => {
    const configuredRevision: AgentRevisionDto = {
      ...revision,
      content: {
        ...revision.content,
        tools: {
          mode: "configured",
          builtinTools: ["read", "web_search"],
          externalTools: [],
          clientTools: [],
          toolCallingMode: "native",
        },
      },
    };
    const api = agentApiFixture(configuredRevision);
    const onOpenWebTools = vi.fn();
    render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalFixture()}
        destination={{ kind: "detail", id: definition.id, initialTab: "tools" }}
        loadWebToolsConfiguration={vi.fn(async () => enabledWebTools)}
        onOpenWebTools={onOpenWebTools}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    const drawer = document.querySelector<HTMLElement>(".agent-drawer")!;
    expect(drawer.textContent).toContain("平台已启用");
    expect(drawer.textContent).toContain("搜索：DeepSeek · 抓取：内置抓取");
    expect(drawerCheckbox("web_search").checked).toBe(true);
    expect(drawerCheckbox("web_fetch").checked).toBe(false);

    act(() => drawerCheckbox("web_fetch").click());
    expect(drawerCheckbox("web_fetch").checked).toBe(true);

    act(() => button(drawer, "配置网页工具").click());
    await settle();
    // 已勾选改动未保存，应先弹出离开确认框，确认放弃后跳转
    expect(document.body.textContent).toContain("有未保存的改动");
    act(() => button(document.body, "放弃并离开").click());
    expect(onOpenWebTools).toHaveBeenCalledOnce();
  });

  it("平台仅启用抓取且未选搜索供应商时，web_search 标为暂不生效，web_fetch 可用", async () => {
    const configuredRevision: AgentRevisionDto = {
      ...revision,
      content: {
        ...revision.content,
        tools: {
          mode: "configured",
          builtinTools: ["read", "web_search", "web_fetch"],
          externalTools: [],
          clientTools: [],
          toolCallingMode: "native",
        },
      },
    };
    const api = agentApiFixture(configuredRevision);
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalFixture()}
        destination={{ kind: "detail", id: definition.id, initialTab: "tools" }}
        loadWebToolsConfiguration={vi.fn(async () => ({
          enabled: true,
          searchProvider: null,
          fetchProvider: "tavily" as const,
          defaultResultCount: 5,
          configuredProviders: { deepseek: false, baidu: false, tavily: true },
        }))}
        onOpenWebTools={vi.fn()}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    const drawer = document.querySelector<HTMLElement>(".agent-drawer")!;
    expect(drawer.textContent).toContain("平台尚未选择搜索供应商");
    expect(drawer.textContent).toContain("暂不生效");
    expect(drawer.textContent).toContain("Tavily");
    expect(drawerCheckbox("web_fetch").checked).toBe(true);
    // 左栏内置工具行的网页工具标签应带橙色告警态
    expect(view.querySelector(".agent-cap-row .agent-tag.is-warn")?.textContent).toContain(
      "网页工具",
    );
  });
});
