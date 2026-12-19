import type { PgRunScreeningRepository } from "@hoox/persistence/admin";
import { createRequestHeaderGuards } from "@hoox/process-runtime";
import {
  adminRunScreeningPath,
  RunScreeningBatchPageSchema,
  RunScreeningBatchPathSchema,
  RunScreeningBatchSchema,
  RunScreeningDetailSchema,
  RunScreeningEstimateSchema,
  type RunScreeningPageQuery,
  RunScreeningPageQuerySchema,
  RunScreeningResultPageSchema,
  type RunScreeningReview,
  RunScreeningReviewSchema,
  RunScreeningRunPathSchema,
  type RunScreeningScope,
  RunScreeningScopeSchema,
  RunScreeningSettingsSchema,
  type RunScreeningSettingsWrite,
  RunScreeningSettingsWriteSchema,
  RunScreeningTenantPathSchema,
  type RunScreeningTrendQuery,
  RunScreeningTrendQuerySchema,
  RunScreeningTrendSchema,
  successEnvelopeSchema,
} from "@hoox/protocol";
import type { FastifyInstance, FastifyRequest } from "fastify";

export type RunScreeningRoutesPort = Pick<
  PgRunScreeningRepository,
  | "settings"
  | "trends"
  | "saveSettings"
  | "preview"
  | "launch"
  | "getBatch"
  | "listBatches"
  | "listResults"
  | "cancel"
  | "review"
>;

type Tenant = { tenantId: string };
type Batch = Tenant & { batchId: string };
type Run = Tenant & { runId: string };

export function registerRunScreeningRoutes(
  app: FastifyInstance,
  repository: RunScreeningRoutesPort,
  actor: (request: FastifyRequest) => Promise<string>,
  success: (request: FastifyRequest, data: unknown) => unknown,
  idempotency: ReturnType<typeof createRequestHeaderGuards>["requireIdempotencyKey"],
) {
  const base = adminRunScreeningPath;
  const tenant = `${base}/:tenantId`;
  const batch = `${tenant}/batches/:batchId`;
  const settingsSchema = {
    params: RunScreeningTenantPathSchema,
    response: { 200: successEnvelopeSchema(RunScreeningSettingsSchema) },
  };
  const batchSchema = {
    params: RunScreeningBatchPathSchema,
    response: { 200: successEnvelopeSchema(RunScreeningBatchSchema) },
  };
  app.get<{ Params: Tenant }>(
    `${tenant}/settings`,
    { schema: settingsSchema },
    async (request, reply) => {
      void reply.header("cache-control", "no-store");
      return success(
        request,
        await repository.settings(await actor(request), request.params.tenantId),
      );
    },
  );
  app.get<{ Params: Tenant; Querystring: RunScreeningTrendQuery }>(
    `${tenant}/trends`,
    {
      schema: {
        params: RunScreeningTenantPathSchema,
        querystring: RunScreeningTrendQuerySchema,
        response: { 200: successEnvelopeSchema(RunScreeningTrendSchema) },
      },
    },
    async (request, reply) => {
      void reply.header("cache-control", "no-store");
      return success(
        request,
        await repository.trends(await actor(request), request.params.tenantId, request.query),
      );
    },
  );
  app.put<{ Params: Tenant; Body: RunScreeningSettingsWrite }>(
    `${tenant}/settings`,
    {
      schema: { ...settingsSchema, body: RunScreeningSettingsWriteSchema },
    },
    async (request, reply) => {
      void reply.header("cache-control", "no-store");
      return success(
        request,
        await repository.saveSettings(await actor(request), request.params.tenantId, request.body),
      );
    },
  );
  app.post<{ Body: RunScreeningScope }>(
    `${base}/preview`,
    {
      schema: {
        body: RunScreeningScopeSchema,
        response: { 200: successEnvelopeSchema(RunScreeningEstimateSchema) },
      },
    },
    async (request) =>
      success(request, await repository.preview(await actor(request), request.body)),
  );
  app.post<{ Body: RunScreeningScope }>(
    base,
    {
      schema: {
        body: RunScreeningScopeSchema,
        response: { 202: successEnvelopeSchema(RunScreeningBatchSchema) },
      },
    },
    async (request, reply) => {
      const data = await repository.launch(
        await actor(request),
        request.body,
        idempotency(request),
      );
      return reply.status(202).send(success(request, data));
    },
  );
  app.get<{ Params: Tenant; Querystring: RunScreeningPageQuery }>(
    `${tenant}/batches`,
    {
      schema: {
        params: RunScreeningTenantPathSchema,
        querystring: RunScreeningPageQuerySchema,
        response: { 200: successEnvelopeSchema(RunScreeningBatchPageSchema) },
      },
    },
    async (request) =>
      success(
        request,
        await repository.listBatches(await actor(request), request.params.tenantId, request.query),
      ),
  );
  app.get<{ Params: Batch }>(batch, { schema: batchSchema }, async (request) =>
    success(
      request,
      await repository.getBatch(
        await actor(request),
        request.params.tenantId,
        request.params.batchId,
      ),
    ),
  );
  app.get<{ Params: Batch; Querystring: RunScreeningPageQuery }>(
    `${batch}/results`,
    {
      schema: {
        params: RunScreeningBatchPathSchema,
        querystring: RunScreeningPageQuerySchema,
        response: { 200: successEnvelopeSchema(RunScreeningResultPageSchema) },
      },
    },
    async (request) =>
      success(
        request,
        await repository.listResults(
          await actor(request),
          request.params.tenantId,
          request.params.batchId,
          request.query,
        ),
      ),
  );
  app.post<{ Params: Batch }>(`${batch}/cancel`, { schema: batchSchema }, async (request) =>
    success(
      request,
      await repository.cancel(
        await actor(request),
        request.params.tenantId,
        request.params.batchId,
      ),
    ),
  );
  app.patch<{ Params: Run; Body: RunScreeningReview }>(
    `${tenant}/runs/:runId`,
    {
      schema: {
        params: RunScreeningRunPathSchema,
        body: RunScreeningReviewSchema,
        response: { 200: successEnvelopeSchema(RunScreeningDetailSchema) },
      },
    },
    async (request) =>
      success(
        request,
        await repository.review(
          await actor(request),
          request.params.tenantId,
          request.params.runId,
          request.body,
        ),
      ),
  );
}
