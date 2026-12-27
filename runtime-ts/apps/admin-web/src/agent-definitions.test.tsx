// @vitest-environment jsdom

import type {
  AdminUserApp,
  AgentDefinitionDto,
  AgentRevisionContentDto,
  AgentRevisionDto,
} from "@hoox/protocol";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntApp } from "antd";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { storeAdminSession } from "./admin-session.js";
import {
  AGENT_PERMISSION_REAUTHORIZE_INTERVAL_MS,
  AGENT_REQUIRED_READ_TIMEOUT_MS,
} from "./agent-access.js";
import { AgentDefinitionEditor } from "./agent-definition-editor.js";
import { AgentDefinitionsPage } from "./agent-definitions.js";
import { DEFAULT_DIFF_VISIBLE_LINES, MAX_DIFF_EXPANDED_LINES } from "./agent-harness.js";
import { formatRestoreError, selectDefaultRestoreRevision } from "./agent-restore-modal.js";
import { AgentSkillSelector } from "./agent-skill-selector.js";
import { AdminApiError, type SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import {
  AdminControlApi,
  type AdminControlApiContract,
  type AgentDefinitionApiContract,
} from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { button, enter, field, render, select, settle } from "./testing/admin-component.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";

const timestamp = "2026-11-20T00:00:00.000Z";
const defaultHarnessPrompt = "1. 仅使用本次 Session 声明的工具。\n2. 严禁虚构不存在的工具调用。";
const definition: AgentDefinitionDto = {
  id: "agent_example",
  status: "published",
  currentRevisionId: "revision_second",
  generation: 3,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const current: AgentRevisionDto = {
  id: "revision_second",
  definitionId: definition.id,
  revision: 2,
  status: "published",
  digest: "b".repeat(64),
  createdAt: timestamp,
  createdBy: "user_example",
  versionNotes: "新增模型能力",
  content: {
    displayName: "新版助手",
    description: "示例简介",
    operatorInstructions: "新版指令",
    suggestedQuestions: [],
    model: { mode: "platform_default" },
    tools: { mode: "platform_default" },
    skillVersions: [],
    includeTenantSkills: true,
    sandboxIdleAction: "pause",
    memory: { mode: "platform_default" },
  },
};
const previous: AgentRevisionDto = {
  ...current,
  id: "revision_first",
  revision: 1,
  digest: "a".repeat(64),
  content: { ...current.content, displayName: "旧版助手", operatorInstructions: "旧版指令" },
  versionNotes: "初始版本",
};

function summary({ content, versionNotes, ...rest }: AgentRevisionDto) {
  return {
    ...rest,
    displayName: content.displayName,
    ...(rest.id === previous.id || versionNotes === undefined ? {} : { versionNotes }),
    changedSections: ["instructions", "display"] as ("instructions" | "display")[],
  };
}

function clickTab(root: ParentNode, label: string) {
  const tab = Array.from(root.querySelectorAll<HTMLElement>('[role="tab"]')).find((item) =>
    item.textContent?.includes(label),
  );
  if (!tab) throw new Error(`未找到标签页：${label}`);
  act(() => tab.click());
}

function clickMenuItem(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!item) throw new Error(`未找到菜单项：${label}`);
  act(() => item.click());
}

async function openYamlImport(root: ParentNode) {
  const trigger = root.querySelector<HTMLButtonElement>('button[aria-label="新建 Agent"]');
  if (!trigger) throw new Error("缺少新建 Agent 菜单");
  act(() => trigger.click());
  await waitForAssertion(() => {
    expect(document.querySelector('[role="menuitem"]')).not.toBeNull();
  });
  clickMenuItem("导入 YAML");
}

function fixture(canManage: boolean) {
  return {
    getAgentAccess: vi.fn<AgentDefinitionApiContract["getAgentAccess"]>(async () => ({
      canRead: true,
      canWrite: canManage,
      canPublish: canManage,
    })),
    listAgentDefinitions: vi.fn<AgentDefinitionApiContract["listAgentDefinitions"]>(async () => ({
      canManage,
      defaultHarnessPrompt,
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [
        {
          skillId: "skill_notes",
          displayName: "会议纪要",
          description: "整理会议记录",
          versions: ["2.0.0", "1.0.0"],
        },
      ],
      items: [{ definition, revision: summary(current) }],
    })),
    listAgentRevisions: vi.fn<AgentDefinitionApiContract["listAgentRevisions"]>(async () => ({
      definition,
      items: [summary(current), summary(previous)],
    })),
    readAgentRevision: vi.fn(async (_id: string, revisionId: string) =>
      revisionId === current.id ? current : previous,
    ),
    createAgentDefinition: vi.fn<AgentDefinitionApiContract["createAgentDefinition"]>(async () => ({
      definition,
      revision: current,
    })),
    saveAgentRevision: vi.fn<AgentDefinitionApiContract["saveAgentRevision"]>(async () => current),
    restoreAgentDefinition: vi.fn<AgentDefinitionApiContract["restoreAgentDefinition"]>(
      async (_id, input) => ({
        ...definition,
        status: "published" as const,
        currentRevisionId: input.revisionId,
        generation: definition.generation + 1,
      }),
    ),
    deactivateAgentDefinition: vi.fn(async () => definition),
    revokeAgentRevision: vi.fn(async () => definition),
    exportAgentConfiguration: vi.fn<AgentDefinitionApiContract["exportAgentConfiguration"]>(
      async () => "schemaVersion: 1\n",
    ),
    validateAgentConfiguration: vi.fn(async () => ({ valid: true })),
    importAgentConfiguration: vi.fn(async () => ({ definition, revision: current })),
  } satisfies AgentDefinitionApiContract;
}

function evaluationFixture(): EvaluationRedesignApiContract {
  return {
    listSuites: vi.fn(async () => ({ canCreate: true, items: [] })),
    getSuite: vi.fn(async (suiteId: string) => ({
      suiteId,
      contentAccess: true as const,
      name: "客服工单回归",
      description: "验证工单分流与工具调用",
      status: "active" as const,
      contentVersion: 3,
      caseCount: 4,
      reviewer: null,
      createdAt: "2026-11-30T10:00:00.000Z",
      updatedAt: "2026-11-30T10:00:00.000Z",
      permissions: {
        canEdit: true,
        canLaunch: true,
        canArchive: true,
        canExport: true,
      },
    })),
    previewBatch: vi.fn(async () => ({
      suiteId: "suite_default",
      contentVersion: 3,
      caseCount: 4,
      targetCount: 1,
      totalRuns: 4,
      maxConcurrency: 4,
      hasReviewer: false,
      missingTools: [],
      estimate: null,
    })),
    launchBatches: vi.fn(async (suiteId: string) => ({
      batches: [
        {
          batchId: "batch_inline_new",
          suiteId,
          suiteContentVersion: 3,
          status: "completed" as const,
          target: {
            definitionId: definition.id,
            revisionId: current.id,
            agentName: current.content.displayName,
            revisionStatus: "draft" as const,
          },
          summary: {
            totalCases: 4,
            completedCases: 4,
            passedCases: 4,
            failedCases: 0,
            erroredCases: 0,
            cancelledCases: 0,
            passRateBps: 10000,
          },
          usage: {
            totalInputTokens: 1800,
            totalOutputTokens: 520,
            totalTokens: 2320,
          },
          createdAt: "2026-12-01T05:00:00.000Z",
          finishedAt: "2026-12-01T05:01:00.000Z",
        },
      ],
    })),
    getMatrix: vi.fn(async (suiteId: string) => ({
      suiteId,
      suiteName: "客服工单回归",
      suiteStatus: "active" as const,
      suiteContentVersion: 3,
      columns: [],
      rows: [],
      availableBatches: [],
    })),
    cancelBatch: vi.fn(async () => ({})),
    listBatches: vi.fn(async () => ({ items: [] })),
    publishRevision: vi.fn(async () => ({
      ...definition,
    })),
  } as unknown as EvaluationRedesignApiContract;
}

function inlineEvaluationFixture() {
  const api = evaluationFixture();
  vi.mocked(api.listSuites).mockResolvedValue({
    canCreate: true,
    items: [
      {
        suiteId: "suite_default",
        name: "客服工单回归",
        description: "验证工单分流与工具调用",
        status: "active",
        contentVersion: 3,
        caseCount: 4,
        usedDefinitionIds: [],
        updatedAt: "2026-11-30T10:00:00.000Z",
      },
    ],
  });
  return api;
}

async function advanceAgentTimers(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function failAccessReview(api: ReturnType<typeof fixture>) {
  api.getAgentAccess.mockRejectedValueOnce(new AdminApiError("临时不可用", 503, true));
  act(() => window.dispatchEvent(new Event("focus")));
  await settle();
}

async function assertReconnectAndSubmit(
  view: ParentNode,
  submit: HTMLButtonElement,
  before: () => void,
) {
  expect(submit.disabled).toBe(true);
  act(() => submit.click());
  await settle();
  before();
  act(() => button(view, "立即重连").click());
  await settle();
  expect(submit.disabled).toBe(false);
  act(() => submit.click());
  await settle();
}

function inlineSkillApi(): import("./api.js").SkillAdminApiContract {
  const publishedSubmission = {
    submissionId: "sub_inline_1",
    canonicalKey: "contract-check",
    skillId: "skill_inline_contract",
    displayName: "合同条款校验",
    publisher: "法务团队",
    description: "核对标准协议关键条款",
    version: "upload-20261201101010-abcd1234",
    versionLabel: "v1",
    compatibility: "hoox-skill/1",
    sourceUrl: "",
    sourceRevision: "",
    status: "published" as const,
    securityStatus: "restricted" as const,
    packageDigest: "b".repeat(64),
    entrypointDigest: "c".repeat(64),
    entrypointMarkdown: "# 合同条款校验",
    createdBy: "usr_admin",
    files: [
      {
        path: "SKILL.md",
        mediaType: "text/markdown",
        sizeBytes: 32,
        contentDigest: "d".repeat(64),
      },
    ],
    fileCount: 1,
    totalBytes: 32,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    versionToken: 1,
  };
  const createSubmission = vi.fn<import("./api.js").SkillAdminApiContract["createSubmission"]>(
    async () => ({ ...publishedSubmission, status: "draft" as const }),
  );
  const publishSubmission = vi.fn<import("./api.js").SkillAdminApiContract["publishSubmission"]>(
    async () => publishedSubmission,
  );
  return {
    listSubmissions: vi.fn(async () => ({ items: [] })),
    getSubmission: vi.fn(async () => publishedSubmission),
    createSubmission,
    submitSubmission: vi.fn(async () => publishedSubmission),
    reviewSubmission: vi.fn(async () => publishedSubmission),
    publishSubmission,
    revokeSubmission: vi.fn(async () => publishedSubmission),
  };
}

async function uploadInlineSkill(container: HTMLElement) {
  act(() => button(container, "+ 上传新 Skill").click());
  await settle();

  const modalEl = document.body.querySelector<HTMLElement>(".ant-modal");
  if (!modalEl) throw new Error("未找到内联上传 Skill 弹窗");
  const keyInput = [...modalEl.querySelectorAll("label")]
    .find((label) => label.textContent?.includes("规范键"))
    ?.querySelector<HTMLInputElement>("input");
  const nameInput = [...modalEl.querySelectorAll("label")]
    .find((label) => label.textContent?.includes("显示名称"))
    ?.querySelector<HTMLInputElement>("input");
  const publisherInput = [...modalEl.querySelectorAll("label")]
    .find((label) => label.textContent?.includes("发布者"))
    ?.querySelector<HTMLInputElement>("input");
  const descInput = [...modalEl.querySelectorAll("label")]
    .find((label) => label.textContent?.includes("简介"))
    ?.querySelector<HTMLTextAreaElement>("textarea");
  if (!keyInput || !nameInput || !publisherInput || !descInput) {
    throw new Error("未找到内联上传 Skill 弹窗字段");
  }
  enter(keyInput, "contract-check");
  enter(nameInput, "合同条款校验");
  enter(publisherInput, "法务团队");
  enter(descInput, "核对标准协议关键条款");

  const file = new File(["# 合同条款校验"], "SKILL.md", { type: "text/markdown" });
  Object.defineProperty(file, "arrayBuffer", {
    configurable: true,
    value: async () => new TextEncoder().encode("# 合同条款校验").buffer,
  });
  const modalFileInput = modalEl.querySelector<HTMLInputElement>('input[type="file"]');
  if (!modalFileInput) throw new Error("未找到弹窗文件输入");
  Object.defineProperty(modalFileInput, "files", { configurable: true, value: [file] });
  act(() => modalFileInput.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();

  const submitUploadBtn = [...modalEl.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
    node.textContent?.includes("上传、发布并添加到此 Agent"),
  );
  expect(submitUploadBtn).toBeDefined();
  const modalForm = modalEl.querySelector<HTMLFormElement>("form");
  await act(async () => {
    modalForm?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  await settle();
}

describe("后台 Agent 管理", () => {
  it("导入页先校验 YAML，再确认生成未发布草稿，列表随即出现新 Agent", async () => {
    const api = fixture(true);
    const before = await api.listAgentDefinitions();
    api.importAgentConfiguration.mockImplementationOnce(async () => {
      api.listAgentDefinitions.mockResolvedValue({
        ...before,
        items: [
          ...before.items,
          {
            definition: { ...definition, id: "agent_imported", status: "draft" },
            revision: { ...summary(current), displayName: "导入的助手", status: "draft" },
          },
        ],
      });
      return { definition, revision: current };
    });
    const view = render(
      <AgentDefinitionsPage
        api={api}
        destination={{ kind: "list" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    await openYamlImport(view);
    const textarea = document.body.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Agent YAML 配置"]',
    );
    if (!textarea) throw new Error("未呈现 Agent YAML 配置输入框");
    enter(textarea, "schemaVersion: 1");
    act(() => button(document.body, "校验配置").click());
    await settle();
    expect(api.validateAgentConfiguration).toHaveBeenCalledWith(
      "schemaVersion: 1",
      undefined,
      undefined,
    );
    expect(button(document.body, "确认导入为草稿").disabled).toBe(false);
    act(() => button(document.body, "确认导入为草稿").click());
    await settle();
    expect(api.importAgentConfiguration).toHaveBeenCalledWith(
      "schemaVersion: 1",
      undefined,
      undefined,
    );
    expect(view.textContent).toContain("已导入新的 Agent 草稿，未发布。");
    expect(view.querySelector("tbody")?.textContent).toContain("导入的助手");
  });

  it("校验期间修改 YAML 后丢弃迟到的校验结果", async () => {
    const api = fixture(true);
    let resolveValidation!: (value: { valid: boolean }) => void;
    api.validateAgentConfiguration.mockImplementationOnce(
      () =>
        new Promise<{ valid: boolean }>((resolve) => {
          resolveValidation = resolve;
        }),
    );
    render(
      <AgentDefinitionsPage
        api={api}
        destination={{ kind: "list" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    await openYamlImport(document.body);
    const textarea = document.body.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Agent YAML 配置"]',
    );
    if (!textarea) throw new Error("未呈现 Agent YAML 配置输入框");
    enter(textarea, "schemaVersion: 1");
    act(() => button(document.body, "校验配置").click());
    enter(textarea, "schemaVersion: 1\nchanged: true");
    await act(async () => resolveValidation({ valid: true }));
    await settle();
    expect(button(document.body, "确认导入为草稿").disabled).toBe(true);
  });

  it("列表页支持按真实状态与关键词筛选，不展示虚构评测列", async () => {
    const api = fixture(true);
    const { currentRevisionId: _omitCurrent, ...defWithoutCurrent } = definition;
    const draftDef: AgentDefinitionDto = {
      ...defWithoutCurrent,
      id: "agent_draft_only",
      status: "draft",
    };
    api.listAgentDefinitions.mockResolvedValue({
      canManage: true,
      defaultHarnessPrompt,
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [
        { definition, revision: summary(current) },
        {
          definition: { ...definition, id: "disabled_agent", status: "disabled" },
          revision: { ...summary(current), displayName: "已停用助手" },
        },

        {
          definition: draftDef,
          revision: {
            ...summary(previous),
            id: "rev_draft_only",
            definitionId: draftDef.id,
            status: "draft",
            displayName: "草稿专员",
            versionNotes: "草稿说明",
          },
        },
      ],
    });
    const view = render(
      <AgentDefinitionsPage
        api={api}
        destination={{ kind: "list" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    const pill = (label: string) => {
      const match = [...view.querySelectorAll<HTMLButtonElement>(".agent-filter-pill")].find(
        (item) => item.querySelector("span")?.textContent === label,
      );
      if (!match) throw new Error(`缺少筛选按钮：${label}`);
      return match;
    };
    // 缺省不列出已停用的 Agent，切到“已停用”筛选后可见。
    expect(view.querySelector("tbody")?.textContent).not.toContain("已停用助手");
    expect(pill("未停用").textContent).toBe("未停用2");
    act(() => pill("已停用").click());
    const disabledRow = [...view.querySelectorAll("tbody tr")].find((row) =>
      row.textContent?.includes("已停用助手"),
    );
    expect(disabledRow?.textContent).toContain("已停用，无法绑定");
    expect(disabledRow?.textContent).not.toContain("发布后可绑定");
    act(() => pill("未停用").click());
    expect(view.textContent).toContain("用户端使用");
    expect(view.textContent).toContain("查看详情");
    expect(view.textContent).toContain("新版助手");
    expect(view.textContent).toContain("草稿专员");
    expect(view.querySelector('select[aria-label="按可用范围筛选"]')).toBeNull();
    expect(view.querySelector('a[href*="?agent="]')).toBeNull();
    expect(view.textContent).not.toContain("最近评测通过率");
    expect(view.textContent).not.toContain("发布门槛状态");
    expect(view.textContent).not.toContain("回复语言");

    act(() => pill("草稿").click());
    expect(view.textContent).toContain("草稿专员");
    expect(view.textContent).not.toContain("新版助手");

    act(() => pill("未停用").click());
    const searchInput = view.querySelector<HTMLInputElement>('input[aria-label="搜索 Agent"]');
    if (!searchInput) throw new Error("缺少搜索框");
    enter(searchInput, "新版助手");
    expect(view.textContent).toContain("新版助手");
    expect(view.textContent).not.toContain("草稿专员");
    expect(view.querySelector('select[aria-label="按可用范围筛选"]')).toBeNull();
  });

  it("增删客户端工具并保存编辑后的 Schema 与等待时限", async () => {
    const onSave = vi.fn(async () => undefined);
    const view = render(
      <AgentDefinitionEditor
        initial={current.content}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={[]}
        pinnedModelOptions={[]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    act(() =>
      button(
        view,
        "显式选择工具在平台内置工具上限内裁剪（含网页工具），并按需勾选外部工具与声明客户端工具。",
      ).click(),
    );
    const advanced = view.querySelector<HTMLDetailsElement>(".agent-edit-advanced");
    if (!advanced) throw new Error("未找到高级设置");
    advanced.open = true;
    const add = () => act(() => button(view, "+ 添加客户端工具").click());
    add();
    add();
    const [removeFirst] = [...view.querySelectorAll("button")].filter(
      (item) => item.textContent?.replace(/\s+/gu, "") === "移除客户端工具",
    );
    act(() => removeFirst?.click());
    const toggle = view.querySelector<HTMLButtonElement>(".agent-client-tool-toggle");
    if (toggle?.getAttribute("aria-expanded") === "false") act(() => toggle.click());
    const byLabel = (label: string) => {
      const el = view.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `[aria-label="${label}"]`,
      );
      if (!el) throw new Error("缺少客户端工具字段");
      return el;
    };
    enter(byLabel("客户端工具名称"), "lookup");
    enter(byLabel("客户端工具描述"), "客户端查询");
    enter(byLabel("客户端工具等待时限"), "1500");
    enter(byLabel("客户端工具参数 Schema"), "invalid");
    act(() => button(view, "保存新草稿").click());
    await settle();
    expect(onSave).not.toHaveBeenCalled();
    const schema = { type: "object", properties: {}, additionalProperties: false };
    enter(byLabel("客户端工具参数 Schema"), JSON.stringify(schema));
    act(() => button(view, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.objectContaining({
          clientTools: [
            { name: "lookup", description: "客户端查询", waitTimeoutMs: 1500, inputSchema: schema },
          ],
        }),
      }),
      "",
    );
  });

  it("viewer 只查看列表与版本差异，不提供管理操作也不请求发布门槛", async () => {
    const api = fixture(false);
    const evalApi = evaluationFixture();
    const onOpen = vi.fn();
    const list = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "list" }}
        onOpen={onOpen}
        onBack={vi.fn()}
      />,
    );
    const history = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(list.textContent).toContain("可通过 API Key 调用");
    expect(list.textContent).toContain("第 2 版");
    expect(list.textContent).not.toContain("新建 Agent");
    act(() => button(list, "查看详情").click());
    expect(onOpen).toHaveBeenCalledWith(definition.id);
    expect(history.textContent).not.toContain("编辑为新草稿");
    expect(history.textContent).not.toContain("撤销");
    expect(history.textContent).not.toContain("设置可用范围");
    expect(history.textContent).not.toContain("评测与门槛");

    clickTab(history, "发布与交付");
    await settle();
    select(field<HTMLSelectElement>(history, "对比版本"), previous.id);
    await settle();
    expect(history.textContent).toContain("旧版指令");
    expect(history.textContent).toContain("新增模型能力");
    expect(history.textContent).toContain("改动：指令、展示信息");
    expect(history.textContent).toContain("未填写版本说明");
    expect(history.textContent).toContain("新版指令");
    expect(history.querySelector(".agent-revision-content")?.textContent).not.toContain("示例简介");
    expect(api.readAgentRevision).toHaveBeenCalledWith(definition.id, previous.id);
  });

  it("只读摘要保留每个版本的原始配置，发布版和草稿共用查看入口", async () => {
    const api = fixture(true);
    const draft = {
      ...previous,
      revision: 3,
      status: "draft" as const,
      content: {
        ...previous.content,
        model: {
          mode: "pinned" as const,
          providerKey: "former-provider",
          providerRevision: 2,
          modelId: "retired-model",
        },
        skillVersions: [{ skillId: "skill_notes", version: "0.5.0" }],
      },
    };
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(draft), summary(current)],
    });
    api.readAgentRevision.mockImplementation(async (_id, id) =>
      id === draft.id ? draft : current,
    );
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{
          kind: "detail",
          id: definition.id,
          initialTab: "config",
          initialRevisionId: current.id,
        }}
        loadPlatformDefaults={async () => ({ modelSummary: "Model A", memoryEnabled: false })}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(view.querySelector(".agent-summary-grid")?.textContent).toContain("新版指令");
    expect(view.querySelector(".agent-summary-grid")?.textContent).toContain("Model A");
    expect(view.querySelector("[data-notice-tone=inert]")?.textContent).toContain(
      "长期记忆跟随平台",
    );
    expect(view.querySelector("form")).toBeNull();
    expect(
      [...view.querySelectorAll("button")].filter((item) => item.textContent === "编辑为新草稿"),
    ).toHaveLength(1);

    select(field<HTMLSelectElement>(view, "查看版本"), draft.id);
    await settle();
    expect(view.querySelector(".agent-summary-grid")?.textContent).toContain("旧版指令");
    expect(view.querySelector(".agent-summary-grid")?.textContent).toContain("retired-model");
    expect(view.querySelector(".agent-summary-grid")?.textContent).toContain("会议纪要 · 0.5.0");
    expect(api.saveAgentRevision).not.toHaveBeenCalled();

    act(() => button(view, "继续编辑").click());
    await settle();
    expect(view.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    expect(button(view, "保存新草稿").disabled).toBe(true);
    act(() => button(view, "改为跟随默认模型").click());
    expect(button(view, "保存新草稿").disabled).toBe(true);
    clickTab(view, "配置");
    const skillVersion = field<HTMLSelectElement>(view, "会议纪要 的版本");
    expect(skillVersion.value).toBe("0.5.0");
    select(skillVersion, "2.0.0");
    expect(button(view, "保存新草稿").disabled).toBe(false);
    act(() => button(view, "保存新草稿").click());
    await settle();
    expect(api.saveAgentRevision.mock.calls[0]?.[1].content).toMatchObject({
      model: { mode: "platform_default" },
      skillVersions: [{ skillId: "skill_notes", version: "2.0.0" }],
    });
  });

  it("修复 PTC 冲突后允许保存，平台记忆关闭与浏览器探测失败保留原选择", async () => {
    const onSave = vi.fn(async () => undefined);
    const openSandbox = vi.fn();
    const openMemory = vi.fn();
    const clientTool = {
      name: "lookup_ticket",
      description: "查询工单",
      inputSchema: { type: "object", additionalProperties: false },
    };
    const view = render(
      <AgentDefinitionEditor
        initial={{
          ...current.content,
          memory: { mode: "configured", longTermEnabled: true },
          browserEnabled: true,
          tools: {
            mode: "configured",
            builtinTools: ["exec_command", "skill"],
            externalTools: [],
            clientTools: [clientTool],
            toolCallingMode: "ptc",
          },
        }}
        platformMemoryEnabled={false}
        configurationLinks={{ memory: openMemory }}
        onOpenSandboxSettings={openSandbox}
        sandboxBrowserStatus={{
          status: "unverified",
          configuredProviders: ["e2b"],
          missingProviders: [],
          minMemoryMb: 2048,
          summary: "模板内存不足。",
        }}
        builtinToolLimit={["exec_command", "skill"]}
        pinnedModelOptions={[]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    expect(
      view.querySelector('[role="alert"][data-notice-tone="blocking"]')?.textContent,
    ).toContain("PTC 与 1 个客户端工具冲突");
    expect(view.querySelectorAll('[role="status"][data-notice-tone="inert"]')).toHaveLength(2);
    const save = button(view, "保存新草稿");
    expect(save.disabled).toBe(true);
    act(() => button(view, "前往沙箱服务探测").click());
    act(() => button(view, "记忆服务").click());
    expect(openSandbox).toHaveBeenCalledOnce();
    expect(openMemory).toHaveBeenCalledOnce();
    act(() => button(view, "切回原生调用").click());
    expect(save.disabled).toBe(false);
    act(() => save.click());
    await settle();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        memory: { mode: "configured", longTermEnabled: true },
        browserEnabled: true,
        tools: expect.objectContaining({ clientTools: [clientTool], toolCallingMode: "native" }),
      }),
      "",
    );
  });

  it("后台详情路径保留 Agent 分组菜单选中项", async () => {
    const api = fixture(false);
    const container = render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        agentApi={api}
        initialPath={`/agent-definitions/${definition.id}`}
      />,
    );
    await settle();
    expect(api.listAgentRevisions).toHaveBeenCalledWith(definition.id, expect.any(AbortSignal));
    expect(container.querySelector(".ant-menu-item-selected")?.textContent).toBe("Agent");
  });

  it("标记草稿必填项并在字段旁提示，允许省略欢迎语和建议问题，且已移除回复语言与可用范围入口", async () => {
    const onSave = vi.fn<
      (content: AgentRevisionDto["content"], versionNotes?: string) => Promise<void>
    >(async () => undefined);
    const page = render(
      <AgentDefinitionEditor
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={[]}
        pinnedModelOptions={[]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    expect(page.textContent).not.toContain("回复语言");
    expect(page.textContent).not.toContain("可用范围");
    const name = field<HTMLInputElement>(page, "显示名称（必填）");
    const instructions = field<HTMLTextAreaElement>(page, "Agent 指令（必填）");
    enter(name, "订单助手");
    act(() => button(page, "保存新草稿").click());
    expect(instructions.getAttribute("aria-invalid")).toBe("true");
    expect(instructions.parentElement?.textContent).toContain("请填写 Agent 指令");
    expect(onSave).not.toHaveBeenCalled();
    const description = field<HTMLTextAreaElement>(page, "简介（必填）");
    expect(description.getAttribute("aria-invalid")).toBe("true");
    expect(description.parentElement?.textContent).toContain("请填写简介");
    enter(description, "提供订单信息");
    enter(instructions, "回答订单问题");
    act(() => button(page, "保存新草稿").click());
    await settle();
    const savedContent = onSave.mock.calls[0]?.[0];
    expect(savedContent).toMatchObject({
      description: "提供订单信息",
      suggestedQuestions: [],
    });
    expect("replyLanguage" in (savedContent ?? {})).toBe(false);
    expect("harnessPrompt" in (savedContent ?? {})).toBe(false);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ description: "提供订单信息", suggestedQuestions: [] }),
      "",
    );
  });

  it("工作台预览按用户端规则显示建议问题，编辑后保留旧版欢迎语", async () => {
    const questions = Array.from({ length: 8 }, (_, index) => `如何查询第 ${index + 1} 批入库单？`);
    const welcomeMessage = "历史版本的欢迎语";
    const onSave = vi.fn(async (_content: AgentRevisionContentDto) => undefined);
    const page = render(
      <AgentDefinitionEditor
        initial={{
          ...current.content,
          welcomeMessage,
          suggestedQuestions: [`  ${questions[0]}  `, " ", ...questions],
        }}
        builtinToolLimit={[]}
        pinnedModelOptions={[]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const preview = page.querySelector('[aria-label="工作台展示预览"]');
    expect(
      [...(preview?.querySelectorAll(".agent-wb-question-item") ?? [])].map(
        (item) => item.textContent,
      ),
    ).toEqual(questions);
    expect(preview?.textContent).not.toContain(current.content.displayName);
    expect(preview?.textContent).not.toContain(current.content.description);
    expect(preview?.textContent).not.toContain(welcomeMessage);
    const welcomeField = field<HTMLTextAreaElement>(page, "欢迎语");
    const advanced = page.querySelector<HTMLDetailsElement>("details.agent-edit-advanced");
    expect(advanced?.open).toBe(false);
    expect(welcomeField.closest("details")).toBe(advanced);
    expect(welcomeField.value).toBe(welcomeMessage);
    const welcomeHintId = welcomeField.getAttribute("aria-describedby");
    if (!welcomeHintId) throw new Error("缺少欢迎语说明关联");
    expect(document.getElementById(welcomeHintId)?.textContent).toBe(
      "供通过 API 接入的自建界面使用，Hoox 用户端不显示",
    );
    enter(field<HTMLInputElement>(page, "显示名称（必填）"), "入库单助手");
    act(() => button(page, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ displayName: "入库单助手", welcomeMessage }),
      "",
    );
  });

  it("配置页支持整段编辑 Harness 基础系统 Prompt、校验边界与恢复默认省略字段", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(view, "配置");
    await settle();

    expect(view.textContent).toContain("基础运行规则使用平台默认");
    expect(view.textContent).not.toContain("回复语言");

    act(() => button(view, "编辑为新草稿").click());
    await settle();

    const harnessInput = view.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="基础运行规则（Harness Prompt）"]',
    );
    if (!harnessInput) throw new Error("未呈现基础运行规则（Harness Prompt）输入框");
    expect(harnessInput.value).toBe(defaultHarnessPrompt);
    expect(button(view, "恢复默认").disabled).toBe(true);

    // 模板变量与外层分区标记应被拦截
    enter(harnessInput, "使用 {{user}} 响应");
    expect(view.textContent).toContain("不得包含模板变量");
    expect(button(view, "保存新草稿").disabled).toBe(true);

    enter(harnessInput, "<PLATFORM_HARNESS>越界标记</PLATFORM_HARNESS>");
    expect(view.textContent).toContain("不得包含 Runtime Prompt 外层分区标记");
    expect(button(view, "保存新草稿").disabled).toBe(true);

    // 输入合法自定义 Harness 并保存
    enter(harnessInput, "1. 始终先核对订单再答复。\n2. 严禁虚构结果。");
    expect(button(view, "恢复默认").disabled).toBe(false);
    expect(button(view, "保存新草稿").disabled).toBe(false);
    act(() => button(view, "保存新草稿").click());
    await settle();

    const firstSaved = api.saveAgentRevision.mock.calls[0]?.[1];
    expect(firstSaved?.content.harnessPrompt).toBe("1. 始终先核对订单再答复。\n2. 严禁虚构结果。");

    // 再次进入编辑，点击「恢复默认」后应省略 harnessPrompt 键
    act(() => button(view, "编辑为新草稿").click());
    await settle();
    const harnessInputAgain = view.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="基础运行规则（Harness Prompt）"]',
    );
    if (!harnessInputAgain) throw new Error("未呈现 Harness 输入框");
    enter(harnessInputAgain, "临时自定义文本");
    act(() => button(view, "恢复默认").click());
    expect(harnessInputAgain.value).toBe(defaultHarnessPrompt);
    act(() => button(view, "保存新草稿").click());
    await settle();

    const secondSaved = api.saveAgentRevision.mock.calls[1]?.[1];
    expect(secondSaved).toBeDefined();
    expect("harnessPrompt" in (secondSaved?.content ?? {})).toBe(false);
  });

  it("版本对比显示 Harness 基础系统 Prompt 差异，省略值展示为「使用平台默认」", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const customRev: AgentRevisionDto = {
      ...current,
      id: "revision_custom_harness",
      revision: 3,
      status: "draft",
      versionNotes: "自定义 Harness 规则",
      content: {
        ...current.content,
        harnessPrompt: "1. 先核验再回答。\n2. 禁止越权操作。",
      },
    };
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(customRev), summary(current), summary(previous)],
    });
    api.readAgentRevision.mockImplementation(async (_id, revId) => {
      if (revId === customRev.id) return customRev;
      if (revId === current.id) return current;
      return previous;
    });

    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(view, "发布与交付");
    await settle();

    const activeSel = view.querySelector<HTMLSelectElement>('select[aria-label="当前查看版本"]');
    if (!activeSel) throw new Error("缺少当前查看版本选择器");
    select(activeSel, customRev.id);
    await settle();
    select(field<HTMLSelectElement>(view, "对比版本"), current.id);
    await settle();

    expect(view.textContent).toContain("基础运行规则（Harness Prompt）");
    expect(view.textContent).toContain("1. 先核验再回答。");
    expect(view.textContent).toContain("使用平台默认");

    // 两个均含自定义 Harness 的版本对比应呈现行级差异
    const customRev2: AgentRevisionDto = {
      ...customRev,
      id: "revision_custom_harness_2",
      revision: 4,
      versionNotes: "更新自定义 Harness",
      content: {
        ...customRev.content,
        harnessPrompt: "1. 先核验再回答。\n2. 仅允许调用白名单工具。",
      },
    };
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(customRev2), summary(customRev), summary(current)],
    });
    api.readAgentRevision.mockImplementation(async (_id, revId) => {
      if (revId === customRev2.id) return customRev2;
      if (revId === customRev.id) return customRev;
      return current;
    });
    const diffView = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(diffView, "发布与交付");
    await settle();
    const sel2 = diffView.querySelector<HTMLSelectElement>('select[aria-label="当前查看版本"]');
    if (!sel2) throw new Error("缺少当前查看版本选择器");
    select(sel2, customRev2.id);
    await settle();
    select(field<HTMLSelectElement>(diffView, "对比版本"), customRev.id);
    await settle();
    expect(diffView.textContent).toContain("2. 禁止越权操作。");
    expect(diffView.textContent).toContain("2. 仅允许调用白名单工具。");
  });

  it("工具与 Skill 标签页共享草稿编辑态，支持显式选择内置工具与切换叠加 Tenant Skill", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(view, "配置");
    await settle();
    act(() => button(view, "编辑为新草稿").click());
    await settle();

    const explicitToolsBtn = Array.from(
      view.querySelectorAll<HTMLButtonElement>(".agent-choice-card"),
    ).find((el) => el.textContent?.includes("显式选择工具"));
    if (!explicitToolsBtn) throw new Error("缺少显式选择工具选项");
    act(() => explicitToolsBtn.click());
    await settle();

    const readToolCheckbox = view.querySelector<HTMLInputElement>(
      '.agent-tool-tile input[type="checkbox"]',
    );
    if (!readToolCheckbox) throw new Error("缺少内置工具勾选框");
    expect(readToolCheckbox.checked).toBe(true);
    act(() => button(view, "保存新草稿").click());
    await settle();

    const saved = api.saveAgentRevision.mock.calls[0]?.[1];
    expect(saved?.content.tools).toMatchObject({
      mode: "configured",
      builtinTools: ["read"],
      toolCallingMode: "native",
    });
  });

  it("版本历史默认折叠连续草稿，点击可展开查看中间草稿", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const draft3 = {
      ...summary(current),
      id: "rev_draft_3",
      revision: 5,
      status: "draft" as const,
      versionNotes: "最新草稿",
    };
    const draft2 = {
      ...summary(current),
      id: "rev_draft_2",
      revision: 4,
      status: "draft" as const,
      versionNotes: "中间草稿二",
    };
    const draft1 = {
      ...summary(current),
      id: "rev_draft_1",
      revision: 3,
      status: "draft" as const,
      versionNotes: "中间草稿一",
    };
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [draft3, draft2, draft1, summary(current)],
    });

    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(view, "发布与交付");
    await settle();

    const timeline = view.querySelector(".agent-rev-timeline");
    expect(timeline?.textContent).toContain("最新草稿");
    expect(timeline?.textContent).toContain("已折叠 2 个中间草稿");
    expect(timeline?.textContent).not.toContain("中间草稿二");

    const foldBtn = view.querySelector<HTMLButtonElement>(".agent-draft-fold-row");
    if (!foldBtn) throw new Error("缺少连续草稿折叠按钮");
    act(() => foldBtn.click());
    expect(timeline?.textContent).toContain("中间草稿二");
    expect(timeline?.textContent).toContain("中间草稿一");
  });

  it("新建页复用配置表单，提供工作台预览和折叠的高级设置", async () => {
    const api = fixture(true);
    const onOpen = vi.fn();
    const view = render(
      <AgentDefinitionsPage
        api={api}
        destination={{ kind: "create" }}
        onOpen={onOpen}
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(view.textContent).toContain("新建 Agent");
    expect(view.textContent).not.toContain("创建就绪检查");
    expect(view.textContent).toContain("工作台展示预览");
    expect(view.textContent).toContain("这是 Agent 的基础行为说明，修改会影响所有对话");
    expect(view.textContent).not.toContain("回复语言");
    expect(view.textContent).not.toContain("业务场景模板");

    enter(field<HTMLInputElement>(view, "显示名称（必填）"), "仓储助手");
    enter(field<HTMLTextAreaElement>(view, "简介（必填）"), "核查入库异常");
    enter(field<HTMLTextAreaElement>(view, "Agent 指令（必填）"), "使用中文核对入库单");

    const advanced = view.querySelector<HTMLDetailsElement>(".agent-edit-advanced");
    expect(advanced?.open).toBe(false);
    act(() => advanced?.querySelector("summary")?.click());
    expect(advanced?.open).toBe(true);
    const harnessInput = view.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="基础运行规则（Harness Prompt）"]',
    );
    if (!harnessInput) throw new Error("未展开 Harness 输入框");
    expect(harnessInput.value).toBe(defaultHarnessPrompt);

    act(() => button(view, "保存为第 1 版草稿").click());
    await settle();
    expect(api.createAgentDefinition).toHaveBeenCalledTimes(1);
    const createPayload = api.createAgentDefinition.mock.calls[0]?.[0];
    expect(createPayload?.content.displayName).toBe("仓储助手");
    expect("harnessPrompt" in (createPayload?.content ?? {})).toBe(false);
    expect(onOpen).toHaveBeenCalledWith(definition.id);
  });

  it("超过 UTF-8 字节上限时禁止提交，且工具选择不越过平台上限", async () => {
    const onSave = vi.fn(async () => undefined);
    const container = render(
      <AgentDefinitionEditor
        initial={current.content}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={["read"]}
        pinnedModelOptions={[]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const instructions = field<HTMLTextAreaElement>(container, "Agent 指令");
    enter(instructions, "字".repeat(11_000));
    expect(instructions.getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).toContain("超出字节上限");
    expect(button(container, "保存新草稿").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
    enter(instructions, "新草稿使用中文回答");
    enter(
      field<HTMLTextAreaElement>(container, "版本说明（可选，最多 2000 字符）"),
      "补充了新行为",
    );
    act(() =>
      button(
        container,
        "显式选择工具在平台内置工具上限内裁剪（含网页工具），并按需勾选外部工具与声明客户端工具。",
      ).click(),
    );
    expect(container.textContent).not.toContain("执行命令");
    expect(field<HTMLInputElement>(container, "读取文件").checked).toBe(true);
    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        operatorInstructions: "新草稿使用中文回答",
        tools: expect.objectContaining({ builtinTools: ["read"] }),
      }),
      "补充了新行为",
    );
  });

  it("Agent 工具选择只呈现传入的已发布外部工具最小信息", async () => {
    const onSave = vi.fn(async () => undefined);
    const container = render(
      <AgentDefinitionEditor
        initial={current.content}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={[]}
        pinnedModelOptions={[]}
        externalToolOptions={[
          {
            toolVersionId: "published-tool-v1",
            source: "mcp",
            modelToolName: "mcp__docs__search",
            description: "搜索文档",
            batchName: "文档 MCP",
          },
        ]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    act(() =>
      button(
        container,
        "显式选择工具在平台内置工具上限内裁剪（含网页工具），并按需勾选外部工具与声明客户端工具。",
      ).click(),
    );
    expect(container.textContent).toContain("MCP · mcp__docs__search · 文档 MCP");
    expect(container.textContent).not.toContain("inputSchema");
    expect(container.textContent).not.toContain("凭据");
    act(() => field<HTMLInputElement>(container, "MCP · mcp__docs__search").click());
    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.objectContaining({
          externalTools: [{ kind: "mcp", versionId: "published-tool-v1" }],
        }),
      }),
      "",
    );
  });

  it("已撤销的历史引用不能再次保存，移除后才可提交", async () => {
    const onSave = vi.fn(async () => undefined);
    const container = render(
      <AgentDefinitionEditor
        initial={{
          ...current.content,
          tools: {
            mode: "configured",
            builtinTools: [],
            clientTools: [],
            toolCallingMode: "native",
            externalTools: [{ kind: "mcp", versionId: "old_version" }],
          },
        }}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={[]}
        pinnedModelOptions={[]}
        externalToolOptions={[]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    act(() => button(container, "保存新草稿").click());
    expect(onSave).not.toHaveBeenCalled();
    expect(container.textContent).toContain("请移除不可用引用后再保存草稿");
    act(() => field<HTMLInputElement>(container, "已不可选版本：old_version").click());
    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ tools: expect.objectContaining({ externalTools: [] }) }),
      "",
    );
  });

  it("模型下拉仅列各供应商最新配置且隐藏内部版本号，并可保存固定引用或改回平台默认", async () => {
    const onSave = vi.fn(async () => undefined);
    const pinned = {
      mode: "pinned",
      providerKey: "main",
      providerRevision: 2,
      modelId: "model-a",
    } as const;
    const secondary = {
      mode: "pinned",
      providerKey: "backup",
      providerRevision: 1,
      modelId: "model-b",
    } as const;
    const container = render(
      <AgentDefinitionEditor
        initial={current.content}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={[]}
        pinnedModelOptions={[{ ...pinned, providerRevision: 1 }, pinned, secondary]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const model = field<HTMLSelectElement>(container, "模型");
    const optionTexts = Array.from(model.options, (option) => option.text);
    expect(optionTexts).toEqual(["跟随平台默认", "model-a · main", "model-b · backup"]);
    expect(optionTexts.some((text) => text.includes("版本"))).toBe(false);
    const choice = Array.from(model.options).find((option) => option.text === "model-a · main");
    if (!choice) throw new Error("未找到固定模型选项");
    select(model, choice.value);
    act(() => button(container, "关闭不读取也不写入长期记忆。").click());
    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: pinned,
        memory: { mode: "configured", longTermEnabled: false },
      }),
      "",
    );
    select(model, "platform_default");
    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: { mode: "platform_default" } }),
      "",
    );
  });

  it("已有 Agent 绑定旧供应商快照时不误报不可用，可保持旧快照或一键更新到最新", async () => {
    const onSave = vi.fn(async () => undefined);
    const older = {
      mode: "pinned",
      providerKey: "main",
      providerRevision: 1,
      modelId: "model-a",
    } as const;
    const latest = { ...older, providerRevision: 2 } as const;
    const container = render(
      <AgentDefinitionEditor
        initial={{ ...current.content, model: older }}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={[]}
        pinnedModelOptions={[latest]}
        saving={false}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );
    const model = field<HTMLSelectElement>(container, "模型");
    expect(Array.from(model.options, (option) => option.text)).toEqual([
      "跟随平台默认",
      "model-a · main（当前沿用旧配置）",
      "model-a · main",
    ]);
    expect(container.textContent).not.toContain("当前固定模型已不可用");
    expect(container.textContent).not.toContain("版本 1");
    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ model: older }), "");

    act(() => button(container, "更新到最新").click());
    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ model: latest }), "");
  });

  it("提供 pinnedModelCatalog 时按供应商分组展示容量、图片能力与单价且隐藏内部版本号", () => {
    const deepseekFlash = {
      mode: "pinned" as const,
      providerKey: "deepseek",
      providerRevision: 4,
      modelId: "deepseek-v4-flash",
    };
    const deepseekPro = {
      mode: "pinned" as const,
      providerKey: "deepseek",
      providerRevision: 4,
      modelId: "deepseek-v4-pro",
    };
    const openrouterSonnet = {
      mode: "pinned" as const,
      providerKey: "openrouter",
      providerRevision: 2,
      modelId: "anthropic/claude-sonnet-4.6",
    };
    const container = render(
      <AgentDefinitionEditor
        initial={{
          ...current.content,
          model: { ...openrouterSonnet, providerRevision: 1 },
        }}
        defaultHarnessPrompt={defaultHarnessPrompt}
        defaultModelSummary="DeepSeek / DeepSeek V4 Flash"
        builtinToolLimit={[]}
        pinnedModelOptions={[deepseekFlash, deepseekPro, openrouterSonnet]}
        pinnedModelCatalog={[
          {
            providerKey: "deepseek",
            providerDisplayName: "DeepSeek",
            providerRevision: 4,
            modelId: "deepseek-v4-flash",
            modelName: "DeepSeek V4 Flash",
            contextWindow: 1_000_000,
            supportsImages: false,
            inputPricePerMillion: 0.14,
            currency: "USD",
          },
          {
            providerKey: "deepseek",
            providerDisplayName: "DeepSeek",
            providerRevision: 4,
            modelId: "deepseek-v4-pro",
            modelName: "DeepSeek V4 Pro",
            contextWindow: 1_000_000,
            supportsImages: false,
            inputPricePerMillion: 0.435,
            currency: "USD",
          },
          {
            providerKey: "openrouter",
            providerDisplayName: "OpenRouter",
            providerRevision: 2,
            modelId: "anthropic/claude-sonnet-4.6",
            modelName: "Claude Sonnet 4.6",
            contextWindow: 1_000_000,
            supportsImages: true,
            inputPricePerMillion: 3,
            currency: "USD",
          },
        ]}
        saving={false}
        onSave={vi.fn(async () => undefined)}
        onCancel={vi.fn()}
      />,
    );

    const modelSelect = field<HTMLSelectElement>(container, "使用模型");
    const groups = Array.from(modelSelect.querySelectorAll("optgroup"), (group) => group.label);
    expect(groups).toEqual(["DeepSeek", "OpenRouter"]);
    const optionTexts = Array.from(modelSelect.options, (option) => option.text);
    expect(optionTexts).toEqual([
      "跟随平台默认（当前：DeepSeek / DeepSeek V4 Flash）",
      "anthropic/claude-sonnet-4.6 · OpenRouter（当前沿用旧配置）",
      "DeepSeek V4 Flash（1M · $0.14）",
      "DeepSeek V4 Pro（1M · $0.435）",
      "Claude Sonnet 4.6（1M · 图片 · $3）",
    ]);
    expect(optionTexts.some((text) => text.includes("版本"))).toBe(false);
    expect(container.textContent).toContain("OpenRouter 的密钥或模型参数刚刚更新");
  });

  it("Skill 选择器搜索目录、默认最新版本并允许切换和移除", () => {
    const onChange = vi.fn();
    const container = render(
      <AgentSkillSelector
        options={[
          {
            skillId: "skill_notes",
            displayName: "会议纪要",
            description: "整理会议记录",
            versions: ["2.0.0", "1.0.0"],
          },
        ]}
        value={[]}
        onChange={onChange}
      />,
    );
    expect(container.textContent).toContain("整理会议记录");
    act(() => button(container, "添加 会议纪要").click());
    expect(onChange).toHaveBeenLastCalledWith([{ skillId: "skill_notes", version: "2.0.0" }]);

    const selected = render(
      <AgentSkillSelector
        options={[
          {
            skillId: "skill_notes",
            displayName: "会议纪要",
            description: "整理会议记录",
            versions: ["2.0.0", "1.0.0"],
          },
        ]}
        value={[{ skillId: "skill_notes", version: "2.0.0" }]}
        onChange={onChange}
      />,
    );
    select(field<HTMLSelectElement>(selected, "会议纪要 的版本"), "1.0.0");
    expect(onChange).toHaveBeenLastCalledWith([{ skillId: "skill_notes", version: "1.0.0" }]);
    act(() => button(selected, "移除 会议纪要").click());
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("目录为空时引导管理员发布 Skill", () => {
    const container = render(<AgentSkillSelector options={[]} value={[]} onChange={vi.fn()} />);
    expect(container.textContent).toContain("请前往「Skill 管理」页面发布");
  });

  it("发布时保留草稿已固定的版本说明", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [{ ...summary(current), status: "draft" }],
    });
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    act(() => button(container, "发布第 2 版").click());
    await settle();
    act(() => button(document.body, "确认发布").click());
    await settle();
    expect(evalApi.publishRevision).toHaveBeenCalledWith(definition.id, current.id, {
      expectedGeneration: definition.generation,
    });
  });

  it("发布确认仅展示最近评测结果作参考，不调用门槛预检且不阻挡发布", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [{ ...summary(current), status: "draft" }],
    });
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    act(() => button(container, "发布第 2 版").click());
    await settle();
    expect(document.body.textContent).toContain("评测参考：");
    expect(document.body.textContent).toContain("评测是推荐步骤而非强制门槛");
    expect(button(document.body, "确认发布").disabled).toBe(false);
  });

  it("详情页展示交付状态卡片并支持一键设为用户端 Agent，同时移除可用范围配置", async () => {
    const api = fixture(true);
    const onUpdateUserApp = vi.fn(async (input) => ({
      enabled: input.enabled,
      boundAgentDefinitionId: input.boundAgentDefinitionId,
      generation: input.expectedGeneration + 1,
    }));
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        userAppSettings={{
          enabled: true,
          boundAgentDefinitionId: "agent_default",
          generation: 4,
        }}
        onUpdateUserApp={onUpdateUserApp}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(container, "发布与交付");
    expect(container.textContent).toContain("用户端地址");
    expect(container.textContent).not.toContain("设置可用范围");
    expect(container.querySelector('a[href*="?agent="]')).toBeNull();
    act(() => button(container, "设为用户端 Agent").click());
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) throw new Error("未打开改绑确认弹窗");
    expect(dialog.textContent).toContain("所有对话（含老对话）都跟随新 Agent");
    act(() => button(dialog, `确认切换为「${current.content.displayName}」`).click());
    await settle();
    expect(onUpdateUserApp).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedGeneration: 4,
        enabled: true,
        boundAgentDefinitionId: definition.id,
      }),
    );
  });

  it("紧急撤销必须显式确认并告知在途 Run 的后果", async () => {
    const api = fixture(true);
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(container, "发布与交付");
    await settle();
    act(() => button(container, "撤销").click());
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (!dialog) throw new Error("未打开撤销确认");
    expect(dialog.textContent).toContain("将在下一个安全点失败关闭");
    expect(dialog.textContent).toContain("不再接受新运行");
    expect(button(dialog, "确认撤销").disabled).toBe(true);
    expect(api.revokeAgentRevision).not.toHaveBeenCalled();
    enter(field<HTMLTextAreaElement>(dialog, "撤销原因"), "  配置已过时  ");
    act(() => button(dialog, "确认撤销").click());
    await settle();
    expect(api.revokeAgentRevision).toHaveBeenCalledExactlyOnceWith(definition.id, current.id, {
      expectedGeneration: 3,
      reason: "配置已过时",
    });
  });

  it("写入结果未知时重试保留幂等键和请求内容", async () => {
    const updatedUserApp: AdminUserApp = {
      enabled: true,
      agentDefinitionId: definition.id,
      generation: 4,
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(Response.json({ data: updatedUserApp }));
    const api = new AdminControlApi(
      fetcher,
      undefined,
      () => "agent-web-idempotency",
      () => undefined,
    );
    const save = () =>
      api.updateUserAppSettings({
        expectedGeneration: 3,
        requestId: "req_user_app_retry",
        enabled: true,
        boundAgentDefinitionId: definition.id,
      });
    await expect(save()).rejects.toMatchObject({ retryable: true });
    await expect(save()).resolves.toEqual({
      enabled: true,
      boundAgentDefinitionId: definition.id,
      generation: 4,
    });
    expect(fetcher.mock.calls[0]?.[0]).toBe("/v1/admin/control/user-app");
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("idempotency-key")).toBe(
      "agent-web-idempotency",
    );
    expect(fetcher.mock.calls[0]).toEqual(fetcher.mock.calls[1]);
  });

  it("停用写入结果未知时重试保留幂等键和请求内容", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(Response.json({ data: definition }));
    const api = new AdminControlApi(
      fetcher,
      undefined,
      () => "agent-web-idempotency",
      () => undefined,
    );
    const save = () => api.deactivateAgentDefinition(definition.id, { expectedGeneration: 3 });
    await expect(save()).rejects.toMatchObject({ retryable: true });
    await expect(save()).resolves.toEqual(definition);
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "/v1/admin/control/agent-definitions/agent_example/deactivate",
    );
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("idempotency-key")).toBe(
      "agent-web-idempotency",
    );
    expect(fetcher.mock.calls[0]).toEqual(fetcher.mock.calls[1]);
  });

  it("共享 QueryClient 下切换会话后，立即卸载旧草稿正文、清除缓存并中止在途 YAML 导出", async () => {
    const draftRevision: AgentRevisionDto = {
      ...current,
      id: "revision_secret_draft",
      revision: 3,
      status: "draft",
      digest: "c".repeat(64),
      content: {
        ...current.content,
        displayName: "机密草稿助手",
        harnessPrompt: "SECRET_DRAFT_HARNESS_ALPHA",
      },
    };
    let resolveExport: ((yaml: string) => void) | undefined;
    let role: "manager" | "viewer" = "manager";
    const api = fixture(true);
    api.getAgentAccess.mockImplementation(async () => ({
      canRead: true,
      canWrite: role === "manager",
      canPublish: role === "manager",
    }));
    api.listAgentDefinitions.mockImplementation(async () => ({
      canManage: role === "manager",
      defaultHarnessPrompt,
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition, revision: summary(current) }],
    }));
    api.listAgentRevisions.mockImplementation(async () => ({
      definition,
      items: role === "manager" ? [summary(draftRevision), summary(current)] : [summary(current)],
    }));
    api.readAgentRevision.mockImplementation(async (_id, revisionId) =>
      revisionId === draftRevision.id ? draftRevision : current,
    );
    api.exportAgentConfiguration.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveExport = resolve;
        }),
    );

    const createObjectUrlSpy = vi.fn(() => "blob:mock-export");
    const revokeObjectUrlSpy = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: createObjectUrlSpy,
      revokeObjectURL: revokeObjectUrlSpy,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      const futureExpiry = new Date(Date.now() + 3_600_000).toISOString();
      storeAdminSession({
        accessToken: "hoox_session_manager_a",
        expiresAt: futureExpiry,
      });
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <AgentDefinitionsPage
              api={api}
              evaluationRedesignApi={evaluationFixture()}
              destination={{ kind: "detail", id: definition.id }}
              onOpen={vi.fn()}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await settle();
      clickTab(container, "发布与交付");
      await settle();
      act(() => button(container, "查看版本 3").click());
      await settle();
      expect(container.textContent).toContain("SECRET_DRAFT_HARNESS_ALPHA");

      // 发起在途 YAML 导出，在响应落地前切换为只读会话。
      act(() => button(container, "导出此版本 YAML").click());
      await settle();
      expect(api.exportAgentConfiguration).toHaveBeenCalledTimes(1);

      role = "viewer";
      act(() => {
        storeAdminSession({
          accessToken: "hoox_session_viewer_b",
          expiresAt: futureExpiry,
        });
      });
      await settle();

      expect(container.textContent).not.toContain("SECRET_DRAFT_HARNESS_ALPHA");
      expect(container.textContent).not.toContain("导出此版本 YAML");
      const cachedPayloads = queryClient
        .getQueryCache()
        .findAll()
        .map((entry) => JSON.stringify(entry.state.data ?? ""));
      expect(cachedPayloads.some((text) => text.includes("SECRET_DRAFT_HARNESS_ALPHA"))).toBe(
        false,
      );

      // 在途导出在切换会话后才返回：必须被静默丢弃，不得触发下载。
      await act(async () => {
        resolveExport?.("schemaVersion: 1\nharnessPrompt: SECRET_DRAFT_HARNESS_ALPHA\n");
        await Promise.resolve();
      });
      await settle();
      expect(createObjectUrlSpy).not.toHaveBeenCalled();
      expect(anchorClickSpy).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
      storeAdminSession(undefined);
    }
  });

  it("同会话降权（canManage: true -> false）后立即卸载编辑态、清除草稿缓存并丢弃迟到草稿响应", async () => {
    const draftRevision: AgentRevisionDto = {
      ...current,
      id: "revision_downgrade_draft",
      revision: 3,
      status: "draft",
      digest: "d".repeat(64),
      content: {
        ...current.content,
        displayName: "降权前草稿",
        harnessPrompt: "SECRET_DRAFT_HARNESS_BETA",
      },
    };
    const lateDraftRevision: AgentRevisionDto = {
      ...draftRevision,
      id: "revision_late_draft",
      revision: 4,
      content: {
        ...draftRevision.content,
        harnessPrompt: "LATE_SECRET_DRAFT_GAMMA",
      },
    };
    let canManage = true;
    let resolveLateDraft: ((rev: AgentRevisionDto) => void) | undefined;
    const api = fixture(true);
    api.getAgentAccess.mockImplementation(async () => ({
      canRead: true,
      canWrite: canManage,
      canPublish: canManage,
    }));
    api.listAgentDefinitions.mockImplementation(async () => ({
      canManage,
      defaultHarnessPrompt,
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition, revision: summary(current) }],
    }));
    api.listAgentRevisions.mockImplementation(async () => ({
      definition,
      items: canManage
        ? [summary(lateDraftRevision), summary(draftRevision), summary(current)]
        : [summary(current)],
    }));
    api.readAgentRevision.mockImplementation(async (_id, revisionId) => {
      if (revisionId === draftRevision.id) return draftRevision;
      if (revisionId === lateDraftRevision.id) {
        return new Promise<AgentRevisionDto>((resolve) => {
          resolveLateDraft = resolve;
        });
      }
      return current;
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <AgentDefinitionsPage
              api={api}
              evaluationRedesignApi={evaluationFixture()}
              destination={{ kind: "detail", id: definition.id }}
              onOpen={vi.fn()}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await settle();
      clickTab(container, "发布与交付");
      await settle();
      select(field<HTMLSelectElement>(container, "当前查看"), draftRevision.id);
      await settle();
      expect(container.textContent).toContain("SECRET_DRAFT_HARNESS_BETA");

      // 再选中版本 4 使一个慢草稿请求处于在途状态。
      select(field<HTMLSelectElement>(container, "当前查看"), lateDraftRevision.id);
      await settle();
      expect(resolveLateDraft).toBeTypeOf("function");

      // 同一会话被降权为只读并触发列表重刷。
      canManage = false;
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      await settle();

      expect(container.textContent).not.toContain("SECRET_DRAFT_HARNESS_BETA");
      expect(container.textContent).not.toContain("编辑为新草稿");
      expect(container.textContent).not.toContain("评测与门槛");
      const cachedAfterDowngrade = queryClient
        .getQueryCache()
        .findAll()
        .map((entry) => JSON.stringify(entry.state.data ?? ""));
      expect(cachedAfterDowngrade.some((text) => text.includes("SECRET_DRAFT_HARNESS_BETA"))).toBe(
        false,
      );

      // 降权前发出的草稿响应迟到：必须被丢弃，不得重新渲染或写入缓存。
      await act(async () => {
        resolveLateDraft?.(lateDraftRevision);
        await Promise.resolve();
      });
      await settle();
      expect(container.textContent).not.toContain("LATE_SECRET_DRAFT_GAMMA");
      const cachedAfterLate = queryClient
        .getQueryCache()
        .findAll()
        .map((entry) => JSON.stringify(entry.state.data ?? ""));
      expect(cachedAfterLate.some((text) => text.includes("LATE_SECRET_DRAFT_GAMMA"))).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("后台刷新保持授权编辑态不闪烁且不丢输入，接口返回 403 时立即失权清场", async () => {
    let deny = false;
    const api = fixture(true);
    api.getAgentAccess.mockImplementation(async () => {
      if (deny) throw new AdminApiError("当前会话无权访问", 403, false);
      return { canRead: true, canWrite: true, canPublish: true };
    });
    api.listAgentDefinitions.mockImplementation(async () => {
      if (deny) throw new AdminApiError("当前会话无权访问", 403, false);
      return {
        canManage: true,
        defaultHarnessPrompt,
        builtinToolLimit: ["read"],
        pinnedModelOptions: [],
        externalToolOptions: [],
        skillOptions: [],
        items: [{ definition, revision: summary(current) }],
      };
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <AgentDefinitionsPage
              api={api}
              evaluationRedesignApi={evaluationFixture()}
              destination={{ kind: "detail", id: definition.id }}
              onOpen={vi.fn()}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await settle();
      clickTab(container, "配置");
      await settle();
      act(() => button(container, "编辑为新草稿").click());
      await settle();

      const nameInput = field<HTMLInputElement>(container, "显示名称");
      enter(nameInput, "未保存防闪烁名称");
      expect(nameInput.value).toBe("未保存防闪烁名称");

      // 同会话授权有效时触发后台刷新：不卸载表单节点、不丢失未保存输入。
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      await settle();
      const nameInputAfterRefetch = field<HTMLInputElement>(container, "显示名称");
      expect(nameInputAfterRefetch).toBe(nameInput);
      expect(nameInputAfterRefetch.value).toBe("未保存防闪烁名称");

      // 接口返回 403：立即失权清场并清除缓存。
      deny = true;
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      await settle();
      expect(container.textContent).toContain("会话已失效或权限已变更");
      expect(container.textContent).not.toContain("未保存防闪烁名称");
      expect(container.querySelector("textarea")).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("显式固定为与默认逐字相同文本的 Harness 在保存无关改动时保持显式状态，仅恢复默认后才省略", async () => {
    const onSavePinned = vi.fn<(content: AgentRevisionContentDto) => Promise<void>>(
      async () => undefined,
    );
    const pinnedContainer = render(
      <AgentDefinitionEditor
        initial={{ ...current.content, harnessPrompt: defaultHarnessPrompt }}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={["read"]}
        pinnedModelOptions={[]}
        saving={false}
        onSave={onSavePinned}
        onCancel={vi.fn()}
      />,
    );

    // 显式固定为与默认相同文本时应识别为「自定义」，且「恢复默认」可点击。
    expect(pinnedContainer.textContent).toContain("自定义");
    const resetButton = button(pinnedContainer, "恢复默认");
    expect(resetButton.disabled).toBe(false);

    // 仅修改无关字段并保存：应继续显式保留 harnessPrompt，不静默降级为跟随默认。
    enter(field<HTMLInputElement>(pinnedContainer, "显示名称"), "仅修改名称");
    act(() => button(pinnedContainer, "保存新草稿").click());
    await settle();
    expect(onSavePinned).toHaveBeenCalledTimes(1);
    const savedPinnedContent = onSavePinned.mock.calls[0]?.[0];
    expect(savedPinnedContent?.displayName).toBe("仅修改名称");
    expect(savedPinnedContent ? Object.hasOwn(savedPinnedContent, "harnessPrompt") : false).toBe(
      true,
    );
    expect(savedPinnedContent?.harnessPrompt).toBe(defaultHarnessPrompt);

    // 点击「恢复默认」只更新 Harness，不自动提交且不清空其他输入。
    enter(field<HTMLInputElement>(pinnedContainer, "显示名称"), "恢复默认后保留的名称");
    act(() => button(pinnedContainer, "恢复默认").click());
    await settle();
    expect(onSavePinned).toHaveBeenCalledTimes(1);
    expect(field<HTMLInputElement>(pinnedContainer, "显示名称").value).toBe("恢复默认后保留的名称");
    expect(button(pinnedContainer, "恢复默认").disabled).toBe(true);

    // 恢复默认后再保存：应省略 harnessPrompt 字段并保留其他字段改动。
    act(() => button(pinnedContainer, "保存新草稿").click());
    await settle();
    expect(onSavePinned).toHaveBeenCalledTimes(2);
    const savedResetContent = onSavePinned.mock.calls[1]?.[0];
    expect(savedResetContent?.displayName).toBe("恢复默认后保留的名称");
    expect(savedResetContent ? "harnessPrompt" in savedResetContent : true).toBe(false);

    // 初始未设置 harnessPrompt 时，保存无关改动继续省略 harnessPrompt。
    const onSaveDefault = vi.fn<(content: AgentRevisionContentDto) => Promise<void>>(
      async () => undefined,
    );
    const defaultContainer = render(
      <AgentDefinitionEditor
        initial={current.content}
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={["read"]}
        pinnedModelOptions={[]}
        saving={false}
        onSave={onSaveDefault}
        onCancel={vi.fn()}
      />,
    );
    expect(button(defaultContainer, "恢复默认").disabled).toBe(true);
    enter(field<HTMLInputElement>(defaultContainer, "显示名称"), "跟随默认改名");
    act(() => button(defaultContainer, "保存新草稿").click());
    await settle();
    const savedDefaultContent = onSaveDefault.mock.calls[0]?.[0];
    expect(savedDefaultContent?.displayName).toBe("跟随默认改名");
    expect(savedDefaultContent ? "harnessPrompt" in savedDefaultContent : true).toBe(false);
  });

  it("跨配置与工具标签页编辑建议问题、客户端工具 Schema 和 Harness 后保存不丢失任何改动", async () => {
    const api = fixture(true);
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(container, "配置");
    await settle();
    act(() => button(container, "编辑为新草稿").click());
    await settle();

    // 在「配置」标签添加建议问题并修改 Harness。
    act(() => button(container, "+ 添加问题").click());
    const questionInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="建议问题 1"]',
    );
    if (!questionInput) throw new Error("未找到建议问题输入框");
    enter(questionInput, "如何查询工单状态？");

    const harnessTextarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="基础运行规则（Harness Prompt）"]',
    );
    if (!harnessTextarea) throw new Error("未找到 Harness 输入框");
    enter(harnessTextarea, "临时自定义 Harness 规则");

    // 切到「工具与 Skill」标签配置内置工具与客户端工具 Schema。
    clickTab(container, "配置");
    await settle();
    const explicitToolsBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".agent-choice-card"),
    ).find((el) => el.textContent?.includes("显式选择工具"));
    if (!explicitToolsBtn) throw new Error("缺少显式选择工具选项");
    act(() => explicitToolsBtn.click());
    await settle();
    const readToolCheckbox = container.querySelector<HTMLInputElement>(
      '.agent-tool-tile input[type="checkbox"]',
    );
    if (!readToolCheckbox) throw new Error("缺少内置工具勾选框");
    expect(readToolCheckbox.checked).toBe(true);
    act(() => button(container, "+ 添加客户端工具").click());
    const byAria = (label: string) => {
      const el = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `[aria-label="${label}"]`,
      );
      if (!el) throw new Error(`缺少字段：${label}`);
      return el;
    };
    enter(byAria("客户端工具名称"), "query_ticket");
    enter(byAria("客户端工具描述"), "查询工单详情");
    enter(
      byAria("客户端工具参数 Schema"),
      '{"type":"object","properties":{"ticketId":{"type":"string"}}}',
    );

    // 切回「配置」标签验证建议问题仍在，再点「恢复默认」并提交保存。
    clickTab(container, "配置");
    await settle();
    const restoredQuestionInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="建议问题 1"]',
    );
    expect(restoredQuestionInput?.value).toBe("如何查询工单状态？");
    act(() => button(container, "恢复默认").click());
    await settle();
    expect(api.saveAgentRevision).not.toHaveBeenCalled();

    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(api.saveAgentRevision).toHaveBeenCalledTimes(1);
    const saved = api.saveAgentRevision.mock.calls[0]?.[1];
    expect(saved?.content.suggestedQuestions).toEqual(["如何查询工单状态？"]);
    expect("harnessPrompt" in (saved?.content ?? {})).toBe(false);
    expect(saved?.content.tools).toEqual({
      mode: "configured",
      builtinTools: ["read"],
      externalTools: [],
      clientTools: [
        {
          name: "query_ticket",
          description: "查询工单详情",
          inputSchema: { type: "object", properties: { ticketId: { type: "string" } } },
        },
      ],
      toolCallingMode: "native",
    });
  });

  it("有未保存草稿改动时，从版本历史切换编辑入口会先确认，取消保留草稿、确认后才切换", async () => {
    const api = fixture(true);
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(container, "配置");
    await settle();
    act(() => button(container, "编辑为新草稿").click());
    await settle();
    enter(field<HTMLInputElement>(container, "显示名称"), "尚未保存的新草稿名");

    // 切到发布与交付，尝试点击旧版（revision_first）的「编辑为新草稿」。
    clickTab(container, "发布与交付");
    await settle();
    const editButtons = Array.from(container.querySelectorAll("button")).filter(
      (item) => item.textContent?.replace(/\s+/gu, "") === "编辑为新草稿",
    );
    const oldVersionEditButton = editButtons[editButtons.length - 1];
    if (!oldVersionEditButton) throw new Error("未找到旧版编辑按钮");
    act(() => oldVersionEditButton.click());
    await settle();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("放弃当前未保存的草稿改动？");

    // 点击「继续编辑」：切回配置页后未保存改动应完好保留。
    act(() => button(document.body, "继续编辑").click());
    await settle();
    clickTab(container, "配置");
    await settle();
    expect(field<HTMLInputElement>(container, "显示名称").value).toBe("尚未保存的新草稿名");

    // 再次从发布与交付切换并点击「放弃改动并继续」：切换为基于旧版编辑。
    clickTab(container, "发布与交付");
    await settle();
    const editButtonsAgain = Array.from(container.querySelectorAll("button")).filter(
      (item) => item.textContent?.replace(/\s+/gu, "") === "编辑为新草稿",
    );
    act(() => editButtonsAgain[editButtonsAgain.length - 1]?.click());
    await settle();
    act(() => button(document.body, "放弃改动并继续").click());
    await settle();
    expect(field<HTMLInputElement>(container, "显示名称").value).toBe("旧版助手");
  });

  it("大文本版本差异折叠长段未变更上下文并限制渲染行数，支持展开与查看单版全文", async () => {
    const unchangedBlock = Array.from({ length: 30 }, (_, index) => `shared-context-${index + 1}`);
    const baseHarness = [
      ...unchangedBlock,
      "header-base",
      ...Array.from({ length: 260 }, (_, index) => `base-line-${index + 1}`),
    ].join("\n");
    const targetHarness = [
      ...unchangedBlock,
      "header-target",
      ...Array.from({ length: 260 }, (_, index) => `target-line-${index + 1}`),
    ].join("\n");

    const baseRev: AgentRevisionDto = {
      ...previous,
      content: { ...previous.content, harnessPrompt: baseHarness },
    };
    const targetRev: AgentRevisionDto = {
      ...current,
      content: { ...current.content, harnessPrompt: targetHarness },
    };
    const api = fixture(true);
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(targetRev), summary(baseRev)],
    });
    api.readAgentRevision.mockImplementation(async (_id, revisionId) =>
      revisionId === targetRev.id ? targetRev : baseRev,
    );

    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(container, "发布与交付");
    await settle();
    select(field<HTMLSelectElement>(container, "对比版本"), baseRev.id);
    await settle();

    const harnessDiffSection = container.querySelector<HTMLElement>(
      '[aria-label="基础运行规则（Harness Prompt）差异"]',
    );
    if (!harnessDiffSection) throw new Error("未找到 Harness 差异区");
    const initialRows = harnessDiffSection.querySelectorAll(
      ".agent-diff-line, .agent-diff-fold-row",
    );
    expect(initialRows.length).toBeLessThanOrEqual(DEFAULT_DIFF_VISIBLE_LINES);
    expect(harnessDiffSection.textContent).toContain("已折叠");
    expect(container.textContent).toContain("省略");

    // 展开更多差异后仍受限于最大渲染行数上限。
    act(() => button(container, "展开更多差异").click());
    await settle();
    const expandedRows = harnessDiffSection.querySelectorAll(
      ".agent-diff-line, .agent-diff-fold-row",
    );
    expect(expandedRows.length).toBeGreaterThan(DEFAULT_DIFF_VISIBLE_LINES);
    expect(expandedRows.length).toBeLessThanOrEqual(MAX_DIFF_EXPANDED_LINES);
    expect(button(container, "收起差异")).toBeTruthy();

    // 支持切换查看单版全文并返回差异视图。
    act(() => button(container, "查看单版全文").click());
    await settle();
    const fullTextPre = container.querySelector<HTMLElement>(
      '[aria-label="基础运行规则（Harness Prompt）第 2 版全文"]',
    );
    expect(fullTextPre?.textContent).toContain("target-line-260");
    act(() => button(container, "返回差异视图").click());
    await settle();
    expect(
      container.querySelector('[aria-label="基础运行规则（Harness Prompt）差异"]'),
    ).not.toBeNull();
  });

  it("生产路径定期与聚焦重验权限：授权有效时后台重刷不闪烁不丢输入，降权后自动卸载草稿并清除缓存", async () => {
    vi.useFakeTimers();
    const draftRevision: AgentRevisionDto = {
      ...current,
      id: "revision_prod_reauth_draft",
      revision: 3,
      status: "draft",
      digest: "e".repeat(64),
      content: {
        ...current.content,
        displayName: "生产重验草稿助手",
        harnessPrompt: "SECRET_PROD_REAUTH_HARNESS",
      },
    };
    const api = fixture(true);
    const pendingPeriodic = Promise.withResolvers<{
      canRead: boolean;
      canWrite: boolean;
      canPublish: boolean;
    }>();
    let permissionCalls = 0;
    let role: "manager" | "viewer" = "manager";
    api.getAgentAccess.mockImplementation(() => {
      permissionCalls += 1;
      if (permissionCalls === 2) return pendingPeriodic.promise;
      return Promise.resolve({
        canRead: true,
        canWrite: role === "manager",
        canPublish: role === "manager",
      });
    });
    api.listAgentDefinitions.mockImplementation(() =>
      Promise.resolve({
        canManage: role === "manager",
        defaultHarnessPrompt,
        builtinToolLimit: ["read"],
        pinnedModelOptions: [],
        externalToolOptions: [],
        skillOptions: [],
        items: [{ definition, revision: summary(current) }],
      }),
    );
    api.listAgentRevisions.mockImplementation(async () => ({
      definition,
      items: role === "manager" ? [summary(draftRevision), summary(current)] : [summary(current)],
    }));
    api.readAgentRevision.mockImplementation(async (_id, revisionId) =>
      revisionId === draftRevision.id ? draftRevision : current,
    );

    // 显式模拟生产 app.tsx 中全局关闭 refetchOnWindowFocus 的 QueryClient 配置。
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    const flush = async (ms = 0) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };

    try {
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <AgentDefinitionsPage
              api={api}
              evaluationRedesignApi={evaluationFixture()}
              destination={{ kind: "detail", id: definition.id }}
              onOpen={vi.fn()}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await flush(10);
      clickTab(container, "配置");
      await flush(10);
      select(field<HTMLSelectElement>(container, "查看版本"), draftRevision.id);
      await flush(10);
      act(() => button(container, "继续编辑").click());
      await flush(10);

      const nameInput = field<HTMLInputElement>(container, "显示名称");
      enter(nameInput, "生产重验防闪烁输入");
      expect(container.textContent).toContain("SECRET_PROD_REAUTH_HARNESS");

      // 不依赖测试主动 invalidateQueries：推进 15000ms 由生产定期重验自动触发后台重拉并挂起。
      await flush(AGENT_PERMISSION_REAUTHORIZE_INTERVAL_MS);
      expect(api.getAgentAccess).toHaveBeenCalledTimes(2);
      expect(api.listAgentDefinitions).toHaveBeenCalledTimes(1);
      // 挂起期间表单节点保持同一实例且不丢失未保存输入。
      expect(field<HTMLInputElement>(container, "显示名称")).toBe(nameInput);
      expect(nameInput.value).toBe("生产重验防闪烁输入");

      // 定期重验返回仍为管理员：编辑态稳定不闪烁。
      pendingPeriodic.resolve({ canRead: true, canWrite: true, canPublish: true });
      await flush(10);
      expect(field<HTMLInputElement>(container, "显示名称")).toBe(nameInput);
      expect(nameInput.value).toBe("生产重验防闪烁输入");

      // 另一处降权为 viewer 后，当前页面重获焦点即由生产 focus 监听自动触发重验并清场。
      role = "viewer";
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await flush(10);
      expect(api.getAgentAccess).toHaveBeenCalledTimes(3);
      await flush(10);
      expect(api.listAgentDefinitions).toHaveBeenCalledTimes(2);
      expect(container.textContent).not.toContain("SECRET_PROD_REAUTH_HARNESS");
      expect(container.textContent).not.toContain("生产重验防闪烁输入");
      expect(container.textContent).not.toContain("继续编辑");
      expect(container.textContent).not.toContain("评测与门槛");
      const cachedPayloads = queryClient
        .getQueryCache()
        .findAll()
        .map((entry) => JSON.stringify(entry.state.data ?? ""));
      expect(cachedPayloads.some((text) => text.includes("SECRET_PROD_REAUTH_HARNESS"))).toBe(
        false,
      );
    } finally {
      pendingPeriodic.resolve({ canRead: true, canWrite: false, canPublish: false });
      act(() => root.unmount());
      container.remove();
      vi.useRealTimers();
    }
  });

  it("已知草稿返回 404 时立即隐藏当前缓存草稿并复核角色；普通非草稿 404 不误判登出", async () => {
    const draftA: AgentRevisionDto = {
      ...current,
      id: "revision_draft_a",
      revision: 3,
      status: "draft",
      digest: "f".repeat(64),
      content: {
        ...current.content,
        displayName: "缓存草稿 A",
        harnessPrompt: "SECRET_CACHED_DRAFT_A",
      },
    };
    const draftB: AgentRevisionDto = {
      ...draftA,
      id: "revision_draft_b",
      revision: 4,
      content: { ...draftA.content, displayName: "对比草稿 B" },
    };

    const api = fixture(true);
    const recheckAccess = Promise.withResolvers<{
      canRead: boolean;
      canWrite: boolean;
      canPublish: boolean;
    }>();
    let role: "manager" | "viewer" = "manager";
    api.getAgentAccess
      .mockImplementationOnce(async () => ({ canRead: true, canWrite: true, canPublish: true }))
      .mockImplementationOnce(() => recheckAccess.promise);
    api.listAgentDefinitions.mockImplementation(() => {
      return Promise.resolve({
        canManage: role === "manager",
        defaultHarnessPrompt,
        builtinToolLimit: ["read"],
        pinnedModelOptions: [],
        externalToolOptions: [],
        skillOptions: [],
        items: [{ definition, revision: summary(current) }],
      });
    });
    api.listAgentRevisions.mockImplementation(async () => ({
      definition,
      items:
        role === "manager"
          ? [summary(draftB), summary(draftA), summary(current)]
          : [summary(current)],
    }));
    api.readAgentRevision.mockImplementation(async (_id, revisionId) => {
      if (revisionId === draftA.id) return draftA;
      if (revisionId === draftB.id) throw new AdminApiError("版本不存在", 404, false);
      return current;
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <AgentDefinitionsPage
              api={api}
              evaluationRedesignApi={evaluationFixture()}
              destination={{ kind: "detail", id: definition.id, initialRevisionId: draftA.id }}
              onOpen={vi.fn()}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await settle();
      clickTab(container, "发布与交付");
      await settle();
      select(field<HTMLSelectElement>(container, "当前查看"), draftA.id);
      await settle();
      expect(container.textContent).toContain("SECRET_CACHED_DRAFT_A");

      // 对比读取另一已知草稿收到 404：即使角色复核尚未返回，也必须立即隐藏已缓存的草稿 A。
      select(field<HTMLSelectElement>(container, "对比版本"), draftB.id);
      await settle();
      expect(container.textContent).not.toContain("SECRET_CACHED_DRAFT_A");
      expect(api.getAgentAccess).toHaveBeenCalledTimes(2);

      // 角色复核返回降权：稳定切入只读视图且清除草稿缓存。
      role = "viewer";
      recheckAccess.resolve({ canRead: true, canWrite: false, canPublish: false });
      await settle();
      expect(container.textContent).not.toContain("SECRET_CACHED_DRAFT_A");
      expect(container.textContent).not.toContain("编辑为新草稿");
    } finally {
      recheckAccess.resolve({ canRead: true, canWrite: false, canPublish: false });
      act(() => root.unmount());
      container.remove();
    }

    // 普通已发布版本返回 404：不应被误判为登出。
    const ordinaryApi = fixture(true);
    ordinaryApi.readAgentRevision.mockImplementation(async (_id, revisionId) => {
      if (revisionId === previous.id) throw new AdminApiError("历史版本不存在", 404, false);
      return current;
    });
    const ordinaryView = render(
      <AgentDefinitionsPage
        api={ordinaryApi}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(ordinaryView, "发布与交付");
    await settle();
    select(field<HTMLSelectElement>(ordinaryView, "对比版本"), previous.id);
    await settle();
    expect(ordinaryView.textContent).toContain("历史版本不存在");
    expect(ordinaryView.textContent).not.toContain("会话已失效或权限已变更");
  });

  it("有未保存草稿时禁用撤销/发布等基线变更操作并提示请先保存或放弃草稿，离开页面按钮先确认", async () => {
    const api = fixture(true);
    const onOpenEvaluations = vi.fn();
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
        onOpenEvaluations={onOpenEvaluations}
      />,
    );
    await settle();
    clickTab(container, "配置");
    await settle();
    act(() => button(container, "编辑为新草稿").click());
    await settle();

    enter(field<HTMLInputElement>(container, "显示名称"), "保留中的草稿名称");
    const harnessTextarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="基础运行规则（Harness Prompt）"]',
    );
    if (!harnessTextarea) throw new Error("未找到 Harness 输入框");
    enter(harnessTextarea, "保留中的自定义 Harness");

    // 切到概览：脏稿期间基线变更入口（如设为用户端 Agent）必须禁用，保持未保存改动。
    clickTab(container, "配置");
    await settle();
    expect(container.textContent).not.toContain("设置可用范围");

    // 切到发布与交付：撤销按钮在脏稿期间必须禁用并提示「请先保存或放弃草稿」。
    clickTab(container, "发布与交付");
    await settle();
    const revokeButtons = Array.from(container.querySelectorAll("button")).filter(
      (item) => item.textContent?.replace(/\s+/gu, "") === "撤销",
    );
    expect(revokeButtons.length).toBeGreaterThan(0);
    for (const btn of revokeButtons) {
      expect(btn.disabled).toBe(true);
    }
    expect(container.textContent).toContain("请先保存或放弃草稿");

    // 切回配置页：未保存改动完好保留。
    clickTab(container, "配置");
    await settle();
    expect(field<HTMLInputElement>(container, "显示名称").value).toBe("保留中的草稿名称");
    expect(
      container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="基础运行规则（Harness Prompt）"]',
      )?.value,
    ).toBe("保留中的自定义 Harness");

    clickTab(container, "验证");
    await settle();
    act(() => button(container, "全部评测集 ↗").click());
    await settle();
    expect(onOpenEvaluations).not.toHaveBeenCalled();
    act(() => button(document.body, "放弃改动并继续").click());
    await settle();
    expect(onOpenEvaluations).toHaveBeenCalledExactlyOnceWith(definition.id, current.id);
  });

  it("新建 Agent 请求在途时切换会话或降权，迟到的创建响应不得触发新会话路由跳转", async () => {
    const pendingCreate =
      Promise.withResolvers<
        Awaited<ReturnType<AgentDefinitionApiContract["createAgentDefinition"]>>
      >();
    let role: "manager" | "viewer" = "manager";
    const onOpen = vi.fn();
    const api = fixture(true);
    api.getAgentAccess.mockImplementation(async () => ({
      canRead: true,
      canWrite: role === "manager",
      canPublish: role === "manager",
    }));
    api.listAgentDefinitions.mockImplementation(async () => ({
      canManage: role === "manager",
      defaultHarnessPrompt,
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition, revision: summary(current) }],
    }));
    api.createAgentDefinition.mockImplementation(() => pendingCreate.promise);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    try {
      const futureExpiry = new Date(Date.now() + 3_600_000).toISOString();
      storeAdminSession({
        accessToken: "hoox_session_creator_a",
        expiresAt: futureExpiry,
      });
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <AgentDefinitionsPage
              api={api}
              evaluationRedesignApi={evaluationFixture()}
              destination={{ kind: "create" }}
              onOpen={onOpen}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await settle();

      enter(field<HTMLInputElement>(container, "显示名称（必填）"), "待创建的草稿");
      enter(field<HTMLTextAreaElement>(container, "简介（必填）"), "测试迟到创建响应");
      enter(field<HTMLTextAreaElement>(container, "Agent 指令（必填）"), "指令正文");
      act(() => button(container, "保存为第 1 版草稿").click());
      await settle();
      expect(api.createAgentDefinition).toHaveBeenCalledTimes(1);

      // 创建仍在途时切换为另一只读会话。
      role = "viewer";
      act(() => {
        storeAdminSession({
          accessToken: "hoox_session_viewer_c",
          expiresAt: futureExpiry,
        });
      });
      await settle();
      expect(container.textContent).toContain("当前账号只有已发布版本的读取权限");

      // 旧会话创建响应迟到：必须被丢弃，不得调用 onOpen 改变新会话路由。
      await act(async () => {
        pendingCreate.resolve({
          definition: { ...definition, id: "agent_late_created" },
          revision: current,
        });
        await Promise.resolve();
      });
      await settle();
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      pendingCreate.resolve({ definition, revision: current });
      act(() => root.unmount());
      container.remove();
      storeAdminSession(undefined);
    }
  });

  it("周期复核遇到 503 临时失败时保留编辑器与草稿、提示正在重新连接并暂禁写入，恢复后可正常保存", async () => {
    vi.useFakeTimers();
    let mode: "ok" | "503" | "403" = "ok";
    const api = fixture(true);
    api.getAgentAccess.mockImplementation(async () => {
      if (mode === "503") throw new AdminApiError("服务暂时不可用", 503, true);
      if (mode === "403") throw new AdminApiError("无权访问", 403, false);
      return { canRead: true, canWrite: true, canPublish: true };
    });
    api.listAgentDefinitions.mockImplementation(async () => {
      if (mode === "503") throw new AdminApiError("服务暂时不可用", 503, true);
      if (mode === "403") throw new AdminApiError("无权访问", 403, false);
      return {
        canManage: true,
        defaultHarnessPrompt,
        builtinToolLimit: ["read"],
        pinnedModelOptions: [],
        externalToolOptions: [],
        skillOptions: [],
        items: [{ definition, revision: summary(current) }],
      };
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    const flush = async (ms = 0) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };

    try {
      act(() =>
        root.render(
          <QueryClientProvider client={queryClient}>
            <AgentDefinitionsPage
              api={api}
              evaluationRedesignApi={evaluationFixture()}
              destination={{ kind: "detail", id: definition.id }}
              onOpen={vi.fn()}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        ),
      );
      await flush(10);
      clickTab(container, "配置");
      await flush(10);
      act(() => button(container, "编辑为新草稿").click());
      await flush(10);

      const nameInput = field<HTMLInputElement>(container, "显示名称");
      enter(nameInput, "断网不丢的草稿名称");
      const harnessInput = container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="基础运行规则（Harness Prompt）"]',
      );
      if (!harnessInput) throw new Error("未找到 Harness 输入框");
      enter(harnessInput, "断网不丢的自定义 Harness");

      // 周期复核遇到 503：保留同一编辑器 DOM 与草稿内容，提示正在重新连接并禁用保存。
      mode = "503";
      await flush(AGENT_PERMISSION_REAUTHORIZE_INTERVAL_MS);
      expect(container.textContent).toContain("正在重新连接");
      expect(field<HTMLInputElement>(container, "显示名称")).toBe(nameInput);
      expect(nameInput.value).toBe("断网不丢的草稿名称");
      expect(harnessInput.value).toBe("断网不丢的自定义 Harness");
      expect(button(container, "保存新草稿").disabled).toBe(true);
      const failedReviewCount = api.getAgentAccess.mock.calls.length;
      const agentListCalls = api.listAgentDefinitions.mock.calls.length;
      await flush(AGENT_PERMISSION_REAUTHORIZE_INTERVAL_MS);
      expect(api.getAgentAccess).toHaveBeenCalledTimes(failedReviewCount);
      expect(api.listAgentDefinitions).toHaveBeenCalledTimes(agentListCalls);
      await flush(AGENT_PERMISSION_REAUTHORIZE_INTERVAL_MS);
      expect(api.getAgentAccess).toHaveBeenCalledTimes(failedReviewCount + 1);
      expect(api.listAgentDefinitions).toHaveBeenCalledTimes(agentListCalls);

      // 重连恢复后：提示消失、保存按钮恢复可用且可提交保留的草稿。
      mode = "ok";
      act(() => button(container, "立即重连").click());
      await flush(10);
      expect(container.textContent).not.toContain("正在重新连接");
      expect(field<HTMLInputElement>(container, "显示名称")).toBe(nameInput);
      expect(button(container, "保存新草稿").disabled).toBe(false);

      // 若后续明确返回 403 失权：立即卸载编辑器并清除正文。
      mode = "403";
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await flush(10);
      expect(container.textContent).toContain("会话已失效或权限已变更");
      expect(container.textContent).not.toContain("断网不丢的草稿名称");
      expect(container.querySelector("textarea")).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
      vi.useRealTimers();
    }
  });

  it("已打开的 YAML 导入弹窗在权限待复核和 503 时拒绝提交，重连后保留已校验输入", async () => {
    const api = fixture(true);
    const view = render(
      <AgentDefinitionsPage
        api={api}
        destination={{ kind: "list" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    await openYamlImport(view);
    const yaml = document.body.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Agent YAML 配置"]',
    );
    if (!yaml) throw new Error("未呈现 Agent YAML 配置输入框");
    enter(yaml, "schemaVersion: 1");
    act(() => button(document.body, "校验配置").click());
    await settle();

    const confirm = button(document.body, "确认导入为草稿");
    const pending = Promise.withResolvers<{
      canRead: boolean;
      canWrite: boolean;
      canPublish: boolean;
    }>();
    api.getAgentAccess.mockImplementationOnce(() => pending.promise);
    act(() => {
      window.dispatchEvent(new Event("focus"));
      expect(confirm.disabled).toBe(false);
      confirm.click();
    });
    await settle();
    expect(api.importAgentConfiguration).not.toHaveBeenCalled();
    expect(confirm.disabled).toBe(true);
    await act(async () => pending.reject(new AdminApiError("临时不可用", 503, true)));
    await assertReconnectAndSubmit(view, confirm, () => {
      expect(yaml.value).toBe("schemaVersion: 1");
      expect(button(document.body, "取消").disabled).toBe(false);
      expect(api.importAgentConfiguration).not.toHaveBeenCalled();
    });
    expect(api.importAgentConfiguration).toHaveBeenCalledExactlyOnceWith(
      "schemaVersion: 1",
      undefined,
      undefined,
    );
  });

  it("CLI 发布链接只在明确确认后提交已上线版本", async () => {
    const confirm = vi.fn(async () => definition);
    const close = vi.fn();
    const api = {
      ...fixture(true),
      readCliAgentPublication: vi.fn(async () => ({
        id: "req_example",
        definitionId: definition.id,
        currentVersion: 2,
        targetVersion: 3,
        displayName: "市政服务指南",
        expiresAt: timestamp,
      })),
      confirmCliAgentPublication: confirm,
    };
    render(
      <AgentDefinitionsPage
        api={api}
        destination={{
          kind: "detail",
          id: definition.id,
          cliPublication: { id: "req_example", close },
        }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await waitForAssertion(() => {
      expect(document.body.textContent).toContain(
        "把用户端的「市政服务指南」从第 2 版切换到第 3 版",
      );
    });
    expect(confirm).not.toHaveBeenCalled();
    act(() => button(document.body, "确认").click());
    await waitForAssertion(() => {
      expect(confirm).toHaveBeenCalledExactlyOnceWith(definition.id, "req_example");
      expect(close).toHaveBeenCalledOnce();
    });
  });

  it.each([
    [{ unavailable: "expired" as const }, "确认链接已超过 15 分钟有效期"],
    [{ unavailable: "changed" as const }, "这次请求不能再确认"],
    [undefined, "只能由发起它的管理员确认"],
  ])("CLI 发布链接失效（%j）时说明原因且不可确认", async (state, message) => {
    const api = {
      ...fixture(true),
      readCliAgentPublication: vi.fn(async () => {
        if (state === undefined) throw new AdminApiError("not found", 404, false);
        return {
          id: "req_example",
          definitionId: definition.id,
          currentVersion: 2,
          targetVersion: 3,
          displayName: "市政服务指南",
          expiresAt: timestamp,
          ...state,
        };
      }),
      confirmCliAgentPublication: vi.fn(async () => definition),
    };
    render(
      <AgentDefinitionsPage
        api={api}
        destination={{
          kind: "detail",
          id: definition.id,
          cliPublication: { id: "req_example", close: vi.fn() },
        }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await waitForAssertion(() => expect(document.body.textContent).toContain(message));
    expect(button(document.body, "确认").disabled).toBe(true);
  });

  it("交给 CLI 管理前按用户端绑定状态告知 CLI 发布何时生效", async () => {
    const update = vi.fn(async () => definition);
    const api = {
      ...fixture(true),
      readAgentCliOwnership: vi.fn(async () => ({ access: "unassigned" as const })),
      setAgentCliOwnership: update,
    };
    const view = render(
      <AgentDefinitionsPage
        api={api}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await waitForAssertion(() => expect(button(view, "交给我的 CLI 管理")).toBeTruthy());
    act(() => button(view, "交给我的 CLI 管理").click());
    await waitForAssertion(() => {
      // 这里读不到用户端设置，两种情况都要说明。
      expect(document.body.textContent).toContain(
        "如果此 Agent 正在用户端使用，CLI 发布或回滚需要你在后台确认后才生效",
      );
      expect(update).not.toHaveBeenCalled();
    });
  });

  it.each([
    { open: "停用 Agent", confirm: "确认停用", action: "deactivateAgentDefinition" },
    { open: "撤销", confirm: "确认撤销", action: "revokeAgentRevision" },
    { open: "发布第 3 版", confirm: "确认发布", action: "publishRevision" },
  ] as const)(
    "已打开的$open入口在 503 时锁住提交，重连后可继续",
    async ({ open, confirm, action }) => {
      const api = fixture(true);
      const evaluation = evaluationFixture();
      const draft = {
        ...current,
        id: "revision_for_reconnect",
        revision: 3,
        status: "draft",
      } as const;
      api.listAgentRevisions.mockResolvedValue({
        definition,
        items: [summary(draft), summary(current)],
      });
      const view = render(
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={evaluation}
          destination={{ kind: "detail", id: definition.id }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      await settle();
      if (action !== "publishRevision") clickTab(view, "发布与交付");
      await settle();
      act(() => button(view, open).click());
      await settle();
      const scope = document.body;
      if (action === "revokeAgentRevision") {
        enter(field<HTMLTextAreaElement>(scope, "撤销原因"), "恢复后仍保留的原因");
      }
      const submit = button(scope, confirm);
      expect(submit.disabled).toBe(false);
      const write = action === "publishRevision" ? evaluation.publishRevision : api[action];
      await failAccessReview(api);
      await assertReconnectAndSubmit(view, submit, () => {
        expect(button(scope, "取消").disabled).toBe(false);
        expect(write).not.toHaveBeenCalled();
        if (action === "revokeAgentRevision") {
          expect(field<HTMLTextAreaElement>(scope, "撤销原因").value).toBe("恢复后仍保留的原因");
        }
      });
      expect(write).toHaveBeenCalledTimes(1);
    },
  );

  it("挂起的权限响应体有期限，连续失败退避且成功后重置，保留已打开的紧急撤销", async () => {
    vi.useFakeTimers();
    try {
      const api = fixture(true);
      const permissions = { canRead: true, canWrite: true, canPublish: true };
      const lateBody = Promise.withResolvers<{ data: typeof permissions }>();
      const hangingResponse = Response.json({ data: permissions });
      const readBody = vi.spyOn(hangingResponse, "json").mockReturnValue(lateBody.promise);
      const fetcher = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => Response.json({ data: permissions }))
        .mockResolvedValueOnce(Response.json({ data: permissions }))
        .mockResolvedValueOnce(hangingResponse)
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(Response.json({ data: permissions }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      const control = new AdminControlApi(fetcher, undefined, undefined, () => undefined);
      api.getAgentAccess.mockImplementation((signal) => control.getAgentAccess(signal));
      const view = render(
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={evaluationFixture()}
          destination={{ kind: "detail", id: definition.id }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      await advanceAgentTimers(20);
      clickTab(view, "发布与交付");
      await advanceAgentTimers(20);
      act(() => button(view, "撤销").click());
      await advanceAgentTimers(20);
      const reason = field<HTMLTextAreaElement>(document.body, "撤销原因");
      enter(reason, "等待后台恢复的撤销原因");
      const submit = button(document.body, "确认撤销");
      expect(submit.disabled).toBe(false);

      act(() => window.dispatchEvent(new Event("focus")));
      await advanceAgentTimers(AGENT_REQUIRED_READ_TIMEOUT_MS - 1);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(readBody).toHaveBeenCalledOnce();
      const signal = fetcher.mock.calls[1]?.[1]?.signal;
      if (!signal) throw new Error("权限探针未传入取消信号");
      expect(signal.aborted).toBe(false);
      expect(submit.disabled).toBe(true);
      expect(view.textContent).not.toContain("权限复核暂时失败");

      await advanceAgentTimers(20);
      expect(signal.aborted).toBe(true);
      expect(view.textContent).toContain("权限复核暂时失败");
      expect(reason.value).toBe("等待后台恢复的撤销原因");
      await act(async () => lateBody.resolve({ data: permissions }));
      await advanceAgentTimers(29_000);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(submit.disabled).toBe(true);
      act(() => submit.click());
      expect(api.revokeAgentRevision).not.toHaveBeenCalled();

      await advanceAgentTimers(1_000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      await advanceAgentTimers(59_000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      await advanceAgentTimers(1_000);
      expect(fetcher).toHaveBeenCalledTimes(4);
      expect(submit.disabled).toBe(false);
      expect(fetcher.mock.calls[3]?.[1]?.signal).not.toBe(signal);
      expect(reason.value).toBe("等待后台恢复的撤销原因");

      await advanceAgentTimers(15_000);
      expect(fetcher).toHaveBeenCalledTimes(5);
      expect(submit.disabled).toBe(true);
      await advanceAgentTimers(29_000);
      expect(fetcher).toHaveBeenCalledTimes(5);
      await advanceAgentTimers(1_000);
      expect(fetcher).toHaveBeenCalledTimes(6);
      expect(submit.disabled).toBe(false);
      act(() => submit.click());
      await advanceAgentTimers(20);
      expect(api.revokeAgentRevision).toHaveBeenCalledExactlyOnceWith(definition.id, current.id, {
        expectedGeneration: definition.generation,
        reason: "等待后台恢复的撤销原因",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("写后基线悬挂时有界断开，退避读到新基线后不等待版本正文或门槛预检即可紧急撤销", async () => {
    vi.useFakeTimers();
    try {
      const api = fixture(true);
      const evaluation = evaluationFixture();
      const draft = {
        ...current,
        id: "revision_baseline_draft",
        revision: 3,
        status: "draft",
      } as const;
      const baseline = { definition, items: [summary(draft), summary(current), summary(previous)] };
      const updated = {
        ...definition,
        status: "disabled" as const,
        generation: definition.generation + 1,
      };
      const lateHistory = Promise.withResolvers<Response>();
      const fetchHistory = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ data: baseline }))
        .mockReturnValueOnce(lateHistory.promise)
        .mockImplementation(async () =>
          Response.json({ data: { ...baseline, definition: updated } }),
        );
      const control = new AdminControlApi(fetchHistory, undefined, undefined, () => undefined);
      api.listAgentRevisions.mockImplementation((id, signal) =>
        control.listAgentRevisions(id, signal),
      );
      api.deactivateAgentDefinition.mockResolvedValue(updated);
      const view = render(
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={evaluation}
          destination={{ kind: "detail", id: definition.id }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      await advanceAgentTimers(20);
      clickTab(view, "发布与交付");
      select(field<HTMLSelectElement>(view, "对比版本"), previous.id);
      await advanceAgentTimers(20);
      const comparison = Promise.withResolvers<AgentRevisionDto>();
      const pendingSuites =
        Promise.withResolvers<Awaited<ReturnType<typeof evaluation.listSuites>>>();
      api.readAgentRevision.mockImplementation(async (_id, revisionId) =>
        revisionId === previous.id ? comparison.promise : current,
      );
      vi.mocked(evaluation.listSuites).mockReturnValue(pendingSuites.promise);
      vi.mocked(evaluation.listSuites).mockClear();
      api.readAgentRevision.mockClear();

      clickTab(view, "发布与交付");
      act(() => button(view, "停用 Agent").click());
      await advanceAgentTimers(20);
      act(() => button(document.body, "确认停用").click());
      await advanceAgentTimers(20);
      const revoke = button(view, "撤销");
      expect(api.deactivateAgentDefinition).toHaveBeenCalledOnce();
      expect(fetchHistory).toHaveBeenCalledTimes(2);
      expect(fetchHistory.mock.calls[1]?.[0]).toBe(
        `/v1/admin/control/agent-definitions/${definition.id}/revisions`,
      );
      const signal = fetchHistory.mock.calls[1]?.[1]?.signal;
      if (!signal) throw new Error("版本历史读取未传入取消信号");
      expect(signal.aborted).toBe(false);
      expect(revoke.disabled).toBe(true);

      await advanceAgentTimers(AGENT_REQUIRED_READ_TIMEOUT_MS);
      expect(signal.aborted).toBe(true);
      expect(view.textContent).toContain("版本历史刷新暂时失败");
      expect(view.textContent).toContain("已停用。正在执行的运行不受停用影响。");
      expect(revoke.disabled).toBe(true);
      expect(api.readAgentRevision).toHaveBeenCalledWith(definition.id, previous.id);
      await act(async () => lateHistory.resolve(Response.json({ data: baseline })));
      await advanceAgentTimers(29_000);
      expect(fetchHistory).toHaveBeenCalledTimes(2);
      expect(revoke.disabled).toBe(true);
      await advanceAgentTimers(1_000);
      expect(fetchHistory).toHaveBeenCalledTimes(3);
      expect(fetchHistory.mock.calls[2]?.[1]?.signal).not.toBe(signal);
      expect(view.textContent).not.toContain("版本历史刷新暂时失败");
      expect(revoke.disabled).toBe(false);

      act(() => revoke.click());
      await advanceAgentTimers(20);
      enter(field<HTMLTextAreaElement>(document.body, "撤销原因"), "必要读取已恢复");
      act(() => button(document.body, "确认撤销").click());
      await advanceAgentTimers(20);
      expect(api.revokeAgentRevision).toHaveBeenCalledExactlyOnceWith(definition.id, current.id, {
        expectedGeneration: updated.generation,
        reason: "必要读取已恢复",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("基线停用操作在临时断开时保留；保存及基线刷新完成前不能开启草稿编辑", async () => {
    const api = fixture(true);
    const evaluation = evaluationFixture();
    const updated =
      Promise.withResolvers<Awaited<ReturnType<typeof api.deactivateAgentDefinition>>>();
    const history = Promise.withResolvers<Awaited<ReturnType<typeof api.listAgentRevisions>>>();
    api.deactivateAgentDefinition.mockReturnValueOnce(updated.promise);
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluation}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(view, "发布与交付");
    act(() => button(view, "停用 Agent").click());
    await settle();
    const confirm = button(document.body, "确认停用");
    await failAccessReview(api);
    await assertReconnectAndSubmit(view, confirm, () => {
      expect(api.deactivateAgentDefinition).not.toHaveBeenCalled();
    });
    expect(api.deactivateAgentDefinition).toHaveBeenCalledExactlyOnceWith(definition.id, {
      expectedGeneration: definition.generation,
    });

    const edit = button(view, "编辑为新草稿");
    expect(edit.disabled).toBe(true);
    api.listAgentRevisions.mockReturnValueOnce(history.promise);
    const generation = definition.generation + 1;
    await act(async () => updated.resolve({ ...definition, status: "disabled", generation }));
    await settle();
    expect(edit.disabled).toBe(true);
    await act(async () =>
      history.resolve({
        definition: { ...definition, status: "disabled", generation },
        items: [summary(current)],
      }),
    );
    await settle();
    expect(edit.disabled).toBe(false);
    act(() => edit.click());
    await settle();
    enter(field<HTMLInputElement>(view, "显示名称"), "基于更新完毕的基线");
    act(() => button(view, "保存新草稿").click());
    await settle();
    expect(api.saveAgentRevision).toHaveBeenCalledExactlyOnceWith(
      definition.id,
      expect.objectContaining({ expectedGeneration: generation }),
    );
  });

  it("跨标签的脏草稿禁止修改基线操作，且可以用原基线保存草稿", async () => {
    const api = fixture(true);
    const evaluation = evaluationFixture();
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluation}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    act(() => button(view, "编辑为新草稿").click());
    await settle();
    enter(field<HTMLInputElement>(view, "显示名称"), "尚未保存的名称");
    clickTab(view, "发布与交付");
    await settle();
    const republishBtn = button(view, "发布此版本");
    expect(republishBtn.disabled).toBe(true);
    expect(view.textContent).toContain("请先保存或放弃草稿");
    act(() => republishBtn.click());
    await settle();
    expect(evaluation.publishRevision).not.toHaveBeenCalled();
    clickTab(view, "配置");
    await settle();
    act(() => button(view, "保存新草稿").click());
    await settle();
    expect(api.saveAgentRevision).toHaveBeenCalledExactlyOnceWith(
      definition.id,
      expect.objectContaining({
        expectedGeneration: definition.generation,
        content: expect.objectContaining({ displayName: "尚未保存的名称" }),
      }),
    );
  });

  it("同一已知草稿连续两次独立 404，均在 React 提交前中止旧 YAML 且不交付 Blob", async () => {
    const draftA: AgentRevisionDto = {
      ...current,
      id: "revision_export_draft_a",
      revision: 3,
      status: "draft",
      digest: "e".repeat(64),
      content: {
        ...current.content,
        displayName: "待导出草稿 A",
        harnessPrompt: "SECRET_EXPORT_DRAFT_A",
      },
    };
    const draftB: AgentRevisionDto = {
      ...draftA,
      id: "revision_export_draft_b",
      revision: 4,
      content: { ...draftA.content, displayName: "触发 404 草稿 B" },
    };

    const api = fixture(true);
    const round = (canManage: boolean) => ({
      canManage,
      recheck: Promise.withResolvers<{
        canRead: boolean;
        canWrite: boolean;
        canPublish: boolean;
      }>(),
      read: Promise.withResolvers<AgentRevisionDto>(),
      yaml: Promise.withResolvers<string>(),
    });
    const rounds = [round(true), round(false)] as const;
    api.getAgentAccess
      .mockResolvedValueOnce({ canRead: true, canWrite: true, canPublish: true })
      .mockReturnValueOnce(rounds[0].recheck.promise)
      .mockReturnValueOnce(rounds[1].recheck.promise);
    let draftBReads = 0;
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(draftB), summary(draftA), summary(current)],
    });
    api.readAgentRevision.mockImplementation(async (_id, revisionId) => {
      if (revisionId === draftA.id) return draftA;
      if (revisionId === draftB.id) {
        const next = rounds[draftBReads++];
        if (!next) throw new Error("草稿 B 读取次数超出预期");
        return next.read.promise;
      }
      return current;
    });
    api.exportAgentConfiguration
      .mockReturnValueOnce(rounds[0].yaml.promise)
      .mockReturnValueOnce(rounds[1].yaml.promise);

    const createObjectUrlSpy = vi.fn(() => "blob:late-yaml");
    const revokeObjectUrlSpy = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: createObjectUrlSpy,
      revokeObjectURL: revokeObjectUrlSpy,
    });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );

    try {
      await settle();
      clickTab(container, "发布与交付");
      await settle();
      select(field<HTMLSelectElement>(container, "当前查看"), draftA.id);
      await settle();
      expect(container.textContent).toContain("SECRET_EXPORT_DRAFT_A");

      for (const [index, { recheck, read, yaml, canManage }] of rounds.entries()) {
        act(() => button(container, "导出此版本 YAML").click());
        await settle();
        expect(api.exportAgentConfiguration).toHaveBeenCalledTimes(index + 1);

        select(field<HTMLSelectElement>(container, "对比版本"), draftB.id);
        // read.promise 故意保持挂起，避免 settle 等待满 1000ms 超时预算。
        await waitForAssertion(() => expect(draftBReads).toBe(index + 1));
        const signal = api.exportAgentConfiguration.mock.calls[index]?.[2];
        if (!signal) throw new Error("导出没有传入 AbortSignal");
        expect(signal.aborted).toBe(false);
        expect(api.getAgentAccess).toHaveBeenCalledTimes(index + 1);
        const beforeCommit = vi.fn(() => {
          const oldButton = button(container, "导出此版本 YAML");
          const oldView = {
            draftVisible: container.textContent?.includes("SECRET_EXPORT_DRAFT_A"),
            disabled: oldButton.disabled,
          };
          oldButton.click();
          return oldView;
        });
        signal.addEventListener("abort", beforeCommit, { once: true });

        await act(async () => {
          read.reject(new AdminApiError("草稿不存在", 404, false));
          yaml.resolve("schemaVersion: 1\nharnessPrompt: SECRET_EXPORT_DRAFT_A\n");
        });
        // recheck.promise 故意保持挂起，直接等待中止、复核发起与隐藏草稿的明确信号。
        await waitForAssertion(() => {
          expect(signal.aborted).toBe(true);
          expect(api.getAgentAccess).toHaveBeenCalledTimes(index + 2);
          expect(container.textContent).not.toContain("SECRET_EXPORT_DRAFT_A");
        });
        expect(beforeCommit.mock.results[0]?.value).toEqual({
          draftVisible: true,
          disabled: false,
        });
        expect(api.exportAgentConfiguration).toHaveBeenCalledTimes(index + 1);
        expect(createObjectUrlSpy).not.toHaveBeenCalled();
        expect(anchorClickSpy).not.toHaveBeenCalled();

        await act(async () =>
          recheck.resolve({ canRead: true, canWrite: canManage, canPublish: canManage }),
        );
        await settle();
        if (canManage) {
          expect(container.textContent).toContain("SECRET_EXPORT_DRAFT_A");
          expect(button(container, "导出此版本 YAML").disabled).toBe(false);
          // 权限已复核，但没有任何成功读取 B 的请求；重新选择 B 触发独立读取。
          select(field<HTMLSelectElement>(container, "对比版本"), "");
          await settle();
        }
      }
      expect(container.textContent).not.toContain("SECRET_EXPORT_DRAFT_A");
    } finally {
      for (const { recheck, read, yaml } of rounds) {
        recheck.resolve({ canRead: true, canWrite: false, canPublish: false });
        read.resolve(draftB);
        yaml.resolve("");
      }
    }
  });

  it("名单已取样但查询仍在结算时，草稿 404 合并到旧复核也会立即补发新复核", async () => {
    const api = fixture(true);
    const sampled = Promise.withResolvers<{
      canRead: boolean;
      canWrite: boolean;
      canPublish: boolean;
    }>();
    const newReview = Promise.withResolvers<{
      canRead: boolean;
      canWrite: boolean;
      canPublish: boolean;
    }>();
    api.getAgentAccess
      .mockResolvedValueOnce({ canRead: true, canWrite: true, canPublish: true })
      .mockReturnValueOnce(sampled.promise)
      .mockReturnValueOnce(newReview.promise);
    const draft = {
      ...current,
      id: "revision_review_boundary",
      revision: 3,
      status: "draft",
    } as const;
    const revision = Promise.withResolvers<AgentRevisionDto>();
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(draft), summary(current)],
    });
    api.readAgentRevision.mockImplementation((_id, revisionId) =>
      revisionId === draft.id ? revision.promise : Promise.resolve(current),
    );
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(view, "发布与交付");
    select(field<HTMLSelectElement>(view, "对比版本"), draft.id);
    // revision / sampled / newReview 依次故意挂起，按明确调用与 UI 禁用信号等待，避免 settle 每次空等 1000ms。
    await waitForAssertion(() =>
      expect(api.readAgentRevision).toHaveBeenCalledWith(definition.id, draft.id),
    );
    act(() => window.dispatchEvent(new Event("focus")));
    await waitForAssertion(() => expect(api.getAgentAccess).toHaveBeenCalledTimes(2));

    await act(async () => {
      sampled.resolve({ canRead: true, canWrite: true, canPublish: true });
      await Promise.resolve();
      revision.reject(new AdminApiError("草稿不存在", 404, false));
    });
    await waitForAssertion(() => {
      expect(api.getAgentAccess).toHaveBeenCalledTimes(3);
      expect(button(view, "编辑为新草稿").disabled).toBe(true);
    });
    await act(async () => newReview.resolve({ canRead: true, canWrite: true, canPublish: true }));
    await settle();
    expect(button(view, "编辑为新草稿").disabled).toBe(false);
  });

  it("已确认 Agent 管理权也不能绕过评测集单独的 canLaunch 检查", async () => {
    const api = fixture(true);
    const evaluation = inlineEvaluationFixture();
    const client = new QueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={evaluation}
          destination={{ kind: "detail", id: definition.id }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await settle();
    clickTab(view, "验证");
    await settle();
    const launchBtn = button(view, "发起评测");
    const suiteQuery = client
      .getQueryCache()
      .findAll()
      .find(({ queryKey }) => queryKey[2] === "inline-eval-suite");
    if (!suiteQuery) throw new Error("未读取评测集权限");
    act(() => {
      client.setQueryData(suiteQuery.queryKey, {
        suiteId: "suite_default",
        name: "客服工单回归",
        description: "验证工单分流与工具调用",
        status: "active",
        contentVersion: 3,
        caseCount: 4,
        reviewer: null,
        createdAt: "2026-11-30T10:00:00.000Z",
        updatedAt: "2026-11-30T10:00:00.000Z",
        permissions: {
          canEdit: false,
          canLaunch: false,
          canArchive: false,
          canExport: false,
        },
      });
      expect(launchBtn.disabled).toBe(false);
      launchBtn.click();
    });
    await settle();
    expect(evaluation.launchBatches).not.toHaveBeenCalled();
    expect(view.textContent).toContain("当前账号没有发起该评测集运行的权限");
  });

  it("复核确认后旧下载世代仍无效，只有新发起的 YAML 请求可以交付", async () => {
    const api = fixture(true);
    const oldExport = Promise.withResolvers<string>();
    api.exportAgentConfiguration.mockReturnValueOnce(oldExport.promise);
    const createObjectURL = vi.fn(() => "blob:current-yaml");
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    clickTab(view, "发布与交付");
    await settle();
    const download = button(view, "导出此版本 YAML");
    act(() => download.click());
    expect(api.exportAgentConfiguration).toHaveBeenCalledTimes(1);
    act(() => window.dispatchEvent(new Event("focus")));
    await settle();
    expect(download.disabled).toBe(false);
    expect(api.exportAgentConfiguration.mock.calls[0]?.[2]?.aborted).toBe(true);
    await act(async () => oldExport.resolve("schemaVersion: 1\n"));
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    act(() => download.click());
    await settle();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("同一令牌下新建 Agent 后复核首次发现降权（canManage: false）或 403，均不得触发路由跳转", async () => {
    // 场景一：同一令牌，创建后复核首次返回 canManage: false。
    const onOpenDowngraded = vi.fn();
    const downgradeApi = fixture(true);
    const beforeCreation = Promise.withResolvers<{
      canRead: boolean;
      canWrite: boolean;
      canPublish: boolean;
    }>();
    const creation =
      Promise.withResolvers<Awaited<ReturnType<typeof downgradeApi.createAgentDefinition>>>();
    const manageList = await downgradeApi.listAgentDefinitions();
    let permissionCalls = 0;
    downgradeApi.getAgentAccess.mockImplementation(async () => {
      permissionCalls += 1;
      if (permissionCalls === 2) return beforeCreation.promise;
      const canWrite = permissionCalls < 3;
      return { canRead: true, canWrite, canPublish: canWrite };
    });
    downgradeApi.listAgentDefinitions.mockClear();
    let downgradeCalls = 0;
    downgradeApi.listAgentDefinitions.mockImplementation(() => {
      downgradeCalls += 1;
      return Promise.resolve({ ...manageList, canManage: downgradeCalls === 1 });
    });
    downgradeApi.createAgentDefinition.mockReturnValueOnce(creation.promise);

    const futureExpiry = new Date(Date.now() + 3_600_000).toISOString();
    try {
      act(() =>
        storeAdminSession({
          accessToken: "hoox_session_same_token_create",
          expiresAt: futureExpiry,
        }),
      );
      const container = render(
        <AgentDefinitionsPage
          api={downgradeApi}
          evaluationRedesignApi={evaluationFixture()}
          destination={{ kind: "create" }}
          onOpen={onOpenDowngraded}
          onBack={vi.fn()}
        />,
      );
      await settle();
      enter(field<HTMLInputElement>(container, "显示名称（必填）"), "同令牌降权测试");
      enter(field<HTMLTextAreaElement>(container, "简介（必填）"), "验证复核实际返回值门禁");
      enter(field<HTMLTextAreaElement>(container, "Agent 指令（必填）"), "指令正文");
      act(() => button(container, "保存为第 1 版草稿").click());
      await settle();
      expect(downgradeApi.createAgentDefinition).toHaveBeenCalledTimes(1);
      act(() => window.dispatchEvent(new Event("focus")));
      await settle();
      expect(downgradeApi.getAgentAccess).toHaveBeenCalledTimes(2);
      await act(async () =>
        creation.resolve({
          definition: { ...definition, id: "agent_same_token_downgraded" },
          revision: current,
        }),
      );
      await settle();
      expect(downgradeApi.getAgentAccess).toHaveBeenCalledTimes(3);
      await act(async () =>
        beforeCreation.resolve({ canRead: true, canWrite: true, canPublish: true }),
      );
      await settle();
      expect(onOpenDowngraded).not.toHaveBeenCalled();
      expect(container.textContent).toContain("当前账号只有已发布版本的读取权限");

      // 场景二：同一令牌，创建后复核返回 403 失权（不得被 invalidateQueries 吞掉而错误跳转）。
      const onOpenForbidden = vi.fn();
      const forbiddenApi = fixture(true);
      let forbiddenPermissionChecks = 0;
      forbiddenApi.getAgentAccess.mockImplementation(async () => {
        forbiddenPermissionChecks += 1;
        if (forbiddenPermissionChecks > 1) throw new AdminApiError("禁止访问", 403, false);
        return { canRead: true, canWrite: true, canPublish: true };
      });
      forbiddenApi.createAgentDefinition.mockResolvedValue({
        definition: { ...definition, id: "agent_same_token_forbidden" },
        revision: current,
      });
      const forbiddenContainer = render(
        <AgentDefinitionsPage
          api={forbiddenApi}
          evaluationRedesignApi={evaluationFixture()}
          destination={{ kind: "create" }}
          onOpen={onOpenForbidden}
          onBack={vi.fn()}
        />,
      );
      await settle();
      enter(field<HTMLInputElement>(forbiddenContainer, "显示名称（必填）"), "同令牌 403 测试");
      enter(field<HTMLTextAreaElement>(forbiddenContainer, "简介（必填）"), "验证 403 不跳转");
      enter(field<HTMLTextAreaElement>(forbiddenContainer, "Agent 指令（必填）"), "指令正文");
      act(() => button(forbiddenContainer, "保存为第 1 版草稿").click());
      await settle();
      expect(forbiddenApi.createAgentDefinition).toHaveBeenCalledTimes(1);
      expect(onOpenForbidden).not.toHaveBeenCalled();
      expect(forbiddenContainer.textContent).toContain("会话已失效或权限已变更");
    } finally {
      await act(async () => storeAdminSession(undefined));
    }
  });

  it("发布成功后展示工作台直达横幅；早于线上版本的旧草稿收起并标「已被取代」，不出现催发布横幅但仍允许发布", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const publishedV2: AgentRevisionDto = {
      ...current,
      id: "arev_pub_2",
      revision: 2,
      status: "published",
      createdBy: "usr_01955555-aaaa-7bbb-8ccc-1234567890ab",
      createdByDisplayName: "林晓",
    } as AgentRevisionDto;
    const supersededV1: AgentRevisionDto = {
      ...current,
      id: "arev_old_1",
      revision: 1,
      status: "draft",
      createdBy: "usr_01955555-ffff-7eee-8ddd-000000000001",
    };
    const pubDefinition: AgentDefinitionDto = {
      ...definition,
      status: "published",
      currentRevisionId: publishedV2.id,
    };
    api.listAgentDefinitions.mockResolvedValue({
      canManage: true,
      defaultHarnessPrompt,
      builtinToolLimit: ["read", "write"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition: pubDefinition, revision: summary(publishedV2) }],
    });
    api.listAgentRevisions.mockResolvedValue({
      definition: pubDefinition,
      items: [summary(publishedV2), summary(supersededV1)],
    });
    api.readAgentRevision.mockImplementation(async (_id, revisionId) =>
      revisionId === supersededV1.id ? supersededV1 : publishedV2,
    );
    evalApi.publishRevision = vi.fn(async () => ({
      ...pubDefinition,
      currentRevisionId: supersededV1.id,
    }));

    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: pubDefinition.id }}
        userAppSettings={{
          enabled: true,
          boundAgentDefinitionId: pubDefinition.id,
          generation: 1,
        }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    // 不应因为存在更早的旧草稿而弹出黄色催发布横幅
    expect(container.textContent).not.toContain("尚未发布，工作台当前仍使用");
    clickTab(container, "发布与交付");
    // 交付区使用部署配置的公共入口。
    expect(container.querySelector('a[href*="?agent="]')).toBeNull();
    const userAppLink = container.querySelector<HTMLAnchorElement>('a[href="/app"]');
    expect(userAppLink).not.toBeNull();
    // 维护人展示 createdByDisplayName，绝不泄漏原始 UUID
    expect(container.textContent).toContain("林晓");
    expect(container.textContent).not.toContain("usr_01955555-aaaa");

    // 切换到「发布与交付」标签页
    const versionsTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (node) => node.textContent?.includes("发布与交付"),
    );
    expect(versionsTab).toBeDefined();
    act(() => versionsTab?.click());
    await settle();
    expect(container.textContent).toContain("已收起 1 个已被取代的早期草稿");

    // 展开已被取代的旧草稿：显示「已被取代」标记与回退维护人「管理员」，且仍保留「发布」按钮
    const expandSupersededBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.includes("已收起 1 个已被取代的早期草稿"),
    );
    expect(expandSupersededBtn).toBeDefined();
    act(() => expandSupersededBtn?.click());
    await settle();
    expect(container.textContent).toContain("已被取代");
    expect(container.textContent).toContain("管理员");
    expect(container.textContent).not.toContain("usr_01955555-ffff");

    const publishOldButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent?.replace(/\s+/gu, "") === "发布此版本",
    );
    expect(publishOldButton).toBeDefined();
    act(() => publishOldButton?.click());
    await settle();
    act(() => button(document.body, "确认发布").click());
    await settle();

    expect(evalApi.publishRevision).toHaveBeenCalledWith(
      pubDefinition.id,
      supersededV1.id,
      expect.any(Object),
    );
    expect(container.textContent).toContain("已发布上线");
    expect(container.textContent).toContain("复制用户端地址");
  });

  it("未发布草稿详情使用「草稿」表述，不误称「线上」", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const { currentRevisionId: _unusedRevisionId, ...baseDef } = definition;
    const draftDef: AgentDefinitionDto = {
      ...baseDef,
      status: "draft",
    };
    const draftRev: AgentRevisionDto = { ...current, revision: 1, status: "draft" };
    api.listAgentDefinitions.mockResolvedValue({
      canManage: true,
      defaultHarnessPrompt,
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition: draftDef, revision: summary(draftRev) }],
    });
    api.listAgentRevisions.mockResolvedValue({
      definition: draftDef,
      items: [summary(draftRev)],
    });
    api.readAgentRevision.mockResolvedValue(draftRev);

    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: draftDef.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    expect(container.querySelector(".agent-detail-head")?.textContent).toContain(
      "草稿 v1 · 待发布",
    );
    expect(container.querySelector(".agent-detail-head")?.textContent).toContain("尚未上线");
  });

  it("新建 Agent 页支持原地上传并发布 Skill，无需离开当前表单即可自动绑定", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const skillApi = inlineSkillApi();
    const container = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        skillApi={skillApi}
        destination={{ kind: "create" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    await uploadInlineSkill(container);

    expect(skillApi.createSubmission).toHaveBeenCalledTimes(1);
    expect("licenseSpdx" in (vi.mocked(skillApi.createSubmission).mock.calls[0]?.[0] ?? {})).toBe(
      false,
    );
    expect(skillApi.publishSubmission).toHaveBeenCalledWith("sub_inline_1", {
      expectedVersionToken: 1,
      recommended: true,
    });
    // 已自动绑定到当前新建表单的已选 Skill 列表中
    expect(container.textContent).toContain("合同条款校验");
    expect(container.textContent).toContain("已选 Skill（1 / 64）");
    const availableSkillRows = container.querySelectorAll(
      ".agent-skill-pane:first-child .agent-skill-row",
    );
    const availableSkillIds = [...availableSkillRows].map(
      (row) => row.querySelector("code")?.textContent,
    );
    expect(availableSkillIds).toContain("skill_inline_contract");
    expect(availableSkillIds).not.toContain("contract-check");
    expect(new Set(availableSkillIds).size).toBe(availableSkillIds.length);
  });

  it("发布 Skill 后离开编辑页再进入，可选项不需要刷新页面就包含新 Skill", async () => {
    const api = fixture(true);
    const before = await api.listAgentDefinitions();
    const skillApi = inlineSkillApi();
    const published = await skillApi.getSubmission("sub_inline_1");
    vi.mocked(skillApi.publishSubmission).mockImplementation(async () => {
      // 发布后服务端的可选项即包含新 Skill。
      api.listAgentDefinitions.mockResolvedValue({
        ...before,
        skillOptions: [
          ...before.skillOptions,
          {
            skillId: "skill_inline_contract",
            displayName: "合同条款校验",
            description: "核对标准协议关键条款",
            versions: ["upload-20261201101010-abcd1234"],
          },
        ],
      });
      return published;
    });
    const view = render(
      <App
        apiClient={{
          ...skillApi,
          getPublicationAccess: async () => ({ role: "admin", namespaces: [] }) as never,
        }}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        agentApi={api}
        initialPath="/agent-definitions/draft/new"
      />,
    );
    await settle();
    await uploadInlineSkill(view);

    act(() => button(view, "返回列表").click());
    await settle();
    act(() => button(view, "查看详情").click());
    await settle();
    act(() => button(view, "编辑为新草稿").click());
    await settle();

    expect(view.querySelector(".agent-skill-pane:first-child")?.textContent).toContain(
      "合同条款校验",
    );
  });

  it("版本历史里任意未撤销的旧已发布版本可通过「发布此版本」一次确认重新上线，已撤销版本不显示发布入口", async () => {
    const api = fixture(true);
    const evalApi = evaluationFixture();
    const revokedRev: AgentRevisionDto = {
      ...previous,
      id: "revision_revoked",
      revision: 0,
      status: "revoked",
    };
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(current), summary(previous), summary(revokedRev)],
    });
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    clickTab(view, "发布与交付");
    await settle();

    const republishButtons = [...view.querySelectorAll<HTMLButtonElement>("button")].filter(
      (btn) => btn.textContent?.replace(/\s+/gu, "") === "发布此版本",
    );
    // 只有非当前且未撤销的 previous（第 1 版）显示「发布此版本」，current 与 revokedRev 不显示
    expect(republishButtons).toHaveLength(1);
    act(() => republishButtons[0]?.click());
    await settle();

    expect(document.body.textContent).toContain("确认重新发布第 1 版");
    act(() => button(document.body, "确认发布").click());
    await settle();

    expect(evalApi.publishRevision).toHaveBeenCalledWith(definition.id, previous.id, {
      expectedGeneration: definition.generation,
    });
  });

  it("Agent disabled 时可一次确认重新发布未撤销版本，不将保留指针标为线上", async () => {
    const api = fixture(true);
    const evalApi = inlineEvaluationFixture();
    const revoked = {
      ...previous,
      id: "revision_revoked",
      revision: 3,
      status: "revoked" as const,
    };
    const offline = {
      ...definition,
      status: "disabled" as const,
      currentRevisionId: current.id,
    };
    api.listAgentRevisions.mockResolvedValue({
      definition: offline,
      items: [summary(revoked), summary(current), summary(previous)],
    });
    const root = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id, initialTab: "versions" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(root.textContent).not.toContain("当前线上");
    const findRow = (revision: number) =>
      [...root.querySelectorAll("li")].find((item) =>
        item.textContent?.includes(`查看版本 ${revision}`),
      );
    const eligible = findRow(current.revision);
    const ineligible = findRow(revoked.revision);
    if (!eligible || !ineligible) throw new Error("未渲染版本历史");
    expect(ineligible.textContent).not.toContain("发布此版本");
    act(() => button(eligible, "发布此版本").click());
    await settle();
    expect(document.body.textContent).toContain(`确认重新发布第 ${current.revision} 版`);
    act(() => button(document.body, "确认发布").click());
    await settle();
    expect(evalApi.publishRevision).toHaveBeenCalledExactlyOnceWith(definition.id, current.id, {
      expectedGeneration: definition.generation,
    });
  });

  it("Agent 详情页「评测」标签支持就地选评测集、预估、发起评测并从结果区直接发布草稿", async () => {
    const api = fixture(true);
    const evalApi = inlineEvaluationFixture();
    const draftRev: AgentRevisionDto = {
      ...current,
      id: "revision_draft_3",
      revision: 3,
      status: "draft",
      versionNotes: "优化工单分流口径",
    };
    api.listAgentRevisions.mockResolvedValue({
      definition,
      items: [summary(draftRev), summary(current), summary(previous)],
    });
    vi.mocked(evalApi.listBatches).mockResolvedValue({
      items: [
        {
          batchId: "batch_draft_3",
          suiteId: "suite_default",
          suiteVersion: 3,
          status: "completed",
          target: {
            definitionId: definition.id,
            revisionId: draftRev.id,
            revisionStatus: "draft",
          },
          maxConcurrency: 4,
          totalCases: 4,
          passedCases: 3,
          failedCases: 1,
          unknownCases: 0,
          cancelledCases: 0,
          passRate: 0.75,
          canCancel: false,
          metrics: {
            runUsage: {
              tokens: { input: 2100, output: 640, cacheRead: 0 },
              tokenCoverage: { state: "complete", samples: 4, population: 4 },
              costs: [],
              costCoverage: { state: "missing", samples: 0, population: 4 },
            },
            reviewUsage: {
              tokens: null,
              tokenCoverage: { state: "missing", samples: 0, population: 4 },
              costs: [],
              costCoverage: { state: "missing", samples: 0, population: 4 },
            },
            averageLatencyMs: 1400,
            latencyCoverage: { state: "complete", samples: 4, population: 4 },
          },
          createdAt: "2026-12-01T04:00:00.000Z",
          finishedAt: "2026-12-01T04:01:00.000Z",
        },
      ],
    });
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: definition.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    clickTab(view, "验证");
    await settle();

    expect(view.textContent).toContain("第 3 版草稿待发布");
    expect(view.textContent).toContain("客服工单回归");
    expect(evalApi.previewBatch).toHaveBeenCalledWith(
      "suite_default",
      expect.objectContaining({
        targets: [{ definitionId: definition.id, revisionId: draftRev.id }],
      }),
    );

    act(() => button(view, "发起评测").click());
    await settle();
    expect(evalApi.launchBatches).toHaveBeenCalledWith(
      "suite_default",
      expect.objectContaining({
        expectedContentVersion: 3,
        targets: [{ definitionId: definition.id, revisionId: draftRev.id }],
      }),
    );

    // 即使通过率为 75%（存在失败用例），仍可直接发布第 3 版，无门槛阻断
    act(() => button(view, "接着发布第 3 版").click());
    await settle();
    expect(document.body.textContent).toContain("确认发布第 3 版草稿");
    expect(document.body.textContent).toContain("75.0%");
    act(() => button(document.body, "确认发布").click());
    await settle();
    expect(evalApi.publishRevision).toHaveBeenCalledWith(definition.id, draftRev.id, {
      expectedGeneration: definition.generation,
    });
  });
});

describe("已撤销 Agent 的独立恢复", () => {
  const revokedRev: AgentRevisionDto = {
    ...current,
    id: "revision_revoked_3",
    revision: 3,
    status: "revoked",
    versionNotes: "接入自动退款工具（已紧急撤销）",
  };
  const draftRev: AgentRevisionDto = {
    ...current,
    id: "revision_draft_4",
    revision: 4,
    status: "draft",
    versionNotes: "补充大额退款二次核验",
  };
  const revokedDef: AgentDefinitionDto = {
    ...definition,
    status: "revoked",
    currentRevisionId: revokedRev.id,
    generation: 5,
  };

  function revokedFixture(canManage: boolean) {
    const api = fixture(canManage);
    api.listAgentDefinitions.mockResolvedValue({
      canManage,
      defaultHarnessPrompt,
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition: revokedDef, revision: summary(revokedRev) }],
    });
    api.listAgentRevisions.mockResolvedValue({
      definition: revokedDef,
      items: [summary(draftRev), summary(revokedRev), summary(current), summary(previous)],
    });
    api.readAgentRevision.mockImplementation(async (_id, revisionId) => {
      if (revisionId === draftRev.id) return draftRev;
      if (revisionId === revokedRev.id) return revokedRev;
      if (revisionId === current.id) return current;
      return previous;
    });
    return api;
  }

  it("selectDefaultRestoreRevision 优先选中未撤销的当前版本，否则选中最近未撤销已发布版本并回退至草稿", () => {
    // 常规场景：currentRevisionId（第 3 版）已撤销，即使存在更新的第 4 版草稿也默认选中最近的已发布第 2 版
    expect(
      selectDefaultRestoreRevision(revokedRev.id, [
        summary(draftRev),
        summary(revokedRev),
        summary(current),
        summary(previous),
      ]),
    ).toBe(current.id);

    // 无未撤销已发布版本时，回退至版本号最高的未撤销草稿
    expect(
      selectDefaultRestoreRevision(revokedRev.id, [summary(draftRev), summary(revokedRev)]),
    ).toBe(draftRev.id);

    // 防御场景：若 currentRevisionId 本身未撤销，优先选中它
    expect(
      selectDefaultRestoreRevision(previous.id, [
        summary(draftRev),
        summary(current),
        summary(previous),
      ]),
    ).toBe(previous.id);

    // 全部已撤销时返回 undefined
    expect(selectDefaultRestoreRevision(revokedRev.id, [summary(revokedRev)])).toBeUndefined();
  });

  it("formatRestoreError 按 409/400/403 与未知错误映射提示文案", () => {
    expect(formatRestoreError(new AdminApiError("conflict", 409, false, "CONFLICT"))).toMatchObject(
      {
        title: "Agent 状态已变化，恢复未执行",
        canRefresh: true,
      },
    );
    expect(
      formatRestoreError(
        new AdminApiError("只有已撤销的 Agent 可以恢复", 409, false, "AGENT_NOT_REVOKED"),
      ),
    ).toMatchObject({
      title: "该 Agent 当前不处于已撤销状态，无需恢复。",
      canRefresh: true,
    });
    expect(
      formatRestoreError(
        new AdminApiError("所选版本引用的模型服务未启用", 400, false, "INVALID_REQUEST"),
      ),
    ).toMatchObject({
      title: "无法恢复所选版本",
      description: "所选版本引用的模型服务未启用",
      canRefresh: false,
    });
    expect(
      formatRestoreError(new AdminApiError("forbidden", 403, false, "FORBIDDEN")),
    ).toMatchObject({
      title: "当前账号无权恢复 Agent。",
      canRefresh: false,
    });
    expect(formatRestoreError(new Error("网络断开"))).toMatchObject({
      title: "恢复失败，请稍后重试。",
      description: "网络断开",
      canRefresh: false,
    });
  });

  it("列表页展示已撤销态文案与「恢复」快捷入口，只读角色隐藏恢复按钮", async () => {
    const onOpen = vi.fn();
    const api = revokedFixture(true);
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "list" }}
        onOpen={onOpen}
        onBack={vi.fn()}
      />,
    );
    await settle();

    expect(view.textContent).toContain("已撤销");
    expect(view.textContent).toContain("已撤销，不可调用");
    expect(view.textContent).toContain("恢复后可绑定");
    act(() => button(view, "恢复").click());
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(revokedDef.id, {
      tab: "delivery",
      action: "restore",
    });

    const viewerView = render(
      <AgentDefinitionsPage
        api={revokedFixture(false)}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "list" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    const restoreButtons = [...viewerView.querySelectorAll<HTMLButtonElement>("button")].filter(
      (el) => el.textContent?.replace(/\s+/gu, "") === "恢复",
    );
    expect(restoreButtons).toHaveLength(0);
  });

  it("已撤销详情页显示提示条与「恢复 Agent」主按钮，隐藏页头/概览发布入口并禁用版本历史普通发布按钮", async () => {
    const api = revokedFixture(true);
    const evalApi = inlineEvaluationFixture();
    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evalApi}
        destination={{ kind: "detail", id: revokedDef.id }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    // 概览页：常驻已撤销提示条、恢复主按钮；隐藏待发布草稿横幅与页头普通发布按钮
    expect(view.textContent).toContain(
      "该 Agent 已撤销，当前不接受新对话，也无法通过普通发布上线。",
    );
    expect(view.textContent).toContain("第 3 版已永久撤销且不可解除");
    expect(view.textContent).not.toContain("待发布草稿");
    expect(view.textContent).not.toContain("发布第 4 版");
    clickTab(view, "发布与交付");
    expect(view.textContent).toContain("已撤销 · 恢复后可绑定");
    expect(view.textContent).toContain("已撤销 · 不可调用");

    // 评测页：不渲染跳过评测直接发布
    clickTab(view, "验证");
    await settle();
    expect(view.textContent).not.toContain("跳过评测，直接发布");

    // 发布与交付页：已撤销当前版本标「撤销前当前版本」且无发布按钮；其他未撤销版本的「发布此版本」禁用并带提示
    clickTab(view, "发布与交付");
    await settle();
    const findRow = (revision: number) =>
      [...view.querySelectorAll("li")].find((item) =>
        item.textContent?.includes(`查看版本 ${revision}`),
      );
    const revokedRow = findRow(3);
    const draftRow = findRow(4);
    const publishedRow = findRow(2);
    if (!revokedRow || !draftRow || !publishedRow) throw new Error("未渲染版本行");

    expect(revokedRow.textContent).toContain("撤销前当前版本");
    expect(revokedRow.textContent).not.toContain("发布此版本");

    const draftPubBtn = button(draftRow, "发布此版本");
    const pubRowBtn = button(publishedRow, "发布此版本");
    expect(draftPubBtn.disabled).toBe(true);
    expect(draftPubBtn.title).toContain("恢复 Agent");
    expect(pubRowBtn.disabled).toBe(true);
    expect(pubRowBtn.title).toContain("恢复 Agent");
    expect(evalApi.publishRevision).not.toHaveBeenCalled();
  });

  it("支持打开恢复弹窗、默认选中最近未撤销已发布版本、禁用已撤销版本并完成恢复上线", async () => {
    const api = revokedFixture(true);
    let currentDef: AgentDefinitionDto = revokedDef;
    api.listAgentRevisions.mockImplementation(async () => ({
      definition: currentDef,
      items: [summary(draftRev), summary(revokedRev), summary(current), summary(previous)],
    }));
    api.restoreAgentDefinition.mockImplementation(async (_id, input) => {
      currentDef = {
        ...revokedDef,
        status: "published",
        currentRevisionId: input.revisionId,
        generation: revokedDef.generation + 1,
      };
      return {
        ...currentDef,
        status: "published",
        currentRevisionId: input.revisionId,
      };
    });

    const view = render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{
          kind: "detail",
          id: revokedDef.id,
          initialTab: "versions",
          initialOpenRestore: true,
        }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    // 自动拉起恢复确认弹窗
    expect(document.body.textContent).toContain("确认恢复「新版助手」？");
    expect(document.body.textContent).toContain("恢复后，所选版本将立即上线生效");
    expect(document.body.textContent).toContain("已撤销 · 不可选");

    const radios = [...document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    const radioById = (id: string) => {
      const found = radios.find((input) => input.value === id);
      if (!found) throw new Error(`未找到单选框 ${id}`);
      return found;
    };
    expect(radioById(current.id).checked).toBe(true);
    expect(radioById(revokedRev.id).disabled).toBe(true);
    expect(radioById(draftRev.id).disabled).toBe(false);

    // 改选第 4 版草稿并提交恢复
    act(() => radioById(draftRev.id).click());
    await settle();
    expect(document.body.textContent).toContain(
      "确认后将把「第 4 版」设为当前线上版本并恢复 Agent 上线",
    );

    act(() => button(document.body, "确认恢复并上线").click());
    await settle();

    expect(api.restoreAgentDefinition).toHaveBeenCalledExactlyOnceWith(revokedDef.id, {
      revisionId: draftRev.id,
      expectedGeneration: revokedDef.generation,
    });
    expect(view.textContent).toContain("Agent 已恢复上线，当前使用第 4 版");
    expect(view.textContent).not.toContain("该 Agent 已撤销，当前不接受新对话");
  });

  it("恢复弹窗正确展示 409 冲突刷新重试、400 校验错误以及全部版本已撤销的空态", async () => {
    const api = revokedFixture(true);
    let gen = 5;
    api.listAgentRevisions.mockImplementation(async () => ({
      definition: { ...revokedDef, generation: gen },
      items: [summary(draftRev), summary(revokedRev), summary(current)],
    }));
    api.restoreAgentDefinition
      .mockRejectedValueOnce(new AdminApiError("Agent generation 已变化", 409, false, "CONFLICT"))
      .mockRejectedValueOnce(
        new AdminApiError("所选版本引用的模型服务未启用", 400, false, "INVALID_REQUEST"),
      );

    render(
      <AgentDefinitionsPage
        api={api}
        evaluationRedesignApi={evaluationFixture()}
        destination={{ kind: "detail", id: revokedDef.id, initialTab: "versions" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    act(() => button(document.body, "恢复 Agent").click());
    await settle();

    // 1. 409 冲突提示与「刷新版本」后带新 generation 重试
    act(() => button(document.body, "确认恢复并上线").click());
    await settle();
    expect(document.body.textContent).toContain("Agent 状态已变化，恢复未执行");

    gen = 6;
    act(() => button(document.body, "刷新版本").click());
    await settle();
    expect(document.body.textContent).not.toContain("Agent 状态已变化，恢复未执行");

    // 2. 400 引用校验失败透传后端消息
    act(() => button(document.body, "确认恢复并上线").click());
    await settle();
    expect(api.restoreAgentDefinition).toHaveBeenLastCalledWith(revokedDef.id, {
      revisionId: current.id,
      expectedGeneration: 6,
    });
    expect(document.body.textContent).toContain("无法恢复所选版本");
    expect(document.body.textContent).toContain("所选版本引用的模型服务未启用");

    // 3. 全部版本已撤销的空态：禁用确认按钮
    const emptyApi = revokedFixture(true);
    emptyApi.listAgentRevisions.mockResolvedValue({
      definition: revokedDef,
      items: [summary(revokedRev)],
    });
    render(
      <AgentDefinitionsPage
        api={emptyApi}
        evaluationRedesignApi={evaluationFixture()}
        destination={{
          kind: "detail",
          id: revokedDef.id,
          initialTab: "versions",
          initialOpenRestore: true,
        }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(document.body.textContent).toContain("没有可恢复的未撤销版本");
    const confirmButtons = [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
      (btn) => btn.textContent?.replace(/\s+/gu, "") === "确认恢复并上线",
    );
    expect(confirmButtons.at(-1)?.disabled).toBe(true);
  });

  it("Agent 列表隐藏原始 ID，行菜单可复制 ID", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const api = fixture(true);
    const root = render(
      <AntApp>
        <AgentDefinitionsPage
          api={api}
          evaluationRedesignApi={evaluationFixture()}
          destination={{ kind: "list" }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </AntApp>,
    );
    await settle();

    expect(root.textContent).not.toContain(definition.id);
    const actions = root.querySelector<HTMLButtonElement>('button[aria-label="管理 新版助手"]');
    if (!actions) throw new Error("缺少 Agent 行菜单");
    act(() => actions.click());
    await waitForAssertion(() => {
      expect(document.querySelector('[role="menuitem"]')).not.toBeNull();
    });
    clickMenuItem("复制 Agent 标识");
    expect(writeText).toHaveBeenCalledWith(definition.id);
    await waitForAssertion(() => expect(document.body.textContent).toContain("已复制 Agent 标识"));
  });

  it("启用沙箱浏览器时展示内置 browser Skill、提示模板未配置并自动补齐必需内置工具", async () => {
    const onSave = vi.fn(async (_draft: AgentRevisionContentDto) => undefined);
    const onOpenSandboxSettings = vi.fn();
    const container = render(
      <AgentDefinitionEditor
        initial={{
          displayName: "浏览器测试助手",
          description: "验证沙箱浏览器开关与工具前置条件",
          suggestedQuestions: [],
          operatorInstructions: "使用中文回答。",
          model: { mode: "platform_default" },
          tools: {
            mode: "configured",
            builtinTools: ["read"],
            externalTools: [],
            clientTools: [],
            toolCallingMode: "native",
          },
          skillVersions: [],
          includeTenantSkills: true,
          sandboxIdleAction: "pause",
          memory: { mode: "platform_default" },
        }}
        builtinToolLimit={["exec_command", "read", "skill", "deliver_file"]}
        sandboxBrowserStatus={{
          status: "missing_template",
          configuredProviders: [],
          missingProviders: ["e2b"],
          minMemoryMb: 2048,
          summary: "当前生效的沙箱模板未配置浏览器版模板（缺少：E2B）。",
        }}
        pinnedModelOptions={[]}
        saving={false}
        onOpenSandboxSettings={onOpenSandboxSettings}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    );

    const browserSwitch = container.querySelector<HTMLButtonElement>(
      'button[aria-label="启用沙箱浏览器"]',
    );
    if (!browserSwitch) throw new Error("缺少沙箱浏览器开关");
    expect(browserSwitch.getAttribute("aria-checked")).toBe("false");

    act(() => browserSwitch.click());
    await settle();
    expect(browserSwitch.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("内置 Skill：browser");
    expect(container.textContent).toContain("当前生效的沙箱模板未带浏览器");
    expect(container.textContent).toContain("沙箱内存 ≥ 2 GiB");

    act(() => button(container, "前往沙箱服务").click());
    expect(onOpenSandboxSettings).toHaveBeenCalledTimes(1);

    act(() => button(container, "保存新草稿").click());
    await settle();
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved?.browserEnabled).toBe(true);
    expect(saved?.tools).toEqual(
      expect.objectContaining({
        mode: "configured",
        builtinTools: expect.arrayContaining(["read", "exec_command", "skill"]),
      }),
    );
  });

  it("英文界面展示欢迎语 API 专用说明，且列表摘要在版本号与链接间保留空格", async () => {
    const editor = render(
      <UiLocaleProvider initialLocale="en">
        <AgentDefinitionEditor
          initial={current.content}
          builtinToolLimit={[]}
          pinnedModelOptions={[]}
          saving={false}
          onSave={vi.fn(async () => undefined)}
          onCancel={vi.fn()}
        />
      </UiLocaleProvider>,
    );
    const welcomeField = field<HTMLTextAreaElement>(editor, "Welcome message");
    const welcomeHintId = welcomeField.getAttribute("aria-describedby");
    if (!welcomeHintId) throw new Error("Missing welcome message hint association");
    expect(document.getElementById(welcomeHintId)?.textContent).toBe(
      "For custom UIs integrated via the API; not shown in the Hoox user app",
    );

    const api = fixture(true);
    const listPage = render(
      <UiLocaleProvider initialLocale="en">
        <AgentDefinitionsPage
          api={api}
          destination={{ kind: "list" }}
          userAppSettings={{
            enabled: true,
            boundAgentDefinitionId: definition.id,
            generation: 1,
            agent: {
              id: definition.id,
              displayName: "Operations review assistant",
              currentRevision: 3,
              status: "published",
            },
          }}
          onOpenUserAppSettings={vi.fn()}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />
      </UiLocaleProvider>,
    );
    await settle();
    const headingText = listPage.querySelector(".agent-list-heading")?.textContent ?? "";
    expect(headingText).toContain(
      "User app is connected to Operations review assistant (version 3) Open user app User app settings",
    );
    expect(headingText).not.toContain("(version 3)Open user app");
  });
});
