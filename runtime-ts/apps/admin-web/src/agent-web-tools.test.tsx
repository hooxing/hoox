// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type { AgentDefinitionDto, AgentRevisionDto, WebToolsConfiguration } from "@hoox/protocol";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { AgentDefinitionEditor } from "./agent-definition-editor.js";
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

function agentApiFixture(): AgentDefinitionApiContract {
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
            id: revision.id,
            definitionId: definition.id,
            revision: 1,
            status: "published" as const,
            digest: revision.digest,
            displayName: revision.content.displayName,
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
          id: revision.id,
          definitionId: definition.id,
          revision: 1,
          status: "published" as const,
          digest: revision.digest,
          displayName: revision.content.displayName,
          createdBy: "user_admin",
          hasEvaluations: false,
          createdAt: timestamp,
          changedSections: ["display" as const],
        },
      ],
    })),
    readAgentRevision: vi.fn(async () => revision),
    createAgentDefinition: vi.fn(async () => ({ definition, revision })),
    saveAgentRevision: vi.fn(async () => revision),
    restoreAgentDefinition: vi.fn(async () => ({
      ...definition,
      status: "published" as const,
      currentRevisionId: revision.id,
    })),
    deactivateAgentDefinition: vi.fn(async () => definition),
    revokeAgentRevision: vi.fn(async () => definition),
    exportAgentConfiguration: vi.fn(async () => "schemaVersion: 1\n"),
    validateAgentConfiguration: vi.fn(async () => ({ valid: true })),
    importAgentConfiguration: vi.fn(async () => ({ definition, revision })),
  };
}

function evalFixture(): EvaluationRedesignApiContract {
  return {
    listSuites: vi.fn(async () => ({ canCreate: true, items: [] })),
    listBatches: vi.fn(async () => ({ items: [] })),
  } as unknown as EvaluationRedesignApiContract;
}

