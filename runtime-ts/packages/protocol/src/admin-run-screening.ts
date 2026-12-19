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
const screeningMetrics = Type.Object(
  {
    questionSetVersion: Type.Literal("full-context-v1"),
    verifiability: Type.Optional(literals("verifiable", "partial", "insufficient")),
    expectedOutcome: Type.Optional(literals("deliver", "clarify", "refuse", "report", "cancelled")),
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
export const RunScreeningDetailSchema = Type.Object(
  {
    ...RunScreeningSummarySchema.properties,
    reason: Type.Optional(RunScreeningReasonSchema),
    reasonText: Type.Optional(bilingualText),
    evidence: Type.Optional(screeningAnchor),
    metrics: Type.Optional(screeningMetrics),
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
  },
  strict,
);

const agents = Type.Array(id, { uniqueItems: true, maxItems: 100 });
const auto = Type.Object({ enabled: Type.Boolean(), agentDefinitionIds: agents }, strict);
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
    categoryCounts: Type.Optional(RunScreeningCategoryCountsSchema),
  },
  strict,
);
export const RunScreeningResultPageSchema = Type.Object(
  {
    items: Type.Array(
      Type.Object(
        {
          runId: id,
          screening: RunScreeningDetailSchema,
          run: Type.Optional(RunScreeningRunContextSchema),
        },
        strict,
      ),
    ),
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
export const RunScreeningPageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(id),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  strict,
);
export const RunScreeningTrendQuerySchema = Type.Object(
  {
    days: Type.Optional(Type.Integer({ minimum: 1, maximum: 90 })),
    agentDefinitionId: Type.Optional(id),
    origin: Type.Optional(literals("normal", "api")),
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
    questionSetVersion: Type.Literal("full-context-v1"),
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
export type RunScreeningScope = Static<typeof RunScreeningScopeSchema>;
export type RunScreeningSettingsWrite = Static<typeof RunScreeningSettingsWriteSchema>;
export type RunScreeningReview = Static<typeof RunScreeningReviewSchema>;
export type RunScreeningBatch = Static<typeof RunScreeningBatchSchema>;
export type RunScreeningBatchPage = Static<typeof RunScreeningBatchPageSchema>;
export type RunScreeningEstimate = Static<typeof RunScreeningEstimateSchema>;
export type RunScreeningResultPage = Static<typeof RunScreeningResultPageSchema>;
export type RunScreeningSettings = Static<typeof RunScreeningSettingsSchema>;
export type RunScreeningPageQuery = Static<typeof RunScreeningPageQuerySchema>;
export type RunScreeningTrendQuery = Static<typeof RunScreeningTrendQuerySchema>;
export type RunScreeningTrend = Static<typeof RunScreeningTrendSchema>;
