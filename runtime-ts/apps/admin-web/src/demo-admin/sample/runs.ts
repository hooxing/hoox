import { csvName, deliver, docxName, input, summary } from "@hoox/landing-demo/story";
import type { RunScreeningCategory, RunScreeningDetail } from "@hoox/protocol";
import { projectTrajectory } from "@hoox/trajectory";
import { modelName } from "../../landing-preview/admin-data.js";
import { tr } from "../text.js";
import { agentId, agentNames, currentRevision } from "./agents.js";

export const tenantId = "city-operations";

type Story = {
  id: string;
  title: string;
  question: string;
  answer: string;
  person: string;
  agent: string;
  status: "succeeded" | "failed";
  at: string;
  tool: string;
  toolResult: string;
  issue?: { category: RunScreeningCategory; reason: string; reasonEn: string };
};

const stories: readonly Story[] = [
  {
    id: "run-friday-review",
    title: tr("周五运营复盘报告", "Friday operations review"),
    question: input,
    answer: `${summary}\n\n${deliver}`,
    person: tr("林晓", "Lin Xiao"),
    agent: agentId,
    status: "succeeded",
    at: "2026-12-10T19:30:00.000Z",
    tool: "exec_command",
    toolResult: tr(`已读取 ${csvName} 并生成 ${docxName}`, `Read ${csvName} and built ${docxName}`),
  },
  {
    id: "run-morning-dispatch",
    title: tr("早高峰车辆缺口调运", "Rush-hour rebalancing"),
    question: tr(
      "列出明早可用车辆低于 15% 的地铁口，按紧急程度排序。",
      "List tomorrow morning’s metro exits below 15% availability, most urgent first.",
    ),
    answer: tr(
      "共有 6 个站点低于阈值，最紧急的是徐家汇 3 号口和漕河泾开发区站。建议 6:40 前调入 120 辆。",
      "Six stations are below the threshold. Xujiahui exit 3 and Caohejing are the most urgent; move 120 bikes there before 6:40.",
    ),
    person: tr("陈明远", "Chen Mingyuan"),
    agent: "fleet-dispatch",
    status: "succeeded",
    at: "2026-12-10T12:42:00.000Z",
    tool: "exec_command",
    toolResult: tr("6 个站点低于 15%", "6 stations below 15%"),
  },
  {
    id: "run-double-charge",
    title: tr("还车后重复扣费", "Charged twice after a return"),
    question: tr(
      "昨晚还车后被扣了两次钱，帮我查一下。",
      "I was charged twice after returning a bike last night. Can you check?",
    ),
    answer: tr(
      "订单显示只扣费一次，另一笔是预授权，会自动退回。",
      "The trip was charged once. The second entry is a pre-authorisation that will be released.",
    ),
    person: tr("王佳宁", "Wang Jianing"),
    agent: "rider-support",
    status: "succeeded",
    at: "2026-12-10T08:17:00.000Z",
    tool: "read",
    toolResult: tr(
      "支付流水查询超时，只返回了订单记录",
      "Payment lookup timed out; only the trip record returned",
    ),
    issue: {
      category: "tool",
      reason: "支付流水查询超时后，回复仍把第二笔扣款认定为预授权，缺少依据。",
      reasonEn:
        "The payment lookup timed out, yet the reply still called the second charge a pre-authorisation without evidence.",
    },
  },
  {
    id: "run-weekly-members",
    title: tr("注册用户增长归因", "Registered rider growth"),
    question: tr(
      "新增租借里有多少来自注册用户？",
      "How much of the added rentals came from registered riders?",
    ),
    answer: tr(
      "每新增 100 次租借，约 84 次来自注册用户。",
      "About 84 of every 100 additional rentals came from registered riders.",
    ),
    person: tr("赵一帆", "Zhao Yifan"),
    agent: agentId,
    status: "succeeded",
    at: "2026-12-09T10:05:00.000Z",
    tool: "exec_command",
    toolResult: tr("按用户类型汇总完成", "Totals by rider type ready"),
  },
  {
    id: "run-station-report",
    title: tr("站点周报导出", "Weekly station export"),
    question: tr(
      "导出本周各站点借还量周报。",
      "Export this week’s rentals and returns by station.",
    ),
    answer: tr(
      "导出没有完成：数据仓库暂时不可用，请稍后重试。",
      "The export didn’t finish because the data warehouse was unavailable. Please try again later.",
    ),
    person: tr("林晓", "Lin Xiao"),
    agent: "fleet-dispatch",
    status: "failed",
    at: "2026-12-09T02:30:00.000Z",
    tool: "exec_command",
    toolResult: tr("数据仓库连接超时", "Data warehouse connection timed out"),
    issue: {
      category: "external",
      reason: "数据仓库连接超时，导出没有完成。",
      reasonEn: "The data warehouse connection timed out and the export never finished.",
    },
  },
  {
    id: "run-deposit",
    title: tr("押金退还进度", "Deposit refund status"),
    question: tr("押金什么时候能退回？", "When will my deposit be refunded?"),
    answer: tr(
      "押金会在 1–3 个工作日内原路退回。",
      "It returns to the original payment method in 1–3 business days.",
    ),
    person: tr("周可", "Zhou Ke"),
    agent: "rider-support",
    status: "succeeded",
    at: "2026-12-08T11:48:00.000Z",
    tool: "read",
    toolResult: tr("已读取押金规则", "Read the deposit policy"),
  },
];