function webToolCheckbox(root: ParentNode, toolName: "web_search" | "web_fetch"): HTMLInputElement {
  const tile = [...root.querySelectorAll<HTMLLabelElement>(".agent-tool-tile")].find((label) =>
    label.textContent?.includes(toolName),
  );
  const input = tile?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) throw new Error(`未找到网页工具勾选框：${toolName}`);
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

    // 默认 platform_default 模式下即可看到平台未启用警告与去配置入口
    expect(view.textContent).toContain("平台尚未启用网页工具");
    act(() => button(view, "前往配置网页工具").click());
    expect(onOpenWebTools).toHaveBeenCalledOnce();

    // 切换显式模式时只默认勾选当前可用工具。
    act(() => button(view, "编辑为新草稿").click());
    await settle();
    const explicitBtn = [...view.querySelectorAll<HTMLButtonElement>(".agent-choice-card")].find(
      (el) => el.textContent?.includes("显式选择工具"),
    );
    if (!explicitBtn) throw new Error("缺少显式选择工具卡片");
    act(() => explicitBtn.click());
    await settle();

    expect(view.textContent).toContain("平台尚未启用网页工具");
    expect(view.textContent).toContain("内置工具（已选 2 / 2 平台可用）");
    expect(view.querySelector(".agent-web-tools-group input")).toBeNull();

    act(() => button(view, "保存新草稿").click());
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

  it("平台已启用但未选搜索供应商时，提示仅 web_fetch 可用并提供去配置入口", async () => {
    const onOpenWebTools = vi.fn();
    const onSave = vi.fn(async () => undefined);
    const view = render(
      <AgentDefinitionEditor
        initial={{
          ...revision.content,
          tools: {
            mode: "configured",
            builtinTools: ["read", "web_search", "web_fetch"],
            externalTools: [],
            clientTools: [],
            toolCallingMode: "native",
          },
        }}
        builtinToolLimit={["read", "web_search", "web_fetch"]}
        pinnedModelOptions={[]}
        webToolsConfiguration={{
          enabled: true,
          searchProvider: null,
          fetchProvider: "tavily",
          defaultResultCount: 5,
          configuredProviders: { deepseek: false, baidu: false, tavily: true },
        }}
        onOpenWebTools={onOpenWebTools}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );

    expect(view.textContent).toContain("平台尚未选择搜索供应商");
    expect(view.textContent).toContain("内置工具（已选 2 / 2 平台可用，另预选 1 项未生效）");
    expect(view.textContent).toContain("Tavily");
    expect(view.querySelector(".agent-inactive-tool")?.textContent).toContain(
      "搜索网页 · 暂不生效",
    );
    expect(view.querySelectorAll(".agent-web-tools-group input")).toHaveLength(1);
    expect(webToolCheckbox(view, "web_fetch").checked).toBe(true);
    act(() => button(view, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.objectContaining({ builtinTools: ["read", "web_search", "web_fetch"] }),
      }),
      "",
    );
    act(() => button(view, "前往配置网页工具").click());
    expect(onOpenWebTools).toHaveBeenCalledOnce();
  });

  it("平台已启用搜索与抓取供应商时，在编辑与新建页均展示生效供应商并支持独立勾选", async () => {
    const onSave = vi.fn(async () => {});
    const onOpenWebTools = vi.fn();
    const view = render(
      <AgentDefinitionEditor
        creating
        initial={{
          ...revision.content,
          tools: {
            mode: "configured",
            builtinTools: ["read", "web_search"],
            externalTools: [],
            clientTools: [],
            toolCallingMode: "native",
          },
        }}
        builtinToolLimit={["read", "web_search", "web_fetch"]}
        pinnedModelOptions={[]}
        webToolsConfiguration={enabledWebTools}
        onOpenWebTools={onOpenWebTools}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );

    expect(view.textContent).toContain("平台已启用");
    expect(view.textContent).toContain("搜索：DeepSeek · 抓取：内置抓取");
    expect(view.textContent).toContain("内置工具（已选 2 / 3 平台可用）");
    expect(webToolCheckbox(view, "web_search").checked).toBe(true);
    expect(webToolCheckbox(view, "web_fetch").checked).toBe(false);

    act(() => webToolCheckbox(view, "web_fetch").click());
    expect(webToolCheckbox(view, "web_fetch").checked).toBe(true);

    act(() => button(view, "配置网页工具 →").click());
    expect(onOpenWebTools).toHaveBeenCalledOnce();
  });

  it("Agent 配置摘要只将生效的网页工具计入可用数量，并说明未生效原因", async () => {
    const api = agentApiFixture();
    const configuredRevision: AgentRevisionDto = {
      ...revision,
      content: {
        ...revision.content,
        tools: {
          mode: "configured",
          builtinTools: ["read", "exec_command", "web_search", "web_fetch"],
          externalTools: [],
          clientTools: [],
          toolCallingMode: "native",
        },
      },
    };
    vi.mocked(api.readAgentRevision).mockResolvedValue(configuredRevision);

    const offView = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalFixture()}
        destination={{ kind: "detail", id: definition.id, initialTab: "overview" }}
        loadWebToolsConfiguration={vi.fn(async () => disabledWebTools)}
        onOpenWebTools={vi.fn()}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(offView.textContent).toContain("2 项可用");
    expect(offView.textContent).toContain("平台尚未启用网页工具");
    expect(offView.textContent).toContain("搜索网页 · 暂不生效");
    expect(offView.textContent).toContain("读取网页 · 暂不生效");

    const fetchOnlyView = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalFixture()}
        destination={{ kind: "detail", id: definition.id, initialTab: "overview" }}
        loadWebToolsConfiguration={vi.fn(async () => ({
          enabled: true,
          searchProvider: null,
          fetchProvider: null,
          defaultResultCount: 5,
          configuredProviders: { deepseek: false, baidu: false, tavily: false },
        }))}
        onOpenWebTools={vi.fn()}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(fetchOnlyView.textContent).toContain("3 项可用");
    expect(fetchOnlyView.textContent).toContain("搜索网页 · 暂不生效");
    expect(fetchOnlyView.textContent).not.toContain("读取网页 · 暂不生效");
  });
});
