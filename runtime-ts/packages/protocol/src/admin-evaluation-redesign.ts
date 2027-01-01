import { type Static, type TProperties, type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  AdminDeclineAgentRevisionSchema,
  AdminPublishAgentRevisionSchema,
  AgentPublicationDecisionSchema,
} from "./admin-agent-definition.js";
import {
  EvaluationAssertionSchema,
  EvaluationCaseSchema,
  EvaluationCaseSourceSchema,
  EvaluationImportPreviewRequestSchema,
  EvaluationImportPreviewSchema,
  EvaluationImportSourceRunPageSchema,
  EvaluationImportSourceRunsQuerySchema,
  EvaluationImportTurnListSchema,
  EvaluationProtectedCopyAttachmentSchema,
  EvaluationReviewerModelOptionSchema,
  EvaluationReviewerModelSchema,
  EvaluationRunStatusSchema,
  evaluationAssertionScoring,
} from "./admin-evaluation.js";
import { RunScreeningCategorySchema, RunScreeningLabelSchema } from "./admin-run-screening.js";
import { AgentDefinitionDtoSchema, CliAgentPublishPendingSchema } from "./agent-definition.js";
import { ErrorEnvelopeSchema, successEnvelopeSchema } from "./envelopes.js";
import { IdSchema, IsoTimestampSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const Version = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const Rate = Type.Number({ minimum: 0, maximum: 1 });
const Cursor = Type.String({ minLength: 1, maxLength: 1024 });
const pageQuery = {
  cursor: Type.Optional(Cursor),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
};
const pageResult = { nextCursor: Type.Optional(Cursor) };
const literals = <T extends string>(...values: T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));
const nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);

export const EvaluationToolCalledArgsAssertionSchema = Type.Object(
  {
    ...evaluationAssertionScoring,
    kind: Type.Literal("tool_called_args"),
    toolName: Type.String({ minLength: 1, maxLength: 128 }),
    expectedArgs: Type.Record(
      Type.String({ pattern: "^(?!(?:__proto__|constructor|prototype)$)[\\s\\S]*$" }),
      Type.Unknown(),
      { minProperties: 1, maxProperties: 32, additionalProperties: false },
    ),
  },
  strict,
);
export const EvaluationRedesignAssertionSchema = Type.Union([
  ...EvaluationAssertionSchema.anyOf,
  EvaluationToolCalledArgsAssertionSchema,
  Type.Object({ ...evaluationAssertionScoring, kind: Type.Literal("local_grader") }, strict),
]);
export type EvaluationRedesignAssertion = Static<typeof EvaluationRedesignAssertionSchema>;
const Assertions = Type.Array(EvaluationRedesignAssertionSchema, { maxItems: 64 });
export const evaluationToolResponsesMaxBytes = 64 * 1024;
const ToolResponse = Type.Object(
  {
    toolName: EvaluationToolCalledArgsAssertionSchema.properties.toolName,
    status: Type.Integer({ minimum: 100, maximum: 599 }),
    body: Type.String({ maxLength: evaluationToolResponsesMaxBytes }),
  },
  strict,
);
export type EvaluationToolResponse = Static<typeof ToolResponse>;
const EvaluationToolResponsesSchema = Type.Array(ToolResponse, { maxItems: 64 });
export function isEvaluationToolResponses(value: unknown): value is EvaluationToolResponse[] {
  return Value.Check(EvaluationToolResponsesSchema, value);
}
const Goal = Type.String({
  minLength: 1,
  maxLength: 65536,
  pattern: "^(?![\\s\\S]*\\u0000)[\\s\\S]*\\S[\\s\\S]*$",
});
const dialogue = {
  goal: Type.Optional(Goal),
  maxTurns: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
};
const caseInput = {
  ...dialogue,
  name: EvaluationCaseSchema.properties.name,
  inputText: EvaluationCaseSchema.properties.inputText,
  assertions: Assertions,
  toolResponses: Type.Optional(EvaluationToolResponsesSchema),
};
export const EvaluationPortableCaseSchema = Type.Object(caseInput, strict);
export type EvaluationPortableCase = Static<typeof EvaluationPortableCaseSchema>;
export const evaluationPriorTurnLimits = { count: 10, bytes: 64 * 1024 } as const;
export const EvaluationPriorTurnSchema = Type.Object(
  {
    runId: IdSchema,
    createdAt: IsoTimestampSchema,
    userText: Type.String({ maxLength: 65536 }),
    // 当时没有产生回复的一轮不补写内容。
    assistantText: Type.Optional(Type.String({ minLength: 1, maxLength: 65536 })),
    attachmentNames: Type.Array(Type.String({ minLength: 1, maxLength: 255 }), { maxItems: 20 }),
  },
  strict,
);
export type EvaluationPriorTurn = Static<typeof EvaluationPriorTurnSchema>;
const PriorTurns = Type.Array(EvaluationPriorTurnSchema, {
  maxItems: evaluationPriorTurnLimits.count,
});
/** 导入时的筛查判断。只含分类、指标和证据位置，不含对话正文。 */
export const EvaluationCaseJudgementSchema = Type.Object(
  {
    category: RunScreeningCategorySchema,
    label: Type.Optional(RunScreeningLabelSchema),
    source: Type.Optional(literals("decision", "rule", "manual")),
    completed: Type.Optional(Type.Boolean()),
    completeness: Type.Optional(Type.Number({ minimum: 0, maximum: 4 })),
    constraints: Type.Optional(literals("followed", "history", "current", "agent")),
    facts: Type.Optional(literals("supported", "unsupported", "conflict")),
    betterPath: Type.Optional(literals("replace_tool", "fewer_steps", "skill", "instructions")),
    evidence: Type.Optional(
      Type.Object(
        { attemptId: Type.String({ minLength: 1, maxLength: 256 }), sequence: Count },
        strict,
      ),
    ),
  },
  strict,
);
export type EvaluationCaseJudgement = Static<typeof EvaluationCaseJudgementSchema>;
const CaseContent = Type.Object(
  {
    priorTurns: Type.Optional(PriorTurns),
    judgement: Type.Optional(EvaluationCaseJudgementSchema),
    ...dialogue,
    inputText: caseInput.inputText,
    assertions: Assertions,
    toolResponses: caseInput.toolResponses,
    attachments: EvaluationCaseSchema.properties.attachments,
    source: Type.Optional(
      Type.Object(
        { ...EvaluationCaseSourceSchema.properties, importedAt: IsoTimestampSchema },
        strict,
      ),
    ),
  },
  strict,
);
const writeAttachments = {
  artifact: Type.Object({ kind: Type.Literal("artifact"), artifactId: IdSchema }, strict),
  resource: Type.Object(
    { kind: Type.Literal("resource"), resourceId: IdSchema, versionId: IdSchema },
    strict,
  ),
};
const NewAttachments = Type.Array(Type.Union(Object.values(writeAttachments)), { maxItems: 32 });
const UpdateAttachments = Type.Array(
  Type.Union([
    ...Object.values(writeAttachments),
    Type.Pick(EvaluationProtectedCopyAttachmentSchema, ["kind", "copyId"], strict),
  ]),
  { maxItems: 32 },
);
const NewCase = Type.Object({ ...caseInput, attachments: NewAttachments }, strict);
const CaseChanges = Type.Partial(
  Type.Object({ ...caseInput, goal: nullable(Goal), attachments: UpdateAttachments }, strict),
  { ...strict, minProperties: 1 },
);
export const EvaluationCasesUpdateSchema = Type.Object(
  {
    expectedContentVersion: Version,
    operations: Type.Array(
      Type.Union([
        Type.Object({ op: Type.Literal("add"), value: NewCase }, strict),
        Type.Object({ op: Type.Literal("update"), caseId: IdSchema, changes: CaseChanges }, strict),
        Type.Object({ op: Type.Literal("retire"), caseId: IdSchema }, strict),
      ]),
      { minItems: 1, maxItems: 100 },
    ),
  },
  strict,
);
export type EvaluationCasesUpdate = Static<typeof EvaluationCasesUpdateSchema>;
const CaseViewSummary = {
  caseId: IdSchema,
  name: caseInput.name,
  imported: Type.Boolean(),
};
const VisibleCase = Type.Object({ ...CaseViewSummary, content: CaseContent }, strict);
export const evaluationRedactedImportedCaseName = "[已脱敏导入用例]";
function redactedCaseSchema<T extends TProperties>(fields: T) {
  return Type.Union([
    Type.Object(
      { ...fields, caseId: IdSchema, name: caseInput.name, imported: Type.Literal(false) },
      strict,
    ),
    Type.Object(
      {
        ...fields,
        caseId: IdSchema,
        imported: Type.Literal(true),
        name: Type.Literal(evaluationRedactedImportedCaseName),
      },
      strict,
    ),
  ]);
}
const RedactedCase = redactedCaseSchema({});
const CasesPage = Type.Union([
  Type.Object(
    {
      contentAccess: Type.Literal(true),
      contentVersion: Version,
      items: Type.Array(VisibleCase, { maxItems: 100 }),
      ...pageResult,
    },
    strict,
  ),
  Type.Object(
    {
      contentAccess: Type.Literal(false),
      contentVersion: Version,
      items: Type.Array(RedactedCase, { maxItems: 100 }),
      ...pageResult,
    },
    strict,
  ),
]);
const CasesQuery = Type.Object({ ...pageQuery, contentVersion: Type.Optional(Version) }, strict);
const CasesUpdated = Type.Object(
  {
    suiteId: IdSchema,
    contentVersion: Version,
    changedCaseIds: Type.Array(IdSchema, { maxItems: 100 }),
  },
  strict,
);

