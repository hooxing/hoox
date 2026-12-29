import { AdminControlServiceError, type CliRunAccess } from "@hoox/admin-control";
import type { PgRunScreeningRepository } from "@hoox/persistence/admin";
import type { createRequestHeaderGuards } from "@hoox/process-runtime";
import {
  adminRunScreeningPath,
  ErrorEnvelopeSchema,
  type RunScreeningBatchListQuery,
  RunScreeningBatchListQuerySchema,
  RunScreeningBatchPageSchema,
  RunScreeningBatchPathSchema,
  RunScreeningBatchSchema,
  RunScreeningDetailSchema,
  RunScreeningEstimateSchema,
  RunScreeningGroupEstimateSchema,
  type RunScreeningGroupLaunch,
  RunScreeningGroupLaunchSchema,
  RunScreeningGroupPageSchema,
  RunScreeningGroupPathSchema,
  RunScreeningGroupResultPageSchema,
  type RunScreeningGroupResultQuery,
  RunScreeningGroupResultQuerySchema,
  RunScreeningGroupSchema,
  type RunScreeningGroupScope,
  RunScreeningGroupScopeSchema,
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
  | "previewGroup"
  | "launchGroup"
  | "getGroup"
  | "listGroups"
  | "listGroupResults"
  | "cancelGroup"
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
  cliAccess?: (request: FastifyRequest) => Promise<CliRunAccess | undefined>,
  userApp = false,
) {
  const base = userApp ? "/v1/admin/control/user-app-screenings" : adminRunScreeningPath;
  const tenant = `${base}/:tenantId`;
  const batch = `${tenant}/batches/:batchId`;
  const settingsSchema = {
    response: { 200: successEnvelopeSchema(RunScreeningSettingsSchema) },
  };
  const batchSchema = {
    params: RunScreeningBatchPathSchema,
    response: { 200: successEnvelopeSchema(RunScreeningBatchSchema) },
  };
  // 平台配置与跨空间批次只接受浏览器会话，命令行凭据不能借此扩大读取范围。
  const browserActor = async (request: FastifyRequest) => {
    const userId = await actor(request);
    if (await cliAccess?.(request)) throw new AdminControlServiceError("NOT_AUTHORIZED");
    return userId;
  };
  if (!userApp) {
    registerGroupRoutes(app, repository, browserActor, success, idempotency);
    app.get(`${base}/settings`, { schema: settingsSchema }, async (request, reply) => {
      void reply.header("cache-control", "no-store");
      return success(request, await repository.settings(await browserActor(request)));
    });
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
          await repository.trends(
            await actor(request),
            request.params.tenantId,
            request.query,
            await cliAccess?.(request),
          ),
        );
      },
    );
    app.put<{ Body: RunScreeningSettingsWrite }>(
      `${base}/settings`,
      {
        schema: { ...settingsSchema, body: RunScreeningSettingsWriteSchema },
      },
      async (request, reply) => {
        void reply.header("cache-control", "no-store");
        return success(
          request,
          await repository.saveSettings(await browserActor(request), request.body),
        );
      },
    );
  }
  app.post<{ Body: RunScreeningScope }>(
    `${base}/preview`,
    {
      schema: {
        body: RunScreeningScopeSchema,
        response: {
          200: successEnvelopeSchema(RunScreeningEstimateSchema),
          400: ErrorEnvelopeSchema,
        },
      },
    },
    async (request) =>
      success(
        request,
        await repository.preview(await actor(request), request.body, await cliAccess?.(request)),
      ),
  );
  app.post<{ Body: RunScreeningScope }>(
    base,
    {
      schema: {
        body: RunScreeningScopeSchema,
        response: { 202: successEnvelopeSchema(RunScreeningBatchSchema), 400: ErrorEnvelopeSchema },
      },
    },
    async (request, reply) => {
      const data = await repository.launch(
        await actor(request),
        request.body,
        idempotency(request),
        await cliAccess?.(request),
      );
      return reply.status(202).send(success(request, data));
    },
  );
  if (!userApp)
    app.get<{ Params: Tenant; Querystring: RunScreeningBatchListQuery }>(
      `${tenant}/batches`,
      {
        schema: {
          params: RunScreeningTenantPathSchema,
          querystring: RunScreeningBatchListQuerySchema,
          response: { 200: successEnvelopeSchema(RunScreeningBatchPageSchema) },
        },
      },
      async (request) =>
        success(
          request,
          await repository.listBatches(
            await actor(request),
            request.params.tenantId,
            request.query,
          ),
        ),
    );
  app.get<{ Params: Batch }>(batch, { schema: batchSchema }, async (request) =>
    success(
      request,
      await repository.getBatch(
        await actor(request),
        request.params.tenantId,
        request.params.batchId,
        await cliAccess?.(request),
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
          await cliAccess?.(request),
        ),
      ),
  );
  if (userApp) return;
  app.post<{ Params: Batch }>(`${batch}/cancel`, { schema: batchSchema }, async (request) =>
    success(
      request,
      await repository.cancel(
        await actor(request),
        request.params.tenantId,
        request.params.batchId,
        await cliAccess?.(request),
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

function registerGroupRoutes(
  app: FastifyInstance,
  repository: RunScreeningRoutesPort,
  actor: (request: FastifyRequest) => Promise<string>,
  success: (request: FastifyRequest, data: unknown) => unknown,
  idempotency: ReturnType<typeof createRequestHeaderGuards>["requireIdempotencyKey"],
) {
  const groups = `${adminRunScreeningPath}/groups`;
  const group = `${groups}/:groupId`;
  type Group = { groupId: string };
  const groupSchema = {
    params: RunScreeningGroupPathSchema,
    response: { 200: successEnvelopeSchema(RunScreeningGroupSchema) },
  };
  app.post<{ Body: RunScreeningGroupScope }>(
    `${groups}/preview`,
    {
      schema: {
        body: RunScreeningGroupScopeSchema,
        response: {
          200: successEnvelopeSchema(RunScreeningGroupEstimateSchema),
          400: ErrorEnvelopeSchema,
        },
      },
    },
    async (request) =>
      success(request, await repository.previewGroup(await actor(request), request.body)),
  );
  app.post<{ Body: RunScreeningGroupLaunch }>(
    groups,
    {
      schema: {
        body: RunScreeningGroupLaunchSchema,
        response: { 202: successEnvelopeSchema(RunScreeningGroupSchema), 400: ErrorEnvelopeSchema },
      },
    },
    async (request, reply) => {
      const data = await repository.launchGroup(
        await actor(request),
        request.body,
        idempotency(request),
      );
      return reply.status(202).send(success(request, data));
    },
  );
  app.get<{ Querystring: RunScreeningBatchListQuery }>(
    groups,
    {
      schema: {
        querystring: RunScreeningBatchListQuerySchema,
        response: { 200: successEnvelopeSchema(RunScreeningGroupPageSchema) },
      },
    },
    async (request) =>
      success(request, await repository.listGroups(await actor(request), request.query)),
  );
  app.get<{ Params: Group }>(group, { schema: groupSchema }, async (request) =>
    success(request, await repository.getGroup(await actor(request), request.params.groupId)),
  );
  app.get<{ Params: Group; Querystring: RunScreeningGroupResultQuery }>(
    `${group}/results`,
    {
      schema: {
        params: RunScreeningGroupPathSchema,
        querystring: RunScreeningGroupResultQuerySchema,
        response: { 200: successEnvelopeSchema(RunScreeningGroupResultPageSchema) },
      },
    },
    async (request) =>
      success(
        request,
        await repository.listGroupResults(
          await actor(request),
          request.params.groupId,
          request.query,
        ),
      ),
  );
  app.post<{ Params: Group }>(`${group}/cancel`, { schema: groupSchema }, async (request) =>
    success(request, await repository.cancelGroup(await actor(request), request.params.groupId)),
  );
}
