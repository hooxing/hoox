// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type {
  RunScreeningBatch,
  RunScreeningDetail,
  RunScreeningEstimate,
  RunScreeningResultPage,
  RunScreeningSettings,
} from "@hoox/protocol";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import type { IntegrationTenantDto } from "./integration-api.js";
import type { RunDetailDto, RunExplorerApiContract, RunSummaryDto } from "./run-explorer-api.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import { settle } from "./testing/query-client-registry.js";

const roots: Root[] = [];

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
  const estimate: RunScreeningEstimate = {
    matchedRuns: 842,
    suspiciousRuns: 96,
    plannedRuns: 100,
    credentialConfigured: false,
    estimatedInputTokens: 800_000,
    estimatedCostUsd: 0.08,
    inputUsdPerMillion: 0.1,
    windowDays: 7,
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
    saveSettings: vi.fn(async (_tid, input) => ({
      credentialConfigured:
        input.apiKey === null ? false : Boolean(input.apiKey || settings.credentialConfigured),
      automatic: input.automatic ?? settings.automatic,
      disclosure: settings.disclosure,
    })),
    preview: vi.fn(async () => estimate),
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
          name: "早晚高峰调度核心用例",
          status: "active",
          contentVersion: 3,
          caseCount: 28,
        },
      ],
      canCreate: true,
    })),
    previewImportSource: vi.fn(async () => ({
      tenantId: "tenant_east_ops",
      runId: "run_xujiahui_peak",
      suggestedAssertions: [],
    })),
    importSourceCase: vi.fn(async () => ({
      testCase: {
        name: "徐家汇早高峰调运",
        content: { inputText: runFlagged.userInput, assertions: [] },
      },
    })),
  } as unknown as EvaluationRedesignApiContract;
  const controlApi = {
    getControlAccess: vi.fn(async () => ({ allowed: true, actor: { displayName: "林致远" } })),
    listAgentDefinitions: vi.fn(async () => agentsResponse),
  } as unknown as AdminControlApiContract & AgentDefinitionApiContract;
  const skillApi = {
    getPublicationAccess: vi.fn(async () => true),
  } as unknown as SkillAdminApiContract;
  const tenantApi = { listTenants: vi.fn(async () => tenants) };

  return { screeningApi, runApi, evaluationApi, controlApi, skillApi, tenantApi };
}

