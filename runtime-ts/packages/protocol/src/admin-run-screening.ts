import { type Static, Type } from "@sinclair/typebox";
import { IsoTimestampSchema } from "./schemas.js";

const strict = { additionalProperties: false };
const literals = <const T extends readonly string[]>(...values: T) =>
  Type.Union(values.map((value: T[number]) => Type.Literal(value)));
const id = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$" });
const count = Type.Integer({ minimum: 0 });
const probability = Type.Number({ minimum: 0, maximum: 1 });
const bilingualText = Type.Object({ zh: Type.String(), en: Type.String() }, strict);

export const RunScreeningCategorySchema = literals(
  "model",
  "instructions",
  "skill",
  "tool",
  "sandbox",
  "context_memory",
  "user_input",
  "external",
  "other",
  "insufficient_evidence",
  "no_issue",
);
export const RunScreeningLabelSchema = literals(
  "invalid_tool_parameters",
  "ignored_tool_error",
  "wrong_tool",
  "goal_drift",
  "lost_conversation_state",
  "stale_memory",
  "constraint_ignored",
  "unapproved_write",
  "data_misread",
  "knowledge_gap",
  "incomplete_task",
  "external_service_failure",
  "persistent_external_failure",
  "business_rule_violation",
);
export const RunScreeningStatusSchema = literals(
  "not_screened",
  "queued",
  "processing",
  "completed",
  "needs_review",
  "cancelled",
  "failed",
);
export const RunScreeningReasonSchema = literals(
  "run_failed",
  "negative_feedback",
  "tool_failed",
  "sandbox_failed",
  "provider_failed",
  "protocol_failed",
  "persistence_failed",
  "run_cancelled",
  "reply_issue",
  "screening_uncertain",
  "observed_issue",
  "insufficient_evidence",
  "no_issue",
  "reviewed",
);
export const RunScreeningCategoryFilterSchema = Type.Union([
  RunScreeningCategorySchema,
  Type.Literal("has_issue"),
]);
const metricFilter = literals("incomplete", "constraint_violation", "fact_conflict", "better_path");
export const RunScreeningRunFilterSchema = Type.Object(
  {
    screeningCategory: Type.Optional(RunScreeningCategoryFilterSchema),
    screeningLabel: Type.Optional(RunScreeningLabelSchema),
    screeningStatus: Type.Optional(RunScreeningStatusSchema),
    screeningMetric: Type.Optional(metricFilter),
  },
  strict,
);
export const RunScreeningSummarySchema = Type.Object(
  {
    status: RunScreeningStatusSchema,
    category: Type.Optional(RunScreeningCategorySchema),
    label: Type.Optional(RunScreeningLabelSchema),
    source: Type.Optional(literals("decision", "rule", "manual")),
    confidence: Type.Optional(probability),
  },
  strict,
);
const screeningAnchor = Type.Object({ attemptId: id, sequence: count }, strict);
const screeningScore = Type.Object(
  {
    value: Type.Number({ minimum: 0, maximum: 4 }),
    confidence: probability,
    levels: Type.Array(probability, { minItems: 5, maxItems: 5 }),
  },
  strict,
);
const screeningCoverageSource = literals(
  "turn",
  "history",
  "instructions",
  "skills",
  "tools",
  "attempts",
  "feedback",
  "files",
);
const fullScreeningQuestionSet = literals("full-context-v1", "full-context-v2", "full-context-v3");
export const screeningProviderErrorFields = [
  "cancelled",
  "unknown",
  "invalid_argument",
  "deadline_exceeded",
  "not_found",
  "already_exists",
  "permission_denied",
  "resource_exhausted",
  "failed_precondition",
  "aborted",
  "out_of_range",
  "unimplemented",
  "internal",
  "unavailable",
  "data_loss",
  "unauthenticated",
  "invalid_request_error",
  "invalid_request",
  "bad_request",
  "invalid_json",
  "rate_limit_exceeded",
  "server_error",
  "authentication_error",
  "permission_error",
  "safety",
  "prohibited_content",
  "blocklist",
  "image_safety",
  "content_blocked",
] as const;
const providerErrorField = literals(...screeningProviderErrorFields);
const screeningMetrics = Type.Object(
  {
    questionSetVersion: fullScreeningQuestionSet,
    verifiability: Type.Optional(literals("verifiable", "partial", "insufficient")),
    expectedOutcome: Type.Optional(
      literals("deliver", "acknowledge", "clarify", "refuse", "report", "cancelled"),
    ),
    completed: Type.Optional(Type.Boolean()),
    completeness: Type.Optional(screeningScore),
    replyQuality: Type.Optional(screeningScore),
    constraints: Type.Optional(literals("followed", "history", "current", "agent")),
    facts: Type.Optional(literals("supported", "unsupported", "conflict")),
    toolEfficiency: Type.Optional(screeningScore),
    failureStage: Type.Optional(
      literals("understanding", "planning", "tool", "runtime", "delivery"),
    ),
    outcomeEvidence: Type.Optional(screeningAnchor),
    factEvidence: Type.Optional(screeningAnchor),
    betterPath: Type.Optional(Type.Boolean()),
    improvement: Type.Optional(
      Type.Object(
        {
          kind: literals("replace_tool", "fewer_steps", "skill", "instructions"),
          evidence: screeningAnchor,
        },
        strict,
      ),
    ),
    coverage: Type.Object(
      {
        missing: Type.Array(screeningCoverageSource, { maxItems: 8 }),
        reduced: Type.Array(screeningCoverageSource, { maxItems: 8 }),
      },
      strict,
    ),
  },
  strict,
);
export const runScreeningQuestionKeys = [
  "verifiable",
  "expected",
  "completed",
  "completeness",
  "quality",
  "constraints",
  "facts",
  "efficiency",
  "failure_stage",
  "category",
  "label",
  "issue",
  "outcome_evidence",
  "evidence",
  "better_path",
  "better_path_step",
  "better_path_kind",
] as const;
const questionKey = literals(...runScreeningQuestionKeys);
const questionResult = Type.Object(
  {
    question: questionKey,
    state: literals("accepted", "not_applicable", "insufficient_evidence", "below_threshold"),
    confidence: Type.Optional(probability),
    probability: Type.Optional(probability),
    score: Type.Optional(Type.Number({ minimum: 0, maximum: 4 })),
    basis: Type.Optional(Type.Literal("standalone_greeting")),
    distribution: Type.Optional(
      Type.Record(Type.String({ pattern: "^[a-z0-9_]{1,64}$" }), probability, {
        maxProperties: 25,
      }),
    ),
    evidence: Type.Optional(screeningAnchor),
  },
  strict,
);
const screeningFileFact = Type.Object(
  {
    role: literals("attachment", "deliverable"),
    published: Type.Boolean(),
    readable: Type.Optional(Type.Boolean()),
    sent: Type.Boolean(),
    reason: Type.Optional(
      literals("disabled", "unsupported", "too_large", "unavailable", "upload_failed", "partial"),
    ),
  },
  strict,
);
const assessment = Type.Object(
  {
    version: Type.Union([Type.Literal("summary-v1"), fullScreeningQuestionSet]),
    questions: Type.Array(questionResult, { minItems: 17, maxItems: 17 }),
    files: Type.Array(screeningFileFact, { maxItems: 41 }),
    coverage: Type.Optional(
      Type.Object(
        {
          missing: Type.Array(screeningCoverageSource, { maxItems: 8 }),
          reduced: Type.Array(screeningCoverageSource, { maxItems: 8 }),
          causes: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  source: screeningCoverageSource,
                  reason: literals(
                    "unavailable",
                    "collection_limit",
                    "input_limit",
                    "reply_incomplete",
                  ),
                },
                strict,
              ),
              { maxItems: 24 },
            ),
          ),
        },
        strict,
      ),
    ),
  },
  strict,
);
export const RunScreeningDetailSchema = Type.Object(
  {
    ...RunScreeningSummarySchema.properties,
    reason: Type.Optional(RunScreeningReasonSchema),
    reasonText: Type.Optional(bilingualText),
    evidence: Type.Optional(screeningAnchor),
    metrics: Type.Optional(screeningMetrics),
    assessment: Type.Optional(assessment),
    candidates: Type.Optional(
      Type.Array(Type.Object({ category: RunScreeningCategorySchema, probability }, strict), {
        maxItems: 11,
      }),
    ),
    failure: Type.Optional(
      literals(
        "configuration_changed",
        "provider_unavailable",
        "provider_blocked",
        "provider_rate_limited",
        "provider_request_rejected",
        "provider_timeout",
        "invalid_response",
        "interrupted",
        "source_unavailable",
      ),
    ),
    providerError: Type.Optional(
      Type.Object(
        {
          httpStatus: Type.Integer({ minimum: 100, maximum: 599 }),
          code: Type.Optional(
            Type.Union([Type.Integer({ minimum: 0, maximum: 599 }), providerErrorField]),
          ),
          status: Type.Optional(providerErrorField),
          type: Type.Optional(providerErrorField),
        },
        strict,
      ),
    ),
  },
  strict,
);