const ReviewerConfig = Type.Object(
  {
    model: EvaluationReviewerModelSchema,
    rubric: Type.Optional(Type.String({ minLength: 1, maxLength: 8000 })),
    includeToolResults: Type.Optional(Type.Boolean({ description: "省略时为 false。" })),
  },
  strict,
);
const suiteFields = { name: caseInput.name, description: Type.String({ maxLength: 4000 }) };
const Target = Type.Object({ definitionId: IdSchema, revisionId: IdSchema }, strict);
const BatchTarget = Type.Object(
  { ...Target.properties, revisionStatus: literals("draft", "published", "revoked") },
  strict,
);
const suiteStatus = literals("active", "archived");
const BatchHeadline = Type.Object(
  {
    batchId: IdSchema,
    target: BatchTarget,
    createdAt: IsoTimestampSchema,
    status: EvaluationRunStatusSchema,
    passRate: nullable(Rate),
    averageScore: Type.Optional(nullable(Rate)),
  },
  strict,
);
export const EvaluationSuiteSummarySchema = Type.Object(
  {
    ...suiteFields,
    suiteId: IdSchema,
    contentVersion: Version,
    status: suiteStatus,
    caseCount: Count,
    recentBatch: Type.Optional(BatchHeadline),
    usedDefinitionIds: Type.Array(IdSchema, { uniqueItems: true }),
    updatedAt: IsoTimestampSchema,
  },
  strict,
);
export type EvaluationSuiteSummary = Static<typeof EvaluationSuiteSummarySchema>;
const SuiteListQuery = Type.Object(
  {
    ...pageQuery,
    search: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    definitionId: Type.Optional(IdSchema),
    includeArchived: Type.Optional(Type.Boolean()),
    reviewerConfigured: Type.Optional(
      Type.Boolean({ description: "为 true 时只列出已配置评审模型的评测集。" }),
    ),
  },
  strict,
);
const SuiteList = Type.Object(
  {
    canCreate: Type.Boolean(),
    items: Type.Array(EvaluationSuiteSummarySchema, { maxItems: 100 }),
    ...pageResult,
  },
  strict,
);
const SuiteCreate = Type.Object(
  { ...suiteFields, reviewer: Type.Optional(ReviewerConfig) },
  strict,
);
const SuiteUpdate = Type.Object(
  {
    expectedContentVersion: Version,
    changes: Type.Partial(
      Type.Object({ ...suiteFields, reviewer: nullable(ReviewerConfig) }, strict),
      { ...strict, minProperties: 1 },
    ),
  },
  strict,
);
const SuitePermissions = Type.Object(
  { canWrite: Type.Boolean(), canExport: Type.Boolean(), canLaunch: Type.Boolean() },
  strict,
);
export const EvaluationSuiteDetailSchema = Type.Union([
  Type.Object(
    {
      ...EvaluationSuiteSummarySchema.properties,
      permissions: SuitePermissions,
      contentAccess: Type.Literal(true),
      reviewer: nullable(ReviewerConfig),
    },
    strict,
  ),
  Type.Object(
    {
      ...EvaluationSuiteSummarySchema.properties,
      permissions: Type.Object(
        {
          canWrite: Type.Literal(false),
          canExport: Type.Literal(false),
          canLaunch: Type.Literal(false),
        },
        strict,
      ),
      contentAccess: Type.Literal(false),
    },
    strict,
  ),
]);
export type EvaluationSuiteDetail = Static<typeof EvaluationSuiteDetailSchema>;
const SuiteArchived = Type.Object(
  { suiteId: IdSchema, contentVersion: Version, status: Type.Literal("archived") },
  strict,
);

