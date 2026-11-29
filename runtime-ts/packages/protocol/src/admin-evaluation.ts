import { type Static, Type } from "@sinclair/typebox";
import { IdSchema, Sha256DigestSchema } from "./schemas.js";

const strict = { additionalProperties: false } as const;

export const EvaluationReviewerModelSchema = Type.Object(
  {
    mode: Type.Literal("pinned"),
    providerKey: IdSchema,
    providerRevision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    providerDigest: Type.Optional(Sha256DigestSchema),
    modelId: Type.String({ minLength: 1, maxLength: 200 }),
  },
  strict,
);
export type EvaluationReviewerModel = Static<typeof EvaluationReviewerModelSchema>;
export const EvaluationReviewerModelOptionSchema = Type.Object(
  {
    mode: Type.Literal("pinned"),
    providerKey: IdSchema,
    providerRevision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    providerDigest: Sha256DigestSchema,
    modelId: Type.String({ minLength: 1, maxLength: 200 }),
  },
  strict,
);
export type EvaluationReviewerModelOption = Static<typeof EvaluationReviewerModelOptionSchema>;
export const EvaluationReviewerModelOptionsSchema = Type.Object(
  {
    contentAccess: Type.Boolean(),
    models: Type.Array(EvaluationReviewerModelOptionSchema),
  },
  strict,
);
export type EvaluationReviewerModelOptions = Static<typeof EvaluationReviewerModelOptionsSchema>;

export const EvaluationAssertionSchema = Type.Union([
  Type.Object(
    {
      kind: Type.Literal("text_contains"),
      value: Type.String({ minLength: 1, maxLength: 2048 }),
      negate: Type.Optional(Type.Boolean()),
    },
    strict,
  ),
  Type.Object(
    {
      kind: Type.Literal("text_regex"),
      pattern: Type.String({ minLength: 1, maxLength: 256 }),
      negate: Type.Optional(Type.Boolean()),
    },
    strict,
  ),
  Type.Object(
    {
      kind: Type.Literal("tool_called"),
      toolName: Type.String({ minLength: 1, maxLength: 128 }),
      negate: Type.Optional(Type.Boolean()),
    },
    strict,
  ),
  Type.Object(
    {
      kind: Type.Literal("artifact_exists"),
      name: Type.Optional(Type.String({ maxLength: 200 })),
      type: Type.Optional(Type.String({ maxLength: 128 })),
    },
    strict,
  ),
  Type.Object(
    { kind: Type.Literal("model_score"), minimumScore: Type.Number({ minimum: 0, maximum: 1 }) },
    strict,
  ),
]);
export type EvaluationAssertion = Static<typeof EvaluationAssertionSchema>;

const TimestampSchema = Type.String({ format: "date-time" });

export const EvaluationCaseSourceOriginSchema = Type.Union([
  Type.Literal("normal"),
  Type.Literal("api"),
]);
export type EvaluationCaseSourceOrigin = Static<typeof EvaluationCaseSourceOriginSchema>;

export const EvaluationCaseSourceSchema = Type.Object(
  {
    origin: EvaluationCaseSourceOriginSchema,
    tenantId: IdSchema,
    threadId: IdSchema,
    runId: IdSchema,
    importedAt: TimestampSchema,
    importedByUserId: IdSchema,
    importAuditId: IdSchema,
  },
  strict,
);
export type EvaluationCaseSource = Static<typeof EvaluationCaseSourceSchema>;

export const EvaluationProtectedCopyAttachmentSchema = Type.Object(
  {
    kind: Type.Literal("protected_copy"),
    copyId: IdSchema,
    name: Type.String({ minLength: 1, maxLength: 255 }),
    mediaType: Type.String({ minLength: 1, maxLength: 255 }),
    sizeBytes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  },
  strict,
);
export type EvaluationProtectedCopyAttachment = Static<
  typeof EvaluationProtectedCopyAttachmentSchema
>;

export const EvaluationCaseSchema = Type.Object(
  {
    id: IdSchema,
    name: Type.String({ minLength: 1, maxLength: 200 }),
    inputText: Type.String({ maxLength: 65536 }),
    attachments: Type.Array(
      Type.Union([
        Type.Object({ kind: Type.Literal("artifact"), artifactId: IdSchema }, strict),
        Type.Object(
          { kind: Type.Literal("resource"), resourceId: IdSchema, versionId: IdSchema },
          strict,
        ),
        EvaluationProtectedCopyAttachmentSchema,
      ]),
      { maxItems: 32 },
    ),
    assertions: Type.Array(EvaluationAssertionSchema, { maxItems: 64 }),
    source: Type.Optional(EvaluationCaseSourceSchema),
  },
  strict,
);
export type EvaluationCase = Static<typeof EvaluationCaseSchema>;

