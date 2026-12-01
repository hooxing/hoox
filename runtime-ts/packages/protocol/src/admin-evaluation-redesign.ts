import { type Static, type TProperties, type TSchema, Type } from "@sinclair/typebox";
import { AdminAgentGenerationSchema } from "./admin-agent-definition.js";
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
} from "./admin-evaluation.js";
import { AgentDefinitionDtoSchema } from "./agent-definition.js";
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
]);
export type EvaluationRedesignAssertion = Static<typeof EvaluationRedesignAssertionSchema>;
const Assertions = Type.Array(EvaluationRedesignAssertionSchema, { maxItems: 64 });
const caseInput = {
  name: EvaluationCaseSchema.properties.name,
  inputText: EvaluationCaseSchema.properties.inputText,
  assertions: Assertions,
};
export const EvaluationPortableCaseSchema = Type.Object(caseInput, strict);
export type EvaluationPortableCase = Static<typeof EvaluationPortableCaseSchema>;
const CaseContent = Type.Object(
  {
    inputText: caseInput.inputText,
    assertions: Assertions,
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
  Type.Object({ ...caseInput, attachments: UpdateAttachments }, strict),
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
  { model: EvaluationReviewerModelSchema, rubric: Type.String({ minLength: 1, maxLength: 8000 }) },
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
    passRate: Rate,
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
    gateDefinitionIds: Type.Array(IdSchema, { uniqueItems: true }),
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
    gatedOnly: Type.Optional(Type.Boolean()),
    includeArchived: Type.Optional(Type.Boolean()),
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
    field: literals("row", "name", "inputText", "assertions"),
    code: literals(
      "INVALID_HEADER",
      "INVALID_ROW",
      "INVALID_JSON",
      "INVALID_FIELD",
      "LIMIT_EXCEEDED",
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
    totalCases: Count,
    passedCases: Count,
    failedCases: Count,
    unknownCases: Count,
    cancelledCases: Count,
    finishedAt: Type.Optional(IsoTimestampSchema),
    canCancel: Type.Boolean(),
    metrics: Metrics,
  },
  strict,
);
export type EvaluationBatchSummary = Static<typeof EvaluationBatchSummarySchema>;
export const EvaluationBatchLaunchSchema = Type.Object(
  {
    expectedContentVersion: Version,
    targets: Type.Array(Target, { minItems: 1, maxItems: 6, uniqueItems: true }),
    maxConcurrency: EvaluationBatchSummarySchema.properties.maxConcurrency,
  },
  strict,
);
export type EvaluationBatchLaunch = Static<typeof EvaluationBatchLaunchSchema>;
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
    missingTools: Type.Array(MissingTool),
    estimate: nullable(Metrics),
  },
  strict,
);
const BatchLaunchResult = Type.Object(
  {
    batches: Type.Array(EvaluationBatchSummarySchema, { minItems: 1, maxItems: 6 }),
    missingTools: Type.Array(MissingTool),
  },
  strict,
);
const BatchesQuery = Type.Object(
  {
    ...pageQuery,
    definitionId: Type.Optional(IdSchema),
    revisionId: Type.Optional(IdSchema),
    status: Type.Optional(EvaluationRunStatusSchema),
  },
  strict,
);
const BatchPage = Type.Object(
  { items: Type.Array(EvaluationBatchSummarySchema, { maxItems: 100 }), ...pageResult },
  strict,
);
const BatchCancel = Type.Object(
  {
    batchId: IdSchema,
    cancellation: literals("requested", "already_requested", "already_settled"),
  },
  strict,
);