export const evaluationCaseFileLimits = { maxRows: 1000, maxBytes: 8 * 1024 * 1024 } as const;
const FileFormat = literals("csv", "jsonl");
const CaseFileType = literals("text/csv", "application/x-ndjson");
const ValidFileQuery = Type.Object({ format: FileFormat, mode: Type.Literal("validate") }, strict);
const CommitFileQuery = Type.Object(
  { format: FileFormat, mode: Type.Literal("commit"), expectedContentVersion: Version },
  strict,
);
const CaseFileQuery = Type.Union([ValidFileQuery, CommitFileQuery]);
const CaseFileIssue = Type.Object(
  {
    row: Type.Integer({ minimum: 1, maximum: 1001 }),
    field: literals("row", "name", "inputText", "assertions", "toolResponses"),
    path: Type.Optional(Type.String({ maxLength: 512 })),
    message: Type.Optional(Type.String({ maxLength: 500 })),
    code: literals(
      "INVALID_HEADER",
      "INVALID_ROW",
      "INVALID_JSON",
      "INVALID_FIELD",
      "LIMIT_EXCEEDED",
      "REGEX_INVALID",
    ),
  },
  strict,
);
const CaseFileReport = Type.Object(
  {
    valid: Type.Boolean(),
    rowCount: Type.Integer({ minimum: 0, maximum: 1000 }),
    issues: Type.Array(CaseFileIssue, { maxItems: 100 }),
    hasMoreIssues: Type.Boolean(),
  },
  strict,
);
const CaseFileResult = Type.Union([
  Type.Object({ mode: Type.Literal("validate"), report: CaseFileReport }, strict),
  Type.Object(
    {
      mode: Type.Literal("commit"),
      suiteId: IdSchema,
      contentVersion: Version,
      addedCaseIds: Type.Array(IdSchema, { minItems: 1, maxItems: 1000 }),
    },
    strict,
  ),
]);
const CaseExportQuery = Type.Object(
  {
    format: FileFormat,
    contentVersion: Version,
    caseIds: Type.Optional(
      Type.String({
        pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{2,127}(?:,[A-Za-z0-9][A-Za-z0-9_-]{2,127}){0,49}$",
        maxLength: 6449,
      }),
    ),
    ...pageQuery,
    attachments: Type.Optional(Type.Literal("omit")),
  },
  strict,
);
const ReviewerModels = Type.Union([
  Type.Object(
    { contentAccess: Type.Literal(true), models: Type.Array(EvaluationReviewerModelOptionSchema) },
    strict,
  ),
  Type.Object(
    { contentAccess: Type.Literal(false), models: Type.Array(Type.Never(), { maxItems: 0 }) },
    strict,
  ),
]);
const ImportSourceAccess = Type.Object({ contentAccess: Type.Boolean() }, strict);
const SourceRunsQuery = Type.Object(
  {
    ...EvaluationImportSourceRunsQuerySchema.properties,
    from: Type.Optional(IsoTimestampSchema),
    to: Type.Optional(IsoTimestampSchema),
  },
  strict,
);
const SourceRunItem = EvaluationImportSourceRunPageSchema.properties.items.items;
const SourceRunPage = Type.Object(
  {
    ...EvaluationImportSourceRunPageSchema.properties,
    items: Type.Array(
      Type.Object({ ...SourceRunItem.properties, createdAt: IsoTimestampSchema }, strict),
      { maxItems: 100 },
    ),
  },
  strict,
);
const SourceTurnItem = EvaluationImportTurnListSchema.properties.items.items;
const SourceTurns = Type.Object(
  {
    items: Type.Array(
      Type.Object({ ...SourceTurnItem.properties, createdAt: IsoTimestampSchema }, strict),
      { maxItems: 100 },
    ),
  },
  strict,
);
const ImportPreview = Type.Object(
  {
    ...EvaluationImportPreviewSchema.properties,
    createdAt: IsoTimestampSchema,
    suggestedAssertions: Assertions,
  },
  strict,
);
const ImportCase = Type.Object(
  {
    ...EvaluationImportPreviewRequestSchema.properties,
    expectedContentVersion: Version,
    caseName: Type.Optional(caseInput.name),
    assertions: Type.Optional(Assertions),
  },
  strict,
);
const ImportedCase = Type.Object(
  {
    suiteId: IdSchema,
    contentVersion: Version,
    auditId: IdSchema,
    testCase: VisibleCase,
    assistantReplyReference: Type.Optional(caseInput.inputText),
  },
  strict,
);