export const EvaluationSuiteSchema = Type.Object(
  {
    id: IdSchema,
    definitionId: IdSchema,
    name: Type.String({ minLength: 1, maxLength: 200 }),
    description: Type.String({ maxLength: 4000 }),
    reviewerModel: Type.Optional(EvaluationReviewerModelSchema),
    reviewerRubric: Type.Optional(Type.String({ minLength: 1, maxLength: 8000 })),
    cases: Type.Array(EvaluationCaseSchema),
    contentAccess: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type EvaluationSuite = Static<typeof EvaluationSuiteSchema>;

export const EvaluationRunRequestSchema = Type.Object(
  {
    id: IdSchema,
    revisionId: IdSchema,
    maxConcurrency: Type.Integer({ minimum: 1, maximum: 32 }),
  },
  strict,
);
export type EvaluationRunRequest = Static<typeof EvaluationRunRequestSchema>;

export const EvaluationRunStatusSchema = Type.Union([
  Type.Literal("queued"),
  Type.Literal("running"),
  Type.Literal("cancelled"),
  Type.Literal("completed"),
  Type.Literal("failed"),
]);
export const EvaluationRunSummarySchema = Type.Object(
  {
    id: IdSchema,
    definitionId: IdSchema,
    suiteId: IdSchema,
    revisionId: IdSchema,
    status: EvaluationRunStatusSchema,
    maxConcurrency: Type.Integer({ minimum: 1, maximum: 32 }),
    totalCases: Type.Integer({ minimum: 0 }),
    passRate: Type.Number({ minimum: 0, maximum: 1 }),
    passedCases: Type.Integer({ minimum: 0 }),
    failedCases: Type.Integer({ minimum: 0 }),
    unknownCases: Type.Integer({ minimum: 0 }),
    cancelledCases: Type.Integer({ minimum: 0 }),
    createdAt: Type.String({ format: "date-time" }),
  },
  strict,
);
export type EvaluationRunSummary = Static<typeof EvaluationRunSummarySchema>;

export const EvaluationCaseResultSchema = Type.Object(
  {
    caseId: IdSchema,
    caseName: Type.String({ maxLength: 200 }),
    outcome: Type.Union([
      Type.Literal("queued"),
      Type.Literal("running"),
      Type.Literal("passed"),
      Type.Literal("failed"),
      Type.Literal("unknown"),
      Type.Literal("cancelled"),
    ]),
    runId: Type.Optional(IdSchema),
    tenantId: Type.Optional(IdSchema),
    assertionResults: Type.Array(
      Type.Object(
        {
          passed: Type.Boolean(),
          score: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
          reason: Type.Optional(Type.String({ maxLength: 2000 })),
        },
        strict,
      ),
    ),
    score: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
    reason: Type.Optional(Type.String({ maxLength: 4000 })),
  },
  strict,
);
export type EvaluationCaseResult = Static<typeof EvaluationCaseResultSchema>;

export const EvaluationRunDetailSchema = Type.Object(
  {
    contentAccess: Type.Optional(Type.Boolean()),
    run: EvaluationRunSummarySchema,
    results: Type.Array(EvaluationCaseResultSchema),
  },
  strict,
);
export type EvaluationRunDetail = Static<typeof EvaluationRunDetailSchema>;

export const EvaluationComparisonSchema = Type.Object(
  {
    contentAccess: Type.Boolean(),
    suiteId: IdSchema,
    left: EvaluationRunSummarySchema,
    right: EvaluationRunSummarySchema,
    leftPassRate: Type.Number({ minimum: 0, maximum: 1 }),
    rightPassRate: Type.Number({ minimum: 0, maximum: 1 }),
    cases: Type.Array(
      Type.Object(
        {
          caseId: IdSchema,
          caseName: Type.String({ maxLength: 200 }),
          leftOutcome: Type.Optional(Type.String()),
          rightOutcome: Type.Optional(Type.String()),
          changed: Type.Boolean(),
        },
        strict,
      ),
    ),
  },
  strict,
);
export type EvaluationComparison = Static<typeof EvaluationComparisonSchema>;

export const EvaluationImportSourceRunsQuerySchema = Type.Object(
  {
    tenantId: Type.Optional(IdSchema),
    threadId: Type.Optional(IdSchema),
    runId: Type.Optional(IdSchema),
    agentDefinitionId: Type.Optional(IdSchema),
    agentRevisionId: Type.Optional(IdSchema),
    origin: Type.Optional(EvaluationCaseSourceOriginSchema),
    status: Type.Optional(
      Type.Union([
        Type.Literal("queued"),
        Type.Literal("running"),
        Type.Literal("waiting"),
        Type.Literal("succeeded"),
        Type.Literal("failed"),
        Type.Literal("cancelled"),
      ]),
    ),
    from: Type.Optional(TimestampSchema),
    to: Type.Optional(TimestampSchema),
    search: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  },
  strict,
);
export type EvaluationImportSourceRunsQuery = Static<typeof EvaluationImportSourceRunsQuerySchema>;

export const EvaluationImportSourceRunItemSchema = Type.Object(
  {
    tenantId: IdSchema,
    threadId: IdSchema,
    threadTitle: Type.Union([Type.String(), Type.Null()]),
    runId: IdSchema,
    origin: EvaluationCaseSourceOriginSchema,
    status: Type.String({ minLength: 1, maxLength: 64 }),
    agentDefinitionId: Type.Union([IdSchema, Type.Null()]),
    agentRevisionId: Type.Union([IdSchema, Type.Null()]),
    userInputPreview: Type.Union([Type.String({ maxLength: 512 }), Type.Null()]),
    createdAt: TimestampSchema,
    latestAttemptId: Type.Union([IdSchema, Type.Null()]),
  },
  strict,
);
export type EvaluationImportSourceRunItem = Static<typeof EvaluationImportSourceRunItemSchema>;

export const EvaluationImportSourceRunPageSchema = Type.Object(
  {
    items: Type.Array(EvaluationImportSourceRunItemSchema, { maxItems: 100 }),
    nextCursor: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
  },
  strict,
);
export type EvaluationImportSourceRunPage = Static<typeof EvaluationImportSourceRunPageSchema>;

export const EvaluationImportTurnItemSchema = Type.Object(
  {
    tenantId: IdSchema,
    threadId: IdSchema,
    threadTitle: Type.Union([Type.String(), Type.Null()]),
    runId: IdSchema,
    origin: EvaluationCaseSourceOriginSchema,
    status: Type.String({ minLength: 1, maxLength: 64 }),
    agentDefinitionId: Type.Union([IdSchema, Type.Null()]),
    agentRevisionId: Type.Union([IdSchema, Type.Null()]),
    userInputPreview: Type.Union([Type.String({ maxLength: 512 }), Type.Null()]),
    attachmentCount: Type.Integer({ minimum: 0, maximum: 32 }),
    createdAt: TimestampSchema,
    latestAttemptId: Type.Union([IdSchema, Type.Null()]),
  },
  strict,
);
export type EvaluationImportTurnItem = Static<typeof EvaluationImportTurnItemSchema>;

export const EvaluationImportTurnListSchema = Type.Object(
  {
    items: Type.Array(EvaluationImportTurnItemSchema, { maxItems: 100 }),
  },
  strict,
);
export type EvaluationImportTurnList = Static<typeof EvaluationImportTurnListSchema>;

export const EvaluationImportPreviewRequestSchema = Type.Object(
  {
    tenantId: IdSchema,
    runId: IdSchema,
    includeAssistantReply: Type.Optional(Type.Boolean()),
    textOnly: Type.Optional(Type.Boolean()),
  },
  strict,
);
export type EvaluationImportPreviewRequest = Static<typeof EvaluationImportPreviewRequestSchema>;

export const EvaluationImportAttachmentPreviewSchema = Type.Object(
  {
    resourceId: IdSchema,
    versionId: IdSchema,
    name: Type.String({ minLength: 1, maxLength: 255 }),
    mediaType: Type.String({ minLength: 1, maxLength: 255 }),
    sizeBytes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  },
  strict,
);
export type EvaluationImportAttachmentPreview = Static<
  typeof EvaluationImportAttachmentPreviewSchema
>;

export const EvaluationImportPreviewSchema = Type.Object(
  {
    auditId: IdSchema,
    tenantId: IdSchema,
    threadId: IdSchema,
    threadTitle: Type.Union([Type.String(), Type.Null()]),
    runId: IdSchema,
    origin: EvaluationCaseSourceOriginSchema,
    status: Type.String({ minLength: 1, maxLength: 64 }),
    createdAt: TimestampSchema,
    inputText: Type.String({ maxLength: 65536 }),
    attachments: Type.Array(EvaluationImportAttachmentPreviewSchema, { maxItems: 32 }),
    assistantReply: Type.Optional(Type.String({ maxLength: 65536 })),
    suggestedAssertions: Type.Array(EvaluationAssertionSchema, { maxItems: 64 }),
  },
  strict,
);
export type EvaluationImportPreview = Static<typeof EvaluationImportPreviewSchema>;

export const EvaluationImportCaseRequestSchema = Type.Object(
  {
    tenantId: IdSchema,
    runId: IdSchema,
    caseId: Type.Optional(IdSchema),
    caseName: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    includeAssistantReply: Type.Optional(Type.Boolean()),
    textOnly: Type.Optional(Type.Boolean()),
    assertions: Type.Optional(Type.Array(EvaluationAssertionSchema, { maxItems: 64 })),
    suiteName: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    suiteDescription: Type.Optional(Type.String({ maxLength: 2000 })),
  },
  strict,
);
export type EvaluationImportCaseRequest = Static<typeof EvaluationImportCaseRequestSchema>;

export const EvaluationImportCaseResultSchema = Type.Object(
  {
    suiteId: IdSchema,
    auditId: IdSchema,
    testCase: EvaluationCaseSchema,
    assistantReplyReference: Type.Optional(Type.String({ maxLength: 65536 })),
  },
  strict,
);
export type EvaluationImportCaseResult = Static<typeof EvaluationImportCaseResultSchema>;
