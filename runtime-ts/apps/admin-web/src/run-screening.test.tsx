// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type {
  RunScreeningBatch,
  RunScreeningDetail,
  RunScreeningGroup,
  RunScreeningGroupEstimate,
  RunScreeningResultPage,
  RunScreeningSettings,
} from "@hoox/protocol";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { ConfigProvider } from "antd";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentRunsTab } from "./agent-runs-tab.js";
import { AdminApiError } from "./api.js";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import type { IntegrationTenantDto } from "./integration-api.js";
import type { RunDetailDto, RunExplorerApiContract, RunSummaryDto } from "./run-explorer-api.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import { RunScreeningSettingsPage } from "./run-screening-settings-page.js";
import { settle } from "./testing/query-client-registry.js";

const roots: Root[] = [];

const reviewerModel = { providerKey: "example", modelId: "judge", providerRevision: 1 };
const draftAssertions = [{ kind: "model_score" as const, minimumScore: 0.7, rubric: "完成要求。" }];

const tenants: readonly IntegrationTenantDto[] = [
  {
    tenantId: "tenant_east_ops",
    displayName: "华东单车运营空间",
    kind: "team",
    isDefault: true,
  },
];

const agentsResponse = {
  items: [
    {
      definition: { id: "agent_dispatch", status: "published" },
      revision: {
        id: "rev_14",
        revision: 14,
        displayName: "华东单车调度助手",
        status: "published",
      },
    },
    {
      definition: { id: "agent_refund", status: "published" },
      revision: {
        id: "rev_9",
        revision: 9,
        displayName: "骑行客诉与退费专员",
        status: "published",
      },
    },
  ],
};

const flaggedScreeningDetail: RunScreeningDetail = {
  status: "completed",
  category: "tool",
  label: "invalid_tool_parameters",
  source: "decision",
  confidence: 0.94,
  reason: "tool_failed",
  reasonText: {
    zh: "第 3 号事件中的工具调用报错，归因大类为工具（工具参数不合理）。",
    en: "A tool call failed at event #3, classified under Tool (Invalid tool parameters).",
  },
  evidence: { attemptId: "att_dispatch_1", sequence: 3 },
  candidates: [
    { category: "tool", probability: 0.94 },
    { category: "instructions", probability: 0.04 },
    { category: "model", probability: 0.02 },
  ],
};

const runFlagged: RunSummaryDto = {
  tenantId: "tenant_east_ops",
  runId: "run_xujiahui_peak",
  threadId: "thread_xujiahui",
  threadTitle: "徐家汇早高峰车辆缺口调运",
  userInput:
    "帮我看一下上海徐家汇和漕河泾早高峰 7:30-9:00 的车辆缺口，把可用率低于 15% 的地铁口按紧急度排出来，并给华东三组生成调运工单。",
  userDisplayName: "陈明远",
  userEmail: "chen.mingyuan@qingqi.invalid",
  agentDisplayName: "华东单车调度助手",
  status: "succeeded",
  createdAt: "2026-12-17T00:42:00.000Z",
  updatedAt: "2026-12-17T00:42:12.000Z",
  agentDefinitionId: "agent_dispatch",
  agentRevisionId: "rev_14",
  agentRevisionNumber: 14,
  origin: "normal",
  attemptCount: 1,
  latestAttemptId: "att_dispatch_1",
  finishedAt: "2026-12-17T00:42:12.000Z",
  durationMs: 8400,
  modelCalls: 3,
  toolCalls: 2,
  failedToolCalls: 1,
  errorCount: 0,
  usage: {
    inputTokens: 14200,
    outputTokens: 620,
    cacheReadTokens: 3600,
    generationDurationMs: 2400,
  },
  screening: {
    status: "completed",
    category: "tool",
    label: "invalid_tool_parameters",
    source: "decision",
    confidence: 0.94,
  },
};

const { screening: _omittedScreening, ...runFlaggedBase } = runFlagged;
const runUnscreened: RunSummaryDto = {
  ...runFlaggedBase,
  runId: "run_lujiazui_export",
  threadId: "thread_lujiazui",
  threadTitle: "陆家嘴写字楼到车率导出",
  userInput:
    "导出上海陆家嘴金融城片区今日早高峰 8:00 前各写字楼周边单车到车率，对比昨日同期变化并标注异常点位。",
  userDisplayName: "唐思源",
  createdAt: "2026-12-18T00:15:00.000Z",
  updatedAt: "2026-12-18T00:15:08.000Z",
  failedToolCalls: 0,
};

const runDetailFlagged: RunDetailDto = {
  run: {
    ...runFlagged,
    attempts: [
      {
        attemptId: "att_dispatch_1",
        status: "succeeded",
        stage: "finished",
        createdAt: "2026-12-17T00:42:01.000Z",
      },
    ],
    screening: flaggedScreeningDetail,
  },
  attemptId: "att_dispatch_1",
  contentAccess: true,
  timeline: {
    records: [
      {
        id: "ev-2",
        sequence: 2,
        endSequence: 2,
        step: 1,
        kind: "tool",
        event: "tool.completed",
        summary: "查询地铁口潮汐缺口",
        status: "succeeded",
        startedAt: "2026-12-17T00:42:03.000Z",
        detail: { grid_code: "310104", shortage: 64 },
      },
      {
        id: "ev-3",
        sequence: 3,
        endSequence: 3,
        step: 2,
        kind: "tool",
        event: "tool.failed",
        summary: "生成调运工单（参数校验 400）",
        status: "failed",
        startedAt: "2026-12-17T00:42:05.000Z",
        detail: { error: "target_grid_code must be a 6-digit standard grid code" },
      },
    ],
    stats: {
      eventCount: 4,
      recordCount: 2,
      modelSteps: 2,
      toolCalls: 2,
      failedToolCalls: 1,
      errors: 1,
      durationMs: 8400,
    },
  },
};

const sampleBatch: RunScreeningBatch = {
  id: "batch_dec_peak",
  tenantId: "tenant_east_ops",
  createdAt: "2026-12-18T03:40:00.000Z",
  status: "completed",
  scope: {
    tenantId: "tenant_east_ops",
    agentDefinitionIds: ["agent_dispatch"],
    createdFrom: "2026-12-11T00:00:00.000Z",
    createdTo: "2026-12-18T00:00:00.000Z",
    selection: "suspect",
    limit: 200,
  },
  total: 200,
  processed: 200,
  issues: 31,
  failed: 0,
  cancelled: 0,
  inputTokens: 1_600_000,
  categoryCounts: {
    tool: 15,
    instructions: 8,
    context_memory: 4,
    external: 4,
    no_issue: 169,
  },
};

