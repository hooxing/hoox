import {
  type CliRunAccess,
  MODEL_CALL_FAILURE_CATEGORIES,
  RUN_EXPLORER_ORIGINS,
  RUN_EXPLORER_STATUSES,
  type RunExplorerOrigin,
  type RunExplorerService,
  type RunExplorerStatus,
} from "@hoox/admin-control";
import {
  ErrorEnvelopeSchema,
  RunFeedbackDtoSchema,
  RunScreeningDetailSchema,
  type RunScreeningFilters,
  RunScreeningRunFilterSchema,
  RunScreeningSummarySchema,
} from "@hoox/protocol";
import { type TSchema, Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";

const strict = { additionalProperties: false } as const;
const IdentifierSchema = Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$" });
const TimestampSchema = Type.String({ minLength: 1, maxLength: 64 });

const RunListQuerySchema = Type.Object(
  {
    tenantId: Type.Optional(IdentifierSchema),
    status: Type.Optional(Type.Union(RUN_EXPLORER_STATUSES.map((value) => Type.Literal(value)))),
    createdFrom: Type.Optional(TimestampSchema),
    createdTo: Type.Optional(TimestampSchema),
    agentDefinitionId: Type.Optional(IdentifierSchema),
    agentRevisionId: Type.Optional(IdentifierSchema),
    origin: Type.Optional(
      Type.Union([...RUN_EXPLORER_ORIGINS, "formal" as const].map((value) => Type.Literal(value))),
    ),
    excludeArchived: Type.Optional(Type.Boolean()),
    search: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
    ...RunScreeningRunFilterSchema.properties,
  },
  strict,
);
const RunPathSchema = Type.Object({ tenantId: IdentifierSchema, runId: IdentifierSchema }, strict);
const RunDetailQuerySchema = Type.Object({ attemptId: Type.Optional(IdentifierSchema) }, strict);
const RunTrajectoryQuerySchema = Type.Object(
  {
    attemptId: IdentifierSchema,
    cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
  },
  strict,
);

const UsageSchema = Type.Object(
  {
    inputTokens: Type.Integer({ minimum: 0 }),
    outputTokens: Type.Integer({ minimum: 0 }),
    cacheReadTokens: Type.Integer({ minimum: 0 }),
    cacheWriteTokens: Type.Optional(Type.Integer({ minimum: 0 })),
    generationDurationMs: Type.Number({ minimum: 0 }),
  },
  strict,
);
const NullableString = Type.Union([Type.String(), Type.Null()]);
const summaryProperties = {
  tenantId: Type.String(),
  runId: Type.String(),
  threadId: Type.String(),
  threadTitle: Type.String(),
  userInput: Type.Optional(Type.String()),
  userEmail: Type.Optional(Type.String()),
  userDisplayName: Type.Optional(Type.String()),
  userSource: Type.Optional(Type.Literal("api_mapping")),
  conversationCreatorEmail: Type.Optional(Type.String()),
  conversationCreatorDisplayName: Type.Optional(Type.String()),
  agentDisplayName: Type.Optional(Type.String()),
  status: Type.String(),
  createdAt: Type.String(),
  updatedAt: Type.String(),
  agentDefinitionId: NullableString,
  agentRevisionId: NullableString,
  origin: NullableString,
  attemptCount: Type.Integer({ minimum: 0 }),
  latestAttemptId: Type.Optional(Type.String()),
  latestAttemptStatus: Type.Optional(Type.String()),
  startedAt: Type.Optional(Type.String()),
  finishedAt: Type.Optional(Type.String()),
  durationMs: Type.Optional(Type.Number({ minimum: 0 })),
  modelCalls: Type.Integer({ minimum: 0 }),
  toolCalls: Type.Integer({ minimum: 0 }),
  failedToolCalls: Type.Integer({ minimum: 0 }),
  errorCount: Type.Integer({ minimum: 0 }),
  usage: UsageSchema,
};
const RunSummarySchema = Type.Object(
  { ...summaryProperties, screening: Type.Optional(RunScreeningSummarySchema) },
  strict,
);
const AttemptSchema = Type.Object(
  {
    attemptId: Type.String(),
    status: Type.String(),
    stage: Type.String(),
    createdAt: Type.String(),
    finishedAt: Type.Optional(Type.String()),
    modelFailure: Type.Optional(
      Type.Object(
        {
          category: Type.Union(
            MODEL_CALL_FAILURE_CATEGORIES.map((category) => Type.Literal(category)),
          ),
          httpStatus: Type.Optional(Type.Integer()),
          providerCode: Type.Optional(Type.String()),
          providerMessage: Type.Optional(Type.String()),
        },
        {
          ...strict,
          description:
            "让本次 Attempt 停下的模型调用失败。没有记录时缺省；providerCode 与 providerMessage 仅对可读正文的管理员返回，说明已脱敏限长。",
        },
      ),
    ),
  },
  strict,
);
const RunRecordSchema = Type.Object(
  {
    ...summaryProperties,
    attempts: Type.Array(AttemptSchema),
    feedback: Type.Optional(Type.Array(RunFeedbackDtoSchema)),
    screening: Type.Optional(RunScreeningDetailSchema),
  },
  strict,
);
const TimelineRecordSchema = Type.Object(
  {
    id: Type.String(),
    sequence: Type.Integer(),
    endSequence: Type.Integer(),
    step: Type.Optional(Type.Integer()),
    kind: Type.String(),
    event: Type.String(),
    summary: Type.String(),
    status: Type.String(),
    startedAt: Type.String(),
    completedAt: Type.Optional(Type.String()),
    durationMs: Type.Optional(Type.Number({ minimum: 0 })),
    // 结构模式只含白名单字段；正文模式原样返回事件详情。
    detail: Type.Optional(Type.Object({}, { additionalProperties: true })),
  },
  strict,
);
const TimelineSchema = Type.Object(
  {
    records: Type.Array(TimelineRecordSchema),
    stats: Type.Object(
      {
        eventCount: Type.Integer({ minimum: 0 }),
        recordCount: Type.Integer({ minimum: 0 }),
        modelSteps: Type.Integer({ minimum: 0 }),
        toolCalls: Type.Integer({ minimum: 0 }),
        failedToolCalls: Type.Integer({ minimum: 0 }),
        errors: Type.Integer({ minimum: 0 }),
        durationMs: Type.Optional(Type.Number({ minimum: 0 })),
      },
      strict,
    ),
  },
  strict,
);

function envelope(data: TSchema) {
  return Type.Object(
    { version: Type.Literal("v1"), requestId: Type.String(), data },
    { additionalProperties: false },
  );
}

const RunPageEnvelope = envelope(
  Type.Object(
    {
      items: Type.Array(RunSummarySchema),
      nextCursor: Type.Optional(Type.String()),
      contentAccess: Type.Boolean(),
      archivedHidden: Type.Optional(Type.Boolean()),
      qualityCoverage: Type.Optional(
        Type.Object(
          {
            judged: Type.Integer({ minimum: 0 }),
            unjudged: Type.Integer({ minimum: 0 }),
          },
          strict,
        ),
      ),
    },
    strict,
  ),
);
const detailProperties = {
  run: RunRecordSchema,
  attemptId: Type.Optional(Type.String()),
  timeline: TimelineSchema,
  contentAccess: Type.Boolean(),
  auditId: Type.Optional(Type.String()),
};
const RunDetailEnvelope = envelope(Type.Object(detailProperties, strict));
const RunContentEnvelope = envelope(
  Type.Object({ ...detailProperties, auditId: Type.String() }, strict),
);
const RunTrajectoryEnvelope = envelope(
  Type.Object(
    {
      events: Type.Array(Type.Object({}, { additionalProperties: true })),
      bytes: Type.Integer({ minimum: 0 }),
      hasMore: Type.Boolean(),
      nextCursor: Type.Optional(Type.String()),
    },
    strict,
  ),
);

function responses(success: TSchema) {
  return {
    200: success,
    400: ErrorEnvelopeSchema,
    401: ErrorEnvelopeSchema,
    403: ErrorEnvelopeSchema,
    404: ErrorEnvelopeSchema,
    500: ErrorEnvelopeSchema,
    503: ErrorEnvelopeSchema,
  };
}

export type RunExplorerRouteService = Pick<
  RunExplorerService,
  | "listRuns"
  | "getRunDetail"
  | "readRunContent"
  | "readTrajectory"
  | "listArtifacts"
  | "downloadArtifact"
>;

interface RunListQuery extends RunScreeningFilters {
  readonly tenantId?: string;
  readonly status?: RunExplorerStatus;
  readonly createdFrom?: string;
  readonly createdTo?: string;
  readonly agentDefinitionId?: string;
  readonly agentRevisionId?: string;
  readonly origin?: RunExplorerOrigin;
  readonly search?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

/**
 * 注册后台 Run 浏览器路由。列表筛选放在请求体中，避免关键词进入 URL 日志。
 */
export function registerRunExplorerRoutes(
  app: FastifyInstance,
  runs: RunExplorerRouteService,
  helpers: {
    readonly actor: (request: FastifyRequest) => Promise<string>;
    readonly success: (request: FastifyRequest, data: unknown) => unknown;
    readonly cliAccess?: (request: FastifyRequest) => Promise<CliRunAccess | undefined>;
    readonly userApp?: true;
  },
): void {
  const base = helpers.userApp ? "/v1/admin/control/user-app-runs" : "/v1/admin/control/runs";
  app.post<{ Body: RunListQuery }>(
    base,
    { schema: { body: RunListQuerySchema, response: responses(RunPageEnvelope) } },
    async (request) =>
      helpers.success(
        request,
        await runs.listRuns(
          await helpers.actor(request),
          request.body,
          await helpers.cliAccess?.(request),
        ),
      ),
  );
  app.get<{
    Params: { readonly tenantId: string; readonly runId: string };
    Querystring: { readonly attemptId?: string };
  }>(
    `${base}/:tenantId/:runId`,
    {
      schema: {
        params: RunPathSchema,
        querystring: RunDetailQuerySchema,
        response: responses(RunDetailEnvelope),
      },
    },
    async (request) =>
      helpers.success(
        request,
        await runs.getRunDetail(
          await helpers.actor(request),
          request.params.tenantId,
          request.params.runId,
          request.query.attemptId,
          await helpers.cliAccess?.(request),
        ),
      ),
  );
  app.get<{
    Params: { readonly tenantId: string; readonly runId: string };
    Querystring: { readonly attemptId?: string };
  }>(
    `${base}/:tenantId/:runId/content`,
    {
      schema: {
        params: RunPathSchema,
        querystring: RunDetailQuerySchema,
        response: responses(RunContentEnvelope),
      },
    },
    async (request) =>
      helpers.success(
        request,
        await runs.readRunContent(
          await helpers.actor(request),
          request.params.tenantId,
          request.params.runId,
          request.query.attemptId,
          await helpers.cliAccess?.(request),
        ),
      ),
  );
  app.get<{
    Params: { readonly tenantId: string; readonly runId: string };
    Querystring: { readonly attemptId: string; readonly cursor?: string };
  }>(
    `${base}/:tenantId/:runId/trajectory`,
    {
      schema: {
        params: RunPathSchema,
        querystring: RunTrajectoryQuerySchema,
        response: responses(RunTrajectoryEnvelope),
      },
    },
    async (request) =>
      helpers.success(
        request,
        await runs.readTrajectory(
          await helpers.actor(request),
          request.params.tenantId,
          request.params.runId,
          request.query.attemptId,
          request.query.cursor,
          await helpers.cliAccess?.(request),
        ),
      ),
  );
  if (!helpers.userApp) {
    const artifactsPath = `${base}/:tenantId/:runId/artifacts`;
    const artifactParams = Type.Object(
      { ...RunPathSchema.properties, artifactId: IdentifierSchema },
      strict,
    );
    app.get<{ Params: { tenantId: string; runId: string } }>(
      artifactsPath,
      {
        schema: {
          params: RunPathSchema,
          response: responses(
            envelope(
              Type.Object(
                {
                  items: Type.Array(
                    Type.Object(
                      {
                        id: IdentifierSchema,
                        name: Type.String(),
                        sizeBytes: Type.Integer({ minimum: 0 }),
                      },
                      strict,
                    ),
                  ),
                },
                strict,
              ),
            ),
          ),
        },
      },
      async (request) => {
        const actor = await helpers.actor(request);
        const { tenantId, runId } = request.params;
        const cliAccess = await helpers.cliAccess?.(request);
        return helpers.success(
          request,
          await runs.listArtifacts(actor, tenantId, runId, cliAccess),
        );
      },
    );
    app.get<{ Params: { tenantId: string; runId: string; artifactId: string } }>(
      `${artifactsPath}/:artifactId/download`,
      {
        schema: {
          params: artifactParams,
          response: {
            400: ErrorEnvelopeSchema,
            401: ErrorEnvelopeSchema,
            403: ErrorEnvelopeSchema,
            404: ErrorEnvelopeSchema,
            500: ErrorEnvelopeSchema,
            503: ErrorEnvelopeSchema,
          },
        },
      },
      async (request, reply) => {
        const actor = await helpers.actor(request);
        const { tenantId, runId, artifactId } = request.params;
        const cliAccess = await helpers.cliAccess?.(request);
        const { bytes, sizeBytes, sha256 } = await runs.downloadArtifact(
          actor,
          tenantId,
          runId,
          artifactId,
          cliAccess,
        );
        return reply
          .type("application/octet-stream")
          .header("x-content-type-options", "nosniff")
          .header("content-disposition", "attachment")
          .header("content-length", sizeBytes)
          .header("content-digest", `sha-256=:${Buffer.from(sha256, "hex").toString("base64")}:`)
          .send(Buffer.from(bytes));
      },
    );
  }
}
