// @vitest-environment jsdom

import { evaluationRedesignFixtures } from "@hoox/protocol";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AgentDefinitionsPage } from "./agent-definitions.js";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import { EvaluationLaunchPage } from "./evaluation-launch-page.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";
import {
  EvaluationRedesignApiError,
  type EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import { EvaluationSuiteDetailPage } from "./evaluation-suite-detail-page.js";
import { button, enter, render, settle } from "./testing/admin-component.js";

const timestamp = "2026-11-29T18:00:00.000Z";

function createAgentFixture(): AgentDefinitionApiContract {
  const definition = {
    id: "agent_refund",
    status: "published" as const,
    currentRevisionId: "rev_published",
    generation: 3,
    availability: { mode: "all_tenants" as const },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const draftRevision = {
    id: "rev_draft",
    definitionId: "agent_refund",
    revision: 2,
    status: "draft" as const,
    digest: "b".repeat(64),
    createdAt: timestamp,
    createdBy: "admin_fixture",
    displayName: "退款助手",
    versionNotes: "优化退款参数",
  };
  const publishedRevision = {
    ...draftRevision,
    id: "rev_published",
    revision: 1,
    status: "published" as const,
    versionNotes: "初始版本",
  };
  const fullContent = {
    displayName: "退款助手",
    description: "处理退款",
    operatorInstructions: "按规则退款",
    suggestedQuestions: [],
    model: { mode: "platform_default" as const },
    tools: { mode: "platform_default" as const },
    skillVersions: [],
    includeTenantSkills: true,
    sandboxIdleAction: "pause" as const,
    memory: { mode: "platform_default" as const },
  };
  return {
    getAgentAccess: vi.fn(async () => ({ canRead: true, canWrite: true, canPublish: true })),
    listAgentDefinitions: vi.fn(async () => ({
      canManage: true,
      defaultHarnessPrompt: "1. 仅使用本次 Session 声明的工具。",
      builtinToolLimit: ["read"],
      pinnedModelOptions: [],
      externalToolOptions: [],
      skillOptions: [],
      items: [{ definition, revision: publishedRevision }],
    })),
    listAgentRevisions: vi.fn(async () => ({
      definition,
      items: [draftRevision, publishedRevision],
    })),
    readAgentRevision: vi.fn(async (_id: string, revisionId: string) => ({
      ...(revisionId === "rev_draft" ? draftRevision : publishedRevision),
      content: fullContent,
    })),
    createAgentDefinition: vi.fn(),
    saveAgentRevision: vi.fn(),
    deactivateAgentDefinition: vi.fn(),
    revokeAgentRevision: vi.fn(),
    setAgentAvailability: vi.fn(),
    exportAgentConfiguration: vi.fn(async () => "schemaVersion: 1\n"),
    validateAgentConfiguration: vi.fn(async () => ({ valid: true })),
    importAgentConfiguration: vi.fn(),
  } as unknown as AgentDefinitionApiContract;
}

function createRedesignApiFixture(
  overrides: Partial<EvaluationRedesignApiContract> = {},
): EvaluationRedesignApiContract {
  const firstCase = evaluationRedesignFixtures.casesVisible.data.items[0];
  const currentBatchColumn = evaluationRedesignFixtures.matrix.data.columns[1];
  if (!firstCase || !currentBatchColumn) {
    throw new Error("评测改版夹具缺少预期样本");
  }
  const suiteSummary = {
    suiteId: evaluationRedesignFixtures.suiteVisible.data.suiteId,
    name: evaluationRedesignFixtures.suiteVisible.data.name,
    description: evaluationRedesignFixtures.suiteVisible.data.description,
    contentVersion: evaluationRedesignFixtures.suiteVisible.data.contentVersion,
    status: evaluationRedesignFixtures.suiteVisible.data.status,
    caseCount: evaluationRedesignFixtures.suiteVisible.data.caseCount,
    gateDefinitionIds: [...evaluationRedesignFixtures.suiteVisible.data.gateDefinitionIds],
    updatedAt: evaluationRedesignFixtures.suiteVisible.data.updatedAt,
    recentBatch: {
      batchId: "batch_current",
      target: {
        definitionId: "agent_refund",
        revisionId: "rev_draft",
        revisionStatus: "draft" as const,
      },
      createdAt: timestamp,
      status: "completed" as const,
      passRate: 1,
    },
  };
  return {
    listSuites: vi.fn(async () => ({ canCreate: true, items: [suiteSummary] })),
    createSuite: vi.fn(async () => evaluationRedesignFixtures.suiteVisible.data),
    getSuite: vi.fn(async () => evaluationRedesignFixtures.suiteVisible.data),
    updateSuite: vi.fn(async () => evaluationRedesignFixtures.suiteVisible.data),
    archiveSuite: vi.fn(async () => ({
      suiteId: "suite_refund",
      contentVersion: 8,
      status: "archived" as const,
    })),
    listCases: vi.fn(async () => evaluationRedesignFixtures.casesVisible.data),
    updateCases: vi.fn(async () => ({
      suiteId: "suite_refund",
      contentVersion: 8,
      changedCaseIds: ["case_refund"],
    })),
    importCaseFile: vi.fn(async (_suiteId, query) =>
      query.mode === "validate"
        ? {
            mode: "validate" as const,
            report: { valid: true, rowCount: 1, issues: [], hasMoreIssues: false },
          }
        : {
            mode: "commit" as const,
            suiteId: "suite_refund",
            contentVersion: 8,
            addedCaseIds: ["case_added"],
          },
    ),
    exportCaseFile: vi.fn(async () => ({
      content: '{"name":"测试退款请求","inputText":"请退款","assertions":[]}\n',
      contentType: "application/x-ndjson; charset=utf-8",
      contentVersion: 7,
      filename: "suite_refund-v7.jsonl",
    })),
    listReviewerModels: vi.fn(async () => ({
      contentAccess: true as const,
      models: [
        {
          mode: "pinned" as const,
          providerKey: "openai",
          providerRevision: 1,
          modelId: "gpt-4.1",
          providerDigest: "a".repeat(64),
        },
      ],
    })),
    getImportSourceAccess: vi.fn(async () => ({ contentAccess: true })),
    searchImportSources: vi.fn(async () => ({
      items: [
        {
          tenantId: "tenant_fixture",
          threadId: "thread_fixture",
          threadTitle: "退款对话",
          runId: "run_source",
          origin: "normal" as const,
          status: "succeeded",
          agentDefinitionId: "agent_refund",
          agentRevisionId: "rev_published",
          userInputPreview: "请退款 50 元",
          createdAt: timestamp,
          latestAttemptId: "attempt_1",
        },
      ],
    })),
    listImportTurns: vi.fn(async () => ({
      items: [
        {
          tenantId: "tenant_fixture",
          threadId: "thread_fixture",
          threadTitle: "退款对话",
          runId: "run_source",
          origin: "normal" as const,
          status: "succeeded",
          agentDefinitionId: "agent_refund",
          agentRevisionId: "rev_published",
          userInputPreview: "请退款 50 元",
          attachmentCount: 0,
          createdAt: timestamp,
          latestAttemptId: "attempt_1",
        },
      ],
    })),
    previewImportSource: vi.fn(async () => ({
      auditId: "audit_preview",
      tenantId: "tenant_fixture",
      threadId: "thread_fixture",
      threadTitle: "退款对话",
      runId: "run_source",
      origin: "normal" as const,
      status: "succeeded",
      createdAt: timestamp,
      inputText: "请退款 50 元",
      attachments: [],
      suggestedAssertions: [],
    })),
    importSourceCase: vi.fn(async () => ({
      suiteId: "suite_refund",
      contentVersion: 8,
      auditId: "audit_import",
      testCase: firstCase,
    })),
    downloadAttachment: vi.fn(async () => new Blob(["receipt"])),
    previewBatch: vi.fn(async () => ({
      suiteId: "suite_refund",
      suiteVersion: 7,
      totalCases: 1,
      totalRuns: 1,
      missingTools: [
        {
          target: { definitionId: "agent_refund", revisionId: "rev_draft" },
          toolName: "refund",
          affectedCaseCount: 1,
        },
      ],
      estimate: null,
    })),
    launchBatches: vi.fn(async () => ({
      batches: [currentBatchColumn],
      missingTools: [],
    })),
    listBatches: vi.fn(async () => ({
      items: evaluationRedesignFixtures.matrix.data.columns.map(
        ({ passRateDelta: _d, suiteVersionDiffers: _v, reviewerConfigDiffers: _r, ...rest }) =>
          rest,
      ),
    })),
    getBatch: vi.fn(async () => currentBatchColumn),
    cancelBatch: vi.fn(async () => ({
      batchId: "batch_current",
      cancellation: "requested" as const,
    })),
    getMatrix: vi.fn(async () => evaluationRedesignFixtures.matrix.data),
    getBatchCase: vi.fn(async () => evaluationRedesignFixtures.detailVisible.data),
    getCaseTrajectory: vi.fn(async () => ({
      contentAccess: true as const,
      attemptId: "attempt_fixture",
      evidenceStatus: "available" as const,
      events: [
        {
          sequence: 1,
          occurredAt: timestamp,
          lane: "tool" as const,
          kind: "tool.completed",
          callId: "call_1",
          content: { toolName: "refund", arguments: { order_id: 123, amount: 50 } },
        },
      ],
    })),
    getGates: vi.fn(async () => ({
      definitionId: "agent_refund",
      generation: 3,
      canManageGates: true,
      rules: [{ suiteId: "suite_refund", minimumPassRateBps: 9500, mode: "block" as const }],
    })),
    replaceGates: vi.fn(async (_id, body) => ({
      definitionId: "agent_refund",
      generation: body.expectedGeneration + 1,
      canManageGates: true,
      rules: body.rules,
    })),
    precheckGates: vi.fn(async () => ({
      definitionId: "agent_refund",
      revisionId: "rev_draft",
      generation: 3,
      decision: "allow_with_warnings" as const,
      rules: [
        {
          suiteId: "suite_refund",
          mode: "warn" as const,
          minimumPassRateBps: 9500,
          suiteVersion: 7,
          state: "below_threshold" as const,
          batchId: "batch_warning",
          passRate: 0.8,
        },
      ],
    })),
    publishRevision: vi.fn(async () => evaluationRedesignFixtures.publishWithWarnings.data),
    ...overrides,
  };
}

describe("评测改版前端页面（同版启用与真实接口形状验证）", () => {
  it("新界面默认启用：从评测集列表打开详情默认落在结果矩阵，支持基线切换、变化筛选与历史批次浏览", async () => {
    const api = createRedesignApiFixture({
      getMatrix: vi.fn(async (_suiteId, query) => ({
        ...evaluationRedesignFixtures.matrix.data,
        baselineBatchId:
          query?.baselineBatchId ?? evaluationRedesignFixtures.matrix.data.baselineBatchId,
        columns: evaluationRedesignFixtures.matrix.data.columns.map((col, idx) =>
          idx === 1 ? { ...col, reviewerConfigDiffers: true } : col,
        ),
      })),
    });
    const agents = createAgentFixture();

    const root = render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        agentApi={agents}
        evaluationRedesignApi={api}
        initialPath="/evaluations"
      />,
    );
    await settle();

    expect(root.querySelector(".ant-menu-item-selected")?.textContent).toContain("评测");
    expect(root.textContent).toContain("退款回归");
    expect(root.textContent).toContain("v7");

    // 打开评测集默认落在结果矩阵标签页
    act(() => button(root, "退款回归").click());
    await settle();

    expect(root.querySelector(".ant-menu-item-selected")?.textContent).toContain("评测");
    expect(root.textContent).toContain("结果矩阵");
    expect(root.textContent).toContain("[已脱敏导入用例]");
    expect(root.textContent).toContain("评分退步");
    expect(root.textContent).toContain("0.77");
    expect(root.textContent).toContain("评审配置与基线不同，评分变化不可直接比较");
    // 界面上不得存在脱敏切换开关
    expect(root.textContent).not.toContain("Operator · 脱敏只读");
    expect(root.textContent).not.toContain("切换正文权限");

    // 切换基线列 -> 调用服务端 getMatrix(baselineBatchId)
    act(() => button(root, "设为基线").click());
    await settle();
    expect(api.getMatrix).toHaveBeenLastCalledWith(
      "suite_refund",
      expect.objectContaining({ baselineBatchId: "batch_current", change: "all" }),
    );

    // 切换为「只看退步」 -> 由服务端筛选
    const regressedOption = [...root.querySelectorAll<HTMLElement>(".ant-segmented-item")].find(
      (item) => item.textContent?.includes("只看退步"),
    );
    if (!regressedOption) throw new Error("未找到只看退步筛选器");
    act(() => regressedOption.click());
    await settle();
    expect(api.getMatrix).toHaveBeenLastCalledWith(
      "suite_refund",
      expect.objectContaining({ change: "regressed" }),
    );
  });

  it("失败文本断言显示评分回复明细，消息增量默认折叠", async () => {
    const detail = evaluationRedesignFixtures.detailVisible.data;
    const reply = "财务审批需要走报销流程。";
    const deltaEvents = Array.from({ length: 55 }, (_, sequence) => ({
      sequence,
      occurredAt: timestamp,
      lane: "model" as const,
      kind: "message.delta",
      content: { text: `增量${sequence}` },
    }));
    const api = createRedesignApiFixture({
      getBatchCase: vi.fn(async () => ({
        ...detail,
        assertions: [{ assertionIndex: 0, outcome: "failed" as const }],
        content: {
          ...detail.content,
          assertions: [{ kind: "text_contains" as const, value: "财务" }],
          finalReply: reply,
        },
      })),
      getCaseTrajectory: vi.fn(async () => ({
        contentAccess: true as const,
        attemptId: "attempt_fixture",
        evidenceStatus: "available" as const,
        events: deltaEvents,
      })),
    });
    render(
      <EvaluationResultDrawer
        open
        api={api}
        session="session_fixture"
        sessionToken="session-token"
        suiteId="suite_refund"
        batchId="batch_current"
        caseId="case_refund"
        hadContentAccess
        canPrev={false}
        canNext={false}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onClose={vi.fn()}
        onAccessRevoked={vi.fn()}
      />,
    );
    await settle();

    expect(document.body.textContent).toContain("期望：");
    expect(document.body.textContent).toContain("包含「财务」");
    expect(document.body.textContent).toContain(reply);
    const deltaGroup = document.body.querySelector<HTMLDetailsElement>(".eval-traj-delta-group");
    expect(deltaGroup?.open).toBe(false);
    expect(deltaGroup?.querySelector("summary")?.textContent).toContain("55 条");
    expect(document.body.querySelectorAll(".eval-traj-entry")).toHaveLength(0);
    expect(deltaGroup?.querySelectorAll(".eval-mono")).toHaveLength(55);
  });

  it("点击结果矩阵格子打开抽屉，支持历史批次无取证证据的明确提示且不伪造轨迹", async () => {
    const api = createRedesignApiFixture({
      getBatchCase: vi.fn(
        async () => evaluationRedesignFixtures.historicalDetailWithoutEvidence.data,
      ),
      getCaseTrajectory: vi.fn(
        async () => evaluationRedesignFixtures.historicalTrajectoryWithoutEvidence.data,
      ),
    });
    const agents = createAgentFixture();

    const root = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={api}
          agents={agents}
          suiteId="suite_refund"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();

    const trigger = root.querySelector<HTMLButtonElement>('button[aria-label*="rev_draft"]');
    if (!trigger) throw new Error("未找到矩阵单元格按钮");
    act(() => trigger.click());
    await settle();

    expect(api.getBatchCase).toHaveBeenCalledWith(
      "suite_refund",
      "batch_current",
      "case_refund",
      expect.any(AbortSignal),
    );
    expect(api.getCaseTrajectory).toHaveBeenCalledWith(
      "suite_refund",
      "batch_current",
      "case_refund",
      { limit: 50 },
      expect.any(AbortSignal),
    );
    expect(document.body.textContent).toContain("历史批次未记录原始取证");
    expect(document.body.textContent).toContain("不伪造轨迹");
    expect(document.body.textContent).toContain("当前 Attempt 无可展示的轨迹事件");
    expect(document.body.textContent).toContain("通过");
  });

  it("用例表格保存遇到版本冲突时保留未提交编辑，拉取新版本后重试成功", async () => {
    let currentVersion = 7;
    const updateCases = vi
      .fn<EvaluationRedesignApiContract["updateCases"]>()
      .mockRejectedValueOnce(
        new EvaluationRedesignApiError(
          evaluationRedesignFixtures.versionConflict.error.message,
          409,
          false,
          evaluationRedesignFixtures.versionConflict.error.code,
          evaluationRedesignFixtures.versionConflict.details,
        ),
      )
      .mockImplementationOnce(async (_suiteId, body) => ({
        suiteId: "suite_refund",
        contentVersion: body.expectedContentVersion + 1,
        changedCaseIds: ["case_refund"],
      }));
    const listCases = vi.fn(async () => ({
      ...evaluationRedesignFixtures.casesVisible.data,
      contentVersion: currentVersion,
    }));
    const api = createRedesignApiFixture({ listCases, updateCases });
    const agents = createAgentFixture();

    const root = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={api}
          agents={agents}
          suiteId="suite_refund"
          defaultTab="cases"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();

    const nameInput = root.querySelector<HTMLInputElement>('[aria-label="用例名称 case_refund"]');
    if (!nameInput) throw new Error("未找到用例名称输入框");
    enter(nameInput, "已修改的退款用例");
    act(() => button(root, "保存变更").click());
    await settle();

    // 遇到 409 版本冲突：提示 v8 且保留本地未提交输入
    expect(root.textContent).toContain("版本冲突：评测集已更新至 v8");
    expect(root.querySelector<HTMLInputElement>('[aria-label="用例名称 case_refund"]')?.value).toBe(
      "已修改的退款用例",
    );

    // 拉取最新版本后重试保存，携带 expectedContentVersion = 8
    currentVersion = 8;
    act(() => button(root, "拉取最新版本并保留草稿").click());
    await settle();
    expect(root.querySelector<HTMLInputElement>('[aria-label="用例名称 case_refund"]')?.value).toBe(
      "已修改的退款用例",
    );

    act(() => button(root, "保存变更").click());
    await settle();
    expect(updateCases).toHaveBeenNthCalledWith(
      2,
      "suite_refund",
      expect.objectContaining({
        expectedContentVersion: 8,
        operations: [
          expect.objectContaining({
            op: "update",
            caseId: "case_refund",
            changes: expect.objectContaining({ name: "已修改的退款用例" }),
          }),
        ],
      }),
    );
    expect(root.textContent).toContain("当前内容版本 v9");
  });

  it("支持 CSV/JSONL 导入校验与含附件导出显式确认", async () => {
    const exportCaseFile = vi
      .fn<EvaluationRedesignApiContract["exportCaseFile"]>()
      .mockRejectedValueOnce(
        new EvaluationRedesignApiError("attachments need confirmation", 409, false, "CONFLICT", {
          kind: "attachments_require_confirmation",
          affectedCaseCount: 1,
        }),
      )
      .mockResolvedValueOnce({
        content: '{"name":"测试退款请求","inputText":"请退款","assertions":[]}\n',
        contentType: "application/x-ndjson; charset=utf-8",
        contentVersion: 7,
        filename: "suite_refund-v7.jsonl",
      });
    const api = createRedesignApiFixture({ exportCaseFile });
    const agents = createAgentFixture();

    const createObjectURL = vi.fn(() => "blob:export-test");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = createObjectURL;
        static override revokeObjectURL = vi.fn();
      },
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    try {
      const root = render(
        <MemoryRouter>
          <EvaluationSuiteDetailPage
            api={api}
            agents={agents}
            suiteId="suite_refund"
            defaultTab="cases"
            onBack={vi.fn()}
            onOpenLaunch={vi.fn()}
          />
        </MemoryRouter>,
      );
      await settle();

      // 导出遇到附件确认
      act(() => button(root, "导出 JSONL").click());
      await settle();
      expect(document.body.textContent).toContain("1 条用例包含附件");
      act(() => button(document.body, "确认导出（省略附件）").click());
      await settle();
      expect(exportCaseFile).toHaveBeenLastCalledWith(
        "suite_refund",
        { format: "jsonl", contentVersion: 7, attachments: "omit" },
        expect.any(AbortSignal),
      );
      expect(createObjectURL).toHaveBeenCalledTimes(1);

      // 导入 JSONL：先校验再提交
      act(() => button(root, "导入 CSV / JSONL").click());
      await settle();
      const area = document.body.querySelector<HTMLTextAreaElement>(
        '[aria-label="批量导入文件内容"]',
      );
      if (!area) throw new Error("缺少导入文本框");
      enter(area, '{"name":"新增用例","inputText":"hello","assertions":[]}');
      act(() => button(document.body, "校验文件").click());
      await settle();
      expect(document.body.textContent).toContain("校验通过");
      act(() => button(document.body, "确认追加导入").click());
      await settle();
      expect(api.importCaseFile).toHaveBeenLastCalledWith(
        "suite_refund",
        { format: "jsonl", mode: "commit", expectedContentVersion: 7 },
        '{"name":"新增用例","inputText":"hello","assertions":[]}',
      );
    } finally {
      click.mockRestore();
    }
  });

  it("发起运行页展示工具缺失预警与真实副作用提醒，不提供占位功能或临时评审模型覆盖", async () => {
    const api = createRedesignApiFixture();
    const agents = createAgentFixture();
    const onLaunched = vi.fn();

    const root = render(
      <MemoryRouter>
        <EvaluationLaunchPage
          api={api}
          agents={agents}
          initialSuiteId="suite_refund"
          initialTarget={{ definitionId: "agent_refund", revisionId: "rev_draft" }}
          onBack={vi.fn()}
          onLaunched={onLaunched}
        />
      </MemoryRouter>,
    );
    await settle();

    expect(api.previewBatch).toHaveBeenCalledWith("suite_refund", {
      expectedContentVersion: 7,
      targets: [{ definitionId: "agent_refund", revisionId: "rev_draft" }],
      maxConcurrency: 4,
    });
    expect(root.textContent).toContain("工具缺失预警");
    expect(root.textContent).toContain("refund");
    expect(root.textContent).toContain("暂无历史可比样本");
    expect(root.textContent).toContain("测试账号与测试服务");
    expect(root.textContent).not.toContain("重复运行次数");
    expect(root.textContent).not.toContain("k = 1");
    expect(root.textContent).not.toContain("覆盖为：");

    act(() => button(root, "发起评测运行（1 个目标）").click());
    await settle();
    expect(api.launchBatches).toHaveBeenCalledWith("suite_refund", {
      expectedContentVersion: 7,
      targets: [{ definitionId: "agent_refund", revisionId: "rev_draft" }],
      maxConcurrency: 4,
    });
    expect(root.textContent).toContain("已成功发起 1 个评测批次");
    act(() => button(root, "前往结果矩阵").click());
    expect(onLaunched).toHaveBeenCalledWith("suite_refund", ["batch_current"]);
  });

  it("Agent 发布确认支持仅告警放行并展示告警，以及阻断门槛拦截", async () => {
    const agents = createAgentFixture();
    const apiWarn = createRedesignApiFixture();

    // 1. 仅告警门槛未满足 -> 仍可发布成功并展示 evaluationGateWarnings
    const warnView = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={apiWarn}
        destination={{ kind: "detail", id: "agent_refund" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    const gatesTabWarn = [...warnView.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("评测与门槛"),
    );
    if (!gatesTabWarn) throw new Error("未找到评测与门槛标签");
    act(() => gatesTabWarn.click());
    await settle();
    expect(warnView.textContent).toContain("发布门槛（评测）");
    expect(warnView.textContent).toContain("退款回归");

    act(() => button(warnView, "发布").click());
    await settle();
    expect(document.body.textContent).toContain("存在「仅告警」规则未满足");
    act(() => button(document.body, "带告警确认发布").click());
    await settle();

    // 确认仅发送 expectedGeneration，不发送旧 evaluationGate 字段
    expect(apiWarn.publishRevision).toHaveBeenCalledWith("agent_refund", "rev_draft", {
      expectedGeneration: 3,
    });
    expect(warnView.textContent).toContain("本次发布存在 1 条仅告警评测门槛未满足");
    expect(warnView.textContent).toContain("80.0%");

    // 2. 阻断门槛未满足 -> 409 EVALUATION_GATES_BLOCKED 拦截发布并展示结构化规则
    const apiBlock = createRedesignApiFixture({
      precheckGates: vi.fn(async () => ({
        definitionId: "agent_refund",
        revisionId: "rev_draft",
        generation: 3,
        decision: "block" as const,
        rules: evaluationRedesignFixtures.publishBlocked.details.rules,
      })),
      publishRevision: vi.fn(async () => {
        throw new EvaluationRedesignApiError(
          evaluationRedesignFixtures.publishBlocked.error.message,
          409,
          false,
          evaluationRedesignFixtures.publishBlocked.error.code,
          evaluationRedesignFixtures.publishBlocked.details,
        );
      }),
    });

    const blockView = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={apiBlock}
        destination={{ kind: "detail", id: "agent_refund" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    act(() => button(blockView, "发布").click());
    await settle();
    expect(document.body.textContent).toContain("评测版本过期");
    act(() => button(document.body, "确认发布").click());
    await settle();

    expect(apiBlock.publishRevision).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("有阻断规则未满足");
    expect(blockView.textContent).not.toContain("版本已发布。");
  });

  it("编辑评测集元数据兼容 PostgreSQL jsonb 重排键序的评审模型，不误清已有评审配置", async () => {
    const reorderedModel = {
      mode: "pinned" as const,
      modelId: "gpt-4.1",
      providerKey: "openai",
      providerDigest: "a".repeat(64),
      providerRevision: 1,
    };
    const updateSuite = vi.fn(async (_id, body) => ({
      ...evaluationRedesignFixtures.suiteVisible.data,
      name: body.changes.name ?? evaluationRedesignFixtures.suiteVisible.data.name,
      contentVersion: body.expectedContentVersion + 1,
      reviewer: body.changes.reviewer ?? null,
    }));
    const api = createRedesignApiFixture({
      getSuite: vi.fn(async () => ({
        ...evaluationRedesignFixtures.suiteVisible.data,
        reviewer: { model: reorderedModel, rubric: "必须说明退款金额" },
      })),
      updateSuite,
    });
    const agents = createAgentFixture();

    const root = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={api}
          agents={agents}
          suiteId="suite_refund"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();

    act(() => button(root, "编辑评测集与评审配置").click());
    await settle();
    const nameInput = document.body.querySelector<HTMLInputElement>(
      '[aria-label="编辑评测集名称"]',
    );
    if (!nameInput) throw new Error("缺少编辑评测集名称输入框");
    enter(nameInput, "退款回归-已更新");
    act(() => button(document.body, "保存更新").click());
    await settle();

    expect(updateSuite).toHaveBeenCalledWith("suite_refund", {
      expectedContentVersion: 7,
      changes: {
        name: "退款回归-已更新",
        description: "合成评测数据",
        reviewer: {
          model: {
            mode: "pinned",
            providerKey: "openai",
            providerRevision: 1,
            modelId: "gpt-4.1",
            providerDigest: "a".repeat(64),
          },
          rubric: "必须说明退款金额",
        },
      },
    });
  });

  it("从 Agent 详情页可通过「查看评测记录」跳入独立评测集并预填该 Agent 与归档筛选，矩阵可展开只读历史批次", async () => {
    const firstColumn = evaluationRedesignFixtures.matrix.data.columns[0];
    if (!firstColumn) throw new Error("缺少矩阵夹具列");
    const historicBatch = {
      ...firstColumn,
      batchId: "batch_historic_extra",
      createdAt: "2026-11-28T10:00:00.000Z",
    };
    const listBatches = vi
      .fn<EvaluationRedesignApiContract["listBatches"]>()
      .mockResolvedValueOnce({
        items: evaluationRedesignFixtures.matrix.data.columns.map(
          ({ passRateDelta: _d, suiteVersionDiffers: _v, reviewerConfigDiffers: _r, ...rest }) =>
            rest,
        ),
        nextCursor: "cur_batches_2",
      })
      .mockResolvedValueOnce({
        items: [historicBatch],
      });
    const api = createRedesignApiFixture({ listBatches });
    const agents = createAgentFixture();

    const root = render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        agentApi={agents}
        evaluationRedesignApi={api}
        initialPath="/agent-definitions/agent_refund"
      />,
    );
    await settle();

    act(() => button(root, "查看评测记录").click());
    await settle();
    expect(api.listSuites).toHaveBeenCalledWith(
      expect.objectContaining({
        definitionId: "agent_refund",
        includeArchived: true,
      }),
    );

    act(() => button(root, "退款回归").click());
    await settle();
    act(() => button(root, "历史批次 (2+)").click());
    await settle();
    expect(root.textContent).toContain("batch_published");

    act(() => button(root, "加载更多历史批次").click());
    await settle();
    expect(listBatches).toHaveBeenLastCalledWith("suite_refund", {
      cursor: "cur_batches_2",
      limit: 50,
    });
    expect(root.textContent).toContain("batch_historic_extra");
    act(() => button(root, "加入对比").click());
    await settle();
    expect(api.getMatrix).toHaveBeenLastCalledWith(
      "suite_refund",
      expect.objectContaining({
        batchIds: "batch_published,batch_current,batch_historic_extra",
      }),
    );
  });

  it("评测集列表、结果矩阵、详情抽屉、发起运行页和 Agent 门槛页均用可读版本标签展示 Revision 且不把原始 ID 放进主文本", async () => {
    const api = createRedesignApiFixture();
    const agents = createAgentFixture();

    // 1. 评测集列表「最近运行批次」+ 结果矩阵列头/选择器/历史批次 + 结果详情抽屉
    const root = render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        agentApi={agents}
        evaluationRedesignApi={api}
        initialPath="/evaluations"
      />,
    );
    await settle();

    expect(root.textContent).toContain("第 2 版 · 优化退款参数 · 草稿");
    expect(root.textContent).not.toContain("rev_draft");
    expect(
      root.querySelector<HTMLElement>('.eval-revision-label-text[title*="rev_draft"]'),
    ).not.toBeNull();

    act(() => button(root, "退款回归").click());
    await settle();

    expect(root.textContent).toContain("第 1 版 · 初始版本 · 已发布");
    expect(root.textContent).toContain("第 2 版 · 优化退款参数 · 草稿");
    expect(root.textContent).not.toContain("rev_published");
    expect(root.textContent).not.toContain("rev_draft");

    // 校验对比批次多选与基线选择均显示可读版本标签
    const baselineControl = root.querySelector<HTMLElement>('[aria-label="选择基线批次"]');
    expect(baselineControl?.closest(".ant-select")?.textContent).toContain(
      "退款助手 · 第 1 版 · 初始版本 · 已发布",
    );
    const compareControl = root.querySelector<HTMLElement>('[aria-label="选择对比批次"]');
    expect(compareControl?.closest(".ant-select")?.textContent).toContain(
      "退款助手 · 第 2 版 · 优化退款参数 · 草稿",
    );
    expect(compareControl?.closest(".ant-select")?.textContent).not.toContain("rev_draft");

    // 展开历史批次表也不把原始 revisionId 放进主文本
    act(() => button(root, "历史批次 (2)").click());
    await settle();
    expect(root.textContent).not.toContain("rev_published");
    expect(root.textContent).not.toContain("rev_draft");

    // 点击矩阵格子打开结果详情抽屉
    const trigger = root.querySelector<HTMLButtonElement>('button[aria-label*="rev_draft"]');
    if (!trigger) throw new Error("未找到矩阵单元格按钮");
    act(() => trigger.click());
    await settle();

    const drawer = document.body.querySelector<HTMLElement>(".ant-drawer-body");
    if (!drawer) throw new Error("未打开结果详情抽屉");
    expect(drawer.textContent).toContain("第 2 版 · 优化退款参数 · 草稿");
    expect(drawer.textContent).not.toContain("rev_draft");
    expect(
      drawer.querySelector<HTMLElement>('.eval-revision-label-text[title*="rev_draft"]'),
    ).not.toBeNull();
    act(() => button(document.body, "关闭").click());
    await settle();

    // 2. 发起运行页的目标选择与已选目标卡片
    const launchView = render(
      <MemoryRouter>
        <EvaluationLaunchPage
          api={api}
          agents={agents}
          initialSuiteId="suite_refund"
          initialTarget={{ definitionId: "agent_refund", revisionId: "rev_draft" }}
          onBack={vi.fn()}
          onLaunched={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();
    expect(launchView.textContent).toContain("第 2 版 · 优化退款参数 · 草稿");
    expect(launchView.textContent).not.toContain("rev_draft");
    const launchRevSelect = launchView.querySelector<HTMLElement>('[aria-label="目标 Revision"]');
    expect(launchRevSelect?.closest(".ant-select")?.textContent).toContain(
      "第 2 版 · 优化退款参数 · 草稿",
    );

    // 3. Agent 发布门槛面板与发布确认弹窗的证据批次
    const gateView = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={api}
        destination={{ kind: "detail", id: "agent_refund" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    const gatesTab = [...gateView.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("评测与门槛"),
    );
    if (!gatesTab) throw new Error("未找到评测与门槛标签");
    act(() => gatesTab.click());
    await settle();
    expect(gateView.textContent).toContain("当前预检草稿：");
    expect(gateView.textContent).toContain("证据批次：");
    expect(gateView.textContent).toContain("第 2 版 · 优化退款参数 · 草稿");
    expect(gateView.textContent).not.toContain("batch_warning");
    expect(
      gateView.querySelector<HTMLElement>('.eval-revision-label-text[title*="batch_warning"]'),
    ).not.toBeNull();

    act(() => button(gateView, "发布").click());
    await settle();
    const publishDialog = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
      (el) => el.textContent?.includes("发布版本 · 评测门槛核验"),
    );
    if (!publishDialog) throw new Error("未打开发布确认弹窗");
    expect(publishDialog.textContent).toContain("待发布版本：");
    expect(publishDialog.textContent).toContain("证据批次：");
    expect(publishDialog.textContent).toContain("第 2 版 · 优化退款参数 · 草稿");
    expect(publishDialog.textContent).not.toContain("batch_warning");
    expect(publishDialog.textContent).not.toContain("rev_draft");
  });
});