export const evaluationImportBatchLimit = 20;
const priorTurnCount = Type.Integer({
  minimum: 0,
  maximum: evaluationPriorTurnLimits.count,
  description: "带上这条运行之前的几轮对话，按原文重放；只评最后一轮。",
});
export const EvaluationImportFailureSchema = literals(
  "not_found",
  "input_unavailable",
  "input_too_long",
  "attachments_unavailable",
  "too_many_attachments",
  "prior_turns_unavailable",
  "prior_turns_too_long",
  "assertion_invalid",
  "placeholder_unfilled",
  "suite_unavailable",
  "unavailable",
);
export type EvaluationImportFailure = Static<typeof EvaluationImportFailureSchema>;
/** 重放时不会出现或可能不同的内容，逐项告诉使用者。 */
export const EvaluationReplayLimitationSchema = literals(
  "prior_tool_calls",
  "prior_workspace",
  "prior_reply_missing",
  // 自动带的前文读不到或超过上限，少带或没有带。
  "prior_turns_omitted",
  // 已带到这段对话在本空间里最早的一轮；如果对话是从别处转入或分出的，之前的几轮带不进来。
  "prior_turns_may_be_elsewhere",
  "personal_context",
  "steering_inputs",
  "external_data",
  "environment_failure",
);
export type EvaluationReplayLimitation = Static<typeof EvaluationReplayLimitationSchema>;
const sourceRun = { tenantId: IdSchema, runId: IdSchema };
const ImportDraftRequest = Type.Object(
  {
    items: Type.Array(
      Type.Object(
        {
          ...sourceRun,
          priorTurnCount: Type.Optional(priorTurnCount),
          textOnly: Type.Optional(Type.Boolean()),
        },
        strict,
      ),
      { minItems: 1, maxItems: evaluationImportBatchLimit },
    ),
    locale: Type.Optional(literals("zh", "en")),
    timeZone: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 100,
        description: "名称中运行时间使用的 IANA 时区，省略时为 Asia/Shanghai。",
      }),
    ),
    omitPlaceholders: Type.Optional(
      Type.Boolean({
        description: "为 true 时评分标准不含待补充的内容；缺了这些内容就不成立的标准改用通用标准。",
      }),
    ),
    suiteId: Type.Optional(IdSchema),
  },
  strict,
);
export const EvaluationCaseDraftSchema = Type.Object(
  {
    ...sourceRun,
    status: Type.Literal("ready"),
    threadId: IdSchema,
    threadTitle: nullable(Type.String()),
    runStatus: EvaluationImportPreviewSchema.properties.status,
    createdAt: IsoTimestampSchema,
    agentDefinitionId: nullable(IdSchema),
    agentRevisionId: nullable(IdSchema),
    name: caseInput.name,
    inputText: caseInput.inputText,
    attachments: EvaluationImportPreviewSchema.properties.attachments,
    originalReply: Type.Optional(
      Type.String({ maxLength: 65536, description: "只供对照，不作为评分依据。" }),
    ),
    judgement: Type.Optional(EvaluationCaseJudgementSchema),
    assertions: Assertions,
    priorTurns: PriorTurns,
    // 省略 priorTurnCount 时按 suggestedPriorTurns 带入；读不到或超过上限时少带。
    availablePriorTurns: Type.Integer({ minimum: 0, maximum: evaluationPriorTurnLimits.count }),
    suggestedPriorTurns: Type.Integer({ minimum: 0, maximum: evaluationPriorTurnLimits.count }),
    limitations: Type.Array(EvaluationReplayLimitationSchema, { uniqueItems: true }),
    existingCaseId: Type.Optional(IdSchema),
  },
  strict,
);
export type EvaluationCaseDraft = Static<typeof EvaluationCaseDraftSchema>;
const ImportFailed = Type.Object(
  {
    ...sourceRun,
    status: Type.Literal("failed"),
    reason: EvaluationImportFailureSchema,
    // assertion_invalid 时指出是哪条断言、为什么不能用；prior_turns_unavailable 时写明最多能带几轮。
    errors: ErrorEnvelopeSchema.properties.validationErrors,
  },
  strict,
);
const ImportDrafts = Type.Object(
  {
    // 只在请求指定评测集时返回；没有评审模型的评测集无法为评分断言打分。
    reviewerConfigured: Type.Optional(Type.Boolean()),
    items: Type.Array(Type.Union([EvaluationCaseDraftSchema, ImportFailed]), {
      maxItems: evaluationImportBatchLimit,
    }),
  },
  strict,
);
export const EvaluationImportCasesSchema = Type.Object(
  {
    items: Type.Array(
      Type.Object(
        {
          ...sourceRun,
          name: Type.Optional(caseInput.name),
          assertions: Assertions,
          priorTurnCount: Type.Optional(priorTurnCount),
          textOnly: Type.Optional(Type.Boolean()),
        },
        strict,
      ),
      { minItems: 1, maxItems: evaluationImportBatchLimit },
    ),
  },
  strict,
);
const ImportedCases = Type.Object(
  {
    suiteId: IdSchema,
    contentVersion: Version,
    reviewerConfigured: Type.Boolean(),
    items: Type.Array(
      Type.Union([
        Type.Object(
          { ...sourceRun, status: literals("added", "existing"), caseId: IdSchema },
          strict,
        ),
        ImportFailed,
      ]),
      { maxItems: evaluationImportBatchLimit },
    ),
  },
  strict,
);