function screening(story: Story): RunScreeningDetail {
  return story.issue
    ? {
        status: "completed",
        category: story.issue.category,
        source: "decision",
        confidence: 0.91,
        reason: "observed_issue",
        reasonText: { zh: story.issue.reason, en: story.issue.reasonEn },
      }
    : { status: "completed", category: "no_issue", source: "decision", confidence: 0.94 };
}

const seconds = (at: string, offset: number) =>
  new Date(Date.parse(at) + offset * 1000).toISOString();

function summaryOf(story: Story) {
  const failed = story.status === "failed";
  return {
    tenantId,
    runId: story.id,
    threadId: `thread-${story.id.slice(4)}`,
    threadTitle: story.title,
    userInput: story.question,
    userDisplayName: story.person,
    agentDisplayName: agentNames[story.agent],
    status: story.status,
    createdAt: story.at,
    updatedAt: seconds(story.at, 18),
    agentDefinitionId: story.agent,
    agentRevisionId: story.agent === agentId ? currentRevision.id : `${story.agent}-r1`,
    agentRevisionNumber: story.agent === agentId ? currentRevision.revision : 1,
    agentRevisionStatus: "published",
    origin: "normal",
    attemptCount: 1,
    latestAttemptId: `attempt-${story.id.slice(4)}`,
    latestAttemptStatus: story.status,
    startedAt: story.at,
    finishedAt: seconds(story.at, 18),
    durationMs: 18_260,
    modelCalls: 2,
    toolCalls: 1,
    failedToolCalls: story.issue ? 1 : 0,
    errorCount: failed ? 1 : 0,
    usage: {
      inputTokens: 4_130,
      outputTokens: 1_960,
      cacheReadTokens: 600,
      generationDurationMs: 9_400,
    },
    screening: screening(story),
  };
}

export function listRuns(filters: Record<string, unknown>) {
  const search = typeof filters.search === "string" ? filters.search.toLowerCase() : "";
  const items = stories
    .map(summaryOf)
    .filter(
      (run) =>
        (!filters.status || run.status === filters.status) &&
        (!filters.origin ||
          run.origin === filters.origin ||
          (filters.origin === "formal" && (run.origin === "normal" || run.origin === "api"))) &&
        (!filters.agentDefinitionId || run.agentDefinitionId === filters.agentDefinitionId) &&
        (!filters.agentRevisionId || run.agentRevisionId === filters.agentRevisionId) &&
        (!filters.screeningStatus || run.screening.status === filters.screeningStatus) &&
        (!filters.screeningCategory ||
          (filters.screeningCategory === "has_issue"
            ? run.screening.category !== "no_issue"
            : run.screening.category === filters.screeningCategory)) &&
        !filters.screeningLabel &&
        !filters.screeningMetric &&
        `${run.threadTitle} ${run.userInput} ${run.userDisplayName}`.toLowerCase().includes(search),
    );
  return { items, contentAccess: true, qualityCoverage: { judged: stories.length, unjudged: 0 } };
}

type ObservedEvents = Parameters<typeof projectTrajectory>[0];
type Payload = Extract<ObservedEvents[number]["event"], { kind: "agent_event" }>["payload"];

