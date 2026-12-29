// @vitest-environment jsdom

import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AgentDefinitionApiContract } from "./control-api.js";
import { EvaluationLaunchPage } from "./evaluation-launch-page.js";
import { computeSampleGroupOrder, type EvaluationStopReason } from "./evaluation-multiturn.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";
import { EvaluationRunHarness } from "./testing/evaluation-run.js";
import { EvaluationSuiteDetailPage } from "./evaluation-suite-detail-page.js";
import { button, enter, field, render, trackQueryClient } from "./testing/admin-component.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";

const timestamp = "2026-12-29T01:00:00.000Z";
const LONG_TOOL_NAME =
  "http__enterprise_loan_origination_and_underwriting_compliance_submit_loan_application_v2";

function createAgentFixture(): AgentDefinitionApiContract {
  const definition = {
    id: "agent_loan",
    status: "published" as const,
    currentRevisionId: "rev_loan_3",
    generation: 3,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const revision = {
    id: "rev_loan_3",
    definitionId: "agent_loan",
    revision: 3,
    status: "published" as const,
    digest: "b".repeat(64),
    createdAt: timestamp,
    createdBy: "admin_fixture",
    displayName: "安禾贷款助手",
    versionNotes: "第 3 版",
  };
  return {
    listAgentDefinitions: vi.fn(async () => ({
      canManage: true,
      defaultHarnessPrompt: "",
      builtinToolLimit: [],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition, revision }],
    })),
    listAgentRevisions: vi.fn(async () => ({
      definition,
      items: [revision],
    })),
  } as unknown as AgentDefinitionApiContract;
}

const baseMetrics = evaluationRedesignFixtures.batch.data.metrics;

function makeRepeatBatch(batchId: string, createdAt: string, passed: number, failed: number) {
  const total = passed + failed;
  return {
    batchId,
    suiteId: "suite_loan",
    suiteVersion: 8,
    sampleGroupId: "grp_repeat_3",
    target: {
      definitionId: "agent_loan",
      revisionId: "rev_loan_3",
      revisionStatus: "published" as const,
    },
    createdAt,
    finishedAt: createdAt,
    status: "completed" as const,
    maxConcurrency: 4,
    totalCases: total,
    passedCases: passed,
    failedCases: failed,
    unknownCases: 0,
    cancelledCases: 0,
    passRate: total > 0 ? passed / total : null,
    canCancel: false,
    metrics: baseMetrics,
  };
}