const coverage = Type.Object(
  { state: literals("complete", "partial", "missing"), samples: Count, population: Count },
  strict,
);
const Tokens = Type.Object({ input: Count, output: Count, cacheRead: Count }, strict);
const Money = Type.Object(
  {
    currency: Type.String({ pattern: "^[A-Z]{3}$" }),
    amount: Type.String({ pattern: "^(0|[1-9][0-9]*)(\\.[0-9]+)?$", maxLength: 64 }),
  },
  strict,
);
const Usage = Type.Object(
  {
    tokens: nullable(Tokens),
    tokenCoverage: coverage,
    costs: Type.Array(Money),
    costCoverage: coverage,
  },
  strict,
);
const Metrics = Type.Object(
  {
    runUsage: Usage,
    reviewUsage: Usage,
    averageLatencyMs: nullable(Type.Number({ minimum: 0 })),
    latencyCoverage: coverage,
  },
  strict,
);
export const EvaluationBatchSummarySchema = Type.Object(
  {
    ...BatchHeadline.properties,
    suiteId: IdSchema,
    suiteVersion: Version,
    maxConcurrency: Type.Integer({ minimum: 1, maximum: 32 }),
    sampleGroupId: Type.Optional(IdSchema),
    sampleGroup: Type.Optional(
      Type.Object(
        {
          repeatCount: Count,
          requiredCases: Count,
          passedAtLeastOnceCases: Count,
          passedEveryTimeCases: Count,
        },
        strict,
      ),
    ),
    totalCases: Count,
    passedCases: Count,
    failedCases: Count,
    unknownCases: Count,
    scoredCases: Type.Optional(Count),
    cancelledCases: Count,
    finishedAt: Type.Optional(IsoTimestampSchema),
    canCancel: Type.Boolean(),
    // 只在后端能确认原因时返回，且仅对批次发起人可见。
    waitReason: Type.Optional(
      Type.Object(
        { code: Type.Literal("user_run_limit"), limit: Type.Integer({ minimum: 1 }) },
        strict,
      ),
    ),
    metrics: Metrics,
  },
  strict,
);
export type EvaluationBatchSummary = Static<typeof EvaluationBatchSummarySchema>;
export const evaluationMaxRepeats = 5;
export const EvaluationBatchLaunchSchema = Type.Object(
  {
    expectedContentVersion: Version,
    targets: Type.Array(Target, { minItems: 1, maxItems: 6, uniqueItems: true }),
    maxConcurrency: EvaluationBatchSummarySchema.properties.maxConcurrency,
    repeats: Type.Optional(Type.Integer({ minimum: 1, maximum: evaluationMaxRepeats })),
    caseIds: Type.Optional(
      Type.Array(IdSchema, { minItems: 1, maxItems: 1000, uniqueItems: true }),
    ),
  },
  strict,
);
const MissingTool = Type.Object(
  {
    target: Target,
    toolName: EvaluationToolCalledArgsAssertionSchema.properties.toolName,
    affectedCaseCount: Count,
  },
  strict,
);
const BatchPreview = Type.Object(
  {
    suiteId: IdSchema,
    suiteVersion: Version,
    totalCases: Count,
    totalRuns: Count,
    maxSimulatedReplies: Type.Optional(Count),
    missingTools: Type.Array(MissingTool),
    estimate: nullable(Metrics),
  },
  strict,
);
const BatchLaunchResult = Type.Object(
  {
    batchId: Type.Optional(IdSchema),
    batchIds: Type.Array(IdSchema, {
      minItems: 1,
      maxItems: 6 * evaluationMaxRepeats,
      description: "按响应 batches 数组顺序返回全部批次 ID。",
    }),
    batches: Type.Array(EvaluationBatchSummarySchema, {
      minItems: 1,
      maxItems: 6 * evaluationMaxRepeats,
    }),
    missingTools: Type.Array(MissingTool),
  },
  strict,
);
const BatchesQuery = Type.Object(
  {
    ...pageQuery,
    definitionId: Type.Optional(IdSchema),
    revisionId: Type.Optional(IdSchema),
    sampleGroupId: Type.Optional(IdSchema),
    status: Type.Optional(EvaluationRunStatusSchema),
  },
  strict,
);
const BatchPage = Type.Object(
  { items: Type.Array(EvaluationBatchSummarySchema, { maxItems: 100 }), ...pageResult },
  strict,
);
const historyBatchFields = Type.Pick(EvaluationBatchSummarySchema, [
  "batchId",
  "suiteId",
  "suiteVersion",
  "target",
  "status",
  "totalCases",
  "passedCases",
  "failedCases",
  "unknownCases",
  "scoredCases",
  "passRate",
  "averageScore",
  "canCancel",
  "createdAt",
  "finishedAt",
  "sampleGroupId",
  "sampleGroup",
]).properties;
const EvaluationHistoryBatch = Type.Object(
  {
    ...historyBatchFields,
    suiteName: suiteFields.name,
    revision: Version,
    caseSetDigest: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    samples: Type.Optional(
      Type.Array(
        Type.Object(
          {
            batchId: IdSchema,
            passedCases: Count,
            totalCases: Count,
            status: EvaluationRunStatusSchema,
          },
          strict,
        ),
        { maxItems: evaluationMaxRepeats },
      ),
    ),
  },
  strict,
);
const AgentBatchHistoryPage = Type.Object(
  { items: Type.Array(EvaluationHistoryBatch, { maxItems: 100 }), ...pageResult },
  strict,
);
const SuiteAgentHistoryPage = Type.Object(
  {
    items: Type.Array(
      Type.Object(
        {
          definitionId: IdSchema,
          displayName: Type.String(),
          batchCount: Count,
          latestCompletedBatch: nullable(EvaluationHistoryBatch),
        },
        strict,
      ),
      { maxItems: 100 },
    ),
    ...pageResult,
  },
  strict,
);
const BatchCancel = Type.Object(
  {
    batchId: IdSchema,
    cancellation: literals("requested", "already_requested", "already_settled"),
  },
  strict,
);

const CaseOutcome = literals(
  "queued",
  "running",
  "passed",
  "failed",
  "unknown",
  "scored",
  "cancelled",
);
export const LocalGraderVerdictSchema = Type.Object(
  {
    passed: Type.Boolean(),
    score: Type.Optional(Rate),
    reason: Type.String({
      minLength: 1,
      maxLength: 2000,
      pattern: "^(?![\\s\\S]*\\u0000)[\\s\\S]*\\S[\\s\\S]*$",
    }),
  },
  strict,
);
export function isLocalGraderVerdict(
  value: unknown,
): value is Static<typeof LocalGraderVerdictSchema> {
  return Value.Check(LocalGraderVerdictSchema, value);
}
const CellOutcome = Type.Union([CaseOutcome, Type.Literal("not_in_batch")]);
const MatrixQuery = Type.Object(
  {
    ...pageQuery,
    batchIds: Type.Optional(
      Type.String({
        pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{2,127}(?:,[A-Za-z0-9][A-Za-z0-9_-]{2,127}){0,5}$",
      }),
    ),
    baselineBatchId: Type.Optional(IdSchema),
    sampleGroupId: Type.Optional(IdSchema),
    change: Type.Optional(literals("all", "changed", "regressed")),
  },
  strict,
);
const dialogueSummary = {
  turnCount: Type.Optional(Count),
  stopReason: Type.Optional(
    literals("completed", "blocked", "max_turns", "simulation_error", "run_failed", "cancelled"),
  ),
};
const MatrixCell = Type.Object(
  {
    ...dialogueSummary,
    batchId: IdSchema,
    outcome: CellOutcome,
    score: Type.Optional(Rate),
    waitingForScript: Type.Optional(Type.Boolean()),
    change: literals("unchanged", "changed", "improved", "regressed"),
    changeReason: Type.Optional(literals("status_change", "coverage_change", "passed_to_unknown")),
    canOpenDetail: Type.Boolean(),
  },
  strict,
);
const CaseSampleRate = Type.Object(
  {
    sampleGroupId: IdSchema,
    selected: Count,
    passed: Count,
    failed: Count,
    unknown: Count,
    cancelled: Count,
    pending: Count,
    passRate: nullable(Rate),
  },
  strict,
);
export const EvaluationMatrixSchema = Type.Object(
  {
    baselineBatchId: nullable(IdSchema),
    columns: Type.Array(
      Type.Object(
        {
          ...EvaluationBatchSummarySchema.properties,
          comparedCases: nullable(Count),
          passRateDelta: nullable(Type.Number({ minimum: -1, maximum: 1 })),
          averageScoreDelta: Type.Optional(nullable(Type.Number({ minimum: -1, maximum: 1 }))),
          passedToUnknownCases: Count,
          suiteVersionDiffers: Type.Boolean(),
          reviewerConfigDiffers: Type.Boolean(),
        },
        strict,
      ),
      { maxItems: 6 },
    ),
    rows: Type.Array(
      redactedCaseSchema({
        cells: Type.Array(MatrixCell, { minItems: 1, maxItems: 6 }),
        sampleRates: Type.Optional(Type.Array(CaseSampleRate, { maxItems: 6 })),
      }),
      { maxItems: 100 },
    ),
    ...pageResult,
  },
  strict,
);
export type EvaluationMatrix = Static<typeof EvaluationMatrixSchema>;