const sampleGroup: RunScreeningGroup = {
  id: "group_dec_peak",
  createdAt: sampleBatch.createdAt,
  status: "completed",
  scope: {
    agentDefinitionIds: ["agent_dispatch"],
    createdFrom: sampleBatch.scope.createdFrom,
    createdTo: sampleBatch.scope.createdTo,
    selection: "suspect",
    limit: 200,
  },
  total: 200,
  processed: 200,
  issues: 31,
  failed: 0,
  cancelled: 0,
  inputTokens: 1_600_000,
  spaces: [{ tenantId: "tenant_east_ops", batchId: "batch_dec_peak", total: 200 }],
};

const sampleBatchResults: RunScreeningResultPage = {
  items: [
    {
      runId: "run_xujiahui_peak",
      screening: flaggedScreeningDetail,
      snapshot: {
        profile: { mode: "full", redact: true, includeFiles: false },
        inputTokens: 9100,
        finishedAt: "2026-12-19T15:00:00Z",
        retries: 1,
        reused: false,
      },
      run: {
        threadTitle: runFlagged.threadTitle,
        ...(runFlagged.userInput ? { userInput: runFlagged.userInput } : {}),
        ...(runFlagged.userDisplayName ? { userDisplayName: runFlagged.userDisplayName } : {}),
        ...(runFlagged.userEmail ? { userEmail: runFlagged.userEmail } : {}),
        ...(runFlagged.agentDisplayName ? { agentDisplayName: runFlagged.agentDisplayName } : {}),
        agentDefinitionId: runFlagged.agentDefinitionId,
        agentRevisionId: runFlagged.agentRevisionId,
        status: runFlagged.status,
        origin: runFlagged.origin,
        createdAt: runFlagged.createdAt,
      },
    },
  ],
};

function createMocks() {
  const settings: RunScreeningSettings = {
    credentialConfigured: false,
    automatic: { enabled: false, agentDefinitionIds: [] },
    disclosure: {
      zh: "配置密钥后，Hoox 会将脱敏后的对话文本和必要的运行事件摘要发送给 Google Gemini Decisions API。",
      en: "After you configure a key, Hoox sends redacted conversation text and relevant run event summaries to the Google Gemini Decisions API.",
    },
  };
  const groupEstimate: RunScreeningGroupEstimate = {
    matchedRuns: 842,
    suspiciousRuns: 96,
    plannedRuns: 100,
    maximumRuns: 1000,
    spaces: [{ tenantId: "tenant_east_ops", matchedRuns: 842, plannedRuns: 100 }],
    credentialConfigured: false,
    estimatedInputTokens: 800_000,
    estimatedCostUsd: 0.08,
    inputUsdPerMillion: 0.1,
    confirmation: "c".repeat(64),
  };
  const screeningApi: RunScreeningApiContract = {
    getSettings: vi.fn(async () => settings),
    trends: vi.fn(async () => ({
      from: "2026-12-03T00:00:00Z",
      to: "2026-12-19T15:00:00Z",
      totalVersions: 0,
      questionSetVersion: "full-context-v1" as const,
      versions: [],
    })),
    saveSettings: vi.fn(async (input) => ({
      credentialConfigured:
        input.apiKey === null ? false : Boolean(input.apiKey || settings.credentialConfigured),
      automatic: input.automatic ?? settings.automatic,
      disclosure: settings.disclosure,
    })),
    previewGroup: vi.fn(async () => groupEstimate),
    launchGroup: vi.fn(async () => sampleGroup),
    listGroups: vi.fn(async () => ({ items: [sampleGroup] })),
    getGroup: vi.fn(async () => sampleGroup),
    listGroupResults: vi.fn(async () => ({
      items: sampleBatchResults.items.map((item) => ({
        ...item,
        tenantId: "tenant_east_ops",
        batchId: "batch_dec_peak",
      })),
    })),
    cancelGroup: vi.fn(async () => ({ ...sampleGroup, status: "cancelled" as const })),
    launch: vi.fn(async () => sampleBatch),
    listBatches: vi.fn(async () => ({ items: [sampleBatch] })),
    getBatch: vi.fn(async () => sampleBatch),
    listResults: vi.fn(async () => sampleBatchResults),
    cancelBatch: vi.fn(async () => ({ ...sampleBatch, status: "cancelled" as const })),
    reviewRun: vi.fn(async (_tid, _rid, review) => ({
      ...flaggedScreeningDetail,
      category: review.category,
      ...(review.label ? { label: review.label } : {}),
      source: "manual" as const,
      reason: "reviewed" as const,
      reasonText: {
        zh: "已按人工复核结论更新归因分类。",
        en: "Updated classification from manual review.",
      },
    })),
  };
  const runApi: RunExplorerApiContract = {
    listRuns: vi.fn(async () => ({
      items: [runFlagged, runUnscreened],
      contentAccess: true,
    })),
    getRun: vi.fn(async () => runDetailFlagged),
    readRunContent: vi.fn(async () => ({ ...runDetailFlagged, auditId: "audit_1" })),
  };
  const evaluationApi = {
    listSuites: vi.fn(async () => ({
      items: [
        {
          suiteId: "suite_peak_dispatch",
          name: "早晚高峰调度核心题目",
          status: "active",
          contentVersion: 3,
          caseCount: 28,
        },
      ],
      canCreate: true,
    })),
    listReviewerModels: vi.fn(async () => ({ contentAccess: true, models: [reviewerModel] })),
    createSuite: vi.fn(async () => ({ suiteId: "suite_new", name: "高峰问题", status: "active" })),
    draftImportCases: vi.fn<EvaluationRedesignApiContract["draftImportCases"]>(
      async ({ items }) =>
        ({
          items: items.map((item) => ({
            ...item,
            status: "ready",
            name: `草稿 ${item.runId}`,
            assertions: draftAssertions,
            priorTurns: [{ runId: "run_before" }],
            limitations: [],
          })),
        }) as unknown as Awaited<ReturnType<EvaluationRedesignApiContract["draftImportCases"]>>,
    ),
    importSourceCases: vi.fn<EvaluationRedesignApiContract["importSourceCases"]>(
      async (suiteId, { items }) => ({
        suiteId,
        contentVersion: 4,
        reviewerConfigured: true,
        items: items.map(({ tenantId, runId }) => ({
          tenantId,
          runId,
          status: "added" as const,
          caseId: `case_${runId}`,
        })),
      }),
    ),
  } as unknown as EvaluationRedesignApiContract;
  const controlApi = {
    getControlAccess: vi.fn(async () => ({ allowed: true, actor: { displayName: "林致远" } })),
    listAgentDefinitions: vi.fn(async () => agentsResponse),
  } as unknown as AdminControlApiContract & AgentDefinitionApiContract;
  const tenantApi = { listTenants: vi.fn(async () => tenants) };

  return { screeningApi, runApi, evaluationApi, controlApi, tenantApi };
}