function renderApp(
  initialPath: string,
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
        <App
          apiClient={mocks.skillApi}
          controlApi={mocks.controlApi}
          agentApi={mocks.controlApi}
          runApi={mocks.runApi}
          evaluationRedesignApi={mocks.evaluationApi}
          runScreeningApi={mocks.screeningApi}
          tenantApi={mocks.tenantApi}
          initialPath={initialPath}
        />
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
    const root = renderApp("/runs", mocks);
    await settle();
    expect(root.querySelector(".run-table tbody tr")).not.toBeNull();
    expect(root.textContent).not.toContain("全部有问题");
    expect(root.textContent).not.toContain("单条筛查");
    expect(root.textContent).not.toContain("未筛查");
  });

  it("运行记录页支持按问题分类过滤、单条筛查、打开证据抽屉并人工改类与加入评测集", async () => {
    const mocks = createMocks();
    const root = renderApp("/runs", mocks);
    await settle();

    // 不展示裸 Run ID 或 Tenant ID
    expect(root.textContent).toContain("华东单车调度助手");
    expect(root.textContent).toContain("工具");
    expect(root.textContent).toContain("工具参数不合理");
    expect(root.textContent).not.toContain("run_xujiahui_peak");
    expect(root.textContent).not.toContain("tenant_east_ops");

    // 分类筛选沿用「全部工作区」，不把第一条记录的空间加入请求。
    await act(async () => {
      findButton(root, "全部有问题").click();
    });
    await settle();
    expect(mocks.runApi.listRuns).toHaveBeenLastCalledWith({ screeningCategory: "has_issue" });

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
      findButton(root, "定位证据").click();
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

    // 点击「加入评测集」打开导入弹窗并走现有 importSourceCase 接口
    await act(async () => {
      const buttons = Array.from(document.body.querySelectorAll("button")).filter((b) =>
        b.textContent?.trim().includes("加入评测集"),
      );
      buttons[buttons.length - 1]?.click();
    });
    await settle();
    expect(document.body.textContent).toContain("早晚高峰调度核心用例");
    await act(async () => {
      findButton(document.body, "确认导入评测集").click();
    });
    await settle();
    expect(mocks.evaluationApi.importSourceCase).toHaveBeenCalledWith(
      "suite_peak_dispatch",
      expect.objectContaining({
        tenantId: "tenant_east_ops",
        runId: "run_xujiahui_peak",
      }),
    );
  });

  it("评测→运行筛查页展示配置外发提示、全量筛查费用估算，以及批次分类分布与明细", async () => {
    const mocks = createMocks();
    const root = renderApp("/evaluations/screening", mocks);
    await settle();

    expect(root.textContent).toContain("华东单车运营空间");
    expect(root.textContent).toContain("华东单车调度助手");
    expect(root.textContent).toContain("全量自动筛查：已关闭");
    expect(root.textContent).not.toContain("batch_dec_peak");

    // 打开筛查配置抽屉，确认展示外发 Google 提示，输入 Key 并开启全量筛查可保存
    await act(async () => {
      findButton(root, "筛查配置").click();
    });
    await settle();
    expect(document.body.textContent).toContain("发送给 Google 的上下文");
    expect(document.body.textContent).toContain("平台凭据、内部地址和签名链接始终排除");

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
    expect(mocks.screeningApi.preview).toHaveBeenCalled();
    await act(async () => {
      findButton(document.body, "保存配置").click();
    });
    await settle();
    expect(mocks.screeningApi.saveSettings).toHaveBeenCalledWith(
      "tenant_east_ops",
      expect.objectContaining({ apiKey: "AIza-example-key-placeholder" }),
    );
  });

  it("英文界面完整呈现运行筛查批次结果与后端英文原因文本", async () => {
    const mocks = createMocks();
    const root = renderApp("/evaluations/screening/tenant_east_ops/batch_dec_peak", mocks, "en");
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
    const zeroEstimate: RunScreeningEstimate = {
      matchedRuns: 0,
      suspiciousRuns: 0,
      plannedRuns: 0,
      credentialConfigured: true,
      estimatedInputTokens: 0,
      estimatedCostUsd: 0,
      inputUsdPerMillion: 0.1,
      windowDays: 7,
    };

    const zhMocks = createMocks();
    vi.mocked(zhMocks.screeningApi.preview).mockResolvedValue(zeroEstimate);
    const zhRoot = renderApp("/evaluations/screening", zhMocks, "zh-CN");
    await settle();
    await act(async () => {
      findButton(zhRoot, "发起筛查").click();
    });
    await settle();
    const zhDialog = document.body.querySelector('[role="dialog"]');
    expect(zhDialog?.textContent).toContain("所属空间");
    expect(zhDialog?.textContent).toContain("华东单车运营空间");
    expect(zhDialog?.textContent).toContain("用户的真实对话");
    expect(zhDialog?.textContent).toContain("试跑和评测不计入");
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
    vi.mocked(enMocks.screeningApi.preview).mockResolvedValue(zeroEstimate);
    const enRoot = renderApp("/evaluations/screening", enMocks, "en");
    await settle();
    await act(async () => {
      findButton(enRoot, "Start screening").click();
    });
    await settle();
    const enDialog = document.body.querySelector('[role="dialog"]');
    expect(enDialog?.textContent).toContain("Workspace");
    expect(enDialog?.textContent).toContain("华东单车运营空间");
    expect(enDialog?.textContent).toContain("playground and evaluation runs are excluded");
    expect(enDialog?.textContent).not.toContain("pick another workspace");
  });

  it("发起筛查抽屉内可换到个人空间，预估与提交按所选空间", async () => {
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
    const root = renderApp("/evaluations/screening", mocks, "zh-CN");
    await settle();
    await act(async () => {
      findButton(root, "发起筛查").click();
    });
    await settle();
    const dialog = document.body.querySelector('[role="dialog"]');
    const workspace = dialog?.querySelector<HTMLElement>(".ant-select");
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
    await settle();
    expect(vi.mocked(mocks.screeningApi.preview).mock.calls.at(-1)?.[0].tenantId).toBe(
      "tenant_personal_lin",
    );
    await act(async () => {
      findButton(dialog as ParentNode, "开始筛查").click();
    });
    await settle();
    expect(vi.mocked(mocks.screeningApi.launch).mock.calls[0]?.[0].tenantId).toBe(
      "tenant_personal_lin",
    );
  });

  it("发起筛查对话框选完单个 Agent 后立即收起下拉框，接着切最近 24 小时并提交准确范围", async () => {
    const mocks = createMocks();
    const root = renderApp("/evaluations/screening", mocks, "zh-CN");
    await settle();
    await act(async () => {
      findButton(root, "发起筛查").click();
    });
    await settle();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    // 有匹配时不显示 0 匹配说明
    expect(dialog?.textContent).not.toContain("试跑和评测不计入");

    const selector = dialog?.querySelector<HTMLElement>(".ant-select-selector, .ant-select");
    expect(selector).not.toBeNull();
    await act(async () => {
      selector?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      selector?.click();
    });
    await settle();
    const option = Array.from(
      document.body.querySelectorAll<HTMLElement>(".ant-select-item-option"),
    ).find((el) => el.textContent?.includes("华东单车调度助手"));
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
    await settle();
    await act(async () => {
      findButton(dialog as ParentNode, "开始筛查").click();
    });
    await settle();

    expect(mocks.screeningApi.launch).toHaveBeenCalledTimes(1);
    const launchedScope = vi.mocked(mocks.screeningApi.launch).mock.calls[0]?.[0];
    expect(launchedScope?.agentDefinitionIds).toEqual(["agent_dispatch"]);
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
    const root = renderApp("/evaluations/screening", mocks);
    await settle();

    expect(root.querySelector('[aria-label="正在读取…"]')).not.toBeNull();
    expect(root.textContent).not.toContain("当前空间暂无运行筛查记录");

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
});
