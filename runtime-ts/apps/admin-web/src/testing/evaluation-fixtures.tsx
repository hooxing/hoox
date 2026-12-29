// 评测页面测试共用的接口替身。
import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { vi } from "vitest";
import type { AgentDefinitionApiContract } from "../control-api.js";
import type { EvaluationRedesignApiContract } from "../evaluation-redesign-api.js";

const timestamp = "2026-11-29T18:00:00.000Z";

export function createAgentFixture(): AgentDefinitionApiContract {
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

export function createRedesignApiFixture(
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
    listAgentBatches: vi.fn(async () => ({
      items: matrixBatchSummaries.map((batch) => ({
        ...batch,
        suiteName: suiteSummary.name,
        revision: batch.target.revisionId === "rev_draft" ? 2 : 1,
      })),
    })),
    listSuiteAgents: vi.fn(async () => ({ items: [] })),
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
