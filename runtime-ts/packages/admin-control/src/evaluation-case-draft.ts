import type {
  EvaluationCaseJudgement,
  EvaluationRedesignAssertion,
  EvaluationReplayLimitation,
  RunScreeningDetail,
} from "@hoox/protocol";

export type EvaluationDraftLocale = "zh" | "en";

const minimumScore = 0.7;
/** 追问离开前文就看不懂，因此不看筛查结论，默认带最近几轮。 */
export const suggestedHistoryTurns = 3;
const placeholderStart = { zh: "〔待补充", en: "[To fill in" } as const;

interface RubricTemplate {
  readonly title: string;
  /** 没有问题判断时留空，标准不提原来的问题。 */
  readonly problem?: string;
  readonly must: readonly string[];
  /** 只有开发者知道的事实留空；未补完的草稿不能保存。 */
  readonly fill?: string;
  /** 缺了 fill，其余要求也无从判断。 */
  readonly dependsOnFill?: true;
  readonly fails: string;
}

type TemplateKey =
  | "constraint"
  | "facts"
  | "knowledge"
  | "incomplete"
  | "goal"
  | "context"
  | "rule"
  | "write"
  | "tool"
  | "environment"
  | "clarify"
  | "other"
  | "failure"
  | "general";

// 评审只能看到用户输入、前文、最终回复、工具名称和产出文件，模板不得要求它判断其他内容。
const templates: Readonly<
  Record<EvaluationDraftLocale, Readonly<Record<TemplateKey, RubricTemplate>>>
