import type {
  EvaluationCaseJudgement,
  EvaluationReplayLimitation,
  RunScreeningDetail,
} from "@hoox/protocol";

export type EvaluationDraftLocale = "zh" | "en";

/** 追问离开前文就看不懂，因此不看筛查结论，默认带最近几轮。 */
export const suggestedHistoryTurns = 3;

const issueTitles = {
  zh: {
    constraint: "未遵守限制",
    facts: "数据或事实有误",
    knowledge: "知识不足",
    incomplete: "任务没做完",
    goal: "偏离目标",
    context: "丢失前文",
    rule: "违反业务规则",
    write: "未经确认就修改",
    tool: "工具使用有误",
    environment: "外部或沙箱故障",
    clarify: "用户信息不足",
    other: "其他问题",
    failure: "运行故障",
    general: "真实对话",
  },
  en: {
    constraint: "Constraint not followed",
    facts: "Incorrect data or facts",
    knowledge: "Missing knowledge",
    incomplete: "Task not finished",
    goal: "Off target",
    context: "Lost earlier context",
    rule: "Business rule broken",
    write: "Change made without confirmation",
    tool: "Tool misuse",
    environment: "External or sandbox failure",
    clarify: "Insufficient user input",
    other: "Other issue",
    failure: "Run failure",
    general: "Real conversation",
  },
} as const;

type IssueKind = keyof typeof issueTitles.zh;

const issueKindsByLabel: Readonly<
  Record<NonNullable<EvaluationCaseJudgement["label"]>, IssueKind>
> = {
  invalid_tool_parameters: "tool",
  ignored_tool_error: "tool",
  wrong_tool: "tool",
  goal_drift: "goal",
  lost_conversation_state: "context",
  stale_memory: "context",
  constraint_ignored: "constraint",
  unapproved_write: "write",
  data_misread: "facts",
  knowledge_gap: "knowledge",
  incomplete_task: "incomplete",
  external_service_failure: "environment",
  persistent_external_failure: "environment",
  business_rule_violation: "rule",
};

/** 只保留分类、公开筛查原因、指标和证据位置。 */
export function evaluationCaseJudgement(
  screening: RunScreeningDetail | undefined,
): EvaluationCaseJudgement | undefined {
  if (screening?.category === undefined) return undefined;
  const { category, label, source, reasonText, metrics, evidence } = screening;
  return {
    category,
    ...(label === undefined ? {} : { label }),
    ...(source === undefined ? {} : { source }),
    ...(reasonText === undefined ? {} : { reasonText }),
    ...(metrics?.completed === undefined ? {} : { completed: metrics.completed }),
    ...(metrics?.completeness === undefined ? {} : { completeness: metrics.completeness.value }),
    ...(metrics?.constraints === undefined ? {} : { constraints: metrics.constraints }),
    ...(metrics?.facts === undefined ? {} : { facts: metrics.facts }),
    ...(metrics?.betterPath === true && metrics.improvement !== undefined
      ? { betterPath: metrics.improvement.kind }
      : {}),
    ...(evidence === undefined
      ? {}
      : { evidence: { attemptId: evidence.attemptId, sequence: evidence.sequence } }),
  };
}

export function judgementHasIssue(judgement: EvaluationCaseJudgement | undefined): boolean {
  return (
    judgement !== undefined &&
    judgement.category !== "no_issue" &&
    judgement.category !== "insufficient_evidence"
  );
}

/** 起草时已读到的运行事实。failureCode 是失败运行的终态错误码。 */
export interface EvaluationDraftRun {
  readonly screening?: Pick<RunScreeningDetail, "reason"> | undefined;
  readonly failureCode?: string | undefined;
}

// 只含平台自身的故障；超时、上下文过长等可能与 Agent 的做法有关，不算在内。
const runtimeFailureCodes: ReadonlySet<string> = new Set([
  "INTERNAL",
  "PROTOCOL",
  "IDEMPOTENCY_CONFLICT",
  "PERSISTENCE_UNAVAILABLE",
]);

/** 筛查原因可能只写到出问题的步骤，因此同时看终态错误码。 */
function isRuntimeFailure({ screening, failureCode }: EvaluationDraftRun): boolean {
  return (
    screening?.reason === "protocol_failed" ||
    screening?.reason === "persistence_failed" ||
    (failureCode !== undefined && runtimeFailureCodes.has(failureCode))
  );
}