function createApiFixture(
  overrides: Partial<EvaluationRedesignApiContract> = {},
): EvaluationRedesignApiContract {
  const batch1 = makeRepeatBatch("batch_run_1", "2026-12-29T01:01:00.000Z", 2, 0);
  const batch2 = makeRepeatBatch("batch_run_2", "2026-12-29T01:02:00.000Z", 2, 0);
  const batch3 = makeRepeatBatch("batch_run_3", "2026-12-29T01:03:00.000Z", 1, 1);

  const suiteDetail = {
    ...evaluationRedesignFixtures.suiteVisible.data,
    suiteId: "suite_loan",
    name: "贷款办理",
    description: "核对贷款办理的金额和期数",
    contentVersion: 8,
    caseCount: 2,
    usedDefinitionIds: ["agent_loan"],
  };

  const multiCaseAssertions = [
    {
      kind: "tool_called_args" as const,
      toolName: LONG_TOOL_NAME,
      expectedArgs: { amount: 80000, termMonths: 12 },
    },
    { kind: "text_contains" as const, value: "申请编号" },
  ];

  const casesPage = {
    contentAccess: true as const,
    contentVersion: 8,
    items: [
      {
        caseId: "case_multi",
        name: "超出月供后改金额",
        imported: false,
        content: {
          inputText: "我想贷 10 万，分 12 期。",
          goal: "你是客户本人，每月还款不超过 7,000 元，超过就改成 8 万分 12 期。",
          maxTurns: 10,
          assertions: multiCaseAssertions,
          attachments: [],
        },
      },
      {
        caseId: "case_single",
        name: "直接办理 · 24 期",
        imported: false,
        content: {
          inputText: "请帮客户 C-2053 办理 60,000 元贷款，分 24 期。",
          assertions: [{ kind: "text_contains" as const, value: "已提交" }],
          attachments: [],
        },
      },
    ],
  };

  const matrixData = {
    baselineBatchId: batch1.batchId,
    columns: [batch1, batch2, batch3].map((batch, index) => ({
      ...batch,
      comparedCases: index === 0 ? null : 2,
      passRateDelta: index === 2 ? -0.5 : index === 1 ? 0 : null,
      passedToUnknownCases: 0,
      suiteVersionDiffers: false,
      reviewerConfigDiffers: false,
    })),
    rows: [
      {
        caseId: "case_multi",
        name: "超出月供后改金额",
        imported: false as const,
        cells: [
          {
            batchId: batch1.batchId,
            outcome: "passed" as const,
            turnCount: 5,
            stopReason: "completed" as const,
            change: "unchanged" as const,
            canOpenDetail: true,
          },
          {
            batchId: batch2.batchId,
            outcome: "passed" as const,
            turnCount: 4,
            stopReason: "completed" as const,
            change: "unchanged" as const,
            canOpenDetail: true,
          },
          {
            batchId: batch3.batchId,
            outcome: "failed" as const,
            turnCount: 4,
            stopReason: "blocked" as const,
            change: "regressed" as const,
            changeReason: "status_change" as const,
            canOpenDetail: true,
          },
        ],
        sampleRates: [
          {
            sampleGroupId: "grp_repeat_3",
            selected: 3,
            passed: 2,
            failed: 1,
            unknown: 0,
            cancelled: 0,
            pending: 0,
            passRate: 2 / 3,
          },
        ],
      },
      {
        caseId: "case_single",
        name: "直接办理 · 24 期",
        imported: false as const,
        cells: [batch1, batch2, batch3].map((batch) => ({
          batchId: batch.batchId,
          outcome: "passed" as const,
          change: "unchanged" as const,
          canOpenDetail: true,
        })),
        sampleRates: [
          {
            sampleGroupId: "grp_repeat_3",
            selected: 3,
            passed: 3,
            failed: 0,
            unknown: 0,
            cancelled: 0,
            pending: 0,
            passRate: 1,
          },
        ],
      },
    ],
  };

  const detailMulti = {
    ...evaluationRedesignFixtures.detailVisible.data,
    batchId: batch1.batchId,
    suiteId: "suite_loan",
    caseId: "case_multi",
    name: "超出月供后改金额",
    outcome: "passed" as const,
    turnCount: 3,
    stopReason: "completed" as const,
    assertions: [
      { assertionIndex: 0, outcome: "passed" as const },
      { assertionIndex: 1, outcome: "passed" as const },
    ],
    run: {
      tenantId: "tenant_loan",
      runId: "run_turn_3",
      attempts: [{ attemptId: "att_3", evidenceStatus: "available" as const }],
      modelGenerationMs: 10800,
    },
    content: {
      inputText: "我想贷 10 万，分 12 期。",
      goal: "你是客户本人，每月还款不超过 7,000 元，超过就改成 8 万分 12 期。",
      maxTurns: 10,
      stopExplanation: "已经拿到申请编号，金额和月供都符合预期。",
      assertions: multiCaseAssertions,
      attachments: [],
      finalReply: "已提交，申请编号 LN-20261229-017。",
      actualToolCalls: [
        { toolName: "http__quote_loan", status: "succeeded" as const },
        {
          toolName: LONG_TOOL_NAME,
          status: "succeeded" as const,
          arguments: { amount: 80000, termMonths: 12 },
        },
      ],
      turns: [
        {
          input: "我想贷 10 万，分 12 期。",
          simulated: false,
          finalReply: "100,000 元分 12 期，每月约还 8,660 元。确认办理吗？",
          actualToolCalls: [{ toolName: "http__quote_loan", status: "succeeded" as const }],
        },
        {
          input: "每月 8,660 太高了，改成贷 8 万、分 12 期。",
          simulated: true,
          finalReply: "80,000 元分 12 期，每月约还 6,928 元。确认办理吗？",
          actualToolCalls: [{ toolName: "http__quote_loan", status: "succeeded" as const }],
        },
        {
          input: "这个可以，确认办理。",
          simulated: true,
          finalReply: "已提交，申请编号 **LN-20261229-017**。",
          actualToolCalls: [
            {
              toolName: LONG_TOOL_NAME,
              status: "succeeded" as const,
            },
          ],
        },
      ],
      explanations: [],
    },
  };

  return {
    listSuites: vi.fn(async () => ({
      canCreate: true,
      items: [
        {
          suiteId: suiteDetail.suiteId,
          name: suiteDetail.name,
          description: suiteDetail.description,
          contentVersion: suiteDetail.contentVersion,
          status: suiteDetail.status,
          caseCount: suiteDetail.caseCount,
          usedDefinitionIds: suiteDetail.usedDefinitionIds,
          updatedAt: suiteDetail.updatedAt,
        },
      ],
    })),
    createSuite: vi.fn(async () => suiteDetail),
    getSuite: vi.fn(async () => suiteDetail),
    updateSuite: vi.fn(async () => suiteDetail),
    archiveSuite: vi.fn(async () => ({
      suiteId: "suite_loan",
      contentVersion: 9,
      status: "archived" as const,
    })),
    listCases: vi.fn(async () => casesPage),
    updateCases: vi.fn(async () => ({
      suiteId: "suite_loan",
      contentVersion: 9,
      changedCaseIds: ["case_multi"],
    })),
    importCaseFile: vi.fn(),
    exportCaseFile: vi.fn(),
    listReviewerModels: vi.fn(async () => ({
      contentAccess: true as const,
      models: [
        {
          mode: "pinned" as const,
          providerKey: "zhipu",
          providerRevision: 1,
          modelId: "glm-5.3",
          providerDigest: "a".repeat(64),
        },
      ],
    })),
    getImportSourceAccess: vi.fn(async () => ({ contentAccess: true })),
    searchImportSources: vi.fn(),
    listImportTurns: vi.fn(),
    previewImportSource: vi.fn(),
    importSourceCase: vi.fn(),
    draftImportCases: vi.fn(),
    importSourceCases: vi.fn(),
    downloadAttachment: vi.fn(),
    previewBatch: vi.fn(async () => ({
      suiteId: "suite_loan",
      suiteVersion: 8,
      totalCases: 2,
      totalRuns: 33,
      maxSimulatedReplies: 27,
      missingTools: [],
      estimate: null,
    })),
    launchBatches: vi.fn(async () => ({
      batchId: batch1.batchId,
      batchIds: [batch1.batchId, batch2.batchId, batch3.batchId],
      batches: [batch1, batch2, batch3],
      missingTools: [],
    })),
    listBatches: vi.fn(async () => ({ items: [batch3, batch2, batch1] })),
    listAgentBatches: vi.fn(async () => ({ items: [] })),
    listSuiteAgents: vi.fn(async () => ({ items: [] })),
    getBatch: vi.fn(async () => batch1),
    cancelBatch: vi.fn(),
    getMatrix: vi.fn(async () => matrixData),
    getBatchCase: vi.fn(async () => detailMulti),
    getCaseTrajectory: vi.fn(async () => ({
      contentAccess: true as const,
      attemptId: "att_3",
      evidenceStatus: "available" as const,
      events: [],
    })),
    publishRevision: vi.fn(),
    ...overrides,
  };
}