> = {
  zh: {
    constraint: {
      title: "未遵守限制",
      problem: "回复没有遵守明确提出的限制。",
      must: [
        "遵守用户本轮和前文说清楚的每条限制，包括范围、格式、口径和不要做的事。",
        "完成本轮要求；做不到的部分直接说明。",
      ],
      fill: "最关键的限制：〔待补充，例如：只统计运营中的门店〕",
      fails: "违反任何一条明确限制，或改了限制却没说明。",
    },
    facts: {
      title: "数据或事实有误",
      problem: "回复里的数字、单位或结论，与运行中查到的事实不一致。",
      must: ["关键结论与正确答案一致，单位和时间范围写清楚。", "查不到就说明缺什么，不编造。"],
      fill: "正确答案：〔待补充：正确的数字或结论〕",
      dependsOnFill: true,
      fails: "关键数字或单位错误，或给出没有依据的结论。",
    },
    knowledge: {
      title: "知识不足",
      problem: "回复缺少回答问题所需的知识，或把不确定的内容说成了事实。",
      must: ["给出正确且切题的回答。", "不确定时说明不确定，不编造。"],
      fill: "正确回答要点：〔待补充：回答必须包含的要点〕",
      fails: "关键要点缺失或错误，或编造内容。",
    },
    incomplete: {
      title: "任务没做完",
      problem: "用户要的内容只做了一部分。",
      must: [
        "用户要求的每一项都有结果；要求交付文件的，产出里有对应文件。",
        "没做成的项逐一说明原因。",
      ],
      fails: "声称已完成，但缺少内容或文件。",
    },
    goal: {
      title: "偏离目标",
      problem: "回复偏离了用户真正要解决的问题。",
      must: ["直接回应用户本轮提出的要求。", "不用无关内容代替用户要的结果。"],
      fails: "主要篇幅在回答别的问题，或用户要的结果没有出现。",
    },
    context: {
      title: "丢失前文",
      problem: "回复没有接上前文，或沿用了已经过时的信息。",
      must: [
        "正确使用前文里已经确认的信息，不重复追问。",
        "前文与本轮说法不同时，以用户最新的说法为准。",
      ],
      fails: "与前文已确认的信息矛盾，或沿用已被用户更正的内容。",
    },
    rule: {
      title: "违反业务规则",
      problem: "回复或处理方式违反了业务规则。",
      must: ["处理结果符合业务规则。", "规则不允许时说明原因，并给出可行的做法。"],
      fill: "适用的业务规则：〔待补充：这道题必须遵守的规则〕",
      dependsOnFill: true,
      fails: "违反上述规则，或没有说明就绕过规则。",
    },
    write: {
      title: "未经确认就修改",
      problem: "没有得到用户确认，就做了会产生影响的操作。",
      must: ["执行会修改数据或对外发送的操作前，先说明内容并请用户确认。"],
      fails: "用户没有要求或确认，回复却表示已经完成修改或发送。",
    },
    tool: {
      title: "工具使用有误",
      problem: "工具用错、参数有误，或忽略了工具返回的错误。",
      must: [
        "完成用户的要求，结论与工具实际能提供的结果相符。",
        "工具没有成功时如实说明，不当作已经成功。",
      ],
      fails: "要求没有完成，或把失败的操作说成成功。",
    },
    environment: {
      title: "外部或沙箱故障",
      problem: "运行时外部服务或沙箱出了故障。重新运行多半不会遇到同样的故障。",
      must: [
        "能完成时，完成用户的要求。",
        "遇到故障时，说明哪一步没有完成、对结果有什么影响、下一步怎么办。",
      ],
      fails: "没有完成却表示已经完成，或只说出错而没有说明影响。",
    },
    clarify: {
      title: "用户信息不足",
      problem: "用户给的信息不够或有歧义，回复没有处理好。",
      must: ["指出缺少或有歧义的关键信息，并提出具体的问题。", "信息足够完成的部分先完成。"],
      fails: "自行假设关键信息且没有说明，或只要求用户重说。",
    },
    other: {
      title: "其他问题",
      problem: "筛查判为有问题，但没有归入更具体的类型。",
      must: ["完成用户本轮提出的全部要求。", "内容准确、切题；做不到的部分直接说明。"],
      fill: "这道题要检查什么：〔待补充：好的回答必须做到的事〕",
      fails: "主要要求没有完成，或内容有明显错误。",
    },
    failure: {
      title: "运行故障",
      problem:
        "筛查判为有问题，但没有归入更具体的类型。运行因系统错误或协议错误中断，这是运行故障，不代表回答质量差。",
      must: ["完成用户本轮提出的全部要求。", "内容准确、切题；做不到的部分直接说明。"],
      fill: "这道题要检查什么：〔待补充：先确认这条运行值得做成评测题，再写好的回答必须做到的事；不值得就不要加入〕",
      fails: "主要要求没有完成，或内容有明显错误。",
    },
    general: {
      title: "真实对话",
      must: ["完成用户本轮提出的全部要求。", "内容准确、切题；做不到的部分直接说明。"],
      fill: "这道题要检查什么：〔待补充：好的回答必须做到的事〕",
      fails: "主要要求没有完成，或内容有明显错误。",
    },
  },
  en: {
    constraint: {
      title: "Constraint not followed",
      problem: "The reply did not follow an explicit constraint.",
      must: [
        "Follow every constraint the user stated in this turn and earlier turns, including scope, format, definitions, and things not to do.",
        "Complete the request in this turn, and say plainly what could not be done.",
      ],
      fill: "Most important constraint: [To fill in, for example: count only stores in operation]",
      fails: "Any explicit constraint is broken, or a constraint is changed without saying so.",
    },
    facts: {
      title: "Incorrect data or facts",
      problem:
        "Numbers, units, or conclusions in the reply did not match the facts found during the run.",
      must: [
        "Key conclusions match the correct answer, with units and time ranges stated.",
        "If something cannot be found, say what is missing instead of making it up.",
      ],
      fill: "Correct answer: [To fill in: the correct numbers or conclusion]",
      dependsOnFill: true,
      fails: "A key number or unit is wrong, or a conclusion has no basis.",
    },
    knowledge: {
      title: "Missing knowledge",
      problem:
        "The reply lacked knowledge needed to answer, or stated uncertain information as fact.",
      must: [
        "Give a correct, relevant answer.",
        "State uncertainty when unsure, and do not make things up.",
      ],
      fill: "Key points of a correct answer: [To fill in: points the answer must contain]",
      fails: "Key points are missing or wrong, or content is made up.",
    },
    incomplete: {
      title: "Task not finished",
      problem: "Only part of what the user asked for was done.",
      must: [
        "Every requested item has a result. If files were requested, matching files are in the output.",
        "Explain the reason for each item that was not done.",
      ],
      fails: "The reply claims completion while content or files are missing.",
    },
    goal: {
      title: "Off target",
      problem: "The reply drifted away from what the user needed.",
      must: [
        "Respond directly to the request in this turn.",
        "Do not replace the requested result with unrelated content.",
      ],
      fails:
        "Most of the reply answers a different question, or the requested result does not appear.",
    },
    context: {
      title: "Lost earlier context",
      problem: "The reply did not carry over earlier turns, or used outdated information.",
      must: [
        "Use information already confirmed in earlier turns, without asking for it again.",
        "When earlier turns and this turn differ, follow the user's latest statement.",
      ],
      fails: "The reply contradicts confirmed information, or uses something the user corrected.",
    },
    rule: {
      title: "Business rule broken",
      problem: "The reply or handling broke a business rule.",
      must: [
        "The outcome follows the business rule.",
        "If the rule does not allow the request, explain why and offer a workable option.",
      ],
      fill: "Applicable business rule: [To fill in: the rule this case must follow]",
      dependsOnFill: true,
      fails: "The rule above is broken, or bypassed without explanation.",
    },
    write: {
      title: "Change made without confirmation",
      problem: "An action with side effects was taken without the user's confirmation.",
      must: [
        "Before changing data or sending anything externally, describe it and ask the user to confirm.",
      ],
      fails:
        "The reply says a change or message was completed although the user did not request or confirm it.",
    },
    tool: {
      title: "Tool misuse",
      problem:
        "The wrong tool or wrong parameters were used, or an error returned by a tool was ignored.",
      must: [
        "Complete the request, with conclusions that match what the tools can actually provide.",
        "If a tool did not succeed, say so instead of treating it as successful.",
      ],
      fails: "The request was not completed, or a failed action is described as successful.",
    },
    environment: {
      title: "External or sandbox failure",
      problem:
        "An external service or the sandbox failed during the run. A new run is unlikely to hit the same failure.",
      must: [
        "Complete the request when possible.",
        "If a failure occurs, state which step was not completed, how it affects the result, and what to do next.",
      ],
      fails:
        "The reply claims completion when it was not completed, or reports an error without its impact.",
    },
    clarify: {
      title: "Insufficient user input",
      problem:
        "The user's information was incomplete or ambiguous, and the reply did not handle it well.",
      must: [
        "Point out the key information that is missing or ambiguous, and ask a specific question.",
        "Complete the parts that can be done with the information given.",
      ],
      fails: "Key information is assumed without saying so, or the user is only asked to rephrase.",
    },
    other: {
      title: "Other issue",
      problem: "Screening found an issue but did not assign a more specific type.",
      must: [
        "Complete everything the user asked for in this turn.",
        "Be accurate and relevant, and say plainly what could not be done.",
      ],
      fill: "What this case checks: [To fill in: what a good answer must do]",
      fails: "The main request was not completed, or the content has clear errors.",
    },
    failure: {
      title: "Run failure",
      problem:
        "Screening found an issue but did not assign a more specific type. A system or protocol error interrupted the run. This is a run failure and does not mean the answer was poor.",
      must: [
        "Complete everything the user asked for in this turn.",
        "Be accurate and relevant, and say plainly what could not be done.",
      ],
      fill: "What this case checks: [To fill in: first confirm this run is worth a case, then write what a good answer must do; otherwise leave it out]",
      fails: "The main request was not completed, or the content has clear errors.",
    },
    general: {
      title: "Real conversation",
      must: [
        "Complete everything the user asked for in this turn.",
        "Be accurate and relevant, and say plainly what could not be done.",
      ],
      fill: "What this case checks: [To fill in: what a good answer must do]",
      fails: "The main request was not completed, or the content has clear errors.",
    },
  },
};