const CaseOutcome = literals("queued", "running", "passed", "failed", "unknown", "cancelled");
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
    change: Type.Optional(literals("all", "changed", "regressed")),
  },
  strict,
);
const MatrixCell = Type.Object(
  {
    batchId: IdSchema,
    outcome: CellOutcome,
    score: Type.Optional(Rate),
    change: literals("unchanged", "changed", "improved", "regressed"),
    changeReason: Type.Optional(
      literals("status_change", "score_drop", "score_gain", "coverage_change"),
    ),
    canOpenDetail: Type.Boolean(),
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
          passRateDelta: nullable(Type.Number({ minimum: -1, maximum: 1 })),
          suiteVersionDiffers: Type.Boolean(),
          reviewerConfigDiffers: Type.Boolean(),
        },
        strict,
      ),
      { maxItems: 6 },
    ),
    rows: Type.Array(
      redactedCaseSchema({ cells: Type.Array(MatrixCell, { minItems: 1, maxItems: 6 }) }),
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
    reasonCode: Type.Optional(
      literals(
        "tool_missing",
        "args_mismatch",
        "evidence_unavailable",
        "evidence_limit",
        "review_truncated",
        "review_http_error",
        "review_format_invalid",
        "review_deadline",
        "review_evidence_too_large",
        "review_unavailable",
        "run_not_succeeded",
      ),
    ),
  },
  strict,
);
const CaseDetailSummary = {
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
const CaseDetailContent = Type.Object(
  {
    ...CaseContent.properties,
    finalReply: Type.Optional(Type.String()),
    actualToolCalls: Type.Optional(
      Type.Array(
        Type.Object(
          {
            toolName: Type.String({ minLength: 1, maxLength: 128 }),
            arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
          },
          strict,
        ),
        { maxItems: 128 },
      ),
    ),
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

export const EvaluationGateRuleSchema = Type.Object(
  {
    suiteId: IdSchema,
    minimumPassRateBps: Type.Integer({ minimum: 0, maximum: 10000 }),
    mode: literals("block", "warn"),
  },
  strict,
);
export type EvaluationGateRule = Static<typeof EvaluationGateRuleSchema>;
const GateRules = Type.Array(EvaluationGateRuleSchema, { maxItems: 100 });
const GateConfiguration = Type.Object(
  { definitionId: IdSchema, generation: Count, canManageGates: Type.Boolean(), rules: GateRules },
  strict,
);
const GateReplace = Type.Object({ expectedGeneration: Count, rules: GateRules }, strict);
export const EvaluationGateDecisionSchema = Type.Object(
  {
    ...EvaluationGateRuleSchema.properties,
    suiteVersion: Version,
    state: literals("met", "below_threshold", "missing", "stale", "incomplete"),
    batchId: Type.Optional(IdSchema),
    passRate: Type.Optional(Rate),
  },
  strict,
);
export type EvaluationGateDecision = Static<typeof EvaluationGateDecisionSchema>;
const GateDecisions = Type.Array(EvaluationGateDecisionSchema, { maxItems: 100 });
const GatePrecheck = Type.Object(
  {
    ...Target.properties,
    generation: Count,
    decision: literals("allow", "allow_with_warnings", "block"),
    rules: GateDecisions,
  },
  strict,
);
export const AdminPublishAgentRevisionWithGatesSchema = AdminAgentGenerationSchema;
export type AdminPublishAgentRevisionWithGates = Static<
  typeof AdminPublishAgentRevisionWithGatesSchema
>;
/** @deprecated 保留兼容旧前端；服务端不再评估或阻断发布，warnings 恒为空。 */
export const AdminPublishAgentRevisionWithGatesResultSchema = Type.Object(
  {
    ...AgentDefinitionDtoSchema.properties,
    evaluationGateWarnings: Type.Array(
      Type.Object(
        {
          ...EvaluationGateDecisionSchema.properties,
          mode: Type.Literal("warn"),
          state: literals("below_threshold", "missing", "stale", "incomplete"),
        },
        strict,
      ),
      { maxItems: 100 },
    ),
  },
  strict,
);
export type AdminPublishAgentRevisionWithGatesResult = Static<
  typeof AdminPublishAgentRevisionWithGatesResultSchema
>;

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
export const EvaluationGatesBlockedEnvelopeSchema = detailedError(
  "EVALUATION_GATES_BLOCKED",
  Type.Object({ ...Target.properties, rules: GateDecisions }, strict),
);
export const EvaluationRedesignErrorEnvelopeSchema = Type.Union([
  EvaluationVersionConflictEnvelopeSchema,
  EvaluationGatesBlockedEnvelopeSchema,
  detailedError(
    "CONFLICT",
    Type.Object(
      { kind: Type.Literal("suite_in_use"), definitionIds: Type.Array(IdSchema) },
      strict,
    ),
  ),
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
const DefinitionPath = Type.Object({ definitionId: IdSchema }, strict);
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
  getCaseTrajectory: {
    method: "GET",
    path: `${batchCase}/trajectory`,
    params: BatchCasePath,
    query: TrajectoryQuery,
    status: 200,
    response: response(TrajectoryPage),
  },
  getGates: {
    method: "GET",
    path: `${agent}/evaluation-gates`,
    params: DefinitionPath,
    status: 200,
    response: response(GateConfiguration),
  },
  replaceGates: {
    method: "PUT",
    path: `${agent}/evaluation-gates`,
    params: DefinitionPath,
    headers: IdempotencyHeader,
    body: GateReplace,
    status: 200,
    response: response(GateConfiguration),
  },
  precheckGates: {
    method: "GET",
    path: `${revision}/evaluation-gates`,
    params: RevisionPath,
    status: 200,
    response: response(GatePrecheck),
  },
  publishRevision: {
    method: "POST",
    path: `${revision}/publish`,
    params: RevisionPath,
    headers: IdempotencyHeader,
    body: AdminPublishAgentRevisionWithGatesSchema,
    status: 200,
    response: response(AdminPublishAgentRevisionWithGatesResultSchema),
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
export type EvaluationRedesignResponseHeaders<R extends EvaluationRedesignRoute> =
  EvaluationRoutes[R] extends { responseHeaders: infer T extends TSchema } ? Static<T> : never;