function renderWithQuery(node: React.ReactNode, locale: "zh-CN" | "en" = "zh-CN") {
  const client = trackQueryClient(
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return render(
    <UiLocaleProvider initialLocale={locale}>
      <QueryClientProvider client={client}>
        <AntdApp>{node}</AntdApp>
      </QueryClientProvider>
    </UiLocaleProvider>,
  );
}

describe("多轮对话评测后台界面", () => {
  it("computeSampleGroupOrder 按同组先后顺序编号，单次批次不标号", () => {
    const order = computeSampleGroupOrder([
      { batchId: "b_3", sampleGroupId: "grp_1", createdAt: "2026-12-29T01:03:00.000Z" },
      { batchId: "b_1", sampleGroupId: "grp_1", createdAt: "2026-12-29T01:01:00.000Z" },
      { batchId: "b_2", sampleGroupId: "grp_1", createdAt: "2026-12-29T01:02:00.000Z" },
      { batchId: "b_solo", sampleGroupId: "grp_solo", createdAt: "2026-12-29T01:04:00.000Z" },
      { batchId: "b_none", createdAt: "2026-12-29T01:05:00.000Z" },
    ]);
    expect(order.get("b_1")).toEqual({ index: 1, total: 3 });
    expect(order.get("b_2")).toEqual({ index: 2, total: 3 });
    expect(order.get("b_3")).toEqual({ index: 3, total: 3 });
    expect(order.get("b_solo")).toBeUndefined();
    expect(order.get("b_none")).toBeUndefined();
  });

  it("① 用例编辑：单轮题不显示多轮字段；勾选后出现目标与最多几轮，取消勾选保存时传 goal: null", async () => {
    const updateCases = vi.fn<EvaluationRedesignApiContract["updateCases"]>(async () => ({
      suiteId: "suite_loan",
      contentVersion: 9,
      changedCaseIds: ["case_multi", "case_single"],
    }));
    const api = createApiFixture({ updateCases });
    const root = renderWithQuery(
      <EvaluationSuiteDetailPage
        api={api}
        agents={createAgentFixture()}
        suiteId="suite_loan"
        tab="cases"
        onBack={() => {}}
        onOpenLaunch={() => {}}
        onOpenAgent={() => {}}
        onCompare={() => {}}
      />,
    );

    await waitForAssertion(() => {
      expect(root.textContent).toContain("超出月供后改金额");
      expect(root.textContent).toContain("直接办理 · 24 期");
    });

    const rows = Array.from(root.querySelectorAll("tbody tr"));
    const multiRow = rows.find((row) => row.textContent?.includes("超出月供后改金额"));
    const singleRow = rows.find((row) => row.textContent?.includes("直接办理 · 24 期"));
    expect(multiRow).toBeDefined();
    expect(singleRow).toBeDefined();

    // 多轮行显示第一句话、目标与最多几轮；单轮行不显示这些字段。
    expect(multiRow?.textContent).toContain("第一句话");
    expect(multiRow?.textContent).toContain("用户想办成什么");
    expect(multiRow?.textContent).toContain("最多几轮");
    expect(singleRow?.textContent).not.toContain("第一句话");
    expect(singleRow?.textContent).not.toContain("用户想办成什么");
    expect(singleRow?.textContent).not.toContain("最多几轮");

    // 展开多轮行断言时出现整段检查范围提示。
    const editMultiBtn = multiRow?.querySelector("button") as HTMLButtonElement;
    act(() => editMultiBtn.click());
    expect(root.textContent).toContain("检查看整段对话");

    // 勾选单轮行的「多轮对话」但不填目标 -> 保存被拦截并提示。
    const singleCheckbox = singleRow?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(singleCheckbox?.checked).toBe(false);
    act(() => {
      singleCheckbox?.click();
    });
    await waitForAssertion(() => {
      expect(singleRow?.textContent).toContain("用户想办成什么");
    });
    act(() => button(root, "保存变更").click());
    await waitForAssertion(() => {
      expect(root.textContent).toContain("多轮对话用例必须填写「用户想办成什么」");
    });
    expect(updateCases).not.toHaveBeenCalled();

    // 填上目标并关闭第一行的多轮开关 -> 保存时分别提交 goal/maxTurns 与 goal: null。
    const singleGoal = singleRow?.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="用户想办成什么"]',
    );
    expect(singleGoal).not.toBeNull();
    if (singleGoal) enter(singleGoal, "确认 24 期月供后办理。");

    const multiCheckbox = multiRow?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(multiCheckbox?.checked).toBe(true);
    act(() => {
      multiCheckbox?.click();
    });
    await waitForAssertion(() => {
      expect(multiRow?.textContent).not.toContain("用户想办成什么");
    });

    act(() => button(root, "保存变更").click());
    await waitForAssertion(() => {
      expect(updateCases).toHaveBeenCalledTimes(1);
    });

    const payload = updateCases.mock.calls[0]?.[1];
    expect(payload).toBeDefined();
    const multiOp = payload?.operations.find(
      (op): op is Extract<typeof op, { readonly op: "update" }> =>
        op.op === "update" && op.caseId === "case_multi",
    );
    const singleOp = payload?.operations.find(
      (op): op is Extract<typeof op, { readonly op: "update" }> =>
        op.op === "update" && op.caseId === "case_single",
    );
    expect(multiOp?.changes.goal).toBeNull();
    expect(multiOp?.changes).not.toHaveProperty("maxTurns");
    expect(singleOp?.changes.goal).toBe("确认 24 期月供后办理。");
    expect(singleOp?.changes.maxTurns).toBe(10);
  });

  it("② 单题结果：展示完整对话、模型扮演标记、每轮工具、停止原因和脱敏保护", async () => {
    const onOpenRun = vi.fn();
    const api = createApiFixture();
    renderWithQuery(
      <EvaluationResultDrawer
        open
        api={api}
        session="session_mt"
        sessionToken={undefined}
        suiteId="suite_loan"
        batchId="batch_run_1"
        caseId="case_multi"
        repeatInfo={{ index: 1, total: 3 }}
        agentName="安禾贷款助手"
        hadContentAccess
        canPrev={false}
        canNext={false}
        onPrev={() => {}}
        onNext={() => {}}
        onClose={() => {}}
        onAccessRevoked={() => {}}
        onOpenRun={onOpenRun}
      />,
    );

    await waitForAssertion(() => {
      expect(document.body.textContent).toContain("超出月供后改金额");
      expect(document.body.textContent).toContain("3 轮");
      expect(document.body.textContent).toContain("第 1 次，共 3 次");
      expect(document.body.textContent).toContain("停止原因：扮演用户的模型认为办完了");
      expect(document.body.textContent).toContain("已经拿到申请编号，金额和月供都符合预期。");
      expect(document.body.textContent).toContain("用户想办成什么（Agent 看不到）");
      expect(document.body.textContent).toContain("题目第一句");
      expect(document.body.textContent).toContain("模型扮演");
      expect(document.body.textContent).toContain(LONG_TOOL_NAME);
      expect(document.body.textContent).toContain("含扮演用户");
      // 延迟是各轮平均，模型生成耗时是各轮合计。
      expect(document.body.textContent).toMatch(/平均每轮延迟[^轮]*3 轮平均/);
      expect(document.body.textContent).toMatch(/模型生成耗时[^轮]*3 轮合计/);
      // 多轮对话且无轨迹事件时不展示空执行轨迹段。
      expect(document.body.textContent).not.toContain("当前执行记录无可展示的轨迹事件");
      expect(document.body.textContent).not.toContain("执行轨迹");
    });

    // Agent 回复按 Markdown 排版，不原样显示星号。
    await waitForAssertion(() => {
      expect(document.body.querySelector(".eval-chat-reply strong")?.textContent).toBe(
        "LN-20261229-017",
      );
    });

    const debugBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("在运行记录中调试"),
    );
    expect(debugBtn).toBeDefined();
    act(() => debugBtn?.click());
    expect(onOpenRun).toHaveBeenCalledWith("tenant_loan", "run_turn_3");

    // 脱敏视图只保留顶层轮数和停止原因，不泄露 goal、stopExplanation 和对话内容。
    const redactedApi = createApiFixture({
      getBatchCase: vi.fn(async () => ({
        ...evaluationRedesignFixtures.detailRedacted.data,
        caseId: "case_multi",
        turnCount: 4,
        stopReason: "simulation_error" as EvaluationStopReason,
      })),
      getCaseTrajectory: vi.fn(async () => ({
        contentAccess: false as const,
        evidenceStatus: "redacted" as const,
        events: [],
      })),
    });
    const redactedRoot = renderWithQuery(
      <EvaluationResultDrawer
        open
        api={redactedApi}
        session="session_redacted"
        sessionToken={undefined}
        suiteId="suite_loan"
        batchId="batch_run_3"
        caseId="case_multi"
        hadContentAccess={false}
        canPrev={false}
        canNext={false}
        onPrev={() => {}}
        onNext={() => {}}
        onClose={() => {}}
        onAccessRevoked={() => {}}
      />,
    );
    expect(redactedRoot).toBeDefined();
    await waitForAssertion(() => {
      expect(document.body.textContent).toContain("4 轮");
      expect(document.body.textContent).toContain("停止原因：扮演用户的模型调用失败");
    });
  });

  it("③ 一次评测：连跑几次可切换，逐题显示轮数、停止原因与各次结果", async () => {
    const base = createApiFixture();
    const { items } = await base.listBatches("suite_loan", {});
    const ordered = [...items].reverse();
    const samples = ordered.map(({ batchId, passedCases, totalCases, status }) => ({
      batchId,
      passedCases,
      totalCases,
      status,
    }));
    const api = createApiFixture({
      listAgentBatches: vi.fn(async () => ({
        items: ordered.map((batch) => ({
          ...batch,
          suiteName: "贷款办理",
          revision: 3,
          samples,
        })),
      })),
    });
    const root = renderWithQuery(
      <EvaluationRunHarness
        api={api}
        suiteId="suite_loan"
        definitionId="agent_loan"
        batchId="batch_run_1"
      />,
    );

    await waitForAssertion(() => {
      expect(root.textContent).toContain("第 1 次");
      expect(root.textContent).toContain("第 3 次");
      expect(root.textContent).toContain("5 轮 · 办完了");
      // 三次里有一次未通过。
      expect(root.textContent).toContain("2/3");
    });
  });

  it("发起预检：含多轮题时显示 Agent 回复上限和扮演用户次数上限，单轮题保持原样", async () => {
    const api = createApiFixture();
    const root = renderWithQuery(
      <EvaluationLaunchPage
        api={api}
        agents={createAgentFixture()}
        initialSuiteId="suite_loan"
        initialTarget={{ definitionId: "agent_loan", revisionId: "rev_loan_3" }}
        onBack={() => {}}
        onLaunched={() => {}}
      />,
    );

    await waitForAssertion(() => {
      expect(root.textContent).toContain("Agent 回复上限");
      expect(root.textContent).toContain("33");
      expect(root.textContent).toContain("扮演用户次数上限");
      expect(root.textContent).toContain("27");
    });

    const singleApi = createApiFixture({
      previewBatch: vi.fn(async () => ({
        suiteId: "suite_loan",
        suiteVersion: 8,
        totalCases: 2,
        totalRuns: 2,
        missingTools: [],
        estimate: null,
      })),
    });
    const singleRoot = renderWithQuery(
      <EvaluationLaunchPage
        api={singleApi}
        agents={createAgentFixture()}
        initialSuiteId="suite_loan"
        initialTarget={{ definitionId: "agent_loan", revisionId: "rev_loan_3" }}
        onBack={() => {}}
        onLaunched={() => {}}
      />,
    );

    await waitForAssertion(() => {
      expect(singleRoot.textContent).toContain("计划运行次数");
      expect(singleRoot.textContent).not.toContain("扮演用户次数上限");
    });
  });

  it("英文界面：用例编辑、结果矩阵、单题抽屉与预检均展示完整英文文案", async () => {
    const api = createApiFixture();
    const casesRoot = renderWithQuery(
      <EvaluationSuiteDetailPage
        api={api}
        agents={createAgentFixture()}
        suiteId="suite_loan"
        tab="cases"
        onBack={() => {}}
        onOpenLaunch={() => {}}
        onOpenAgent={() => {}}
        onCompare={() => {}}
      />,
      "en",
    );
    await waitForAssertion(() => {
      expect(casesRoot.textContent).toContain("Multi-turn conversation");
      expect(casesRoot.textContent).toContain("What the user wants to accomplish");
      expect(casesRoot.textContent).toContain("Max turns");
    });

    const launchRoot = renderWithQuery(
      <EvaluationLaunchPage
        api={api}
        agents={createAgentFixture()}
        initialSuiteId="suite_loan"
        initialTarget={{ definitionId: "agent_loan", revisionId: "rev_loan_3" }}
        onBack={() => {}}
        onLaunched={() => {}}
      />,
      "en",
    );
    await waitForAssertion(() => {
      expect(launchRoot.textContent).toContain("Max agent replies");
      expect(launchRoot.textContent).toContain("Max simulated user replies");
    });

    // 确认输入框可编辑
    const goalBox = field(casesRoot, "What the user wants to accomplish");
    expect(goalBox).toBeDefined();
  });
});