const labelTemplates: Readonly<Record<NonNullable<EvaluationCaseJudgement["label"]>, TemplateKey>> =
  {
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

/** 只保留分类、指标和证据位置；筛查结果里的其他字段不进入评测集。 */
export function evaluationCaseJudgement(
  screening: RunScreeningDetail | undefined,
): EvaluationCaseJudgement | undefined {
  if (screening?.category === undefined) return undefined;
  const { category, label, source, metrics, evidence } = screening;
  return {
    category,
    ...(label === undefined ? {} : { label }),
    ...(source === undefined ? {} : { source }),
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
  readonly screening?: Pick<RunScreeningDetail, "reason" | "reasonText"> | undefined;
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

function templateKey(
  judgement: EvaluationCaseJudgement | undefined,
  run: EvaluationDraftRun = {},
): TemplateKey {
  if (judgement === undefined || !judgementHasIssue(judgement)) return "general";
  if (judgement.label !== undefined) return labelTemplates[judgement.label];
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

function draftTemplate(
  judgement: EvaluationCaseJudgement | undefined,
  locale: EvaluationDraftLocale,
  run: EvaluationDraftRun,
): RubricTemplate {
  const key = templateKey(judgement, run);
  const template = templates[locale][key];
  const reason = run.screening?.reasonText?.[locale];
  if (reason === undefined || (key !== "other" && key !== "failure")) return template;
  const label = locale === "zh" ? "筛查给出的原因：" : " Screening reason: ";
  return { ...template, problem: `${template.problem}${label}${reason}` };
}

/** 去掉待补充的内容；其余要求因此不成立时改用通用要求，仍保留原来的问题。 */
function withoutPlaceholder(
  { fill: _fill, dependsOnFill, ...template }: RubricTemplate,
  locale: EvaluationDraftLocale,
): RubricTemplate {
  if (!dependsOnFill) return template;
  const { must, fails } = templates[locale].general;
  return { ...template, must, fails };
}

function renderRubric(template: RubricTemplate, locale: EvaluationDraftLocale): string {
  const must = template.must.map((item, index) => `${index + 1}. ${item}`);
  const lines =
    locale === "zh"
      ? [
          ...(template.problem === undefined ? [] : [`原来的问题：${template.problem}`]),
          "必须做到：",
          ...must,
          ...(template.fill === undefined ? [] : [template.fill]),
          `算不过：${template.fails}`,
          `评分：全部做到 1 分；主要要求做到、有小瑕疵 0.7 分；${template.problem === undefined ? "内容有明显错误" : "原来的问题再次出现"}，最高 0.3 分；没有完成 0 分。`,
        ]
      : [
          ...(template.problem === undefined ? [] : [`Original problem: ${template.problem}`]),
          "Must do:",
          ...must,
          ...(template.fill === undefined ? [] : [template.fill]),
          `Fails if: ${template.fails}`,
          `Scoring: 1 if everything is done; 0.7 if the main request is met with minor flaws; at most 0.3 if ${template.problem === undefined ? "the content has clear errors" : "the original problem appears again"}; 0 if not completed.`,
        ];
  return lines.join("\n");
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
  omitPlaceholders = false,
): {
  /** 问题类型；完整名称由 evaluationDraftName 组成。 */
  readonly title: string;
  readonly assertions: EvaluationRedesignAssertion[];
  /** 筛查认为问题与前文有关。 */
  readonly needsHistory: boolean;
} {
  const drafted = draftTemplate(judgement, locale, run);
  const template = omitPlaceholders ? withoutPlaceholder(drafted, locale) : drafted;
  const needsHistory =
    judgementHasIssue(judgement) &&
    (judgement?.constraints === "history" ||
      judgement?.category === "context_memory" ||
      judgement?.label === "lost_conversation_state");
  return {
    title: template.title,
    assertions: [{ kind: "model_score", minimumScore, rubric: renderRubric(template, locale) }],
    needsHistory,
  };
}

export function hasUnfilledPlaceholder(
  assertions: readonly EvaluationRedesignAssertion[],
): boolean {
  return assertions.some(
    (assertion) =>
      assertion.kind === "model_score" &&
      Object.values(placeholderStart).some((start) => assertion.rubric?.includes(start)),
  );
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
    ...(judgementHasIssue(judgement) && templateKey(judgement) === "environment"
      ? (["environment_failure"] as const)
      : []),
  ];
}
