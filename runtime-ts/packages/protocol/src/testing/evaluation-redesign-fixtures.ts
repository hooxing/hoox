import { evaluationRedactedImportedCaseName } from "../admin-evaluation-redesign.js";
import type {
  EvaluationBatchSummary,
  EvaluationGateDecision,
  EvaluationRedesignErrorEnvelope,
  EvaluationRedesignResponse,
} from "../admin-evaluation-redesign.js";

const envelope = { version: "v1", requestId: "req_eval_fixture" } as const;
const recordedAt = "2026-11-29T18:00:00.000Z";
const fixtureCase = {
  caseId: "case_refund",
  name: "测试退款请求",
  imported: true,
  content: {
    inputText: "请退款，测试订单 123，金额 50。",
    assertions: [
      { kind: "tool_called_args", toolName: "refund", expectedArgs: { order_id: 123, amount: 50 } },
    ],
    attachments: [
      {
        kind: "protected_copy",
        copyId: "copy_fixture",
        name: "test-receipt.txt",
        mediaType: "text/plain",
        sizeBytes: 32,
      },
    ],
    source: {
      origin: "normal",
      tenantId: "tenant_fixture",
      threadId: "thread_fixture",
      runId: "run_source",
      importedAt: recordedAt,
      importedByUserId: "admin_fixture",
      importAuditId: "audit_fixture",
    },
  },
} satisfies Extract<
  EvaluationRedesignResponse<"listCases">["data"],
  { contentAccess: true }
>["items"][number];
const redactedCase = {
  caseId: fixtureCase.caseId,
  name: evaluationRedactedImportedCaseName,
  imported: true,
} as const;
const noSamples = { state: "missing", samples: 0, population: 1 } as const;
const oneSample = { state: "complete", samples: 1, population: 1 } as const;
const noUsage = { tokens: null, tokenCoverage: noSamples, costs: [], costCoverage: noSamples };
const metrics = {
  runUsage: {
    tokens: { input: 128, output: 32, cacheRead: 0 },
    tokenCoverage: oneSample,
    costs: [{ currency: "USD", amount: "0.001" }],
    costCoverage: oneSample,
  },
  reviewUsage: noUsage,
  averageLatencyMs: 940,
  latencyCoverage: oneSample,
};
const summary = {
  suiteId: "suite_refund",
  name: "退款回归",
  description: "合成评测数据",
  contentVersion: 7,
  status: "active",
  caseCount: 1,
  gateDefinitionIds: ["agent_refund"],
  updatedAt: recordedAt,
} as const;
const batch = {
  batchId: "batch_current",
  suiteId: summary.suiteId,
  target: { definitionId: "agent_refund", revisionId: "rev_draft", revisionStatus: "draft" },
  suiteVersion: summary.contentVersion,
  createdAt: recordedAt,
  finishedAt: recordedAt,
  status: "completed",
  passRate: 1,
  totalCases: 1,
  passedCases: 1,
  failedCases: 0,
  unknownCases: 0,
  cancelledCases: 0,
  maxConcurrency: 1,
  canCancel: false,
  metrics,
} satisfies EvaluationBatchSummary;
const baseline = {
  ...batch,
  batchId: "batch_published",
  target: { ...batch.target, revisionId: "rev_published", revisionStatus: "published" },
} satisfies EvaluationBatchSummary;
const detail = {
  caseId: fixtureCase.caseId,
  batchId: batch.batchId,
  suiteId: batch.suiteId,
  imported: true,
  outcome: "passed",
  metrics,
} as const;
const warning = {
  suiteId: summary.suiteId,
  mode: "warn",
  minimumPassRateBps: 9500,
  suiteVersion: 7,
  state: "below_threshold",
  batchId: "batch_warning",
  passRate: 0.8,
} satisfies EvaluationGateDecision;
const staleRule = {
  suiteId: summary.suiteId,
  mode: "block",
  minimumPassRateBps: 9500,
  suiteVersion: 7,
  state: "stale",
} satisfies EvaluationGateDecision;

