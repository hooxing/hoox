import {
  EvaluationReviewerModelOptionsSchema,
  EvaluationComparisonSchema,
  EvaluationImportCaseRequestSchema,
  EvaluationImportCaseResultSchema,
  EvaluationImportPreviewRequestSchema,
  EvaluationImportPreviewSchema,
  EvaluationImportSourceRunPageSchema,
  EvaluationImportSourceRunsQuerySchema,
  EvaluationImportTurnListSchema,
  EvaluationRunDetailSchema,
  EvaluationRunRequestSchema,
  EvaluationRunSummarySchema,
  EvaluationSuiteSchema,
  IdSchema,
  successEnvelopeSchema,
  type EvaluationComparison,
  type EvaluationImportCaseRequest,
  type EvaluationImportCaseResult,
  type EvaluationImportPreview,
  type EvaluationImportPreviewRequest,
  type EvaluationImportSourceRunPage,
  type EvaluationImportSourceRunsQuery,
  type EvaluationImportTurnItem,
  type EvaluationRunDetail,
  type EvaluationRunRequest,
  type EvaluationRunSummary,
  type EvaluationSuite,
  type EvaluationReviewerModelOptions,
} from "@hoox/protocol";
import type { TSchema } from "@sinclair/typebox";
import { Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";

const base = "/v1/admin/control/agent-definitions/:definitionId/evaluations";
const path = Type.Object({ definitionId: IdSchema }, { additionalProperties: false });
const evaluationSuitePath = Type.Object(
  { definitionId: IdSchema, suiteId: IdSchema },
  { additionalProperties: false },
);
const evaluationRunPath = Type.Object(
  { definitionId: IdSchema, runId: IdSchema },
  { additionalProperties: false },
);
const importThreadPath = Type.Object(
  { definitionId: IdSchema, tenantId: IdSchema, threadId: IdSchema },
  { additionalProperties: false },
);
const caseAttachmentPath = Type.Object(
  { definitionId: IdSchema, suiteId: IdSchema, caseId: IdSchema, copyId: IdSchema },
  { additionalProperties: false },
);
const compareQuery = Type.Object(
  { leftRunId: IdSchema, rightRunId: IdSchema },
  { additionalProperties: false },
);
export interface EvaluationAdminPort {
  listReviewerModels(actorUserId: string): Promise<EvaluationReviewerModelOptions>;
  listSuites(actorUserId: string, definitionId: string): Promise<readonly EvaluationSuite[]>;
  saveSuite(actorUserId: string, suite: EvaluationSuite): Promise<void>;
  deleteSuite(actorUserId: string, definitionId: string, suiteId: string): Promise<boolean>;
  checkImportContentAccess(actorUserId: string): Promise<{ readonly contentAccess: boolean }>;
  searchImportSourceRuns(
    actorUserId: string,
    query: EvaluationImportSourceRunsQuery,
  ): Promise<EvaluationImportSourceRunPage>;
  listImportThreadTurns(
    actorUserId: string,
    tenantId: string,
    threadId: string,
  ): Promise<readonly EvaluationImportTurnItem[] | undefined>;
  previewImportSourceRun(
    actorUserId: string,
    input: {
      readonly tenantId: string;
      readonly runId: string;
      readonly includeAssistantReply: boolean;
      readonly textOnly?: boolean;
    },
  ): Promise<EvaluationImportPreview | undefined>;
  importCaseFromRun(
    actorUserId: string,
    definitionId: string,
    suiteId: string,
    input: EvaluationImportCaseRequest,
  ): Promise<EvaluationImportCaseResult | undefined>;
  readProtectedAttachmentContent(
    actorUserId: string,
    input: {
      readonly definitionId: string;
      readonly suiteId: string;
      readonly caseId: string;
      readonly copyId: string;
    },
  ): Promise<
    | {
        readonly name: string;
        readonly mediaType: string;
        readonly sizeBytes: number;
        readonly body: Uint8Array;
      }
    | undefined
  >;
  startRun(
    actorUserId: string,
    input: EvaluationRunRequest & { readonly definitionId: string; readonly suiteId: string },
  ): Promise<EvaluationRunSummary | undefined>;
  listRuns(actorUserId: string, definitionId: string): Promise<readonly EvaluationRunSummary[]>;
  readRun(actorUserId: string, runId: string): Promise<EvaluationRunDetail | undefined>;
  cancelRun(actorUserId: string, definitionId: string, runId: string): Promise<boolean | undefined>;
  compareRuns(
    actorUserId: string,
    leftRunId: string,
    rightRunId: string,
  ): Promise<EvaluationComparison | undefined>;
}

export function registerEvaluationRoutes(
  app: FastifyInstance,
  evaluations: EvaluationAdminPort,
  helpers: {
    actor(request: FastifyRequest): Promise<string>;
    success(request: FastifyRequest, data: unknown): unknown;
    requireJson(request: FastifyRequest): void;
    responseSchemas(schema: object): object;
    notFound(): never;
  },
): void {
  const response = (schema: TSchema) => helpers.responseSchemas(successEnvelopeSchema(schema));
  app.get(
    `${base}/reviewer-models`,
    { schema: { params: path, response: response(EvaluationReviewerModelOptionsSchema) } },
    async (request) =>
      helpers.success(request, await evaluations.listReviewerModels(await helpers.actor(request))),
  );
  app.get<{ Params: { definitionId: string } }>(
    base,
    {
      schema: { params: path, response: response(Type.Array(EvaluationSuiteSchema)) },
    },
    async (request) =>
      helpers.success(
        request,
        await evaluations.listSuites(await helpers.actor(request), request.params.definitionId),
      ),
  );
  app.put<{ Params: { definitionId: string }; Body: EvaluationSuite }>(
    base,
    {
      preValidation: async (request) => {
        helpers.requireJson(request);
      },
      schema: { params: path, body: EvaluationSuiteSchema, response: response(Type.Null()) },
    },
    async (request, reply) => {
      if (request.body.definitionId !== request.params.definitionId) return helpers.notFound();
      await evaluations.saveSuite(await helpers.actor(request), request.body);
      return reply.send(helpers.success(request, null));
    },
  );
  app.delete<{ Params: { definitionId: string; suiteId: string } }>(
    `${base}/:suiteId`,
    {
      schema: { params: evaluationSuitePath, response: response(Type.Null()) },
    },
    async (request) => {
      const deleted = await evaluations.deleteSuite(
        await helpers.actor(request),
        request.params.definitionId,
        request.params.suiteId,
      );
      if (!deleted) return helpers.notFound();
      return helpers.success(request, null);
    },
  );
  app.post<{
    Params: { definitionId: string; suiteId: string };
    Body: EvaluationRunRequest;
  }>(
    `${base}/:suiteId/runs`,
    {
      preValidation: async (request) => helpers.requireJson(request),
      schema: {
        params: evaluationSuitePath,
        body: EvaluationRunRequestSchema,
        response: response(EvaluationRunSummarySchema),
      },
    },
    async (request) => {
      const started = await evaluations.startRun(await helpers.actor(request), {
        ...request.body,
        definitionId: request.params.definitionId,
        suiteId: request.params.suiteId,
      });
      if (!started) return helpers.notFound();
      return helpers.success(request, started);
    },
  );
  app.get<{ Params: { definitionId: string } }>(
    `${base}/runs`,
    {
      schema: { params: path, response: response(Type.Array(EvaluationRunSummarySchema)) },
    },
    async (request) =>
      helpers.success(
        request,
        await evaluations.listRuns(await helpers.actor(request), request.params.definitionId),
      ),
  );
  app.get<{ Params: { definitionId: string; runId: string } }>(
    `${base}/runs/:runId`,
    {
      schema: {
        params: evaluationRunPath,
        response: response(EvaluationRunDetailSchema),
      },
    },
    async (request) => {
      const result = await evaluations.readRun(await helpers.actor(request), request.params.runId);
      if (!result || result.run.definitionId !== request.params.definitionId)
        return helpers.notFound();
      return helpers.success(request, result);
    },
  );
  app.delete<{ Params: { definitionId: string; runId: string } }>(
    `${base}/runs/:runId`,
    {
      schema: { params: evaluationRunPath, response: response(Type.Boolean()) },
    },
    async (request) => {
      const cancelled = await evaluations.cancelRun(
        await helpers.actor(request),
        request.params.definitionId,
        request.params.runId,
      );
      if (cancelled === undefined) return helpers.notFound();
      return helpers.success(request, cancelled);
    },
  );
  app.get<{
    Params: { definitionId: string };
    Querystring: { leftRunId: string; rightRunId: string };
  }>(
    `${base}/compare`,
    {
      schema: {
        params: path,
        querystring: compareQuery,
        response: response(EvaluationComparisonSchema),
      },
    },
    async (request) => {
      const result = await evaluations.compareRuns(
        await helpers.actor(request),
        request.query.leftRunId,
        request.query.rightRunId,
      );
      if (
        !result ||
        result.left.definitionId !== request.params.definitionId ||
        result.right.definitionId !== request.params.definitionId
      )
        return helpers.notFound();
      return helpers.success(request, result);
    },
  );
  app.get<{ Params: { definitionId: string } }>(
    `${base}/import-sources/access`,
    {
      schema: {
        params: path,
        response: response(
          Type.Object({ contentAccess: Type.Boolean() }, { additionalProperties: false }),
        ),
      },
    },
    async (request) =>
      helpers.success(
        request,
        await evaluations.checkImportContentAccess(await helpers.actor(request)),
      ),
  );
  app.post<{ Params: { definitionId: string }; Body: EvaluationImportSourceRunsQuery }>(
    `${base}/import-sources/runs`,
    {
      preValidation: async (request) => helpers.requireJson(request),
      schema: {
        params: path,
        body: EvaluationImportSourceRunsQuerySchema,
        response: response(EvaluationImportSourceRunPageSchema),
      },
    },
    async (request) =>
      helpers.success(
        request,
        await evaluations.searchImportSourceRuns(await helpers.actor(request), request.body),
      ),
  );
  app.get<{ Params: { definitionId: string; tenantId: string; threadId: string } }>(
    `${base}/import-sources/threads/:tenantId/:threadId/turns`,
    {
      schema: {
        params: importThreadPath,
        response: response(EvaluationImportTurnListSchema),
      },
    },
    async (request) => {
      const items = await evaluations.listImportThreadTurns(
        await helpers.actor(request),
        request.params.tenantId,
        request.params.threadId,
      );
      if (!items) return helpers.notFound();
      return helpers.success(request, { items });
    },
  );
  app.post<{ Params: { definitionId: string }; Body: EvaluationImportPreviewRequest }>(
    `${base}/import-sources/preview`,
    {
      preValidation: async (request) => helpers.requireJson(request),
      schema: {
        params: path,
        body: EvaluationImportPreviewRequestSchema,
        response: response(EvaluationImportPreviewSchema),
      },
    },
    async (request) => {
      const result = await evaluations.previewImportSourceRun(await helpers.actor(request), {
        tenantId: request.body.tenantId,
        runId: request.body.runId,
        includeAssistantReply: request.body.includeAssistantReply ?? false,
        ...(request.body.textOnly === undefined ? {} : { textOnly: request.body.textOnly }),
      });
      if (!result) return helpers.notFound();
      return helpers.success(request, result);
    },
  );
  app.post<{
    Params: { definitionId: string; suiteId: string };
    Body: EvaluationImportCaseRequest;
  }>(
    `${base}/suites/:suiteId/import-case`,
    {
      preValidation: async (request) => helpers.requireJson(request),
      schema: {
        params: evaluationSuitePath,
        body: EvaluationImportCaseRequestSchema,
        response: response(EvaluationImportCaseResultSchema),
      },
    },
    async (request) => {
      const result = await evaluations.importCaseFromRun(
        await helpers.actor(request),
        request.params.definitionId,
        request.params.suiteId,
        request.body,
      );
      if (!result) return helpers.notFound();
      return helpers.success(request, result);
    },
  );
  app.get<{
    Params: { definitionId: string; suiteId: string; caseId: string; copyId: string };
  }>(
    `${base}/suites/:suiteId/cases/:caseId/attachments/:copyId/content`,
    {
      schema: { params: caseAttachmentPath },
    },
    async (request, reply) => {
      const file = await evaluations.readProtectedAttachmentContent(
        await helpers.actor(request),
        request.params,
      );
      if (!file) return helpers.notFound();
      return reply
        .header("cache-control", "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-disposition", "attachment")
        .type("application/octet-stream")
        .send(Buffer.from(file.body));
    },
  );
}