const agentRevisions = agentsResponse.items.map((item) => item.revision);

/** 挂载 Agent「运行记录」页签和「平台管理」里的筛查设置；页签以外的页面与本组用例无关。 */
function renderApp(
  query: string,
  mocks: ReturnType<typeof createMocks>,
  locale: "zh-CN" | "en" = "zh-CN",
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(
      <UiLocaleProvider initialLocale={locale}>
        {/* 与应用一致：两个汉字的按钮不插空格。 */}
        <ConfigProvider button={{ autoInsertSpace: false }}>
          <MemoryRouter initialEntries={[`/agent-definitions/agent_dispatch?${query}`]}>
            <Routes>
              <Route
                path="/agent-definitions/:definitionId"
                element={
                  <AgentRunsTab
                    api={mocks.runApi}
                    agentApi={mocks.controlApi}
                    screeningApi={mocks.screeningApi}
                    evaluationApi={mocks.evaluationApi}
                    tenantApi={mocks.tenantApi}
                    definitionId="agent_dispatch"
                    agentName="华东单车调度助手"
                    revisions={agentRevisions as never}
                    onlineRevisionId="rev_14"
                    canPublishSkills={false}
                  />
                }
              />
              <Route
                path="/run-screening"
                element={
                  <RunScreeningSettingsPage api={mocks.screeningApi} agentApi={mocks.controlApi} />
                }
              />
            </Routes>
          </MemoryRouter>
        </ConfigProvider>
      </UiLocaleProvider>,
    );
  });
  return container;
}

function findButton(root: ParentNode, label: string): HTMLButtonElement {
  const match = Array.from(root.querySelectorAll("button")).find((btn) =>
    btn.textContent?.trim().includes(label),
  );
  if (!match) throw new Error(`Button not found: ${label}`);
  return match;
}

const runKey = ({ tenantId, runId }: RunSummaryDto) => ({ tenantId, runId });

const suiteModal = () => document.body.querySelector(".ant-modal") as HTMLElement;

async function selectAllRuns(root: ParentNode) {
  for (const box of root.querySelectorAll<HTMLInputElement>(".runs-cell-select input"))
    await act(async () => box.click());
}

async function chooseSuite(name: string) {
  await act(async () => {
    suiteModal()
      .querySelector(".ant-select")
      ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  await act(async () => {
    Array.from(document.body.querySelectorAll<HTMLElement>(".ant-select-item-option"))
      .find((option) => option.textContent === name)
      ?.click();
  });
}

async function confirmAdd() {
  await act(async () =>
    findButton(suiteModal().querySelector(".ant-modal-footer") as Element, "加").click(),
  );
  await settle();
}

/** 预览在范围停止变化后才发出：先越过防抖，再等结果落到界面。 */
async function settlePreview() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  await settle();
}

async function openLaunch(root: ParentNode): Promise<HTMLElement> {
  await act(async () => {
    findButton(root, "发起筛查").click();
  });
  await settlePreview();
  return document.body.querySelector<HTMLElement>('[role="dialog"]') as HTMLElement;
}

async function typeLimit(dialog: ParentNode, value: string) {
  const input = dialog.querySelector<HTMLInputElement>("#screening-limit") as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settlePreview();
}

function lastPreview(mocks: ReturnType<typeof createMocks>) {
  return vi.mocked(mocks.screeningApi.previewGroup).mock.calls.at(-1)?.[0];
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  while (roots.length > 0) {
    const r = roots.pop();
    act(() => r?.unmount());
  }
  document.body.innerHTML = "";
});