const agents = Type.Array(id, { uniqueItems: true, maxItems: 100 });
const auto = Type.Object(
  {
    enabled: Type.Boolean(),
    agentDefinitionIds: agents,
    allSpaces: Type.Optional(
      Type.Boolean({
        description:
          "自动筛查是否覆盖全部空间。升级沿用的自动筛查只覆盖原空间；写入 true，或改变开关与 Agent 范围，即扩展到全部空间。",
      }),
    ),
  },
  strict,
);
const screeningProfile = Type.Object(
  {
    mode: literals("summary", "full"),
    redact: Type.Boolean(),
    includeFiles: Type.Boolean(),
  },
  strict,
);
const screeningContextSettings = Type.Object(
  {
    default: screeningProfile,
    agents: Type.Array(Type.Object({ agentDefinitionId: id, profile: screeningProfile }, strict), {
      maxItems: 100,
    }),
  },
  strict,
);
export const RunScreeningSettingsSchema = Type.Object(
  {
    credentialConfigured: Type.Boolean(),
    automatic: auto,
    disclosure: bilingualText,
    context: Type.Optional(screeningContextSettings),
  },
  strict,
);
export const RunScreeningSettingsWriteSchema = Type.Object(
  {
    apiKey: Type.Optional(
      Type.Union([Type.String({ minLength: 1, maxLength: 512, pattern: "^[!-~]+$" }), Type.Null()]),
    ),
    automatic: Type.Optional(auto),
    context: Type.Optional(screeningContextSettings),
  },
  { ...strict, minProperties: 1 },
);
export const RunScreeningScopeSchema = Type.Object(
  {
    tenantId: id,
    agentDefinitionIds: Type.Optional(agents),
    agentRevisionId: Type.Optional(id),
    createdFrom: IsoTimestampSchema,
    createdTo: IsoTimestampSchema,
    origin: Type.Optional(literals("normal", "api")),
    selection: Type.Optional(literals("suspect", "recent", "random", "all")),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
    runIds: Type.Optional(Type.Array(id, { minItems: 1, maxItems: 1000, uniqueItems: true })),
    refresh: Type.Optional(Type.Literal(true)),
  },
  {
    ...strict,
    description:
      "只筛查已终结的普通运行和公开 API 运行（normal、api），试跑和评测记录不可筛查。个人空间工作流凭据可预览和发起本空间的筛查，每次最多 50 条，须提供 limit 或 runIds，selection 不可为 all。",
  },
);
const RunScreeningExcludedRunSchema = Type.Object(
  {
    runId: id,
    origin: literals("playground", "evaluation"),
    reason: Type.Literal("unsupported_origin"),
  },
  strict,
);
export const RunScreeningEstimateSchema = Type.Object(
  {
    matchedRuns: count,
    suspiciousRuns: count,
    plannedRuns: count,
    credentialConfigured: Type.Boolean(),
    estimatedInputTokens: count,
    estimatedCostUsd: Type.Number({ minimum: 0 }),
    inputUsdPerMillion: Type.Number({ minimum: 0 }),
    windowDays: Type.Number({ minimum: 0 }),
    excludedRuns: Type.Optional(Type.Array(RunScreeningExcludedRunSchema, { maxItems: 1000 })),
  },
  strict,
);
export const RunScreeningReviewSchema = Type.Object(
  {
    category: RunScreeningCategorySchema,
    label: Type.Optional(RunScreeningLabelSchema),
    evidence: Type.Optional(Type.Object({ attemptId: id, sequence: count }, strict)),
  },
  strict,
);
const RunScreeningCategoryCountsSchema = Type.Partial(
  Type.Object(
    {
      model: count,
      instructions: count,
      skill: count,
      tool: count,
      sandbox: count,
      context_memory: count,
      user_input: count,
      external: count,
      other: count,
      insufficient_evidence: count,
      no_issue: count,
    },
    strict,
  ),
);
const RunScreeningRunContextSchema = Type.Object(
  {
    threadTitle: Type.String(),
    userInput: Type.Optional(Type.String()),
    userEmail: Type.Optional(Type.String()),
    userDisplayName: Type.Optional(Type.String()),
    userSource: Type.Optional(Type.Literal("api_mapping")),
    agentDisplayName: Type.Optional(Type.String()),
    agentDefinitionId: Type.Union([Type.String(), Type.Null()]),
    agentRevisionId: Type.Union([Type.String(), Type.Null()]),
    status: Type.String(),
    origin: Type.Union([Type.String(), Type.Null()]),
    createdAt: IsoTimestampSchema,
  },
  strict,
);
export const RunScreeningBatchSchema = Type.Object(
  {
    id,
    tenantId: id,
    createdAt: IsoTimestampSchema,
    status: literals("queued", "running", "completed", "cancelled"),
    scope: RunScreeningScopeSchema,
    total: count,
    processed: count,
    issues: count,
    failed: count,
    cancelled: count,
    inputTokens: count,
    historicalResults: Type.Optional(Type.Boolean()),
    reusedRuns: Type.Optional(count),
    reusedFinishedAt: Type.Optional(IsoTimestampSchema),
    categoryCounts: Type.Optional(RunScreeningCategoryCountsSchema),
  },
  strict,
);
const resultProperties = {
  runId: id,
  screening: RunScreeningDetailSchema,
  snapshot: Type.Optional(
    Type.Object(
      {
        profile: screeningProfile,
        inputTokens: count,
        finishedAt: IsoTimestampSchema,
        startedAt: Type.Optional(IsoTimestampSchema),
        retries: count,
        reused: Type.Boolean(),
      },
      strict,
    ),
  ),
  run: Type.Optional(RunScreeningRunContextSchema),
};
export const RunScreeningResultPageSchema = Type.Object(
  {
    items: Type.Array(Type.Object(resultProperties, strict)),
    nextCursor: Type.Optional(id),
  },
  strict,
);
export const RunScreeningBatchPageSchema = Type.Object(
  {
    items: Type.Array(RunScreeningBatchSchema),
    nextCursor: Type.Optional(id),
  },
  strict,
);
const groupScopeProperties = {
  tenantId: Type.Optional(id),
  agentDefinitionIds: Type.Optional(agents),
  createdFrom: IsoTimestampSchema,
  createdTo: IsoTimestampSchema,
  origin: Type.Optional(literals("normal", "api")),
  selection: Type.Optional(literals("suspect", "recent", "random", "all")),
  // 上限在服务端校验，使超限错误能说明原因。
  limit: Type.Optional(Type.Integer({ minimum: 1 })),
};
export const RunScreeningGroupScopeSchema = Type.Object(groupScopeProperties, {
  ...strict,
  description: "一次筛查覆盖的范围；省略 tenantId 表示全部空间。仅后台浏览器会话可用。",
});
export const RunScreeningGroupLaunchSchema = Type.Object(
  { ...groupScopeProperties, confirmation: Type.String({ pattern: "^[a-f0-9]{64}$" }) },
  strict,
);
export const RunScreeningGroupEstimateSchema = Type.Object(
  {
    matchedRuns: count,
    suspiciousRuns: count,
    plannedRuns: count,
    maximumRuns: count,
    spaces: Type.Array(
      Type.Object({ tenantId: id, matchedRuns: count, plannedRuns: count }, strict),
    ),
    credentialConfigured: Type.Boolean(),
    estimatedInputTokens: count,
    estimatedCostUsd: Type.Number({ minimum: 0 }),
    inputUsdPerMillion: Type.Number({ minimum: 0 }),
    confirmation: Type.String(),
  },
  strict,
);
export const RunScreeningGroupSchema = Type.Object(
  {
    id,
    createdAt: IsoTimestampSchema,
    status: literals("queued", "running", "completed", "cancelled"),
    scope: RunScreeningGroupScopeSchema,
    total: count,
    processed: count,
    issues: count,
    failed: count,
    cancelled: count,
    inputTokens: count,
    historicalResults: Type.Optional(Type.Boolean()),
    reusedRuns: Type.Optional(count),
    reusedFinishedAt: Type.Optional(IsoTimestampSchema),
    categoryCounts: Type.Optional(RunScreeningCategoryCountsSchema),
    spaces: Type.Array(Type.Object({ tenantId: id, batchId: id, total: count }, strict)),
  },
  strict,
);
export const RunScreeningGroupPageSchema = Type.Object(
  { items: Type.Array(RunScreeningGroupSchema), nextCursor: Type.Optional(id) },
  strict,
);
const groupCursor = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,511}$" });
export const RunScreeningGroupResultPageSchema = Type.Object(
  {
    items: Type.Array(Type.Object({ ...resultProperties, tenantId: id, batchId: id }, strict)),
    nextCursor: Type.Optional(groupCursor),
  },
  strict,
);
export const RunScreeningGroupResultQuerySchema = Type.Object(
  {
    cursor: Type.Optional(groupCursor),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  strict,
);
export const RunScreeningGroupPathSchema = Type.Object({ groupId: id }, strict);

export const RunScreeningPageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(id),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  strict,
);
export const RunScreeningBatchListQuerySchema = Type.Object(
  {
    ...RunScreeningPageQuerySchema.properties,
    agentDefinitionId: Type.Optional(id),
  },
  strict,
);
export const RunScreeningTrendQuerySchema = Type.Object(
  {
    days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
    agentDefinitionId: Type.Optional(id),
    origin: Type.Optional(literals("normal", "api")),
    questionSetVersion: Type.Optional(fullScreeningQuestionSet),
  },
  strict,
);
const trendCounts = {
  eligible: count,
  screened: count,
  full: count,
  completionApplicable: count,
  completionJudged: count,
  completed: count,
  qualityBands: Type.Array(count, { minItems: 5, maxItems: 5 }),
  constraintsJudged: count,
  violations: count,
  factsJudged: count,
  conflicts: count,
};
export const RunScreeningTrendSchema = Type.Object(
  {
    from: IsoTimestampSchema,
    to: IsoTimestampSchema,
    totalVersions: count,
    questionSetVersion: fullScreeningQuestionSet,
    versions: Type.Array(
      Type.Object(
        {
          agentDefinitionId: Type.Union([id, Type.Null()]),
          agentRevisionId: Type.Union([id, Type.Null()]),
          agentName: Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]),
          revision: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
          counts: Type.Object(trendCounts, strict),
          categories: RunScreeningCategoryCountsSchema,
          days: Type.Array(
            Type.Object(
              { date: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }), ...trendCounts },
              strict,
            ),
            { maxItems: 90 },
          ),
        },
        strict,
      ),
      { maxItems: 40 },
    ),
  },
  strict,
);
export const RunScreeningTenantPathSchema = Type.Object({ tenantId: id }, strict);
export const RunScreeningBatchPathSchema = Type.Object({ tenantId: id, batchId: id }, strict);
export const RunScreeningRunPathSchema = Type.Object({ tenantId: id, runId: id }, strict);
export const adminRunScreeningPath = "/v1/admin/control/run-screenings";