/** 与服务端时间线同一套投影，示例里也带状态流转和 Agent 启停。 */
function runEvents(story: Story) {
  const agent = (payload: Payload) => ({ kind: "agent_event" as const, payload });
  const state = (status: "running" | "succeeded" | "failed", stage: string) => ({
    kind: "attempt_state_changed" as const,
    payload: { status, stage },
  });
  const call = { callId: "call-1", name: story.tool };
  const failed = Boolean(story.issue);
  const bodies = [
    state("running", "model_execution_started"),
    agent({ type: "agent.started" }),
    agent({ type: "tool.started", ...call }),
    agent({
      type: "tool.completed",
      ...call,
      isError: failed,
      ...(failed ? { failure: { code: "TOOL_FAILED", message: story.toolResult } } : {}),
    }),
    agent({ type: "message.delta", delta: story.answer }),
    agent({ type: "message.completed", stopReason: "stop" }),
    agent({ type: "agent.settled" }),
    state(story.status === "failed" ? "failed" : "succeeded", "finished"),
  ];
  return bodies.map((body, index) => ({
    event: { schemaVersion: 1, sequence: index + 1, ...body } as ObservedEvents[number]["event"],
    observedAt: seconds(story.at, index * 2),
  }));
}

export function runDetail(runId: string) {
  const story = stories.find((item) => item.id === runId);
  if (!story) return undefined;
  const run = summaryOf(story);
  const timeline = projectTrajectory(runEvents(story));
  return {
    auditId: "audit-sample",
    contentAccess: true,
    attemptId: run.latestAttemptId,
    run: {
      ...run,
      attempts: [
        {
          attemptId: run.latestAttemptId,
          status: run.status,
          stage: "settled",
          createdAt: run.createdAt,
          finishedAt: run.finishedAt,
        },
      ],
      feedback: [],
    },
    timeline,
  };
}

export function runTrajectory(runId: string) {
  const story = stories.find((item) => item.id === runId);
  if (!story) return undefined;
  const call = { type: "toolCall", id: "call-1", name: story.tool, arguments: {} };
  const usage = { input: 2_000, output: 900, cacheRead: 300, cacheWrite: 0, totalTokens: 3_200 };
  const assistant = (content: unknown[]) => ({ role: "assistant", content, usage });
  const bodies: ReadonlyArray<readonly [number, Record<string, unknown>]> = [
    [0, { type: "session_created", model: { provider: "deepseek", id: modelName } }],
    [40, { type: "prompt", text: story.question }],
    [60, { type: "turn_start" }],
    [900, { type: "message_start", message: assistant([]) }],
    [3_100, { type: "message_end", message: assistant([call]) }],
    [3_200, { type: "tool_execution_start", toolCallId: "call-1", toolName: story.tool, args: {} }],
    [
      7_400,
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        toolName: story.tool,
        result: { content: [{ type: "text", text: story.toolResult }] },
        isError: Boolean(story.issue),
      },
    ],
    [8_100, { type: "message_start", message: assistant([]) }],
    [17_900, { type: "message_end", message: assistant([{ type: "text", text: story.answer }]) }],
    [18_000, { type: "turn_end" }],
  ];
  const events = bodies.map(([offset, event], index) => ({
    schemaVersion: 1,
    sequence: index + 1,
    occurredAt: new Date(Date.parse(story.at) + offset).toISOString(),
    monotonicOffsetMs: offset,
    source: "pi",
    type: event.type,
    event,
    agentThreadId: "main",
    agentTurnId: "turn-1",
  }));
  return { events, bytes: JSON.stringify(events).length, hasMore: false };
}