describe("运行筛查管理后台前端", () => {
  it("没有正文权限时隐藏分类和筛查操作", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.runApi.listRuns).mockResolvedValue({
      items: [runUnscreened],
      contentAccess: false,
    });
    const root = renderApp("tab=runs", mocks);
    await settle();
    expect(root.querySelector(".runs-table tbody tr")).not.toBeNull();
    expect(root.textContent).not.toContain("全部有问题");
    expect(root.textContent).not.toContain("单条筛查");
    expect(root.textContent).not.toContain("未筛查");
  });

  it("运行记录页支持按问题分类过滤、单条筛查、打开证据抽屉并人工改类与加入评测集", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs", mocks);
    await settle();

    // 不展示裸 Run ID 或 Tenant ID
    expect(root.textContent).toContain("工具");
    expect(root.textContent).toContain("工具参数不合理");
    expect(root.textContent).not.toContain("run_xujiahui_peak");
    expect(root.textContent).not.toContain("tenant_east_ops");

    // 分类筛选沿用「全部工作区」，不把第一条记录的空间加入请求。
    await act(async () => {
      findButton(root, "全部有问题").click();
    });
    await settle();
    expect(mocks.runApi.listRuns).toHaveBeenLastCalledWith({
      origin: "formal",
      excludeArchived: true,
      agentDefinitionId: "agent_dispatch",
      screeningCategory: "has_issue",
    });

    // 点击未筛查行的「单条筛查」
    await act(async () => {
      findButton(root, "单条筛查").click();
    });
    await settle();
    expect(mocks.screeningApi.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant_east_ops",
        createdFrom: "2026-12-18T00:14:59.000Z",
        createdTo: "2026-12-18T00:15:01.000Z",
        runIds: ["run_lujiazui_export"],
      }),
    );

    // 点击「定位证据」打开证据抽屉，显示后端模板原因和模型概率，并支持保存人工分类
    await act(async () => {
      root.querySelector<HTMLButtonElement>('button[title="定位证据"]')?.click();
    });
    await settle();
    expect(document.body.textContent).toContain(
      "第 3 号事件中的工具调用报错，归因大类为工具（工具参数不合理）。",
    );
    expect(document.body.textContent).toContain("94%");
    expect(document.body.textContent).toContain("问题起点");

    await act(async () => {
      findButton(document.body, "保存分类").click();
    });
    await settle();
    expect(mocks.screeningApi.reviewRun).toHaveBeenCalledWith(
      "tenant_east_ops",
      "run_xujiahui_peak",
      expect.objectContaining({ category: "tool", label: "invalid_tool_parameters" }),
    );

    // 证据抽屉里的「加入评测集」打开同一个小弹窗
    await act(async () => {
      findButton(document.body.querySelector(".ant-drawer") as Element, "加入评测集").click();
    });
    await settle();
    await chooseSuite("早晚高峰调度核心题目");
    await confirmAdd();
    expect(mocks.evaluationApi.importSourceCases).toHaveBeenCalledWith("suite_peak_dispatch", {
      items: [expect.objectContaining({ runId: "run_xujiahui_peak" })],
    });
    expect(suiteModal().textContent).toContain("已加入 1 条");
  });

  it("没有正文权限时看不到勾选", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.runApi.listRuns).mockResolvedValue({
      items: [runFlagged],
      contentAccess: false,
    });
    const root = renderApp("tab=runs", mocks);
    await settle();
    expect(root.querySelector(".runs-table tbody tr")).not.toBeNull();
    expect(root.querySelector(".runs-cell-select")).toBeNull();
  });

  it("勾选多条加入已有评测集：只列有评审模型的，自动带标准和前文，一句话说明结果", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs", mocks);
    await settle();
    expect(root.querySelector(".runs-selection-bar")).toBeNull();
    await selectAllRuns(root);
    expect(root.querySelector(".runs-selection-bar")?.textContent).toBe("已选 2 条清空加入评测集");
    expect(mocks.runApi.getRun).not.toHaveBeenCalled();
    await act(async () => findButton(root, "加入评测集").click());
    await settle();
    expect(mocks.evaluationApi.listSuites).toHaveBeenLastCalledWith({
      limit: 100,
      reviewerConfigured: true,
    });
    expect(findButton(suiteModal(), "加入").disabled).toBe(true);
    await chooseSuite("早晚高峰调度核心题目");
    vi.mocked(mocks.evaluationApi.importSourceCases).mockResolvedValue({
      suiteId: "suite_peak_dispatch",
      contentVersion: 4,
      reviewerConfigured: true,
      items: [
        { ...runKey(runFlagged), status: "existing", caseId: "case_1" },
        { ...runKey(runUnscreened), status: "failed", reason: "input_unavailable" },
      ],
    });
    await confirmAdd();
    expect(mocks.evaluationApi.draftImportCases).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [runKey(runFlagged), runKey(runUnscreened)],
        locale: "zh",
        omitPlaceholders: true,
      }),
    );
    expect(mocks.evaluationApi.importSourceCases).toHaveBeenCalledWith("suite_peak_dispatch", {
      items: [runFlagged, runUnscreened].map((run) => ({
        ...runKey(run),
        name: `草稿 ${run.runId}`,
        assertions: draftAssertions,
        priorTurnCount: 1,
      })),
    });
    expect(suiteModal().textContent).toContain(
      "已加入 0 条；1 条之前已在里面，已跳过；1 条没有加入，主要原因：原来的消息或附件已经读不到",
    );
    expect(root.querySelector(".runs-selection-bar")).toBeNull();
    expect(findButton(suiteModal(), "打开评测集")).toBeTruthy();
  });

  it("自动带的前文导致导入失败时去掉前文再加入，并说明没有带全", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs", mocks);
    await settle();
    await selectAllRuns(root);
    await act(async () => findButton(root, "加入评测集").click());
    await settle();
    await chooseSuite("早晚高峰调度核心题目");
    vi.mocked(mocks.evaluationApi.importSourceCases).mockResolvedValueOnce({
      suiteId: "suite_peak_dispatch",
      contentVersion: 4,
      reviewerConfigured: true,
      items: [
        { ...runKey(runFlagged), status: "added", caseId: "case_1" },
        { ...runKey(runUnscreened), status: "failed", reason: "attachments_unavailable" },
      ],
    });
    await confirmAdd();
    expect(mocks.evaluationApi.importSourceCases).toHaveBeenCalledTimes(2);
    expect(mocks.evaluationApi.importSourceCases).toHaveBeenLastCalledWith("suite_peak_dispatch", {
      items: [expect.objectContaining({ ...runKey(runUnscreened), priorTurnCount: 0 })],
    });
    expect(suiteModal().querySelector('[role="status"]')?.textContent).toBe(
      "已加入 2 条；1 条的前文没有带全",
    );
  });

  it("填名字新建评测集并带上评审模型；导入失败后重试不再重复新建", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.evaluationApi.listSuites).mockResolvedValue({ items: [], canCreate: true });
    const root = renderApp("tab=runs", mocks);
    await settle();
    await selectAllRuns(root);
    await act(async () => findButton(root, "加入评测集").click());
    await settle();
    const input = suiteModal().querySelector<HTMLInputElement>('input[aria-label="评测集名称"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, " 高峰问题 ");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.mocked(mocks.evaluationApi.importSourceCases).mockRejectedValueOnce(
      new AdminApiError("暂时不可用", 503, true),
    );
    await confirmAdd();
    expect(suiteModal().querySelector(".ant-alert-error")).not.toBeNull();
    await confirmAdd();
    expect(mocks.evaluationApi.createSuite).toHaveBeenCalledTimes(1);
    expect(mocks.evaluationApi.createSuite).toHaveBeenCalledWith({
      name: "高峰问题",
      description: "",
      reviewer: { model: reviewerModel, rubric: expect.stringContaining("完成用户本轮") },
    });
    expect(mocks.evaluationApi.importSourceCases).toHaveBeenLastCalledWith(
      "suite_new",
      expect.anything(),
    );
    expect(suiteModal().textContent).toContain("已加入 2 条");
  });

  it.each([
    ["运行详情", "tab=runs&trace=run_xujiahui_peak&traceSpace=tenant_east_ops"],
    ["筛查结果", "tab=runs&screen=1&batch=batch_dec_peak&batchSpace=tenant_east_ops"],
  ])("%s的「加入评测集」用同一个小弹窗，加入后可打开评测集", async (_name, path) => {
    const mocks = createMocks();
    const root = renderApp(path, mocks);
    await settle();
    await act(async () => findButton(root, "加入评测集").click());
    await settle();
    await chooseSuite("早晚高峰调度核心题目");
    await confirmAdd();
    expect(mocks.evaluationApi.importSourceCases).toHaveBeenCalledWith("suite_peak_dispatch", {
      items: [expect.objectContaining(runKey(runFlagged))],
    });
    expect(suiteModal().textContent).toContain("已加入 1 条");
    expect(findButton(suiteModal(), "打开评测集")).toBeTruthy();
  });

  it("超过单次上限时分批；全部起草失败时不新建评测集", async () => {
    const mocks = createMocks();
    const runs = Array.from({ length: 25 }, (_, index) => ({
      ...runFlagged,
      runId: `run_many_${index}`,
    }));
    vi.mocked(mocks.runApi.listRuns).mockResolvedValue({ items: runs, contentAccess: true });
    const root = renderApp("tab=runs", mocks);
    await settle();
    await selectAllRuns(root);
    await act(async () => findButton(root, "加入评测集").click());
    await settle();
    await chooseSuite("早晚高峰调度核心题目");
    await confirmAdd();
    expect(
      vi
        .mocked(mocks.evaluationApi.importSourceCases)
        .mock.calls.map(([, body]) => body.items.length),
    ).toEqual([20, 5]);
    expect(suiteModal().textContent).toContain("已加入 25 条");

    const failing = createMocks();
    vi.mocked(failing.evaluationApi.listSuites).mockResolvedValue({ items: [], canCreate: true });
    vi.mocked(failing.evaluationApi.draftImportCases).mockImplementation(async ({ items }) => ({
      items: items.map((item) => ({
        ...item,
        status: "failed" as const,
        reason: "not_found" as const,
      })),
    }));
    document.body.innerHTML = "";
    const other = renderApp("tab=runs", failing);
    await settle();
    await selectAllRuns(other);
    await act(async () => findButton(other, "加入评测集").click());
    await settle();
    await act(async () => {
      const input = suiteModal().querySelector<HTMLInputElement>('input[aria-label="评测集名称"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "空的");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await confirmAdd();
    expect(failing.evaluationApi.createSuite).not.toHaveBeenCalled();
    expect(suiteModal().textContent).toContain("2 条没有加入，主要原因：找不到这次运行");
    expect(suiteModal().textContent).not.toContain("打开评测集");
  });

  it("筛查列表只查本 Agent 的批次，设置页展示外发提示和费用估算并可保存", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs&screen=1", mocks);
    await settle();

    expect(root.textContent).toContain("华东单车运营空间");
    expect(root.textContent).toContain("华东单车调度助手");
    expect(root.textContent).toContain("自动筛查已关闭");
    expect(root.textContent).not.toContain("batch_dec_peak");
    expect(mocks.screeningApi.listGroups).toHaveBeenCalledWith({
      limit: 20,
      agentDefinitionId: "agent_dispatch",
    });
    expect(mocks.screeningApi.listBatches).toHaveBeenCalledWith("tenant_east_ops", {
      limit: 50,
      agentDefinitionId: "agent_dispatch",
    });

    // 设置在平台管理，确认展示外发 Google 提示，输入 Key 并开启全量筛查可保存
    await act(async () => {
      findButton(root, "设置在平台管理").click();
    });
    await settle();
    expect(document.body.textContent).toContain("发送给 Google 的上下文");
    expect(document.body.textContent).toContain("筛查会将所选对话发给 Google");

    const keyInput = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Gemini Decision API Key"]',
    );
    expect(keyInput).not.toBeNull();
    await act(async () => {
      if (keyInput) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(keyInput, "AIza-example-key-placeholder");
        keyInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await settle();
    // 展示费用估算（基于 preview）
    expect(mocks.screeningApi.previewGroup).toHaveBeenCalled();
    await act(async () => {
      findButton(document.body, "保存配置").click();
    });
    await settle();
    expect(mocks.screeningApi.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "AIza-example-key-placeholder" }),
    );
  });

  it("英文界面完整呈现运行筛查批次结果与后端英文原因文本", async () => {
    const mocks = createMocks();
    const root = renderApp(
      "tab=runs&screen=1&batch=batch_dec_peak&batchSpace=tenant_east_ops",
      mocks,
      "en",
    );
    await settle();

    expect(root.textContent).toContain("Screening batch results");
    expect(root.textContent).toContain("Category breakdown");
    expect(root.textContent).toContain(
      "A tool call failed at event #3, classified under Tool (Invalid tool parameters).",
    );
    expect(root.textContent).toContain("Invalid tool parameters");
    expect(root.textContent).not.toContain("run_xujiahui_peak");
    vi.mocked(mocks.runApi.readRunContent).mockResolvedValueOnce({
      ...runDetailFlagged,
      run: {
        ...runDetailFlagged.run,
        screening: { status: "completed", category: "no_issue", source: "decision" },
      },
      auditId: "audit_1",
    });
    await act(async () => findButton(root, "Inspect evidence").click());
    await settle();
    const drawer = document.body.querySelector('[role="dialog"]');
    expect(drawer?.textContent).toContain("Batch assessment snapshot");
    expect(drawer?.textContent).toContain("9,100 input tokens, 1 retry");
    expect(drawer?.textContent).toContain("A tool call failed at event #3");
  });

  it("发起筛查对话框显示可读空间名并在匹配为 0 时以中英文说明原因与下一步", async () => {
    const zeroEstimate: RunScreeningGroupEstimate = {
      matchedRuns: 0,
      suspiciousRuns: 0,
      plannedRuns: 0,
      maximumRuns: 1000,
      spaces: [],
      confirmation: "0".repeat(64),
      credentialConfigured: true,
      estimatedInputTokens: 0,
      estimatedCostUsd: 0,
      inputUsdPerMillion: 0.1,
    };

    const zhMocks = createMocks();
    vi.mocked(zhMocks.screeningApi.previewGroup).mockResolvedValue(zeroEstimate);
    const zhRoot = renderApp("tab=runs&screen=1", zhMocks, "zh-CN");
    await settle();
    await act(async () => {
      findButton(zhRoot, "发起筛查").click();
    });
    await settlePreview();
    const zhDialog = document.body.querySelector('[role="dialog"]');
    expect(zhDialog?.textContent).toContain("所属空间");
    expect(zhDialog?.textContent).toContain("全部空间");
    expect(zhDialog?.textContent).toContain("未匹配到已结束的用户端或 API 对话");
    expect(zhDialog?.textContent).toContain("不含试跑与评测");
    // 只有一个空间时不提示切换。
    expect(zhDialog?.textContent).not.toContain("换一个所属空间");
    expect(findButton(zhDialog as ParentNode, "开始筛查").disabled).toBe(true);

    // 清理后检查英文界面
    while (roots.length > 0) {
      const r = roots.pop();
      act(() => r?.unmount());
    }
    document.body.innerHTML = "";

    const enMocks = createMocks();
    vi.mocked(enMocks.screeningApi.previewGroup).mockResolvedValue(zeroEstimate);
    const enRoot = renderApp("tab=runs&screen=1", enMocks, "en");
    await settle();
    await act(async () => {
      findButton(enRoot, "Start screening").click();
    });
    await settlePreview();
    const enDialog = document.body.querySelector('[role="dialog"]');
    expect(enDialog?.textContent).toContain("Workspace");
    expect(enDialog?.textContent).toContain("All workspaces");
    expect(enDialog?.textContent).toContain("excludes playground and evaluations");
    expect(enDialog?.textContent).not.toContain("pick another workspace");
  });

  it("默认覆盖全部空间，可搜索选单个空间，预览与发起用同一范围和确认凭证", async () => {
    const mocks = createMocks();
    mocks.tenantApi.listTenants = vi.fn(async () => [
      ...tenants,
      {
        tenantId: "tenant_personal_lin",
        displayName: "lin.zhiyuan@example.com",
        kind: "personal" as const,
        isDefault: false,
      },
    ]);
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    const dialog = await openLaunch(root);
    expect(lastPreview(mocks)).not.toHaveProperty("tenantId");
    // 在某个 Agent 里发起时预选它。
    expect(lastPreview(mocks)?.agentDefinitionIds).toEqual(["agent_dispatch"]);
    const workspace = dialog.querySelector<HTMLElement>(".ant-select");
    await act(async () => {
      workspace?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    await settle();
    const option = Array.from(
      document.body.querySelectorAll<HTMLElement>(".ant-select-item-option"),
    ).find((el) => el.textContent?.includes("lin.zhiyuan@example.com"));
    await act(async () => {
      option?.click();
    });
    await settlePreview();
    expect(lastPreview(mocks)?.tenantId).toBe("tenant_personal_lin");
    await act(async () => {
      findButton(dialog, "开始筛查").click();
    });
    await settle();
    expect(mocks.screeningApi.launchGroup).toHaveBeenCalledWith(
      lastPreview(mocks),
      "c".repeat(64),
      expect.stringMatching(/^scr-/u),
    );
  });

  it("条数边界：非整数禁止发起，超过匹配数给出说明，超过单批上限说明原因", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    const dialog = await openLaunch(root);
    const submit = () => findButton(dialog, "开始筛查");

    await typeLimit(dialog, "1.5");
    expect(dialog.textContent).toContain("请输入不小于 1 的整数");
    expect(submit().disabled).toBe(true);

    await typeLimit(dialog, "1");
    expect(lastPreview(mocks)?.limit).toBe(1);
    expect(submit().disabled).toBe(false);

    await typeLimit(dialog, "900");
    expect(dialog.textContent).toContain("842");
    expect(submit().disabled).toBe(false);

    // 匹配数不超过单批上限时，填得再大也可以发起。
    await typeLimit(dialog, "5000");
    expect(lastPreview(mocks)?.limit).toBe(1000);
    expect(submit().disabled).toBe(false);

    vi.mocked(mocks.screeningApi.previewGroup).mockResolvedValue({
      ...(await mocks.screeningApi.previewGroup(lastPreview(mocks) as never)),
      matchedRuns: 3200,
    });
    // 换一个范围触发新的预览。
    await typeLimit(dialog, "50");
    await typeLimit(dialog, "1001");
    expect(dialog.textContent).toContain("单批最多 1000 条");
    expect(dialog.textContent).toContain("请缩小时间范围，分几批筛查");
    expect(submit().disabled).toBe(true);
  });

  it("范围连续变化时只发最后一次预览，在途的旧预览被取消且结果不落到界面", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    const dialog = await openLaunch(root);
    const previewGroup = vi.mocked(mocks.screeningApi.previewGroup);
    const template = await previewGroup.mock.results[0]?.value;
    // 打开时的预填只应产生一次请求。
    expect(previewGroup).toHaveBeenCalledTimes(1);

    let finishStale: (() => void) | undefined;
    previewGroup.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishStale = () => resolve({ ...template, matchedRuns: 7777 });
        }),
    );
    await typeLimit(dialog, "7");
    const staleSignal = previewGroup.mock.calls.at(-1)?.[1];
    expect(staleSignal?.aborted).toBe(false);

    previewGroup.mockClear();
    const input = dialog.querySelector<HTMLInputElement>("#screening-limit") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    for (const value of ["5", "50", "500"]) {
      await act(async () => {
        setter?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await settlePreview();
    expect(staleSignal?.aborted).toBe(true);
    expect(previewGroup.mock.calls.map(([scope]) => scope.limit)).toEqual([500]);
    await act(async () => {
      finishStale?.();
    });
    await settle();
    expect(dialog.textContent).not.toContain("7,777");
    expect(findButton(dialog, "开始筛查").disabled).toBe(false);
  });

  it("预览失败时说明原因并可重试", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.previewGroup).mockRejectedValueOnce(
      new AdminApiError("无法连接后台控制服务。", 0, true),
    );
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    const dialog = await openLaunch(root);
    expect(dialog.textContent).toContain("预览失败，暂时不能开始筛查");
    expect(dialog.textContent).toContain("无法连接后台控制服务。");
    expect(dialog.textContent).toContain("仍然失败时，缩小时间范围或只选一个空间");
    expect(findButton(dialog, "开始筛查").disabled).toBe(true);

    await act(async () => {
      findButton(dialog, "重试").click();
    });
    await settlePreview();
    expect(dialog.textContent).not.toContain("预览失败");
    expect(findButton(dialog, "开始筛查").disabled).toBe(false);
  });

  it("409 时提示重新预览并保留已填内容，重试沿用幂等键", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.launchGroup)
      .mockRejectedValueOnce(new AdminApiError("unreachable", 0, true))
      .mockRejectedValueOnce(new AdminApiError("conflict", 409, false));
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    const dialog = await openLaunch(root);
    await typeLimit(dialog, "37");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await act(async () => {
        findButton(dialog, "开始筛查").click();
      });
      await settle();
    }
    const calls = vi.mocked(mocks.screeningApi.launchGroup).mock.calls;
    expect(calls[1]?.[2]).toBe(calls[0]?.[2]);
    expect(dialog.textContent).toContain("请重新预览");
    expect(findButton(dialog, "开始筛查").disabled).toBe(true);
    const previews = vi.mocked(mocks.screeningApi.previewGroup).mock.calls.length;
    await act(async () => {
      findButton(dialog, "重新预览").click();
    });
    await settlePreview();
    expect(vi.mocked(mocks.screeningApi.previewGroup).mock.calls.length).toBeGreaterThan(previews);
    expect(dialog.querySelector<HTMLInputElement>("#screening-limit")?.value).toBe("37");
    expect(findButton(dialog, "开始筛查").disabled).toBe(false);
  });

  it("读不到筛查设置时只说明原因，不渲染表单，也不请求费用预估", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.getSettings).mockRejectedValue(
      new AdminApiError("没有权限", 403, false),
    );
    const root = renderApp("tab=runs&screen=1", mocks);
    await settle();
    await act(async () => findButton(root, "设置在平台管理").click());
    await settle();
    expect(root.querySelector(".screening-settings [role=alert]")).not.toBeNull();
    expect(root.querySelector(".screening-settings-section")).toBeNull();
    expect(mocks.screeningApi.previewGroup).not.toHaveBeenCalled();
  });

  it("升级沿用的自动筛查写明覆盖范围，改动 Agent 范围须确认后才保存", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.getSettings).mockResolvedValue({
      credentialConfigured: true,
      automatic: { enabled: true, agentDefinitionIds: ["agent_dispatch"], allSpaces: false },
      disclosure: { zh: "", en: "" },
    });
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    await act(async () => {
      findButton(root, "设置在平台管理").click();
    });
    await settle();
    expect(document.body.textContent).toContain("只覆盖升级前已开启的空间");
    // 旧范围配置下开关说明不能同时声称覆盖全部空间。
    expect(document.body.textContent).not.toContain("开启后对全部空间");
    expect(document.body.textContent).toContain("所有空间共用此密钥，筛查会将所选对话发给 Google");

    const allAgents = Array.from(document.body.querySelectorAll("label")).find(
      (label) => label.textContent === "全部 Agent",
    );
    await act(async () => {
      allAgents?.click();
    });
    await act(async () => {
      findButton(document.body, "保存配置").click();
    });
    await settle();
    expect(mocks.screeningApi.saveSettings).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("自动筛查将覆盖全部空间");
    await act(async () => {
      findButton(document.body, "确认并保存").click();
    });
    await settle();
    expect(mocks.screeningApi.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ automatic: { enabled: true, agentDefinitionIds: [] } }),
    );
  });

  it("跨空间批次结果写明每条所属空间，不显示裸 ID", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs&screen=1&group=group_dec_peak", mocks, "zh-CN");
    await settle();
    expect(mocks.screeningApi.listGroupResults).toHaveBeenCalledWith("group_dec_peak", {
      limit: 100,
    });
    expect(root.querySelector("tbody .screening-cell-spaces")?.textContent).toBe(
      "华东单车运营空间",
    );
    expect(root.textContent).not.toContain("tenant_east_ops");
    expect(root.textContent).not.toContain("group_dec_peak");
  });

  it("复用已有结果的批次组写明条数和判定时间", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.getGroup).mockResolvedValue({
      ...sampleGroup,
      reusedRuns: 16,
      reusedFinishedAt: "2026-12-20T00:00:00.000Z",
    });
    const root = renderApp("tab=runs&screen=1&group=group_dec_peak", mocks, "zh-CN");
    await settle();
    expect(root.textContent).toContain("复用已有结果 16 条");
  });

  it("发起筛查对话框选完单个 Agent 后立即收起下拉框，接着切最近 24 小时并提交准确范围", async () => {
    const mocks = createMocks();
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    await act(async () => {
      findButton(root, "发起筛查").click();
    });
    await settle();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    // 有匹配时不显示 0 匹配说明
    expect(dialog?.textContent).not.toContain("试跑和评测不计入");

    const selector = dialog?.querySelectorAll<HTMLElement>(".ant-select")[1];
    expect(selector).not.toBeNull();
    await act(async () => {
      selector?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      selector?.click();
    });
    await settle();
    const option = Array.from(
      document.body.querySelectorAll<HTMLElement>(".ant-select-item-option"),
    ).find((el) => el.textContent?.includes("骑行客诉与退费专员"));
    expect(option).toBeDefined();
    await act(async () => {
      option?.click();
    });
    await settle();
    // 下拉框已收起，不会挡住下方的时间范围选项
    const visibleDropdowns = Array.from(
      document.body.querySelectorAll<HTMLElement>(".ant-select-dropdown"),
    ).filter((el) => !el.classList.contains("ant-select-dropdown-hidden"));
    expect(visibleDropdowns).toHaveLength(0);

    // 切换时间范围到最近 24 小时并提交
    const last24h = Array.from(
      dialog?.querySelectorAll<HTMLElement>(".ant-segmented-item") ?? [],
    ).find((el) => el.textContent?.includes("最近 24 小时"));
    expect(last24h).toBeDefined();
    await act(async () => {
      last24h?.click();
    });
    await settlePreview();
    await act(async () => {
      findButton(dialog as ParentNode, "开始筛查").click();
    });
    await settle();

    expect(mocks.screeningApi.launchGroup).toHaveBeenCalledTimes(1);
    const launchedScope = vi.mocked(mocks.screeningApi.launchGroup).mock.calls[0]?.[0];
    expect(launchedScope?.agentDefinitionIds).toEqual(["agent_dispatch", "agent_refund"]);
    const spanHours =
      (Date.parse(launchedScope?.createdTo ?? "") - Date.parse(launchedScope?.createdFrom ?? "")) /
      3_600_000;
    expect(spanHours).toBeGreaterThan(23.5);
    expect(spanHours).toBeLessThan(24.5);
  });

  it("运行筛查列表在空间尚未加载完时保持加载态，不闪现空列表提示", async () => {
    let resolveTenants!: (
      value: readonly {
        readonly tenantId: string;
        readonly kind: "personal" | "team";
        readonly displayName: string;
        readonly isDefault: boolean;
      }[],
    ) => void;
    const pendingTenants = new Promise<
      readonly {
        readonly tenantId: string;
        readonly kind: "personal" | "team";
        readonly displayName: string;
        readonly isDefault: boolean;
      }[]
    >((resolve) => {
      resolveTenants = resolve;
    });
    const mocks = createMocks();
    mocks.tenantApi.listTenants = vi.fn(() => pendingTenants);
    const root = renderApp("tab=runs&screen=1", mocks);
    await settle();

    expect(root.querySelector('[aria-label="正在读取…"]')).not.toBeNull();
    expect(root.textContent).not.toContain("还没有跨空间批次");

    await act(async () => {
      resolveTenants([
        {
          tenantId: "tenant_east_ops",
          kind: "personal",
          displayName: "华东单车运营空间",
          isDefault: true,
        },
      ]);
    });
    await settle();

    expect(root.textContent).toContain("华东单车运营空间");
    expect(root.textContent).toContain("华东单车调度助手");
  });

  it("含多个 Agent 的批次写明条数是整批的，展开看问题运行并加入评测集", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.listGroups).mockResolvedValue({
      items: [
        {
          ...sampleGroup,
          scope: { ...sampleGroup.scope, agentDefinitionIds: ["agent_dispatch", "agent_refund"] },
        },
      ],
    });
    const root = renderApp("tab=runs&screen=1", mocks);
    await settle();
    expect(root.textContent).toContain("条数为整批");
    await act(async () =>
      root.querySelector<HTMLTableRowElement>(".screening-batch-table tbody tr")?.click(),
    );
    await settle();
    expect(mocks.screeningApi.listGroupResults).toHaveBeenCalledWith("group_dec_peak", {
      limit: 100,
    });
    const panel = root.querySelector(".screening-batch-panel");
    expect(panel?.textContent).toContain("检出问题的运行");
    expect(panel?.textContent).not.toContain("run_xujiahui_peak");
    await act(async () => findButton(panel as Element, "加入评测集").click());
    await settle();
    await chooseSuite("早晚高峰调度核心题目");
    await confirmAdd();
    expect(mocks.evaluationApi.importSourceCases).toHaveBeenCalledWith("suite_peak_dispatch", {
      items: [expect.objectContaining(runKey(runFlagged))],
    });
  });

  it("筛查子视图仅在两类批次都为空时显示空态，有单空间批次时隐藏空态块", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.listGroups).mockResolvedValue({ items: [] });
    vi.mocked(mocks.screeningApi.listBatches).mockResolvedValue({ items: [sampleBatch] });
    const rootWithSingle = renderApp("tab=runs&screen=1", mocks);
    await settle();
    expect(rootWithSingle.querySelector(".ant-empty")).toBeNull();
    expect(rootWithSingle.querySelectorAll(".screening-batch-table tbody tr")).toHaveLength(1);

    const emptyMocks = createMocks();
    vi.mocked(emptyMocks.screeningApi.listGroups).mockResolvedValue({ items: [] });
    vi.mocked(emptyMocks.screeningApi.listBatches).mockResolvedValue({ items: [] });
    const rootEmpty = renderApp("tab=runs&screen=1", emptyMocks);
    await settle();
    expect(rootEmpty.querySelectorAll(".ant-empty")).toHaveLength(1);
    expect(rootEmpty.textContent).toContain("暂无筛查批次");
  });

  it("平台运行筛查设置页使用标准开关、轻灰密钥说明和描边次要按钮", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.getSettings).mockResolvedValue({
      credentialConfigured: true,
      automatic: { enabled: false, agentDefinitionIds: [], allSpaces: true },
      disclosure: { zh: "", en: "" },
    });
    const root = renderApp("tab=runs&screen=1", mocks, "zh-CN");
    await settle();
    await act(async () => {
      findButton(root, "设置在平台管理").click();
    });
    await settle();

    // 已配置密钥时不显示橙红 warning 告警框，也不在页头漂浮孤立胶囊
    expect(root.querySelector(".screening-settings .ant-alert-warning")).toBeNull();
    expect(root.querySelector(".workspace-page-head .screening-sub-tag")).toBeNull();
    // 自动全量筛查使用标准 Switch 控件
    const autoSwitch = root.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="自动全量筛查"]',
    );
    expect(autoSwitch).not.toBeNull();
    expect(autoSwitch?.getAttribute("aria-checked")).toBe("false");
    // 「按 Agent 单独设置」使用标准描边按钮，不再是纯文字 link 按钮
    const perAgentBtn = findButton(root, "按 Agent 单独设置");
    expect(perAgentBtn.classList.contains("ant-btn-link")).toBe(false);
  });

  it.each([
    ["空间目录", (mocks: ReturnType<typeof createMocks>) => mocks.tenantApi.listTenants],
    ["跨空间批次", (mocks: ReturnType<typeof createMocks>) => mocks.screeningApi.listGroups],
    ["当前空间批次", (mocks: ReturnType<typeof createMocks>) => mocks.screeningApi.listBatches],
  ])("%s读取失败时只显示错误，不显示空态", async (_, read) => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.listGroups).mockResolvedValue({ items: [] });
    vi.mocked(mocks.screeningApi.listBatches).mockResolvedValue({ items: [] });
    vi.mocked(read(mocks) as () => Promise<never>).mockRejectedValue(
      new AdminApiError("无法连接后台控制服务。", 503, true),
    );
    const root = renderApp("tab=runs&screen=1", mocks);
    await settle();
    expect(root.querySelector(".ant-alert-error")).not.toBeNull();
    expect(root.querySelector(".ant-empty")).toBeNull();
    expect(root.textContent).not.toContain("暂无筛查批次");
  });

  async function openSettings(mocks: ReturnType<typeof createMocks>) {
    vi.mocked(mocks.screeningApi.getSettings).mockResolvedValue({
      credentialConfigured: true,
      automatic: { enabled: true, agentDefinitionIds: [], allSpaces: true },
      disclosure: { zh: "", en: "" },
    });
    const root = renderApp("tab=runs&screen=1", mocks);
    await settle();
    await act(async () => {
      findButton(root, "设置在平台管理").click();
    });
    await settle();
    return root;
  }

  it("选定范围一个 Agent 都没选时不预览也不能保存", async () => {
    const mocks = createMocks();
    const root = await openSettings(mocks);
    const previews = vi.mocked(mocks.screeningApi.previewGroup).mock.calls.length;
    const selected = [...root.querySelectorAll("label")].find(
      (label) => label.textContent === "仅选定 Agent",
    );
    await act(async () => {
      selected?.click();
    });
    await settle();
    expect(findButton(root, "保存配置").disabled).toBe(true);
    expect(mocks.screeningApi.previewGroup).toHaveBeenCalledTimes(previews);
    expect(root.querySelector(".screening-estimate-grid")).toBeNull();
  });

  it("费用估算失败时不说近 7 天无对话", async () => {
    const mocks = createMocks();
    vi.mocked(mocks.screeningApi.previewGroup).mockRejectedValue(
      new AdminApiError("无法连接后台控制服务。", 503, true),
    );
    const root = await openSettings(mocks);
    expect(mocks.screeningApi.previewGroup).toHaveBeenCalled();
    expect(root.textContent).not.toContain("近 7 天无已完成对话");
  });
});