export const evaluationRedesignFixtures = {
  suiteVisible: {
    ...envelope,
    data: {
      ...summary,
      gateDefinitionIds: [...summary.gateDefinitionIds],
      contentAccess: true,
      permissions: { canWrite: true, canExport: true, canLaunch: true },
      reviewer: null,
    },
  } satisfies EvaluationRedesignResponse<"getSuite">,
  casesVisible: {
    ...envelope,
    data: { contentAccess: true, contentVersion: 7, items: [fixtureCase] },
  } satisfies EvaluationRedesignResponse<"listCases">,
  casesRedacted: {
    ...envelope,
    data: { contentAccess: false, contentVersion: 7, items: [redactedCase] },
  } satisfies EvaluationRedesignResponse<"listCases">,
  detailVisible: {
    ...envelope,
    data: {
      ...detail,
      name: fixtureCase.name,
      contentAccess: true,
      evidenceStatus: "available",
      run: {
        tenantId: "tenant_fixture",
        runId: "run_fixture",
        attempts: [{ attemptId: "attempt_fixture", evidenceStatus: "available" }],
        modelGenerationMs: 360,
      },
      assertions: [{ assertionIndex: 0, outcome: "passed" }],
      content: {
        ...fixtureCase.content,
        finalReply: "已为测试订单退款。",
        explanations: [{ assertionIndex: 0, reason: "单次调用匹配两个参数。" }],
      },
    },
  } satisfies EvaluationRedesignResponse<"getBatchCase">,
  detailRedacted: {
    ...envelope,
    data: {
      ...detail,
      name: redactedCase.name,
      contentAccess: false,
      evidenceStatus: "redacted",
      run: {
        tenantId: "tenant_fixture",
        runId: "run_fixture",
        attempts: [{ attemptId: "attempt_fixture", evidenceStatus: "redacted" }],
        modelGenerationMs: 360,
      },
      assertions: [{ assertionIndex: 0, outcome: "passed" }],
    },
  } satisfies EvaluationRedesignResponse<"getBatchCase">,
  historicalDetailWithoutEvidence: {
    ...envelope,
    data: {
      ...detail,
      batchId: "batch_historic",
      name: fixtureCase.name,
      contentAccess: true,
      evidenceStatus: "not_recorded",
      run: {
        tenantId: "tenant_fixture",
        runId: "run_historic",
        attempts: [{ attemptId: "attempt_historic", evidenceStatus: "not_recorded" }],
        modelGenerationMs: null,
      },
      assertions: [{ assertionIndex: 0, outcome: "passed" }],
      content: {
        ...fixtureCase.content,
        assertions: [{ kind: "tool_called", toolName: "refund" }],
        explanations: [],
      },
    },
  } satisfies EvaluationRedesignResponse<"getBatchCase">,
  historicalTrajectoryWithoutEvidence: {
    ...envelope,
    data: {
      contentAccess: true,
      attemptId: "attempt_historic",
      evidenceStatus: "not_recorded",
      events: [],
    },
  } satisfies EvaluationRedesignResponse<"getCaseTrajectory">,
  versionConflict: {
    ...envelope,
    error: { code: "CONFLICT", message: "评测集内容版本已变化", retryable: false },
    details: { kind: "content_version", suiteId: summary.suiteId, currentContentVersion: 8 },
  } satisfies EvaluationRedesignErrorEnvelope,
  publishWithWarnings: {
    ...envelope,
    data: {
      id: "agent_refund",
      status: "published",
      generation: 4,
      availability: { mode: "all_tenants" },
      currentRevisionId: "rev_draft",
      createdAt: recordedAt,
      updatedAt: recordedAt,
      evaluationGateWarnings: [warning],
    },
  } satisfies EvaluationRedesignResponse<"publishRevision">,
  publishBlocked: {
    ...envelope,
    error: { code: "EVALUATION_GATES_BLOCKED", message: "有阻断规则未满足", retryable: false },
    details: { definitionId: "agent_refund", revisionId: "rev_draft", rules: [staleRule] },
  } satisfies EvaluationRedesignErrorEnvelope,
  matrix: {
    ...envelope,
    data: {
      baselineBatchId: baseline.batchId,
      columns: [
        { ...baseline, passRateDelta: 0, suiteVersionDiffers: false, reviewerConfigDiffers: false },
        { ...batch, passRateDelta: 0, suiteVersionDiffers: false, reviewerConfigDiffers: false },
      ],
      rows: [
        {
          ...redactedCase,
          cells: [
            {
              batchId: baseline.batchId,
              outcome: "passed",
              change: "unchanged",
              score: 0.94,
              canOpenDetail: true,
            },
            {
              batchId: batch.batchId,
              outcome: "passed",
              change: "regressed",
              changeReason: "score_drop",
              score: 0.77,
              canOpenDetail: true,
            },
          ],
        },
      ],
    },
  } satisfies EvaluationRedesignResponse<"getMatrix">,
};