const EvidenceStatus = literals(
  "available",
  "partial",
  "not_recorded",
  "expired",
  "not_started",
  "redacted",
);
const AttemptRef = Type.Object({ attemptId: IdSchema, evidenceStatus: EvidenceStatus }, strict);
const AssertionSummary = Type.Object(
  {
    assertionIndex: Type.Integer({ minimum: 0, maximum: 63 }),
    outcome: literals("passed", "failed", "unknown"),
    score: Type.Optional(Rate),
    ...evaluationAssertionScoring,
    reasonCode: Type.Optional(
      literals(
        "tool_missing",
        "args_mismatch",
        "evidence_unavailable",
        "evidence_limit",
        "regex_invalid",
        "review_truncated",
        "review_http_error",
        "review_format_invalid",
        "review_deadline",
        "review_evidence_too_large",
        "review_unavailable",
        "local_grader_pending",
        "run_not_succeeded",
        "case_cancelled",
      ),
    ),
  },
  strict,
);
const CaseDetailSummary = {
  ...dialogueSummary,
  batchId: IdSchema,
  suiteId: IdSchema,
  outcome: CaseOutcome,
  score: Type.Optional(Rate),
  assertions: Type.Array(AssertionSummary, { maxItems: 64 }),
  evidenceStatus: EvidenceStatus,
  run: Type.Optional(
    Type.Object(
      {
        tenantId: IdSchema,
        runId: IdSchema,
        attempts: Type.Array(AttemptRef),
        modelGenerationMs: nullable(Count),
      },
      strict,
    ),
  ),
  metrics: Metrics,
};
const EvidenceGaps = Type.Object(
  { missingEvents: Count, incompleteArguments: Type.Boolean() },
  strict,
);
const ActualToolCalls = Type.Array(
  Type.Object(
    {
      toolName: Type.String({ minLength: 1, maxLength: 128 }),
      status: Type.Optional(literals("succeeded", "failed", "unknown")),
      arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    },
    strict,
  ),
  { maxItems: 128 },
);
const CaseDetailContent = Type.Object(
  {
    ...CaseContent.properties,
    evidenceGaps: Type.Optional(EvidenceGaps),
    finalReply: Type.Optional(Type.String()),
    actualToolCalls: Type.Optional(ActualToolCalls),
    turns: Type.Optional(
      Type.Array(
        Type.Object(
          {
            input: Type.String(),
            simulated: Type.Boolean(),
            finalReply: Type.Optional(Type.String()),
            actualToolCalls: ActualToolCalls,
          },
          strict,
        ),
        { maxItems: 20 },
      ),
    ),
    stopExplanation: Type.Optional(Type.String({ maxLength: 2000 })),
    actualArtifacts: Type.Optional(
      Type.Array(
        Type.Object(
          { name: Type.String({ maxLength: 256 }), mediaType: Type.String({ maxLength: 128 }) },
          strict,
        ),
        { maxItems: 128 },
      ),
    ),
    // judged：回复来自评分取证的 Attempt；historical：0045 之前的结果，证据可能不一致；unjudged：本次未取得证据。
    replyBasis: Type.Optional(literals("judged", "historical", "unjudged")),
    explanations: Type.Array(
      Type.Object(
        {
          assertionIndex: AssertionSummary.properties.assertionIndex,
          reason: Type.String({ maxLength: 2000 }),
        },
        strict,
      ),
      { maxItems: 64 },
    ),
  },
  strict,
);
export const EvaluationBatchCaseSchema = Type.Union([
  Type.Object(
    {
      ...CaseViewSummary,
      ...CaseDetailSummary,
      contentAccess: Type.Literal(true),
      content: CaseDetailContent,
    },
    strict,
  ),
  redactedCaseSchema({ ...CaseDetailSummary, contentAccess: Type.Literal(false) }),
]);
export type EvaluationBatchCase = Static<typeof EvaluationBatchCaseSchema>;
const TrajectoryQuery = Type.Object({ attemptId: Type.Optional(IdSchema), ...pageQuery }, strict);
const EventSummary = {
  sequence: Count,
  occurredAt: IsoTimestampSchema,
  lane: literals("run", "model", "tool"),
  kind: Type.String({ minLength: 1, maxLength: 128 }),
  callId: Type.Optional(IdSchema),
};
const EventContent = Type.Object(
  {
    text: Type.Optional(Type.String()),
    reasoning: Type.Optional(Type.String()),
    modelId: Type.Optional(Type.String()),
    toolName: Type.Optional(Type.String()),
    arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    argumentStatus: Type.Optional(
      literals("available", "partial", "limit", "not_recorded", "not_retained"),
    ),
    result: Type.Optional(Type.Unknown()),
    fields: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  strict,
);
const trajectoryPage = {
  evidenceStatus: EvidenceStatus,
  attemptId: Type.Optional(IdSchema),
  ...pageResult,
};
const TrajectoryPage = Type.Union([
  Type.Object(
    {
      ...trajectoryPage,
      contentAccess: Type.Literal(true),
      evidenceGaps: Type.Optional(EvidenceGaps),
      events: Type.Array(
        Type.Object({ ...EventSummary, content: Type.Optional(EventContent) }, strict),
        { maxItems: 100 },
      ),
    },
    strict,
  ),
  Type.Object(
    {
      ...trajectoryPage,
      contentAccess: Type.Literal(false),
      events: Type.Array(Type.Object(EventSummary, strict), { maxItems: 100 }),
    },
    strict,
  ),
]);

const { error: baseError, ...envelope } = ErrorEnvelopeSchema.properties;
function detailedError<TCode extends string, TDetails extends TSchema>(
  code: TCode,
  details: TDetails,
) {
  return Type.Object(
    {
      ...envelope,
      error: Type.Object({ ...baseError.properties, code: Type.Literal(code) }, strict),
      details,
    },
    strict,
  );
}
export const EvaluationVersionConflictEnvelopeSchema = detailedError(
  "CONFLICT",
  Type.Object(
    { kind: Type.Literal("content_version"), suiteId: IdSchema, currentContentVersion: Version },
    strict,
  ),
);
export const EvaluationRedesignErrorEnvelopeSchema = Type.Union([
  EvaluationVersionConflictEnvelopeSchema,
  detailedError(
    "CONFLICT",
    Type.Object(
      { kind: Type.Literal("attachments_require_confirmation"), affectedCaseCount: Count },
      strict,
    ),
  ),
  detailedError(
    "INVALID_REQUEST",
    Type.Object({ kind: Type.Literal("invalid_case_file"), report: CaseFileReport }, strict),
  ),
  detailedError(
    "INVALID_REQUEST",
    Type.Object(
      {
        kind: Type.Literal("invalid_tool_response_target"),
        toolName: ToolResponse.properties.toolName,
        bodyByteLimit: Type.Optional(Count),
      },
      strict,
    ),
  ),
  Type.Object(ErrorEnvelopeSchema.properties, strict),
]);
export type EvaluationRedesignErrorEnvelope = Static<typeof EvaluationRedesignErrorEnvelopeSchema>;

const SuitePath = Type.Object({ suiteId: IdSchema }, strict);
const BatchPath = Type.Object({ ...SuitePath.properties, batchId: IdSchema }, strict);
const BatchCasePath = Type.Object({ ...BatchPath.properties, caseId: IdSchema }, strict);
const AttachmentPath = Type.Object(
  { ...SuitePath.properties, caseId: IdSchema, copyId: IdSchema },
  strict,
);
const RevisionPath = Target;
const ImportThreadPath = Type.Object({ tenantId: IdSchema, threadId: IdSchema }, strict);
const IdempotencyKey = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$" });
const IdempotencyHeader = Type.Object({ "idempotency-key": IdempotencyKey });
const ArchiveHeader = Type.Object({ "if-match": Type.String({ pattern: '^"[1-9][0-9]{0,15}"$' }) });
const CaseFileHeaders = Type.Object({
  "content-type": CaseFileType,
  "idempotency-key": Type.Optional(IdempotencyKey),
});
export const EvaluationCaseFileCommitHeadersSchema = Type.Object({
  "content-type": CaseFileType,
  "idempotency-key": IdempotencyKey,
});
const AttachmentResponseHeaders = Type.Object({
  "content-type": Type.Literal("application/octet-stream"),
  "cache-control": Type.Literal("private, no-store"),
  "x-content-type-options": Type.Literal("nosniff"),
  "content-disposition": Type.String({ pattern: "^attachment(?:;|$)" }),
});
const CaseExportHeaders = Type.Object({
  ...AttachmentResponseHeaders.properties,
  "content-type": literals("text/csv; charset=utf-8", "application/x-ndjson; charset=utf-8"),
  "x-evaluation-content-version": Type.String({ pattern: "^[1-9][0-9]{0,15}$" }),
  "x-evaluation-next-cursor": Type.Optional(Cursor),
});
const LocalGraderToolCall = Type.Object(
  {
    tool: Type.String(),
    idempotencyKey: Type.String({ minLength: 1 }),
    request: Type.Union([
      Type.Object({ method: Type.String(), path: Type.String(), body: Type.String() }, strict),
      Type.Object({ arguments: Type.Record(Type.String(), Type.Unknown()) }, strict),
    ]),
    response: nullable(
      Type.Object(
        { status: Type.Integer({ minimum: 100, maximum: 599 }), body: Type.String() },
        strict,
      ),
    ),
  },
  strict,
);
const LocalGraderEvidence = Type.Object(
  {
    name: Type.String(),
    input: Type.String(),
    finalReply: Type.String(),
    turns: Type.Array(Type.Object({ input: Type.String(), finalReply: Type.String() }, strict), {
      minItems: 1,
      maxItems: 20,
    }),
    toolCalls: Type.Array(
      Type.Union([
        LocalGraderToolCall,
        Type.Object(
          {
            tool: LocalGraderToolCall.properties.tool,
            configured: Type.Literal(true),
            request: Type.Optional(
              Type.Object({ arguments: Type.Record(Type.String(), Type.Unknown()) }, strict),
            ),
            response: Type.Object(
              { status: ToolResponse.properties.status, body: Type.String() },
              strict,
            ),
          },
          strict,
        ),
      ]),
    ),
  },
  strict,
);

const response = <T extends TSchema>(schema: T) => successEnvelopeSchema(schema);
const suites = "/v1/admin/control/evaluation-suites";
const suite = `${suites}/:suiteId`;
const source = "/v1/admin/control/evaluations/import-sources";
const batch = `${suite}/batches/:batchId`;
const batchCase = `${batch}/cases/:caseId`;
const agent = "/v1/admin/control/agent-definitions/:definitionId";
const revision = `${agent}/revisions/:revisionId`;

export const evaluationRedesignRoutes = {
  listSuites: {
    method: "GET",
    path: suites,
    query: SuiteListQuery,
    status: 200,
    response: response(SuiteList),
  },
  createSuite: {
    method: "POST",
    path: suites,
    body: SuiteCreate,
    status: 201,
    response: response(EvaluationSuiteDetailSchema),
  },
  getSuite: {
    method: "GET",
    path: suite,
    params: SuitePath,
    status: 200,
    response: response(EvaluationSuiteDetailSchema),
  },
  updateSuite: {
    method: "PATCH",
    path: suite,
    params: SuitePath,
    body: SuiteUpdate,
    status: 200,
    response: response(EvaluationSuiteDetailSchema),
  },
  archiveSuite: {
    method: "DELETE",
    path: suite,
    params: SuitePath,
    headers: ArchiveHeader,
    status: 200,
    response: response(SuiteArchived),
  },
  listCases: {
    method: "GET",
    path: `${suite}/cases`,
    params: SuitePath,
    query: CasesQuery,
    status: 200,
    response: response(CasesPage),
  },
  updateCases: {
    method: "PATCH",
    path: `${suite}/cases`,
    params: SuitePath,
    body: EvaluationCasesUpdateSchema,
    status: 200,
    response: response(CasesUpdated),
  },
  importCaseFile: {
    method: "POST",
    path: `${suite}/cases/import`,
    params: SuitePath,
    query: CaseFileQuery,
    headers: CaseFileHeaders,
    body: Type.String(),
    status: 200,
    response: response(CaseFileResult),
  },
  exportCaseFile: {
    method: "GET",
    path: `${suite}/cases/export`,
    params: SuitePath,
    query: CaseExportQuery,
    status: 200,
    response: Type.String(),
    responseHeaders: CaseExportHeaders,
  },
  listReviewerModels: {
    method: "GET",
    path: "/v1/admin/control/evaluations/reviewer-models",
    status: 200,
    response: response(ReviewerModels),
  },
  getImportSourceAccess: {
    method: "GET",
    path: `${source}/access`,
    status: 200,
    response: response(ImportSourceAccess),
  },
  searchImportSources: {
    method: "POST",
    path: `${source}/runs`,
    body: SourceRunsQuery,
    status: 200,
    response: response(SourceRunPage),
  },
  listImportTurns: {
    method: "GET",
    path: `${source}/threads/:tenantId/:threadId/turns`,
    params: ImportThreadPath,
    status: 200,
    response: response(SourceTurns),
  },
  previewImportSource: {
    method: "POST",
    path: `${source}/preview`,
    body: EvaluationImportPreviewRequestSchema,
    status: 200,
    response: response(ImportPreview),
  },
  importSourceCase: {
    method: "POST",
    path: `${suite}/import-case`,
    params: SuitePath,
    body: ImportCase,
    status: 201,
    response: response(ImportedCase),
  },
  draftImportCases: {
    method: "POST",
    path: `${source}/drafts`,
    body: ImportDraftRequest,
    status: 200,
    response: response(ImportDrafts),
  },
  importSourceCases: {
    method: "POST",
    path: `${suite}/import-cases`,
    params: SuitePath,
    body: EvaluationImportCasesSchema,
    status: 200,
    response: response(ImportedCases),
  },
  downloadAttachment: {
    method: "GET",
    path: `${suite}/cases/:caseId/attachments/:copyId/content`,
    params: AttachmentPath,
    status: 200,
    response: Type.Uint8Array(),
    responseHeaders: AttachmentResponseHeaders,
  },
  previewBatch: {
    method: "POST",
    path: `${suite}/batch-preview`,
    params: SuitePath,
    body: EvaluationBatchLaunchSchema,
    status: 200,
    response: response(BatchPreview),
  },
  launchBatches: {
    method: "POST",
    path: `${suite}/batches`,
    params: SuitePath,
    headers: IdempotencyHeader,
    body: EvaluationBatchLaunchSchema,
    status: 201,
    response: response(BatchLaunchResult),
  },
  listBatches: {
    method: "GET",
    path: `${suite}/batches`,
    params: SuitePath,
    query: BatchesQuery,
    status: 200,
    response: response(BatchPage),
  },
  listAgentBatches: {
    method: "GET",
    path: "/v1/admin/control/evaluations/batches",
    query: Type.Object(
      {
        ...pageQuery,
        definitionId: IdSchema,
        suiteId: Type.Optional(IdSchema),
        revisionId: Type.Optional(IdSchema),
        latestPerSuite: Type.Optional(Type.Boolean()),
      },
      strict,
    ),
    status: 200,
    response: response(AgentBatchHistoryPage),
  },
  listSuiteAgents: {
    method: "GET",
    path: `${suite}/agents`,
    params: SuitePath,
    query: Type.Object(pageQuery, strict),
    status: 200,
    response: response(SuiteAgentHistoryPage),
  },
  getBatch: {
    method: "GET",
    path: batch,
    params: BatchPath,
    status: 200,
    response: response(EvaluationBatchSummarySchema),
  },
  cancelBatch: {
    method: "DELETE",
    path: batch,
    params: BatchPath,
    status: 200,
    response: response(BatchCancel),
  },
  getMatrix: {
    method: "GET",
    path: `${suite}/matrix`,
    params: SuitePath,
    query: MatrixQuery,
    status: 200,
    response: response(EvaluationMatrixSchema),
  },
  getBatchCase: {
    method: "GET",
    path: batchCase,
    params: BatchCasePath,
    status: 200,
    response: response(EvaluationBatchCaseSchema),
  },
  getLocalGraderEvidence: {
    method: "GET",
    path: `${batchCase}/grader-evidence`,
    params: BatchCasePath,
    status: 200,
    response: response(LocalGraderEvidence),
  },
  getCaseTrajectory: {
    method: "GET",
    path: `${batchCase}/trajectory`,
    params: BatchCasePath,
    query: TrajectoryQuery,
    status: 200,
    response: response(TrajectoryPage),
  },
  submitLocalGraderVerdict: {
    method: "POST",
    path: `${batchCase}/local-grader-verdict`,
    params: BatchCasePath,
    body: LocalGraderVerdictSchema,
    status: 200,
    response: response(
      Type.Object(
        { outcome: literals("passed", "failed", "unknown", "scored"), score: Type.Optional(Rate) },
        strict,
      ),
    ),
  },
  publishRevision: {
    method: "POST",
    path: `${revision}/publish`,
    params: RevisionPath,
    headers: IdempotencyHeader,
    body: AdminPublishAgentRevisionSchema,
    status: 200,
    response: response(Type.Union([AgentDefinitionDtoSchema, CliAgentPublishPendingSchema])),
  },
  declineRevision: {
    method: "POST",
    path: `${revision}/decline`,
    params: RevisionPath,
    headers: IdempotencyHeader,
    body: AdminDeclineAgentRevisionSchema,
    status: 200,
    response: response(AgentPublicationDecisionSchema),
  },
} as const;

type EvaluationRoutes = typeof evaluationRedesignRoutes;
export type EvaluationRedesignRoute = keyof EvaluationRoutes;
type RequestPart = "params" | "query" | "headers" | "body";
export type EvaluationRedesignRequest<R extends EvaluationRedesignRoute> = {
  [K in Extract<keyof EvaluationRoutes[R], RequestPart>]: EvaluationRoutes[R][K] extends TSchema
    ? Static<EvaluationRoutes[R][K]>
    : never;
};
export type EvaluationRedesignResponse<R extends EvaluationRedesignRoute> = Static<
  EvaluationRoutes[R]["response"]
>;
