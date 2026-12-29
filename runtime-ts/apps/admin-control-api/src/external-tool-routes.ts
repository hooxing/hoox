import {
  type HttpToolAdminService,
  type ExternalToolAdminService,
  ExternalToolAdminError,
} from "@hoox/admin-control";
import type { AuthPrincipal } from "@hoox/identity/auth";
import {
  adminOperations,
  type AdminCreateHttpDraft,
  AdminCreateHttpDraftSchema,
  AdminUpdateHttpDraftSchema,
  AdminHttpDraftDtoSchema,
  AdminHttpOverviewSchema,
  type AdminHttpTrial,
  AdminHttpTrialSchema,
  AdminHttpTrialResultSchema,
  type AdminCreateMcpDraft,
  AdminCreateMcpDraftSchema,
  CliCreateMcpDraftSchema,
  AdminExternalToolBatchDtoSchema,
  type AdminExternalToolGeneration,
  AdminExternalToolGenerationSchema,
  AdminExternalToolOverviewSchema,
  type AdminHttpToolPreviewRequest,
  AdminHttpToolPreviewRequestSchema,
  AdminHttpToolPreviewSchema,
  AdminMcpDraftDtoSchema,
  AdminMcpProbeReportSchema,
  type AdminRevokeExternalToolBatch,
  AdminRevokeExternalToolBatchSchema,
  type AdminSetMcpDraftCredential,
  AdminSetMcpDraftCredentialSchema,
  type AdminUpdateMcpDraft,
  AdminUpdateMcpDraftSchema,
  IdSchema,
  successEnvelopeSchema,
} from "@hoox/protocol";
import { type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { FastifyInstance, FastifyRequest, FastifySchemaCompiler } from "fastify";

export const EXTERNAL_TOOL_ROUTE_PREFIX = "/v1/admin/control/external-tools";
const base = EXTERNAL_TOOL_ROUTE_PREFIX;
// DNS 和远端交互最多 120 秒，另留一分钟给鉴权、数据库事务与审计。
const probeHandlerTimeout = 180_000;
const probeTimeoutOptions = {
  handlerTimeout: probeHandlerTimeout,
  onRequest: async (request: FastifyRequest) => {
    request.raw.socket?.setTimeout?.(probeHandlerTimeout);
  },
};
const strict = { additionalProperties: false } as const;
const draftPath = Type.Object({ draftId: IdSchema }, strict);
const batchPath = Type.Object({ batchId: IdSchema }, strict);
const strictValidator: FastifySchemaCompiler<unknown> =
  ({ schema }) =>
  (data) =>
    Value.Check(schema as TSchema, data) || { error: new TypeError("外部工具请求字段不符合要求") };
type DraftPath = { draftId: string };
type BatchPath = { batchId: string };

/** 路由只做协议校验与装配；授权、幂等、generation 与审计由服务与仓储在事务内完成。 */
export function registerExternalToolRoutes(
  app: FastifyInstance,
  service: ExternalToolAdminService,
  helpers: {
    httpTools?: HttpToolAdminService | undefined;
    principal: (request: FastifyRequest) => Promise<AuthPrincipal>;
    success: (request: FastifyRequest, data: unknown) => unknown;
    requireJson: (request: FastifyRequest) => void;
    idempotencyKey: (request: FastifyRequest) => string;
    responseSchemas: (schema: object) => object;
    isCliRequest?: (request: FastifyRequest) => boolean;
    adminWebUrl: string;
  },
): void {
  const { principal, success, requireJson, idempotencyKey, responseSchemas } = helpers;
  const actor = async (request: FastifyRequest) => (await principal(request)).userId;
  const response = (schema: TSchema) => responseSchemas(successEnvelopeSchema(schema));
  const json = (schema: TSchema) => async (request: FastifyRequest) => {
    requireJson(request);
    // 不接受 AJV 隐式转换，例如把错误的凭据类型解释为清除凭据。
    if (!Value.Check(schema, request.body)) throw new TypeError("外部工具请求字段不符合要求");
  };
  const command = async (request: FastifyRequest) => ({
    actorUserId: await actor(request),
    idempotencyKey: idempotencyKey(request),
  });

  const withCredentialSetupUrl = <Draft extends { draftId: string; credentialConfigured: boolean }>(
    request: FastifyRequest,
    draft: Draft,
    page = "external-tools",
  ) =>
    helpers.isCliRequest?.(request) && !draft.credentialConfigured
      ? {
          ...draft,
          credentialSetupUrl: `${helpers.adminWebUrl}${page}?draft=${encodeURIComponent(draft.draftId)}`,
        }
      : draft;

  app.get(
    base,
    { schema: { response: response(AdminExternalToolOverviewSchema) } },
    async (request) => {
      const overview = await service.overview(
        await actor(request),
        helpers.isCliRequest?.(request),
      );
      return success(request, {
        ...overview,
        drafts: overview.drafts.map((draft) => withCredentialSetupUrl(request, draft)),
        ...(overview.httpDrafts && {
          httpDrafts: overview.httpDrafts.map((draft) =>
            withCredentialSetupUrl(request, draft, "external-tools/http"),
          ),
        }),
      });
    },
  );
  app.post<{ Body: AdminCreateMcpDraft }>(
    `${base}/mcp-drafts`,
    {
      preValidation: async (request) =>
        json(helpers.isCliRequest?.(request) ? CliCreateMcpDraftSchema : AdminCreateMcpDraftSchema)(
          request,
        ),
      schema: { body: AdminCreateMcpDraftSchema, response: response(AdminMcpDraftDtoSchema) },
    },
    async (request, reply) => {
      const draft = await service.createMcpDraft({ ...(await command(request)), ...request.body });
      return reply.code(201).send(success(request, withCredentialSetupUrl(request, draft)));
    },
  );
  app.put<{ Params: DraftPath; Body: AdminUpdateMcpDraft }>(
    `${base}/mcp-drafts/:draftId`,
    {
      preValidation: json(AdminUpdateMcpDraftSchema),
      schema: {
        params: draftPath,
        body: AdminUpdateMcpDraftSchema,
        response: response(AdminMcpDraftDtoSchema),
      },
    },
    async (request) => {
      const draft = await service.updateMcpDraft({
        ...(await command(request)),
        ...request.params,
        ...request.body,
      });
      return success(request, withCredentialSetupUrl(request, draft));
    },
  );
  app.put<{ Params: DraftPath; Body: AdminSetMcpDraftCredential }>(
    `${base}/mcp-drafts/:draftId/credential`,
    {
      preValidation: json(AdminSetMcpDraftCredentialSchema),
      schema: {
        params: draftPath,
        body: AdminSetMcpDraftCredentialSchema,
        response: response(AdminMcpDraftDtoSchema),
      },
    },
    async (request) =>
      success(
        request,
        await service.setDraftCredential({
          ...(await command(request)),
          ...request.params,
          ...request.body,
        }),
      ),
  );
  app.post<{ Params: DraftPath; Body: AdminExternalToolGeneration }>(
    `${base}/mcp-drafts/:draftId/probe`,
    {
      ...probeTimeoutOptions,
      preValidation: json(AdminExternalToolGenerationSchema),
      schema: {
        params: draftPath,
        body: AdminExternalToolGenerationSchema,
        response: response(AdminMcpProbeReportSchema),
      },
    },
    async (request) =>
      success(
        request,
        await service.probe({
          actorUserId: await actor(request),
          ...request.params,
          ...request.body,
        }),
      ),
  );
  app.post<{ Params: DraftPath; Body: AdminExternalToolGeneration }>(
    `${base}/mcp-drafts/:draftId/publish`,
    {
      ...probeTimeoutOptions,
      preValidation: json(AdminExternalToolGenerationSchema),
      schema: {
        params: draftPath,
        body: AdminExternalToolGenerationSchema,
        response: response(AdminExternalToolBatchDtoSchema),
      },
    },
    async (request, reply) =>
      reply.code(201).send(
        success(
          request,
          await service.publish({
            ...(await command(request)),
            ...request.params,
            ...request.body,
          }),
        ),
      ),
  );
  app.post<{ Params: BatchPath; Body: AdminRevokeExternalToolBatch }>(
    `${base}/batches/:batchId/revoke`,
    {
      preValidation: json(AdminRevokeExternalToolBatchSchema),
      schema: {
        params: batchPath,
        body: AdminRevokeExternalToolBatchSchema,
        response: response(AdminExternalToolBatchDtoSchema),
      },
    },
    async (request) => {
      const identity = await principal(request);
      return success(
        request,
        await service.revokeBatch({
          actorUserId: identity.userId,
          idempotencyKey: idempotencyKey(request),
          adminSession: identity.adminSession === true,
          ...request.params,
          ...request.body,
        }),
      );
    },
  );
  app.post<{ Body: AdminHttpToolPreviewRequest }>(
    `${base}/http/preview`,
    {
      preValidation: json(AdminHttpToolPreviewRequestSchema),
      schema: {
        body: AdminHttpToolPreviewRequestSchema,
        response: response(AdminHttpToolPreviewSchema),
      },
    },
    async (request) =>
      success(request, await service.previewHttpTool(await actor(request), request.body)),
  );
  const http = helpers.httpTools;
  if (!http) return;
  const browserActor = async (request: FastifyRequest) => {
    const identity = await principal(request);
    if (!identity.adminSession)
      throw new ExternalToolAdminError("NOT_AUTHORIZED", "请在后台网页管理 HTTP 工具");
    return identity.userId;
  };
  const browserCommand = async (request: FastifyRequest) => ({
    actorUserId: await browserActor(request),
    idempotencyKey: idempotencyKey(request),
  });
  const httpDraftCommand = async (request: FastifyRequest) => {
    const identity = await principal(request);
    if (
      !identity.adminSession &&
      !(
        helpers.isCliRequest?.(request) &&
        identity.adminAccessToken?.delegatedScopes?.includes(
          adminOperations.createHttpToolDraft.permission,
        )
      )
    )
      throw new ExternalToolAdminError("NOT_AUTHORIZED", "请在后台网页管理 HTTP 工具");
    return { actorUserId: identity.userId, idempotencyKey: idempotencyKey(request) };
  };
  const httpJson = {
    validatorCompiler: strictValidator,
    preValidation: async (request: FastifyRequest) => requireJson(request),
  };
  const draft = adminOperations.updateHttpToolDraft.path;
  app.get(
    `${base}/http`,
    { schema: { response: response(AdminHttpOverviewSchema) } },
    async (request) => success(request, await http.overview(await browserActor(request))),
  );
  app.post<{ Body: AdminCreateHttpDraft }>(
    adminOperations.createHttpToolDraft.path,
    {
      ...httpJson,
      schema: { body: AdminCreateHttpDraftSchema, response: response(AdminHttpDraftDtoSchema) },
    },
    async (request, reply) => {
      const saved = await http.save(
        { ...(await httpDraftCommand(request)), ...request.body },
        true,
      );
      return reply
        .code(201)
        .send(success(request, withCredentialSetupUrl(request, saved, "external-tools/http")));
    },
  );
  app.put<{ Params: DraftPath; Body: Omit<AdminCreateHttpDraft, "draftId"> }>(
    draft,
    {
      ...httpJson,
      schema: {
        params: draftPath,
        body: AdminUpdateHttpDraftSchema,
        response: response(AdminHttpDraftDtoSchema),
      },
    },
    async (request) => {
      const saved = await http.save(
        { ...(await httpDraftCommand(request)), ...request.params, ...request.body },
        false,
      );
      return success(request, withCredentialSetupUrl(request, saved, "external-tools/http"));
    },
  );
  app.put<{ Params: DraftPath; Body: AdminSetMcpDraftCredential }>(
    `${draft}/credential`,
    {
      ...httpJson,
      schema: {
        params: draftPath,
        body: AdminSetMcpDraftCredentialSchema,
        response: response(AdminHttpDraftDtoSchema),
      },
    },
    async (request) =>
      success(
        request,
        await http.credential({
          ...(await browserCommand(request)),
          ...request.params,
          ...request.body,
        }),
      ),
  );
  app.post<{ Params: DraftPath; Body: AdminHttpTrial }>(
    `${draft}/test`,
    {
      ...probeTimeoutOptions,
      ...httpJson,
      schema: {
        params: draftPath,
        body: AdminHttpTrialSchema,
        response: response(AdminHttpTrialResultSchema),
      },
    },
    async (request) =>
      success(
        request,
        await http.trial({
          ...(await browserCommand(request)),
          ...request.params,
          ...request.body,
        }),
      ),
  );
  app.post<{ Params: DraftPath; Body: AdminExternalToolGeneration }>(
    adminOperations.publishHttpToolDraft.path,
    {
      ...probeTimeoutOptions,
      ...httpJson,
      schema: {
        params: draftPath,
        body: AdminExternalToolGenerationSchema,
        response: response(AdminExternalToolBatchDtoSchema),
      },
    },
    async (request, reply) =>
      reply.code(201).send(
        success(
          request,
          await http.publish({
            ...(await httpDraftCommand(request)),
            ...request.params,
            ...request.body,
          }),
        ),
      ),
  );
}
