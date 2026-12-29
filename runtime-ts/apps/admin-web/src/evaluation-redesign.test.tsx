// @vitest-environment jsdom

import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { act, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { readAdminAccessToken, storeAdminSession } from "./admin-session.js";
import { AgentBreadcrumbTarget, AgentDefinitionsPage } from "./agent-definitions.js";
import { AdminApiError, type SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import { EvaluationLaunchPage } from "./evaluation-launch-page.js";
import {
  type EvaluationRedesignApiContract,
  EvaluationRedesignApiError,
} from "./evaluation-redesign-api.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";
import { EvaluationSuiteDetailPage } from "./evaluation-suite-detail-page.js";
import {
  button,
  enter,
  field,
  render,
  settle,
  trackQueryClient,
} from "./testing/admin-component.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";

const timestamp = "2026-11-29T18:00:00.000Z";

function createAgentFixture(): AgentDefinitionApiContract {
  const definition = {
    id: "agent_refund",
    status: "published" as const,
    currentRevisionId: "rev_published",
    generation: 3,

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
    exportAgentConfiguration: vi.fn(async () => "schemaVersion: 1\n"),
    validateAgentConfiguration: vi.fn(async () => ({ valid: true })),
    importAgentConfiguration: vi.fn(),
  } as unknown as AgentDefinitionApiContract;
}

const matrixBatchSummaries = evaluationRedesignFixtures.matrix.data.columns.map(
  ({
    comparedCases: _c,
    passRateDelta: _d,
    passedToUnknownCases: _u,
    suiteVersionDiffers: _v,
    reviewerConfigDiffers: _r,
    ...rest
  }) => rest,
);

function createRedesignApiFixture(
  overrides: Partial<EvaluationRedesignApiContract> = {},
): EvaluationRedesignApiContract {
  const firstCase = evaluationRedesignFixtures.casesVisible.data.items[0];
  const currentBatch = evaluationRedesignFixtures.batch.data;
  if (!firstCase) {
    throw new Error("评测改版夹具缺少预期样本");
  }
  const suiteSummary = {
    suiteId: evaluationRedesignFixtures.suiteVisible.data.suiteId,
    name: evaluationRedesignFixtures.suiteVisible.data.name,
    description: evaluationRedesignFixtures.suiteVisible.data.description,
    contentVersion: evaluationRedesignFixtures.suiteVisible.data.contentVersion,
    status: evaluationRedesignFixtures.suiteVisible.data.status,
    caseCount: evaluationRedesignFixtures.suiteVisible.data.caseCount,
    usedDefinitionIds: [...evaluationRedesignFixtures.suiteVisible.data.usedDefinitionIds],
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
    draftImportCases: vi.fn(),
    importSourceCases: vi.fn(),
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
      batchId: currentBatch.batchId,
      batchIds: [currentBatch.batchId],
      batches: [currentBatch],
      missingTools: [],
    })),
    listBatches: vi.fn(async () => ({
      items: matrixBatchSummaries,
    })),
    getBatch: vi.fn(async () => currentBatch),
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
    publishRevision: vi.fn(async () => evaluationRedesignFixtures.publishedAgent.data),
    ...overrides,
  };
}

