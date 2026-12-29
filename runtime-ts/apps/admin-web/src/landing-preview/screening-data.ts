// 首页「评测」一章的运行筛查示例，数值均为示例。

import { demoText, noWrite } from "@hoox/landing-demo/frame";
import type {
  RunScreeningBatch,
  RunScreeningDetail,
  RunScreeningResultPage,
  RunScreeningSettings,
} from "@hoox/protocol";
import type { RunExplorerApiContract } from "../run-explorer-api.js";
import type { RunScreeningApiContract } from "../run-screening-api.js";
import { agentId } from "./admin-data.js";

const tenantId = "team_ops";
export const screeningBatchId = "screening_weekly";
export const previewTenantApi = {
  listTenants: async () => [
    { tenantId, displayName: demoText("城市运营部"), kind: "team" as const, isDefault: true },
  ],
};

const batch: RunScreeningBatch = {
  id: screeningBatchId,
  tenantId,
  createdAt: "2026-12-10T18:00:00.000Z",
  status: "completed",
  scope: {
    tenantId,
    agentDefinitionIds: [agentId],
    createdFrom: "2026-12-03T16:00:00.000Z",
    createdTo: "2026-12-10T15:59:00.000Z",
    selection: "all",
    limit: 200,
  },
  total: 120,
  processed: 120,
  issues: 14,
  failed: 0,
  cancelled: 0,
  inputTokens: 412_000,
  categoryCounts: {
    instructions: 9,
    tool: 3,
    context_memory: 2,
    no_issue: 103,
    insufficient_evidence: 3,
  },
};

function result(
  runId: string,
  userInput: string,
  user: string,
  createdAt: string,
  screening: RunScreeningDetail,
): RunScreeningResultPage["items"][number] {
  return {
    runId,
    screening,
    run: {
      threadTitle: userInput,
      userInput,
      userDisplayName: user,
      agentDisplayName: demoText("运营复盘助理"),
      agentDefinitionId: agentId,
      agentRevisionId: null,
      status: "succeeded",
      origin: "normal",
      createdAt,
    },
  };
}
function issue(
  category: "instructions" | "tool",
  label: "incomplete_task" | "ignored_tool_error",
  zh: string,
  sequence: number,
  confidence: number,
): RunScreeningDetail {
  return {
    status: "completed",
    category,
    label,
    source: "decision",
    confidence,
    reasonText: { zh, en: zh },
    evidence: { attemptId: "attempt_1", sequence },
  };
}
const missingShare = demoText("回复只给了总量和同比，没有回答注册用户贡献了多少。");
const results = [
  result(
    "run_growth_share",
    demoText("周五复盘要用：今年的增长里，注册用户贡献了多少？"),
    demoText("林晓"),
    "2026-12-09T09:12:00.000Z",
    issue("instructions", "incomplete_task", missingShare, 6, 0.93),
  ),
  result(
    "run_member_split",
    demoText("帮我拆一下新增租借里，会员和散客各占多少。"),
    demoText("王敏"),
    "2026-12-08T14:40:00.000Z",
    issue(
      "instructions",
      "incomplete_task",
      demoText("回复没有按用户分组拆分，问题里要的贡献比例缺失。"),
      5,
      0.91,
    ),
  ),
  result(
    "run_growth_driver",
    demoText("对比这两年的租借量，说明增长主要来自哪类用户。"),
    demoText("赵一航"),
    "2026-12-07T11:05:00.000Z",
    issue(
      "instructions",
      "incomplete_task",
      demoText("回复把总增长当成了会员贡献，没有区分两类用户。"),
      7,
      0.87,
    ),
  ),
  result(
    "run_district_export",
    demoText("导出上个月各片区的租借量，发我一份表格。"),
    demoText("陈可"),
    "2026-12-06T10:20:00.000Z",
    issue(
      "tool",
      "ignored_tool_error",
      demoText("导出工具返回超时，回复没有说明结果不完整。"),
      9,
      0.9,
    ),
  ),
];

const settings: RunScreeningSettings = {
  credentialConfigured: true,
  automatic: { enabled: true, agentDefinitionIds: [agentId] },
  disclosure: { zh: "", en: "" },
};
export const screeningApi: RunScreeningApiContract = {
  getSettings: async () => settings,
  getBatch: async () => batch,
  listBatches: async () => ({ items: [batch] }),
  listResults: async () => ({ items: results }),
  trends: noWrite,
  saveSettings: noWrite,
  launch: noWrite,
  previewGroup: noWrite,
  launchGroup: noWrite,
  listGroups: async () => ({ items: [] }),
  getGroup: noWrite,
  listGroupResults: noWrite,
  cancelGroup: noWrite,
  cancelBatch: noWrite,
  reviewRun: noWrite,
};

/** 「运行记录」页签列出的就是这批被筛查的运行。 */
export const screenedRunApi = {
  listRuns: async () => ({
    contentAccess: true,
    items: results.map(({ runId, run, screening }) => ({
      tenantId,
      runId,
      threadId: `thread_${runId}`,
      threadTitle: run?.threadTitle ?? "",
      userInput: run?.userInput ?? "",
      userDisplayName: run?.userDisplayName ?? "",
      status: "succeeded",
      createdAt: run?.createdAt ?? batch.createdAt,
      updatedAt: run?.createdAt ?? batch.createdAt,
      agentDefinitionId: agentId,
      agentRevisionId: null,
      agentRevisionNumber: 3,
      agentRevisionStatus: "published",
      origin: "normal",
      attemptCount: 1,
      durationMs: 18_260,
      modelCalls: 2,
      toolCalls: 1,
      failedToolCalls: screening.category === "tool" ? 1 : 0,
      errorCount: 0,
      usage: {
        inputTokens: 4_130,
        outputTokens: 1_960,
        cacheReadTokens: 600,
        generationDurationMs: 9_400,
      },
      screening,
    })),
  }),
  getRun: noWrite,
  readRunContent: noWrite,
} satisfies RunExplorerApiContract;