export type RunScreeningCategory = Static<typeof RunScreeningCategorySchema>;
export type RunScreeningLabel = Static<typeof RunScreeningLabelSchema>;
export type RunScreeningFilters = Static<typeof RunScreeningRunFilterSchema>;
export type RunScreeningSummary = Static<typeof RunScreeningSummarySchema>;
export type RunScreeningDetail = Static<typeof RunScreeningDetailSchema>;
export type RunScreeningMetrics = Static<typeof screeningMetrics>;
export type RunScreeningCoverageSource = Static<typeof screeningCoverageSource>;
export type RunScreeningProfile = Static<typeof screeningProfile>;
export type RunScreeningQuestionResult = Static<typeof questionResult>;
export type RunScreeningAssessment = Static<typeof assessment>;
export type RunScreeningFileFact = Static<typeof screeningFileFact>;
export type RunScreeningScope = Static<typeof RunScreeningScopeSchema>;
export type RunScreeningSettingsWrite = Static<typeof RunScreeningSettingsWriteSchema>;
export type RunScreeningReview = Static<typeof RunScreeningReviewSchema>;
export type RunScreeningBatch = Static<typeof RunScreeningBatchSchema>;
export type RunScreeningBatchPage = Static<typeof RunScreeningBatchPageSchema>;
export type RunScreeningResultPage = Static<typeof RunScreeningResultPageSchema>;
export type RunScreeningSettings = Static<typeof RunScreeningSettingsSchema>;
export type RunScreeningPageQuery = Static<typeof RunScreeningPageQuerySchema>;
export type RunScreeningBatchListQuery = Static<typeof RunScreeningBatchListQuerySchema>;
export type RunScreeningTrendQuery = Static<typeof RunScreeningTrendQuerySchema>;
export type RunScreeningTrend = Static<typeof RunScreeningTrendSchema>;
export type RunScreeningGroupScope = Static<typeof RunScreeningGroupScopeSchema>;
export type RunScreeningGroupLaunch = Static<typeof RunScreeningGroupLaunchSchema>;
export type RunScreeningGroupEstimate = Static<typeof RunScreeningGroupEstimateSchema>;
export type RunScreeningGroup = Static<typeof RunScreeningGroupSchema>;
export type RunScreeningGroupPage = Static<typeof RunScreeningGroupPageSchema>;
export type RunScreeningGroupResultPage = Static<typeof RunScreeningGroupResultPageSchema>;
export type RunScreeningGroupResultQuery = Static<typeof RunScreeningGroupResultQuerySchema>;