describe("评测改版前端页面（同版启用与真实接口形状验证）", () => {
  it("新界面默认启用：从评测集列表打开详情默认落在结果矩阵，支持基线切换、变化筛选与历史批次浏览", async () => {
    const suite = {
      ...evaluationRedesignFixtures.suiteVisible.data,
      usedDefinitionIds: ["agent_refund", "agent_other_target"],
    };
    const api = createRedesignApiFixture({
      listSuites: vi.fn(async () => ({ canCreate: true, items: [suite] })),
      getSuite: vi.fn(async () => suite),
      getMatrix: vi.fn(async (_suiteId, query) => ({
        ...evaluationRedesignFixtures.matrix.data,
        baselineBatchId:
          query?.baselineBatchId ?? evaluationRedesignFixtures.matrix.data.baselineBatchId,
        columns: evaluationRedesignFixtures.matrix.data.columns.map((col, idx) =>
          idx === 1
            ? { ...col, comparedCases: null, passRateDelta: null, reviewerConfigDiffers: true }
            : col,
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
    expect(root.textContent).not.toContain("v7");
    expect(root.textContent).toContain("agent_other_target");

    // 打开评测集默认落在结果矩阵标签页
    act(() => button(root, "退款回归").click());
    await settle();

    expect(root.querySelector(".ant-menu-item-selected")?.textContent).toContain("评测");
    expect(root.textContent).toContain("结果矩阵");
    expect(root.textContent).toContain("2 个 Agent 共用");
    expect(root.textContent).toContain("[已脱敏导入用例]");
    expect(root.textContent).not.toContain("评分退步");
    expect(root.textContent).toContain("0.77");
    expect(root.textContent).toContain("评审配置与基线不同");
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

    expect(document.body.textContent).toContain("包含「财务」");
    expect(document.body.textContent).toContain(reply);
    expect(document.body.querySelector(".eval-diff-box.is-actual")).toBeNull();
    const deltaGroup = document.body.querySelector<HTMLDetailsElement>(".eval-traj-delta-group");
    expect(deltaGroup?.open).toBe(false);
    expect(deltaGroup?.querySelector("summary")?.textContent).toContain("消息增量（55）");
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
    expect(document.body.textContent).toContain("该历史批次未记录轨迹。");
    expect(document.body.textContent).toContain("当前执行记录无可展示的轨迹事件");
    expect(document.body.textContent).toContain("通过");
  });

  it("操作员可在用例编辑器启用工具成功断言并保存", async () => {
    const assertions = [{ kind: "tool_called", toolName: "refund" }] as const;
    const listCases = vi.fn<EvaluationRedesignApiContract["listCases"]>(async () => ({
      ...evaluationRedesignFixtures.casesVisible.data,
      items: evaluationRedesignFixtures.casesVisible.data.items.map((item) => ({
        ...item,
        content: { ...item.content, assertions: [...assertions] },
      })),
    }));
    const api = createRedesignApiFixture({ listCases });
    const root = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={api}
          agents={createAgentFixture()}
          suiteId="suite_refund"
          defaultTab="cases"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();
    act(() => button(root, "编辑断言").click());
    const checkbox = field<HTMLInputElement>(root, "必须调用成功");
    expect(checkbox.checked).toBe(false);
    act(() => checkbox.click());
    expect(root.textContent).toContain("成功调用工具 refund");
    act(() => button(root, "保存变更").click());
    await settle();
    expect(api.updateCases).toHaveBeenCalledWith(
      "suite_refund",
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            caseId: "case_refund",
            changes: expect.objectContaining({
              assertions: [{ ...assertions[0], requireSuccess: true }],
            }),
          }),
        ],
      }),
    );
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

    const nameInput = root.querySelector<HTMLTextAreaElement>(
      '[aria-label="用例名称 测试退款请求"]',
    );
    if (!nameInput) throw new Error("未找到用例名称输入框");
    enter(nameInput, "已修改的退款用例");
    act(() => button(root, "保存变更").click());
    await settle();

    // 遇到 409 版本冲突：提示 v8 且保留本地未提交输入
    expect(root.textContent).toContain("版本冲突：评测集已更新至 v8");
    expect(
      root.querySelector<HTMLTextAreaElement>('[aria-label="用例名称 测试退款请求"]')?.value,
    ).toBe("已修改的退款用例");

    // 拉取最新版本后重试保存，携带 expectedContentVersion = 8
    currentVersion = 8;
    act(() => button(root, "拉取最新版本并保留草稿").click());
    await settle();
    expect(
      root.querySelector<HTMLTextAreaElement>('[aria-label="用例名称 测试退款请求"]')?.value,
    ).toBe("已修改的退款用例");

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

  it("用例名称能看全，来源可点开运行并写明含几轮前文，不露编号", async () => {
    const data = evaluationRedesignFixtures.casesVisible.data;
    const [first] = data.items;
    if (!first || !("content" in first)) throw new Error("缺少用例夹具");
    const name = "真实对话 · 门店助手 · 12/11 03:30";
    const priorTurns = ["run_a", "run_b"].map((runId) => ({
      runId,
      createdAt: "2026-12-10T19:30:00.000Z",
      userText: "上一句",
      attachmentNames: [],
    }));
    const onOpenRun = vi.fn();
    const root = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={createRedesignApiFixture({
            listCases: vi.fn(async () => ({
              ...data,
              items: [
                {
                  ...first,
                  name,
                  content: {
                    ...first.content,
                    priorTurns,
                    attachments: [
                      { kind: "resource" as const, resourceId: "res_1", versionId: "ver_1" },
                    ],
                  },
                },
              ],
            })),
          })}
          agents={createAgentFixture()}
          suiteId="suite_refund"
          defaultTab="cases"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
          onOpenRun={onOpenRun}
        />
      </MemoryRouter>,
    );
    await settle();
    const row = root.querySelector(`[aria-label="用例名称 ${name}"]`)?.closest("tr");
    expect(row?.querySelector("textarea")?.value).toBe(name);
    expect(row?.textContent).toContain("含前文 2 轮");
    expect(row?.innerHTML).not.toMatch(/case_refund|run_source|res_1/u);
    act(() => button(root, "来自真实对话").click());
    expect(onOpenRun).toHaveBeenCalledWith("tenant_fixture", "run_source");
  });

  it("用例列表与编辑器标明取反断言，改写取值后保留取反", async () => {
    const data = evaluationRedesignFixtures.casesVisible.data;
    const [first] = data.items;
    if (!first || !("content" in first)) throw new Error("缺少用例夹具");
    const updateCases = vi.fn<EvaluationRedesignApiContract["updateCases"]>(async () => ({
      suiteId: "suite_refund",
      contentVersion: data.contentVersion + 1,
      changedCaseIds: [first.caseId],
    }));
    const listCases = vi.fn(async () => ({
      ...data,
      items: [
        {
          ...first,
          content: {
            ...first.content,
            assertions: [{ kind: "text_contains" as const, value: "完美", negate: true }],
          },
        },
      ],
    }));
    const root = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={createRedesignApiFixture({ listCases, updateCases })}
          agents={createAgentFixture()}
          suiteId="suite_refund"
          defaultTab="cases"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();

    expect(root.textContent).toContain("不包含「完美」");
    act(() => button(root, "编辑断言").click());
    expect(root.textContent).toContain("回复不包含文本");
    const input = root.querySelector<HTMLInputElement>('input[aria-label="断言值"]');
    if (!input) throw new Error("未找到断言值输入框");
    enter(input, "完美无缺");
    expect(root.textContent).toContain("不包含「完美无缺」");
    act(() => button(root, "保存变更").click());
    await settle();

    expect(updateCases).toHaveBeenCalledWith(
      "suite_refund",
      expect.objectContaining({
        operations: [
          expect.objectContaining({
            changes: expect.objectContaining({
              assertions: [{ kind: "text_contains", value: "完美无缺", negate: true }],
            }),
          }),
        ],
      }),
    );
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
    expect(root.textContent).toContain("评测会真的调用模型和工具，可能产生费用或改动外部数据。");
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
    expect(onLaunched).toHaveBeenCalledWith("suite_refund", ["batch_current"]);
  });

  it("预检失败带评测集名称、禁用发起按钮，且评审错误仅在有写权限时显示「去评审设置」入口", async () => {
    const onOpenSuite = vi.fn();
    const reviewerErr = new EvaluationRedesignApiError(
      "评审模型供应商尚未发布。",
      400,
      false,
      "REVIEWER_UNPUBLISHED",
    );
    const api = createRedesignApiFixture({
      previewBatch: vi.fn(async () => {
        throw reviewerErr;
      }),
    });
    const agents = createAgentFixture();

    // 独立发起页（repeats=1）：预检失败时禁用发起，带评测集名称，有写权限显示「去评审设置」
    const launchRoot = render(
      <MemoryRouter>
        <EvaluationLaunchPage
          api={api}
          agents={agents}
          initialSuiteId="suite_refund"
          initialTarget={{ definitionId: "agent_refund", revisionId: "rev_draft" }}
          onBack={vi.fn()}
          onLaunched={vi.fn()}
          onOpenSuite={onOpenSuite}
        />
      </MemoryRouter>,
    );
    await settle();
    expect(launchRoot.textContent).toContain("退款回归：评审模型供应商尚未发布。");
    expect(button(launchRoot, "发起评测运行（1 个目标）").disabled).toBe(true);
    act(() => button(launchRoot, "去评审设置").click());
    expect(onOpenSuite).toHaveBeenCalledWith("suite_refund");

    // 就地发起页：无写权限时隐藏「去评审设置」，但仍禁用发起并显示评测集名称
    const readonlyApi = createRedesignApiFixture({
      getSuite: vi.fn(async () => ({
        ...evaluationRedesignFixtures.suiteVisible.data,
        permissions: { canWrite: false, canExport: false, canLaunch: true },
      })),
      previewBatch: vi.fn(async () => {
        throw reviewerErr;
      }),
    });
    const inlineRoot = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={readonlyApi}
        destination={{ kind: "detail", id: "agent_refund", initialTab: "evaluations" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
        onOpenSuite={onOpenSuite}
      />,
    );
    await settle();
    expect(inlineRoot.textContent).toContain("退款回归：评审模型供应商尚未发布。");
    expect(inlineRoot.textContent).not.toContain("去评审设置");
    expect(button(inlineRoot, "发起评测").disabled).toBe(true);
  });

  it.each(["令牌切换", "同令牌降权", "离开发起页"])(
    "独立发起在途时%s，迟到响应不能导航或保留批次 ID",
    async (change) => {
      const agents = createAgentFixture();
      const api = createRedesignApiFixture();
      const successfulLaunch = await api.launchBatches("suite_refund", {
        expectedContentVersion: 7,
        targets: [{ definitionId: "agent_refund", revisionId: "rev_draft" }],
        maxConcurrency: 4,
      });
      const pending = Promise.withResolvers<typeof successfulLaunch>();
      vi.mocked(api.launchBatches).mockClear().mockReturnValue(pending.promise);
      const onLaunched = vi.fn();
      const client = trackQueryClient(
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      );
      const originalToken = "hoox_session_launch_admin_fixture";
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      act(() => storeAdminSession({ accessToken: originalToken, expiresAt }));

      function Route() {
        const [launchOpen, setLaunchOpen] = useState(true);
        return launchOpen ? (
          <EvaluationLaunchPage
            api={api}
            agents={agents}
            initialSuiteId="suite_refund"
            initialTarget={{ definitionId: "agent_refund", revisionId: "rev_draft" }}
            onBack={() => setLaunchOpen(false)}
            onLaunched={onLaunched}
          />
        ) : (
          <span>已离开发起页</span>
        );
      }

      try {
        const root = render(
          <QueryClientProvider client={client}>
            <AgentBreadcrumbTarget.Provider value={document.body}>
              <Route />
            </AgentBreadcrumbTarget.Provider>
          </QueryClientProvider>,
        );
        await settle();
        const suiteKey = client
          .getQueryCache()
          .findAll()
          .find(
            ({ queryKey }) =>
              queryKey[2] === "launch-suite-detail" && queryKey[3] === "suite_refund",
          )?.queryKey;
        if (!suiteKey) throw new Error("未找到发起页的权限查询");
        act(() => button(root, "发起评测运行（1 个目标）").click());
        await settle();
        expect(api.launchBatches).toHaveBeenCalledTimes(1);

        if (change === "令牌切换") {
          act(() =>
            storeAdminSession({ accessToken: "hoox_session_launch_new_fixture", expiresAt }),
          );
        } else if (change === "同令牌降权") {
          const { reviewer: _reviewer, ...suite } = evaluationRedesignFixtures.suiteVisible.data;
          vi.mocked(api.getSuite).mockResolvedValue({
            ...suite,
            contentAccess: false,
            permissions: { canWrite: false, canLaunch: false, canExport: false },
          });
          await act(async () => {
            await client.invalidateQueries({ queryKey: suiteKey });
          });
          await settle();
          expect(readAdminAccessToken()).toBe(originalToken);
          expect(root.textContent).toContain("会话失效或权限已变化");
          expect(root.textContent).not.toContain("工具缺失预警");
        } else {
          act(() => button(document.body, "退款回归").click());
          expect(root.textContent).toContain("已离开发起页");
        }

        await act(async () => pending.resolve(successfulLaunch));
        await settle();
        expect(onLaunched).not.toHaveBeenCalled();
        expect(root.textContent).not.toContain("batch_current");
        expect(client.getQueryCache().findAll({ queryKey: suiteKey.slice(0, 2) })).toEqual([]);
        expect(client.getMutationCache().findAll({ mutationKey: suiteKey.slice(0, 2) })).toEqual(
          [],
        );
      } finally {
        act(() => storeAdminSession(undefined));
      }
    },
  );

  it.each(["评测集脱敏", "抽屉脱敏", "取消被拒绝"])(
    "Agent 就地评测%s时清除正文、预检与矩阵，保留 Agent 管理权限",
    async (source) => {
      const agents = createAgentFixture();
      const matrix = evaluationRedesignFixtures.matrix.data;
      const column = matrix.columns.find((item) => item.batchId === "batch_current");
      if (!column) throw new Error("夹具缺少批次");
      const running = { ...column, status: "running" as const, canCancel: true };
      const api = createRedesignApiFixture({
        listBatches: vi.fn(async () => ({ items: [running] })),
      });
      const client = trackQueryClient(
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      );
      const originalToken = "hoox_session_inline_admin_fixture";
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      act(() => storeAdminSession({ accessToken: originalToken, expiresAt }));
      try {
        const root = render(
          <QueryClientProvider client={client}>
            <AgentDefinitionsPage
              api={agents}
              evaluationRedesignApi={api}
              destination={{ kind: "detail", id: "agent_refund", initialTab: "evaluations" }}
              onOpen={vi.fn()}
              onBack={vi.fn()}
            />
          </QueryClientProvider>,
        );
        await settle();
        expect(root.textContent).toContain("发起前预检");
        act(() => button(root, "查看明细").click());
        await settle();
        expect(document.body.textContent).toContain("已为测试订单退款。");
        expect(root.textContent).toContain("[已脱敏导入用例]");
        const suiteKey = client
          .getQueryCache()
          .findAll()
          .find(
            ({ queryKey }) => queryKey[2] === "inline-eval-suite" && queryKey[4] === "suite_refund",
          )?.queryKey;
        if (!suiteKey) throw new Error("未找到就地评测的权限查询");

        const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.launchBatches>>>();
        if (source === "评测集脱敏") {
          vi.mocked(api.launchBatches).mockReturnValue(pending.promise);
          act(() => button(root, "发起评测").click());
          await settle();
          expect(api.launchBatches).toHaveBeenCalledTimes(1);
          const { reviewer: _reviewer, ...suite } = evaluationRedesignFixtures.suiteVisible.data;
          vi.mocked(api.getSuite).mockResolvedValue({
            ...suite,
            contentAccess: false,
            permissions: { canWrite: false, canLaunch: false, canExport: false },
          });
          await act(async () => {
            await client.invalidateQueries({ queryKey: suiteKey });
          });
        } else if (source === "抽屉脱敏") {
          vi.mocked(api.getBatchCase).mockResolvedValue(
            evaluationRedesignFixtures.detailRedacted.data,
          );
          await act(async () => {
            await client.invalidateQueries({ queryKey: [...suiteKey.slice(0, 2), "batch-case"] });
          });
        } else {
          vi.mocked(api.cancelBatch).mockRejectedValue(new AdminApiError("不允许取消", 403, false));
          act(() => button(root, "取消批次").click());
          await settle();
          expect(api.cancelBatch).toHaveBeenCalledExactlyOnceWith("suite_refund", "batch_current");
        }

        await settle();
        expect(readAdminAccessToken()).toBe(originalToken);
        expect(root.textContent).toContain("会话失效或权限已变化");
        expect(root.textContent).toContain("发布与交付");
        expect(root.textContent).not.toContain("发起前预检");
        expect(root.textContent).not.toContain("[已脱敏导入用例]");
        expect(document.body.textContent).not.toContain("已为测试订单退款。");
        expect(client.getQueryCache().findAll({ queryKey: suiteKey.slice(0, 2) })).toEqual([]);
        expect(client.getMutationCache().findAll({ mutationKey: suiteKey.slice(0, 2) })).toEqual(
          [],
        );
        if (source === "评测集脱敏") {
          await act(async () =>
            pending.resolve({
              batchId: running.batchId,
              batchIds: [running.batchId],
              batches: [running],
              missingTools: [],
            }),
          );
          await settle();
          expect(root.textContent).not.toContain("已发起评测");
          expect(client.getQueryCache().findAll({ queryKey: suiteKey.slice(0, 2) })).toEqual([]);
        }
      } finally {
        act(() => storeAdminSession(undefined));
      }
    },
  );

  it("就地抽屉的在途正文不能覆盖首次确认的只读权限", async () => {
    const agents = createAgentFixture();
    const matrix = evaluationRedesignFixtures.matrix.data;
    const column = matrix.columns.find((item) => item.batchId === "batch_current");
    if (!column) throw new Error("夹具缺少批次");
    const suiteResponse =
      Promise.withResolvers<Awaited<ReturnType<EvaluationRedesignApiContract["getSuite"]>>>();
    const detailResponse =
      Promise.withResolvers<Awaited<ReturnType<EvaluationRedesignApiContract["getBatchCase"]>>>();
    const api = createRedesignApiFixture({
      listBatches: vi.fn(async () => ({ items: [column] })),
      getSuite: vi.fn(() => suiteResponse.promise),
      getBatchCase: vi.fn(() => detailResponse.promise),
    });
    const page = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={api}
        destination={{ kind: "detail", id: "agent_refund", initialTab: "evaluations" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    act(() => button(page, "查看明细").click());
    await settle();
    expect(api.getBatchCase).toHaveBeenCalledTimes(1);
    const { reviewer: _reviewer, ...suite } = evaluationRedesignFixtures.suiteVisible.data;
    await act(async () =>
      suiteResponse.resolve({
        ...suite,
        contentAccess: false,
        permissions: { canWrite: false, canLaunch: false, canExport: false },
      }),
    );
    await settle();
    expect(page.textContent).toContain("当前账号无发起评测权限");
    await act(async () => detailResponse.resolve(evaluationRedesignFixtures.detailVisible.data));
    await settle();
    expect(document.body.textContent).not.toContain("已为测试订单退款。");
    expect(api.getCaseTrajectory).not.toHaveBeenCalled();
    expect(page.textContent).toContain("[已脱敏导入用例]");
  });

  it("Agent 发布确认仅展示最近评测结果作参考，无论通过率或历史版本均可一次确认发布", async () => {
    const agents = createAgentFixture();
    const api = createRedesignApiFixture();

    const view = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={api}
        destination={{ kind: "detail", id: "agent_refund" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    const evalTab = [...view.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("评测"),
    );
    if (!evalTab) throw new Error("未找到评测标签");
    act(() => evalTab.click());
    await settle();
    expect(view.textContent).toContain("退款回归");
    expect(view.textContent).not.toContain("发布门槛");

    act(() => button(view, "发布第 2 版").click());
    await settle();
    expect(document.body.textContent).toContain("确认发布第 2 版草稿");
    expect(document.body.textContent).toContain("最近评测「退款回归」");
    act(() => button(document.body, "确认发布").click());
    await settle();

    // 确认仅发送 expectedGeneration，不发送旧 evaluationGate 字段
    expect(api.publishRevision).toHaveBeenCalledWith("agent_refund", "rev_draft", {
      expectedGeneration: 3,
    });
  });

  it("启用浏览器的草稿在缺少浏览器沙箱模板时，发布确认弹窗给出警告、禁用确认并支持跳沙箱服务", async () => {
    const baseAgents = createAgentFixture();
    const summary =
      "当前生效的沙箱模板未配置浏览器版模板（缺少：腾讯云 AGS）。请先前往「沙箱服务」配置浏览器版模板并完成探测。";
    const originalList = baseAgents.listAgentDefinitions;
    const originalReadRevision = baseAgents.readAgentRevision;
    const agents = {
      ...baseAgents,
      listAgentDefinitions: vi.fn(async () => ({
        ...(await originalList()),
        sandboxBrowserStatus: {
          status: "missing_template" as const,
          configuredProviders: [],
          missingProviders: ["tencent-ags" as const],
          minMemoryMb: 2048,
          summary,
        },
      })),
      readAgentRevision: vi.fn(async (defId: string, revId: string) => {
        const rev = await originalReadRevision(defId, revId);
        return revId === "rev_draft"
          ? { ...rev, content: { ...rev.content, browserEnabled: true } }
          : rev;
      }),
    };
    const api = createRedesignApiFixture();
    const onOpenSandboxSettings = vi.fn();

    const view = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={api}
        destination={{ kind: "detail", id: "agent_refund" }}
        onOpenSandboxSettings={onOpenSandboxSettings}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();

    act(() => button(view, "发布第 2 版").click());
    await settle();
    expect(document.body.textContent).toContain("当前生效的沙箱模板不支持浏览器能力，暂不可发布");
    expect(document.body.textContent).toContain(summary);
    expect(button(document.body, "确认发布").disabled).toBe(true);

    act(() => button(document.body, "前往沙箱服务").click());
    await settle();
    expect(onOpenSandboxSettings).toHaveBeenCalledTimes(1);
    expect(api.publishRevision).not.toHaveBeenCalled();
  });

  it("发布参考遍历相关评测集（含归档）并由服务端按 Agent 和版本找最近批次，不用列表截断的结果", async () => {
    const agents = createAgentFixture();
    const api = createRedesignApiFixture();
    const original = (await api.listSuites()).items[0];
    const column = evaluationRedesignFixtures.matrix.data.columns.find(
      (item) => item.batchId === "batch_current",
    );
    if (!original || !column) throw new Error("夹具缺少评测集或批次");
    const suites = Array.from({ length: 12 }, (_, index) => ({
      ...original,
      suiteId: `suite_shared_${index}`,
    }));
    const archived = {
      ...original,
      suiteId: "suite_archived",
      status: "archived" as const,
      name: "归档历史最新评测",
    };
    vi.mocked(api.listSuites).mockImplementation(async (query) =>
      query?.cursor === "second-page"
        ? { canCreate: true, items: [archived] }
        : { canCreate: true, items: suites, nextCursor: "second-page" },
    );
    vi.mocked(api.listBatches).mockImplementation(async (suiteId, query) => ({
      items:
        query?.definitionId === "agent_refund" && query.revisionId === "rev_draft"
          ? [
              {
                ...column,
                suiteId,
                createdAt: suiteId === archived.suiteId ? "2026-12-01T04:00:00Z" : timestamp,
              },
            ]
          : Array.from({ length: 10 }, (_, index) => ({
              ...column,
              suiteId,
              batchId: `batch_other_${index}`,
              target: { ...column.target, definitionId: "agent_other" },
            })),
    }));
    const root = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={api}
        destination={{ kind: "detail", id: "agent_refund" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    act(() => button(root, "发布第 2 版").click());
    await settle();
    expect(api.listSuites).toHaveBeenCalledWith(
      {
        definitionId: "agent_refund",
        includeArchived: true,
        limit: 100,
        cursor: "second-page",
      },
      expect.any(AbortSignal),
    );
    expect(api.listBatches).toHaveBeenCalledWith(
      "suite_archived",
      {
        definitionId: "agent_refund",
        revisionId: "rev_draft",
        limit: 1,
      },
      expect.any(AbortSignal),
    );
    expect(document.body.textContent).toContain("最近评测「归档历史最新评测」：通过");
    expect(document.body.textContent).not.toContain("尚未运行过评测");
  });

  it.each(["查询未完成", "查询无权限"])(
    "评测参考%s时不会阻断发布，也不会断言从未评测",
    async (state) => {
      const agents = createAgentFixture();
      const api = createRedesignApiFixture();
      const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.listSuites>>>();
      let referenceSignal: AbortSignal | undefined;
      vi.mocked(api.listSuites).mockImplementation((query, signal) => {
        if (query?.definitionId && query.limit === 100) {
          referenceSignal = signal;
          return state === "查询未完成"
            ? pending.promise
            : Promise.reject(new AdminApiError("评测参考无访问权限", 403, false));
        }
        return Promise.resolve({ canCreate: true, items: [] });
      });
      const root = render(
        <AgentDefinitionsPage
          api={agents}
          evaluationRedesignApi={api}
          destination={{ kind: "detail", id: "agent_refund" }}
          onOpen={vi.fn()}
          onBack={vi.fn()}
        />,
      );
      await settle();
      act(() => button(root, "发布第 2 版").click());
      await settle();
      if (state === "查询无权限") expect(document.body.textContent).toContain("该版本尚未评测");
      expect(document.body.textContent).not.toContain("尚未运行过评测");
      expect(button(document.body, "确认发布").disabled).toBe(false);
      act(() => button(document.body, "确认发布").click());
      await settle();
      expect(api.publishRevision).toHaveBeenCalledExactlyOnceWith("agent_refund", "rev_draft", {
        expectedGeneration: 3,
      });
      if (state === "查询未完成") expect(referenceSignal?.aborted).toBe(true);
      pending.resolve({ canCreate: true, items: [] });
    },
  );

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

    act(() => button(root, "编辑评测集").click());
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

  it("从 Agent 验证页可通过「全部评测集 ↗」携带上下文跳入评测中心，不默认包含已归档评测集，矩阵可展开只读历史批次", async () => {
    const firstColumn = matrixBatchSummaries[0];
    if (!firstColumn) throw new Error("缺少矩阵夹具列");
    const historicBatch = {
      ...firstColumn,
      batchId: "batch_historic_extra",
      createdAt: "2026-11-28T10:00:00.000Z",
    };
    const listBatches = vi.fn<EvaluationRedesignApiContract["listBatches"]>(async (_id, query) =>
      query?.cursor === "cur_batches_2"
        ? { items: [historicBatch] }
        : { items: matrixBatchSummaries, nextCursor: "cur_batches_2" },
    );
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
        initialPath="/agent-definitions/agent_refund?tab=verify"
      />,
    );
    await settle();

    act(() => button(root, "全部评测集 ↗").click());
    await settle();
    expect(api.listSuites).toHaveBeenLastCalledWith(
      expect.objectContaining({
        definitionId: "agent_refund",
      }),
    );
    expect(api.listSuites).not.toHaveBeenLastCalledWith(
      expect.objectContaining({
        includeArchived: true,
      }),
    );
    expect(root.textContent).toContain("返回 Agent 去发布 →");

    act(() => button(root, "退款回归").click());
    await settle();
    act(() => button(root, "历史批次 (2+)").click());
    await settle();
    const history = root.querySelector(".eval-redesign-table-wrap");
    const batchCopyButtons = 'tbody td:first-child button[aria-label="复制标识符"]';
    expect(history?.querySelectorAll(batchCopyButtons)).toHaveLength(2);
    expect(root.textContent).not.toContain("batch_published");

    act(() => button(root, "加载更多历史批次").click());
    await settle();
    expect(listBatches).toHaveBeenLastCalledWith("suite_refund", {
      cursor: "cur_batches_2",
      limit: 50,
    });
    expect(history?.querySelectorAll(batchCopyButtons)).toHaveLength(3);
    expect(root.textContent).not.toContain("batch_historic_extra");
    act(() => button(root, "加入对比").click());
    await settle();
    expect(api.getMatrix).toHaveBeenLastCalledWith(
      "suite_refund",
      expect.objectContaining({
        batchIds: "batch_published,batch_current,batch_historic_extra",
      }),
    );
  });

  it("评测集列表、结果矩阵、详情抽屉、发起运行页和 Agent 评测/发布弹窗均用可读版本标签展示 Revision 且不把原始 ID 放进主文本", async () => {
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
    expect(root.querySelector(".eval-revision-label-text[title]")).toBeNull();
    expect(root.querySelector('button[aria-label="复制标识"]')).not.toBeNull();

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
    await waitForAssertion(() => expect(button(root, "收起历史批次")).toBeTruthy());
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
    expect(drawer.querySelector(".eval-revision-label-text[title]")).toBeNull();
    expect(drawer.querySelector('button[aria-label="复制标识"]')).not.toBeNull();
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
    const launchRevSelect = launchView.querySelector<HTMLElement>('[aria-label="目标版本"]');
    expect(launchRevSelect?.textContent).toContain("第 2 版");
    expect(launchRevSelect?.textContent).toContain("优化退款参数");

    // 3. Agent 评测标签页与发布确认弹窗均使用可读版本标签且不泄露原始 revisionId
    const evalView = render(
      <AgentDefinitionsPage
        api={agents}
        evaluationRedesignApi={api}
        destination={{ kind: "detail", id: "agent_refund" }}
        onOpen={vi.fn()}
        onBack={vi.fn()}
      />,
    );
    await settle();
    const evalTab = [...evalView.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) =>
      el.textContent?.includes("评测"),
    );
    if (!evalTab) throw new Error("未找到评测标签");
    act(() => evalTab.click());
    await settle();
    expect(evalView.textContent).toContain("第 2 版");
    expect(evalView.textContent).toContain("优化退款参数");
    expect(evalView.textContent).not.toContain("rev_draft");

    act(() => button(evalView, "发布第 2 版").click());
    await settle();
    const publishDialog = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
      (el) => el.textContent?.includes("确认发布第 2 版草稿"),
    );
    if (!publishDialog) throw new Error("未打开发布确认弹窗");
    expect(publishDialog.textContent).toContain("最近评测「退款回归」");
    expect(publishDialog.textContent).toContain("第 2 版 · 优化退款参数 · 草稿");
    expect(publishDialog.textContent).not.toContain("rev_draft");
  });

  it("结果详情抽屉展示工具参数/产物/正则断言实际与期望比对、无后端明细时优雅降级、支持关键步骤过滤与运行记录跳转", async () => {
    const onOpenRun = vi.fn();
    const failedAssertions = [
      { assertionIndex: 0, outcome: "failed" as const, reasonCode: "tool_missing" as const },
      { assertionIndex: 1, outcome: "failed" as const, reasonCode: "args_mismatch" as const },
      { assertionIndex: 2, outcome: "failed" as const },
    ];
    const snapshotAssertions = [
      { kind: "tool_called" as const, toolName: "issue_refund" },
      {
        kind: "tool_called_args" as const,
        toolName: "lookup_order",
        expectedArgs: { orderId: "ORD-1001", includeItems: true },
      },
      { kind: "artifact_exists" as const, filenamePattern: "refund-receipt*.pdf" },
    ];
    const apiWithActuals = createRedesignApiFixture({
      getBatchCase: vi.fn(async () => ({
        ...evaluationRedesignFixtures.detailVisible.data,
        status: "failed" as const,
        run: {
          ...evaluationRedesignFixtures.detailVisible.data.run,
          tenantId: "tenant_acme",
          runId: "run_eval_42",
        },
        assertions: failedAssertions,
        content: {
          ...evaluationRedesignFixtures.detailVisible.data.content,
          assertions: snapshotAssertions,
          finalReply: "已为你查询订单 ORD-1001。",
          actualToolCalls: [
            { toolName: "lookup_order", arguments: { orderId: "ORD-1001", includeItems: false } },
          ],
          actualArtifacts: [{ name: "summary.txt", mediaType: "text/plain" }],
        },
      })) as unknown as EvaluationRedesignApiContract["getBatchCase"],
      getCaseTrajectory: vi.fn(async () => ({
        contentAccess: true as const,
        attemptId: "attempt_fixture",
        evidenceStatus: "available" as const,
        events: [
          {
            sequence: 1,
            occurredAt: timestamp,
            lane: "model" as const,
            kind: "message.delta",
            content: { delta: "分片" },
          },
          {
            sequence: 2,
            occurredAt: timestamp,
            lane: "tool" as const,
            kind: "tool.completed",
            callId: "call_1",
            content: { toolName: "lookup_order", arguments: { orderId: "ORD-1001" } },
          },
        ],
      })),
    });

    const agents = createAgentFixture();
    const root = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={apiWithActuals}
          agents={agents}
          suiteId="suite_refund"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
          onOpenRun={onOpenRun}
        />
      </MemoryRouter>,
    );
    await settle();

    const trigger = root.querySelector<HTMLButtonElement>('button[aria-label*="rev_draft"]');
    if (!trigger) throw new Error("未找到矩阵单元格按钮");
    act(() => trigger.click());
    await settle();

    const drawer = document.body.querySelector<HTMLElement>(".ant-drawer-body");
    if (!drawer) throw new Error("未打开结果详情抽屉");
    // 展示工具调用、工具参数字段差异、产物实际值
    expect(drawer.textContent).toContain("lookup_order");
    expect(drawer.textContent).toContain("includeItems");
    expect(drawer.textContent).toContain("summary.txt");
    // 默认关键步骤视图过滤 message.delta
    expect(drawer.textContent).toContain("关键步骤 (1)");
    expect(drawer.textContent).toContain("含流式增量 (2)");
    // 跳转到运行记录调试（点击后会自动关闭抽屉）
    act(() => button(document.body, "在运行记录中调试 ↗").click());
    expect(onOpenRun).toHaveBeenCalledWith("tenant_acme", "run_eval_42");
    await settle();

    // 后端尚未返回 actualToolCalls / actualArtifacts 时优雅降级
    const apiDegraded = createRedesignApiFixture({
      getBatchCase: vi.fn(async () => ({
        ...evaluationRedesignFixtures.detailVisible.data,
        status: "failed" as const,
        assertions: [
          { assertionIndex: 0, outcome: "failed" as const, reasonCode: "tool_missing" as const },
          { assertionIndex: 1, outcome: "failed" as const },
        ],
        content: {
          ...evaluationRedesignFixtures.detailVisible.data.content,
          assertions: [
            { kind: "tool_called" as const, toolName: "issue_refund" },
            { kind: "artifact_exists" as const, filenamePattern: "refund-receipt*.pdf" },
          ],
        },
      })),
    });
    const degradedRoot = render(
      <MemoryRouter>
        <EvaluationSuiteDetailPage
          api={apiDegraded}
          agents={agents}
          suiteId="suite_refund"
          onBack={vi.fn()}
          onOpenLaunch={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();
    const trigger2 = degradedRoot.querySelector<HTMLButtonElement>(
      'button[aria-label*="rev_draft"]',
    );
    if (!trigger2) throw new Error("未找到矩阵单元格按钮");
    act(() => trigger2.click());
    await settle();
    const drawer2 = document.body.querySelector<HTMLElement>(".ant-drawer-body");
    expect(drawer2?.textContent).toContain("issue_refund");
    expect(drawer2?.textContent).toContain("请在下方「执行轨迹」查看明细。");
  });

  it.each(["过期", "证据裁剪", "部分证据且产物为空", "已知为空"])(
    "评测抽屉区分%s，缺失的工具参数不是空对象",
    async (state) => {
      const base = evaluationRedesignFixtures.detailVisible.data;
      const limited = state === "部分证据且产物为空";
      const evidenceGaps = { missingEvents: 0, incompleteArguments: true };
      const api = createRedesignApiFixture({
        getBatchCase: vi.fn(async () => ({
          ...base,
          outcome: "failed" as const,
          evidenceStatus:
            state === "过期"
              ? ("expired" as const)
              : state === "部分证据且产物为空"
                ? ("partial" as const)
                : ("available" as const),
          assertions: [0, 1, 2].map((assertionIndex) => ({
            assertionIndex,
            outcome: "failed" as const,
          })),
          content: {
            ...base.content,
            ...(limited ? { evidenceGaps } : {}),
            assertions: [
              { kind: "tool_called" as const, toolName: "lookup" },
              {
                kind: "tool_called_args" as const,
                toolName: "lookup",
                expectedArgs: { key: "value" },
              },
              { kind: "artifact_exists" as const, name: "summary.txt" },
            ],
            ...(state === "已知为空" || state === "过期"
              ? { actualToolCalls: [], actualArtifacts: [] }
              : state === "部分证据且产物为空"
                ? { actualToolCalls: [{ toolName: "lookup" }], actualArtifacts: [] }
                : { actualToolCalls: [{ toolName: "lookup" }] }),
          },
        })),
        ...(limited
          ? {
              getCaseTrajectory: vi.fn(async () => ({
                contentAccess: true as const,
                evidenceStatus: "partial" as const,
                evidenceGaps,
                events: [
                  {
                    sequence: 1,
                    occurredAt: timestamp,
                    lane: "tool" as const,
                    kind: "tool.started",
                    content: { toolName: "lookup", argumentStatus: "limit" as const },
                  },
                ],
              })),
            }
          : {}),
      });
      render(
        <EvaluationResultDrawer
          open
          api={api}
          session="evidence-fixture"
          sessionToken={undefined}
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
      const drawer = document.body.querySelector(".ant-drawer-body");
      if (!drawer) throw new Error("未打开结果详情抽屉");
      expect(drawer.textContent).toContain("文件「summary.txt」");
      const assertionCards = [...drawer.querySelectorAll<HTMLElement>(".eval-assertion-card")];
      const artifactCard = assertionCards[2];
      if (state === "已知为空") {
        expect(drawer.textContent).toContain("本次运行未调用任何工具");
        expect(drawer.textContent).toContain("本次运行未产出文件");
        expect(drawer.textContent).toContain("未调用工具 lookup");
      } else {
        expect(drawer.textContent).toContain("请在下方「执行轨迹」查看明细。");
        if (limited) {
          expect(drawer.textContent).toContain("超过参数取证上限");
          expect(drawer.textContent).toContain("参数缺口只影响工具参数断言的判定和复核");
          expect(artifactCard?.textContent).toContain("本次运行未产出文件");
          expect(artifactCard?.textContent).not.toContain("请在下方「执行轨迹」查看明细。");
        } else {
          expect(artifactCard?.textContent).toContain("请在下方「执行轨迹」查看明细。");
          expect(artifactCard?.textContent).not.toContain("本次运行未产出文件");
        }
        expect(drawer.textContent).not.toContain("本次运行未调用任何工具");
        expect(drawer.textContent).not.toContain("未调用工具 lookup");
        expect(drawer.textContent).not.toContain("复制实际参数");
        expect(
          [...drawer.querySelectorAll(".eval-diff-box.is-actual")].map((item) => item.textContent),
        ).not.toContain("{}");
      }
    },
  );

  it("结果详情抽屉默认折叠 40+ 条思考型模型 thinking.delta，并在展开时展示 reasoning 与受控换行容器", async () => {
    const thinkingDeltas = Array.from({ length: 43 }, (_, idx) => ({
      sequence: idx + 2,
      occurredAt: timestamp,
      lane: "model" as const,
      kind: "thinking.delta",
      content: { reasoning: `思考片段 ${idx + 1}` },
    }));
    const longReply =
      "这个问题不在我的职责范围内，我无法帮你查询差旅报销的审批进度。我是值班排障助手，只能协助处理线上告警、接口报错与变更回滚预案，请登录公司统一费控系统或联系财务共享服务支持群核对单据状态。";
    const api = createRedesignApiFixture({
      getBatchCase: vi.fn(async () => ({
        ...evaluationRedesignFixtures.detailVisible.data,
        outcome: "failed" as const,
        assertions: [{ assertionIndex: 0, outcome: "failed" as const }],
        content: {
          ...evaluationRedesignFixtures.detailVisible.data.content,
          assertions: [{ kind: "text_contains" as const, value: "财务" }],
          finalReply: longReply,
        },
      })),
      getCaseTrajectory: vi.fn(async () => ({
        contentAccess: true as const,
        attemptId: "attempt_thinking",
        evidenceStatus: "available" as const,
        events: [
          {
            sequence: 1,
            occurredAt: timestamp,
            lane: "tool" as const,
            kind: "tool.completed",
            callId: "call_skill_1",
            content: { toolName: "skill" },
          },
          ...thinkingDeltas,
          {
            sequence: 45,
            occurredAt: timestamp,
            lane: "model" as const,
            kind: "message.delta",
            content: { text: "回复分片" },
          },
        ],
      })),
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

    const drawer = document.body.querySelector<HTMLElement>(".ant-drawer-body");
    if (!drawer) throw new Error("未打开结果详情抽屉");

    // 43 条 thinking.delta 与 1 条 message.delta 均被合并折叠，主列表仅保留 1 条关键步骤
    expect(drawer.querySelectorAll(".eval-traj-entry")).toHaveLength(1);
    const deltaDetails = drawer.querySelector<HTMLDetailsElement>(".eval-traj-delta-group");
    expect(deltaDetails).not.toBeNull();
    expect(deltaDetails?.open).toBe(false);
    expect(deltaDetails?.textContent).toContain("流式增量（44）");
    expect(drawer.textContent).toContain("关键步骤 (1)");
    expect(drawer.textContent).toContain("含流式增量 (45)");
    expect(deltaDetails?.textContent).toContain("思考片段 1");

    // 断言卡不再重复整段最终回复，回复统一展示在下方 Agent 最终回复区
    expect(drawer.querySelector(".eval-drawer-body-stack")).not.toBeNull();
    expect(drawer.querySelector(".eval-diff-box.is-actual")).toBeNull();
    expect(drawer.textContent).toContain(longReply);
  });

  it("评测集列表加载中显示加载状态，不显示「本页 0 个评测集」或空状态", async () => {
    let resolveSuites!: (
      value: Awaited<ReturnType<EvaluationRedesignApiContract["listSuites"]>>,
    ) => void;
    const pendingSuites = new Promise<
      Awaited<ReturnType<EvaluationRedesignApiContract["listSuites"]>>
    >((resolve) => {
      resolveSuites = resolve;
    });
    const baseApi = createRedesignApiFixture();
    const resolvedSuites = await baseApi.listSuites();
    const api = createRedesignApiFixture({
      listSuites: vi.fn(() => pendingSuites),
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

    expect(root.textContent).toContain("正在加载评测集");
    expect(root.textContent).not.toContain("本页 0 个评测集");
    expect(root.textContent).not.toContain("暂无符合条件的评测集");
    expect(root.querySelector('[aria-label="正在加载评测集"]')).not.toBeNull();

    await act(async () => {
      resolveSuites(resolvedSuites);
    });
    await settle();

    expect(root.textContent).not.toContain("正在加载评测集");
    expect(root.textContent).toContain("退款回归");
  });

  it("必须调用工具成功断言在结果抽屉中标明每次实际调用的成败与未知结果", async () => {
    const detail = evaluationRedesignFixtures.detailVisible.data;
    const api = createRedesignApiFixture({
      getBatchCase: vi.fn(async () => ({
        ...detail,
        assertions: [
          { assertionIndex: 0, outcome: "failed" as const },
          { assertionIndex: 1, outcome: "unknown" as const },
        ],
        content: {
          ...detail.content,
          assertions: [
            { kind: "tool_called" as const, toolName: "create_loan", requireSuccess: true },
            { kind: "tool_called" as const, toolName: "lookup", requireSuccess: true },
          ],
          actualToolCalls: [
            { toolName: "create_loan", status: "failed" as const },
            { toolName: "lookup", status: "unknown" as const },
            { toolName: "notify", status: "succeeded" as const },
          ],
        },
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

    expect(document.body.textContent).toContain("成功调用工具 create_loan");
    expect(document.body.textContent).toContain(
      "create_loan（失败）、lookup（结果未知）、notify（成功）",
    );
  });

  it("矩阵对等待脚本评分的题显示等待脚本评分，抽屉顶部去裸编号并提供可复制补评命令", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const onOpenRun = vi.fn();
    const baseMatrix = evaluationRedesignFixtures.matrix.data;
    const baseDetail = evaluationRedesignFixtures.detailVisible.data;
    const col = baseMatrix.columns[0];
    if (!col) throw new Error("缺少批次列夹具");
    const api = createRedesignApiFixture({
      getMatrix: vi.fn(async () => ({
        ...baseMatrix,
        columns: [col],
        rows: [
          {
            caseId: "case_waiting",
            name: "8 万 24 期贷款申请",
            imported: false as const,
            cells: [
              {
                batchId: col.batchId,
                outcome: "unknown" as const,
                waitingForScript: true,
                change: "unchanged" as const,
                canOpenDetail: true,
              },
            ],
          },
          {
            caseId: "case_inconclusive",
            name: "普通无法判定题",
            imported: false as const,
            cells: [
              {
                batchId: col.batchId,
                outcome: "unknown" as const,
                change: "unchanged" as const,
                canOpenDetail: true,
              },
            ],
          },
        ],
      })),
      getBatchCase: vi.fn(async () => ({
        ...baseDetail,
        suiteId: "suite_refund",
        batchId: col.batchId,
        caseId: "case_waiting",
        name: "8 万 24 期贷款申请",
        outcome: "unknown" as const,
        run: {
          tenantId: "tenant_acme",
          runId: "run_eval_waiting",
          modelGenerationMs: 1130,
          attempts: [{ attemptId: "attempt_waiting", evidenceStatus: "available" as const }],
        },
        assertions: [
          {
            assertionIndex: 0,
            outcome: "unknown" as const,
            reasonCode: "local_grader_pending" as const,
          },
        ],
        content: {
          ...baseDetail.content,
          assertions: [{ kind: "local_grader" as const }],
          explanations: [],
        },
      })),
    });

    const root = render(
      <AntdApp>
        <MemoryRouter>
          <EvaluationSuiteDetailPage
            api={api}
            agents={createAgentFixture()}
            suiteId="suite_refund"
            onBack={vi.fn()}
            onOpenLaunch={vi.fn()}
            onOpenRun={onOpenRun}
          />
        </MemoryRouter>
      </AntdApp>,
    );
    await settle();

    const rows = Array.from(root.querySelectorAll("tbody tr"));
    expect(rows[0]?.textContent).toContain("等待脚本评分");
    expect(rows[0]?.textContent).not.toContain("无法判定");
    expect(rows[1]?.textContent).toContain("无法判定");

    const trigger = rows[0]?.querySelector<HTMLButtonElement>("button.eval-cell-trigger");
    if (!trigger) throw new Error("未找到等待脚本评分单元格按钮");
    act(() => trigger.click());
    await settle();

    const meta = document.body.querySelector<HTMLElement>(".eval-drawer-meta");
    if (!meta) throw new Error("未找到抽屉顶部信息区");
    expect(meta.textContent).not.toContain(col.batchId);
    expect(meta.textContent).not.toContain("case_waiting");
    expect(meta.textContent).not.toContain("run_eval_waiting");
    expect(meta.textContent).not.toContain("批次：");
    expect(meta.textContent).not.toContain("用例：");
    expect(meta.textContent).not.toContain("关联运行：");

    const expectedCommand = `hoox eval run suite_refund --batch ${col.batchId} -- node ./evals/grader.mjs`;
    const assertionCard = document.body.querySelector<HTMLElement>(".eval-assertion-card");
    if (!assertionCard) throw new Error("未找到断言卡片");
    expect(assertionCard.textContent).toContain(expectedCommand);

    act(() => button(assertionCard, "复制命令").click());
    await settle();
    expect(writeText).toHaveBeenCalledWith(expectedCommand);

    act(() => button(document.body, "在运行记录中调试 ↗").click());
    expect(onOpenRun).toHaveBeenCalledWith("tenant_acme", "run_eval_waiting");
  });
});