function issueKind(
  judgement: EvaluationCaseJudgement | undefined,
  run: EvaluationDraftRun = {},
): IssueKind {
  if (judgement === undefined || !judgementHasIssue(judgement)) return "general";
  if (judgement.label !== undefined) return issueKindsByLabel[judgement.label];
  if (judgement.category === "other" && isRuntimeFailure(run)) return "failure";
  if (judgement.category === "external" || judgement.category === "sandbox") return "environment";
  if (judgement.constraints !== undefined && judgement.constraints !== "followed")
    return "constraint";
  if (judgement.facts === "conflict" || judgement.facts === "unsupported") return "facts";
  if (judgement.completed === false) return "incomplete";
  if (judgement.category === "context_memory") return "context";
  if (judgement.category === "tool") return "tool";
  if (judgement.category === "user_input") return "clarify";
  return isRuntimeFailure(run) ? "failure" : "other";
}

/** 名称会显示给没有正文权限的人，只用问题类型、Agent 名和运行时间区分，不得取自对话正文。 */
export function evaluationDraftName(
  title: string,
  run: { readonly agentName?: string | undefined; readonly createdAt: Date },
  options: { readonly locale: EvaluationDraftLocale; readonly timeZone: string },
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: options.timeZone,
    month: options.locale === "zh" ? "numeric" : "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(run.createdAt);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  const date = [part("month"), part("day")].join(options.locale === "zh" ? "/" : " ");
  // 按字符截断，避免切开代理对；余下部分远小于名称上限。
  const agentName = Array.from(run.agentName?.trim() ?? "")
    .slice(0, 60)
    .join("");
  return [title, agentName, `${date} ${part("hour")}:${part("minute")}`]
    .filter(Boolean)
    .join(" · ");
}

export function draftEvaluationCase(
  judgement: EvaluationCaseJudgement | undefined,
  locale: EvaluationDraftLocale = "zh",
  run: EvaluationDraftRun = {},
): {
  readonly title: string;
  /** 筛查认为问题与前文有关。 */
  readonly needsHistory: boolean;
} {
  const needsHistory =
    judgementHasIssue(judgement) &&
    (judgement?.constraints === "history" ||
      judgement?.category === "context_memory" ||
      judgement?.label === "lost_conversation_state");
  return {
    title: issueTitles[locale][issueKind(judgement, run)],
    needsHistory,
  };
}

/** 看不出对话是否转入或分出，只说明现有轮数和可能的原因。 */
export function priorTurnsUnavailableMessage(
  available: number,
  locale: EvaluationDraftLocale = "zh",
): string {
  return locale === "zh"
    ? `现在最多能带 ${available} 轮前文。如果这段对话是从别处转入或分出的，之前的几轮不在这里，带不进来。`
    : `At most ${available} earlier turn(s) can be included now. If this conversation was moved or branched from another one, the turns before that are not here and can't be included.`;
}

export function evaluationReplayLimitations(input: {
  readonly judgement?: EvaluationCaseJudgement | undefined;
  readonly priorTurns: readonly {
    readonly toolCalls: number;
    readonly assistantText?: string | undefined;
  }[];
  /** 需要前文，且已带到这段对话在本空间里最早的一轮。 */
  readonly reachesFirstTurn?: boolean;
  /** 自动带的前文因读不到或超过上限而少于建议的轮数。 */
  readonly priorTurnsOmitted?: boolean;
}): EvaluationReplayLimitation[] {
  const { judgement, priorTurns, reachesFirstTurn, priorTurnsOmitted } = input;
  return [
    ...(priorTurns.some((turn) => turn.toolCalls > 0) ? (["prior_tool_calls"] as const) : []),
    ...(priorTurns.length > 0 ? (["prior_workspace"] as const) : []),
    ...(priorTurns.some((turn) => turn.assistantText === undefined)
      ? (["prior_reply_missing"] as const)
      : []),
    ...(priorTurnsOmitted === true ? (["prior_turns_omitted"] as const) : []),
    ...(reachesFirstTurn === true ? (["prior_turns_may_be_elsewhere"] as const) : []),
    // 控制面看不到运行中途追加的输入和个性化设置，无法逐条判断，因此始终告知。
    "personal_context",
    "steering_inputs",
    "external_data",
    ...(judgementHasIssue(judgement) && issueKind(judgement) === "environment"
      ? (["environment_failure"] as const)
      : []),
  ];
}