const scope = {
  tenantId,
  createdFrom: "2026-12-04T00:00:00.000Z",
  createdTo: "2026-12-11T00:00:00.000Z",
  selection: "suspect",
};
const batch = {
  id: "screening-week-49",
  tenantId,
  createdAt: "2026-12-10T21:00:00.000Z",
  status: "completed",
  scope,
  total: stories.length,
  processed: stories.length,
  issues: stories.filter((story) => story.issue).length,
  failed: 0,
  cancelled: 0,
  inputTokens: 24_780,
  categoryCounts: { tool: 1, external: 1, no_issue: stories.length - 2 },
};
/** 批次按 Agent 查：没有该 Agent 运行的批次不列出。 */
const covers = (agent: string) => !agent || stories.some((story) => story.agent === agent);
export const screeningBatches = (agent: string) => ({ items: covers(agent) ? [batch] : [] });
export const screeningBatch = (id: string) => (id === batch.id ? batch : undefined);
export const screeningResults = {
  items: stories.map((story) => {
    const run = summaryOf(story);
    return {
      runId: story.id,
      screening: run.screening,
      run: {
        threadTitle: run.threadTitle,
        userInput: run.userInput,
        userDisplayName: run.userDisplayName,
        agentDisplayName: run.agentDisplayName,
        agentDefinitionId: run.agentDefinitionId,
        agentRevisionId: run.agentRevisionId,
        status: run.status,
        origin: run.origin,
        createdAt: run.createdAt,
      },
    };
  }),
};

export const screeningSettings = {
  credentialConfigured: true,
  automatic: { enabled: true, agentDefinitionIds: [agentId], allSpaces: true },
  disclosure: {
    zh: "Hoox 会将脱敏后的对话文本和必要的运行事件摘要发送给所配置的筛查模型。",
    en: "Hoox sends redacted conversation text and relevant run event summaries to the configured screening model.",
  },
};

export const screeningEstimate = {
  matchedRuns: 42,
  suspiciousRuns: 6,
  plannedRuns: 6,
  maximumRuns: 1000,
  spaces: [{ tenantId, matchedRuns: 42, plannedRuns: 6 }],
  credentialConfigured: true,
  estimatedInputTokens: 24_780,
  estimatedCostUsd: 0.01,
  inputUsdPerMillion: 0.3,
  confirmation: "0".repeat(64),
};

const { id: _batchId, tenantId: _batchTenant, scope: batchScope, ...batchCounts } = batch;
const { tenantId: _scopeTenant, ...groupScope } = batchScope;
const group = {
  ...batchCounts,
  id: "screening-group-week-49",
  scope: groupScope,
  spaces: [{ tenantId, batchId: batch.id, total: batch.total }],
};
export const screeningGroups = (agent: string) => ({ items: covers(agent) ? [group] : [] });
export const screeningGroup = (id: string) => (id === group.id ? group : undefined);
export const screeningGroupResults = {
  items: screeningResults.items.map((item) => ({ ...item, tenantId, batchId: batch.id })),
};

export function screeningTrend(agent: string) {
  const days = [4, 5, 6, 7, 8, 9, 10].map((day, index) => {
    const eligible = 18 + ((index * 7) % 11);
    const completed = eligible - (index % 3);
    return {
      date: `2026-12-${String(day).padStart(2, "0")}`,
      eligible,
      screened: eligible,
      full: eligible,
      completionApplicable: eligible,
      completionJudged: eligible,
      completed,
      qualityBands: [0, index % 2, 2, 6, eligible - 8 - (index % 2)],
      constraintsJudged: eligible,
      violations: index % 4 === 0 ? 1 : 0,
      factsJudged: eligible,
      conflicts: index % 5 === 0 ? 1 : 0,
    };
  });
  const counts = days.reduce(
    (total, { date: _date, qualityBands, ...day }) => {
      for (const [key, value] of Object.entries(day)) {
        total[key as keyof typeof day] += value;
      }
      total.qualityBands = total.qualityBands.map((value, index) => value + qualityBands[index]!);
      return total;
    },
    {
      eligible: 0,
      screened: 0,
      full: 0,
      completionApplicable: 0,
      completionJudged: 0,
      completed: 0,
      qualityBands: [0, 0, 0, 0, 0],
      constraintsJudged: 0,
      violations: 0,
      factsJudged: 0,
      conflicts: 0,
    },
  );
  return {
    from: scope.createdFrom,
    to: scope.createdTo,
    totalVersions: agent && agent !== agentId ? 0 : 1,
    questionSetVersion: "full-context-v3",
    versions:
      agent && agent !== agentId
        ? []
        : [
            {
              agentDefinitionId: agentId,
              agentRevisionId: currentRevision.id,
              agentName: agentNames[agentId],
              revision: currentRevision.revision,
              counts,
              categories: { tool: 3, external: 2, no_issue: counts.screened - 5 },
              days,
            },
          ],
  };
}
