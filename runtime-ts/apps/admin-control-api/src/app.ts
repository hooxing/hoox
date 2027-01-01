import { randomUUID } from "node:crypto";
import {
  type AdminControlService,
  AdminControlServiceError,
  type BrandingAdminPort,
  BrandingError,
  type ControlMutationContext,
  EvaluationRedesignError,
  ExternalToolAdminError,
  type ExternalToolAdminService,
  type HttpToolAdminService,
  type ControlRevision,
  type MemoryProviderConfiguration,
  type ModelProviderConfiguration,
  RunExplorerError,
  SandboxConfigurationValidationError,
  type SandboxControlServicePort,
} from "@hoox/admin-control";
import { DomainError, digestCanonical } from "@hoox/domain";
import type { AuthContextResolver } from "@hoox/identity/auth";
import type { PgAdminWebToolsConfigurationRepository } from "@hoox/persistence/admin";
import {
  AdminAccessTokenQuotaError,
  type AdminAccessTokenScope,
  AgentDefinitionAccessError,
  type AgentDefinitionAdminRepositoryPort,
  AgentDefinitionValidationError,
  IntegrationAdminError,
  type PgAdminAccessTokenRepository,
  type PgRuntimeConfigTransfer,
  type PgUserAppFeatureSettingsRepository,
  type PgUserAppRepository,
  UserAppFeatureSettingsError,
  UserAppSettingsError,
} from "@hoox/persistence/admin";
import {
  GenerationConflictError,
  PersistenceError,
  TransactionCommitUnknownError,
} from "@hoox/persistence/postgres";
import {
  beijingPinoTimestamp,
  createRequestHeaderGuards,
  FASTIFY_LOG_REDACT_PATHS,
  redactProbeMessage,
} from "@hoox/process-runtime";
import {
  AdminControlOverviewSuccessEnvelopeSchema,
  adminOperations,
  IdSchema,
  RUNTIME_CONFIG_MAX_BYTES,
  RuntimeConfigExportEnvelope,
  RuntimeConfigFileSchema,
  RuntimeConfigImportSchema,
  RuntimeConfigPreviewEnvelope,
  type RuntimeConfigImport,
  AdminUserAppFeatureSettingsSuccessEnvelopeSchema,
  AdminUserAppSuccessEnvelopeSchema,
  AgentConfigurationError,
  type AgentMetricsQueryDto,
  AgentMetricsQueryDtoSchema,
  AgentMetricsSuccessEnvelopeSchema,
  CliDelegatedScopesSchema,
  type CliModelDraftRequest,
  CliModelDraftRequestSchema,
  CliModelDraftSuccessEnvelopeSchema,
  type CliUserAppBindingRequest,
  CliUserAppBindingRequestSchema,
  CliUserAppBindingSuccessEnvelopeSchema,
  type ModelUsageQueryDto,
  ModelUsageQueryDtoSchema,
  ModelUsageSuccessEnvelopeSchema,
  ControlAuditListSuccessEnvelopeSchema,
  type ControlRevisionPath,
  ControlRevisionPathSchema,
  createErrorEnvelope,
  createSuccessEnvelope,
  successEnvelopeSchema,
  type DiscoverModelProviderModelsRequest,
  DiscoverModelProviderModelsRequestSchema,
  DiscoverModelProviderModelsSuccessEnvelopeSchema,
  ErrorEnvelopeSchema,
  IdentityAdminConfigurationSuccessEnvelopeSchema,
  MemoryProviderRevisionListSuccessEnvelopeSchema,
  MemoryProviderRevisionSuccessEnvelopeSchema,
  type ModelProviderControlRevisionRequest,
  ModelProviderControlRevisionRequestSchema,
  ModelProviderRevisionListSuccessEnvelopeSchema,
  ModelProviderRevisionSuccessEnvelopeSchema,
  normalizeRuntimeToolSelection,
  PiModelCatalogModelListSuccessEnvelopeSchema,
  PiModelCatalogProviderListSuccessEnvelopeSchema,
  PlatformUserPageSuccessEnvelopeSchema,
  type PlatformUserPath,
  PlatformUserPathSchema,
  PlatformUserQuerySchema,
  PlatformUserSummarySuccessEnvelopeSchema,
  type ProbeControlRevisionRequest,
  ProbeControlRevisionRequestSchema,
  type PublishControlRevisionRequest,
  PublishControlRevisionRequestSchema,
  type PublishSandboxRoutingRequest,
  PublishSandboxRoutingRequestSchema,
  RuntimeSettingsRevisionListSuccessEnvelopeSchema,
  RuntimeSettingsRevisionSuccessEnvelopeSchema,
  SandboxControlSuccessSchema,
  SandboxProbeSuccessSchema,
  type SandboxProfilePath,
  SandboxProfilePathSchema,
  SandboxProfileSuccessSchema,
  type SaveBrandingRequest,
  SaveBrandingRequestSchema,
  type SaveMemoryProviderConfigurationRequest,
  SaveMemoryProviderConfigurationRequestSchema,
  type SaveModelProviderConfigurationRequest,
  SaveModelProviderConfigurationRequestSchema,
  type SaveRuntimeSettingsConfigurationRequest,
  SaveRuntimeSettingsConfigurationRequestSchema,
  type SaveSandboxProfileRequest,
  SaveSandboxProfileRequestSchema,
  type SaveUserAppFeatureSettingsRequest,
  SaveUserAppFeatureSettingsRequestSchema,
  type SaveUserAppRequest,
  SaveUserAppRequestSchema,
  type SaveWebToolsConfiguration,
  SaveWebToolsConfigurationSchema,
  type TeamCreatorSearchQuery,
  TeamCreatorSearchQuerySchema,
  TeamCreatorSearchSuccessEnvelopeSchema,
  type TestWebProvider,
  TestWebProviderEnvelopeSchema,
  TestWebProviderSchema,
  type UpdateIdentityAdminConfigurationRequest,
  UpdateIdentityAdminConfigurationRequestSchema,
  type UpdatePlatformUserStatusRequest,
  UpdatePlatformUserStatusRequestSchema,
  WebToolsConfigurationEnvelopeSchema,
} from "@hoox/protocol";
import type { SkillPublicationService } from "@hoox/skill";
import {
  registerSkillAdminApiRoutes,
  type SkillAdminApiRouteDependencies,
} from "@hoox/skill-admin-api";
import { type WebProviderClient, WebToolError } from "@hoox/tool-router";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  LogController,
  type onRouteHookHandler,
} from "fastify";
import { invalidRequestFields } from "./validation-fields.js";
import { AdminControlApiFailure, type FailureKind } from "./admin-control-api-failure.js";
import { registerAgentDefinitionRoutes } from "./agent-definition-routes.js";
import {
  type IndependentEvaluationAdminPort,
  registerEvaluationRedesignRoutes,
} from "./evaluation-redesign-routes.js";
import { EXTERNAL_TOOL_ROUTE_PREFIX, registerExternalToolRoutes } from "./external-tool-routes.js";
import { registerCliLoginRoutes } from "./cli-login-routes.js";
import type { IdentityAdminService } from "./identity-configuration.js";
import { type IntegrationAdminPort, registerIntegrationRoutes } from "./integration-routes.js";
import type { PiModelCatalogPort } from "./pi-model-catalog.js";
import { type RunExplorerRouteService, registerRunExplorerRoutes } from "./run-explorer-routes.js";
import { registerRunScreeningRoutes, type RunScreeningRoutesPort } from "./run-screening-routes.js";
import { registerSkillNamespaceRoutes } from "./skill-namespace-routes.js";

const strict = { additionalProperties: false } as const;
const AuditQuerySchema = Type.Object(
  { limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 100 })) },
  strict,
);
const PiModelCatalogQuerySchema = Type.Object(
  {
    providerId: Type.Optional(
      Type.String({ pattern: "^[a-z0-9][a-z0-9._-]{0,63}$", maxLength: 64 }),
    ),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })),
  },
  strict,
);

type ControlServiceContract = Pick<
  AdminControlService,
  | "overview"
  | "agentMetrics"
  | "modelUsage"
  | "listModelProviders"
  | "listMemoryProviders"
  | "listRuntimeSettings"
  | "listAudits"
  | "listUsers"
  | "updateUserStatus"
  | "saveModelConfiguration"
  | "saveMemoryConfiguration"
  | "saveRuntimeSettingsConfiguration"
  | "probe"
  | "publish"
> &
  Partial<Pick<AdminControlService, "discoverModels" | "createModelDraftForCredentialSetup">>;

export interface AdminControlApiDependencies {
  readonly userApp?: Pick<PgUserAppRepository, "read" | "save"> &
    Partial<Pick<PgUserAppRepository, "previewBinding">>;
  readonly userAppFeatures?: Pick<PgUserAppFeatureSettingsRepository, "read" | "save"> & {
    mailConfigured(userId: string): Promise<boolean>;
  };
  readonly teamCreatorDirectory?: Pick<PgUserAppFeatureSettingsRepository, "listTeamCreators">;
  readonly branding?: BrandingAdminPort;
  readonly integrations?: IntegrationAdminPort;
  readonly sandbox?: SandboxControlServicePort;
  readonly runtimeConfig?: Pick<PgRuntimeConfigTransfer, "exportFile" | "preview" | "importFile">;
  readonly runs?: RunExplorerRouteService;
  readonly runScreening?: RunScreeningRoutesPort;
  readonly externalTools?: ExternalToolAdminService;
  readonly httpTools?: HttpToolAdminService;
  readonly agents?: AgentDefinitionAdminRepositoryPort;
  readonly independentEvaluations?: IndependentEvaluationAdminPort;
  readonly auth: AuthContextResolver;
  readonly control: ControlServiceContract;
  readonly controlAccess?: {
    resolveRole(userId: string): Promise<string | undefined>;
    resolveActor?(userId: string): Promise<{ readonly displayName: string } | undefined>;
    resolveDisplayNames?(
      actorUserId: string,
      userIds: readonly string[],
    ): Promise<ReadonlyMap<string, string>>;
  };
  readonly webTools?: {
    readonly repository: Pick<
      PgAdminWebToolsConfigurationRepository,
      "get" | "save" | "resolveKey"
    >;
    readonly client: Pick<WebProviderClient, "search" | "extract">;
  };
  readonly demoReleaseId?: string;
  readonly adminWebUrl?: string;
  readonly accessTokens?: PgAdminAccessTokenRepository;
  readonly identity: IdentityAdminService;
  readonly modelCatalog: PiModelCatalogPort;
  readonly skills: Omit<SkillAdminApiRouteDependencies, "auth">;
  readonly skillNamespaces?: Pick<
    SkillPublicationService,
    | "publicationAccess"
    | "listNamespaces"
    | "createNamespace"
    | "grantNamespace"
    | "revokeNamespace"
  >;
  readonly readiness: { probe(): Promise<void> };
  readonly now?: () => Date;
}

export interface AdminControlApiAppOptions {
  readonly logger?: boolean;
  readonly onRoute?: onRouteHookHandler;
  readonly trustProxy?: false | ((address: string, hop: number) => boolean);
  readonly https?: Readonly<{
    readonly key: Buffer;
    readonly cert: Buffer;
    readonly minVersion: "TLSv1.2";
  }>;
}

export function createAdminControlApiApp(
  dependencies: AdminControlApiDependencies,
  options: AdminControlApiAppOptions = {},
): FastifyInstance {
  const app = Fastify({
    logger:
      options.logger === true
        ? {
            level: "info",
            timestamp: beijingPinoTimestamp,
            redact: {
              paths: [...FASTIFY_LOG_REDACT_PATHS, "req.body"],
              censor: "[REDACTED]",
            },
          }
        : false,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 128 * 1024,
    requestTimeout: 60_000,
    handlerTimeout: 60_000,
    connectionTimeout: 5_000,
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    trustProxy: options.trustProxy ?? false,
    ...(options.https === undefined ? {} : { https: options.https }),
    onProtoPoisoning: "error",
    onConstructorPoisoning: "error",
    ajv: {
      customOptions: { removeAdditional: false },
      onCreate: (ajv) => ajv.addFormat("hoox-iso-utc-timestamp-v1", true),
    },
    serializerOpts: { ajv: { formats: { "hoox-iso-utc-timestamp-v1": true } } },
  });
  if (options.onRoute) app.addHook("onRoute", options.onRoute);
  const now = dependencies.now ?? (() => new Date());
  const tokenPrincipals = new WeakMap<
    FastifyRequest,
    Awaited<ReturnType<AuthContextResolver["resolve"]>>
  >();

  app.addHook("onSend", async (_request, reply) => {
    void reply
      .header("cache-control", "private, no-store, no-cache, must-revalidate")
      .header("pragma", "no-cache")
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "no-referrer");
  });
  app.addHook("preHandler", async (request) => {
    if (!singleHeader(request, "authorization")?.startsWith("Bearer hoox_at_")) return;
    // 撤销自己不需要任何操作权限，由该路由只按出示的令牌处理。
    if (request.routeOptions.url === adminOperations.revokeCliLogin.path) return;
    const principal = await resolveAdminPrincipal(request, dependencies);
    if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
    tokenPrincipals.set(request, principal);
  });
  app.addHook("onTimeout", async (request, reply) => {
    if (reply.raw.writableFinished) return;
    request.log.warn(
      { requestId: request.id, route: request.routeOptions.url },
      "后台控制面连接超时",
    );
  });
  app.setErrorHandler(async (error, request, reply) => {
    const failure = failureKind(error, request);
    request.log.warn(
      { failure, requestId: request.id, route: request.routeOptions.url },
      "后台控制面请求失败",
    );
    const response = failureResponse(
      String(request.id),
      failure,
      validationMessage(error, request, failure),
    );
    const fields =
      error instanceof ExternalToolAdminError && error.field
        ? [{ ...error.field, message: error.message }]
        : error instanceof AgentConfigurationError
          ? error.errors
          : error instanceof AdminControlApiFailure ||
              error instanceof GenerationConflictError ||
              error instanceof EvaluationRedesignError ||
              error instanceof AdminControlServiceError
            ? (error.validationErrors ?? [])
            : invalidRequestFields(error, request.routeOptions.schema);
    await reply
      .status(response.status)
      .send(fields.length > 0 ? { ...response.body, validationErrors: fields } : response.body);
  });

  app.get("/live", async (request) =>
    success(request, { status: "ok" as const, checkedAt: now().toISOString() }),
  );
  app.get("/ready", async (request) => {
    try {
      await dependencies.readiness.probe();
    } catch {
      throw new AdminControlApiFailure("dependency_unavailable");
    }
    return success(request, { status: "ok" as const, checkedAt: now().toISOString() });
  });

  app.get(
    "/v1/admin/control/overview",
    { schema: { response: responseSchemas(AdminControlOverviewSuccessEnvelopeSchema) } },
    async (request) => success(request, await dependencies.control.overview(await actor(request))),
  );
  app.get<{ Querystring: ModelUsageQueryDto }>(
    "/v1/admin/control/model-usage",
    {
      schema: {
        querystring: ModelUsageQueryDtoSchema,
        response: responseSchemas(ModelUsageSuccessEnvelopeSchema),
      },
    },
    async (request) =>
      success(
        request,
        await dependencies.control.modelUsage(await actor(request), request.query.modelId),
      ),
  );
  app.get<{ Querystring: AgentMetricsQueryDto }>(
    "/v1/admin/control/agent-metrics",
    {
      schema: {
        querystring: AgentMetricsQueryDtoSchema,
        response: responseSchemas(AgentMetricsSuccessEnvelopeSchema),
      },
    },
    async (request) => {
      const { from, to, ...filters } = request.query;
      return success(request, {
        items: await dependencies.control.agentMetrics(await actor(request), {
          from,
          to,
          ...filters,
        }),
      });
    },
  );
  if (dependencies.runtimeConfig) {
    const transfer = dependencies.runtimeConfig;
    const path = "/v1/admin/control/runtime-config";
    const bodyLimit = RUNTIME_CONFIG_MAX_BYTES + 1024;
    app.get(
      `${path}/export`,
      { schema: { response: responseSchemas(RuntimeConfigExportEnvelope) } },
      async (request) =>
        success(request, await transfer.exportFile(await requireAdministrator(request))),
    );
    app.post<{ Body: { file: string } }>(
      `${path}/preview`,
      {
        bodyLimit,
        preValidation: async (request) => requireJson(request),
        schema: {
          body: RuntimeConfigFileSchema,
          response: responseSchemas(RuntimeConfigPreviewEnvelope),
        },
      },
      async (request) =>
        success(
          request,
          await transfer.preview(await requireAdministrator(request), request.body.file),
        ),
    );
    app.post<{ Body: RuntimeConfigImport }>(
      `${path}/import`,
      {
        bodyLimit,
        handlerTimeout: 600000,
        onRequest: async (request) => {
          request.raw.socket?.setTimeout?.(600000);
        },
        preValidation: async (request) => requireJson(request),
        schema: {
          body: RuntimeConfigImportSchema,
          response: responseSchemas(RuntimeConfigPreviewEnvelope),
        },
      },
      async (request) =>
        success(
          request,
          await transfer.importFile(await requireAdministrator(request), request.body),
        ),
    );
  }
  if (dependencies.webTools !== undefined) {
    const { repository, client } = dependencies.webTools;
    const path = "/v1/admin/control/web-tools";
    const configurationResponse = responseSchemas(WebToolsConfigurationEnvelopeSchema);
    app.get(path, { schema: { response: configurationResponse } }, async (request) =>
      success(request, await repository.get(await requireAdministrator(request))),
    );
    app.put<{ Body: SaveWebToolsConfiguration }>(
      path,
      {
        preValidation: async (request) => requireJson(request),
        schema: { body: SaveWebToolsConfigurationSchema, response: configurationResponse },
      },
      async (request) =>
        success(request, await repository.save(await requireAdministrator(request), request.body)),
    );
    app.post<{ Body: TestWebProvider }>(
      `${path}/test`,
      {
        preValidation: async (request) => requireJson(request),
        schema: {
          body: TestWebProviderSchema,
          response: responseSchemas(TestWebProviderEnvelopeSchema),
        },
      },
      async (request) => {
        const userId = await requireAdministrator(request);
        const { provider, operation, apiKey } = request.body;
        const key = apiKey ?? (await repository.resolveKey(userId, provider));
        if (!key)
          return success(request, {
            ok: false,
            code: "KEY_MISSING",
            message: "请先提供此供应商的 API Key",
          });
        try {
          if (operation === "search") await client.search(provider, key, "Example Domain IANA", 1);
          else await client.extract(provider, key, "https://example.com/");
          return success(request, { ok: true });
        } catch (error) {
          if (!(error instanceof WebToolError)) throw error;
          const code = ["UPSTREAM_HTTP", "UPSTREAM_NETWORK", "UPSTREAM_TIMEOUT"].includes(
            error.code,
          )
            ? error.code
            : "INVALID_RESPONSE";
          return success(request, {
            ok: false,
            code,
            upstreamStatus: error.upstreamStatus,
            message: redactProbeMessage(error.message, key, 500),
          });
        }
      },
    );
  }
  if (dependencies.sandbox) {
    const sandbox = dependencies.sandbox;
    app.get(
      "/v1/admin/control/sandbox",
      { schema: { response: responseSchemas(SandboxControlSuccessSchema) } },
      async (request) => success(request, await sandbox.overview(await actor(request))),
    );
    app.put<{ Body: SaveSandboxProfileRequest }>(
      "/v1/admin/control/sandbox/profiles",
      {
        preValidation: async (request) => requireJson(request),
        schema: {
          body: SaveSandboxProfileRequestSchema,
          response: responseSchemas(SandboxProfileSuccessSchema),
        },
      },
      async (request) =>
        success(request, await sandbox.saveProfile(await actor(request), request.body)),
    );
    app.put<{ Body: PublishSandboxRoutingRequest }>(
      "/v1/admin/control/sandbox/routing",
      {
        preValidation: async (request) => requireJson(request),
        schema: {
          body: PublishSandboxRoutingRequestSchema,
          response: responseSchemas(SandboxControlSuccessSchema),
        },
      },
      async (request) => {
        const userId = await actor(request);
        await sandbox.publishRouting(userId, request.body);
        return success(request, await sandbox.overview(userId));
      },
    );
    app.post<{ Params: SandboxProfilePath }>(
      "/v1/admin/control/sandbox/profiles/:providerKey/:revision/probe",
      {
        handlerTimeout: 600000,
        onRequest: async (request) => {
          // 真实创建、暂停和恢复期间没有响应字节，连接空闲期限必须覆盖探测期限。
          request.raw.socket?.setTimeout?.(600000);
        },
        schema: {
          params: SandboxProfilePathSchema,
          response: responseSchemas(SandboxProbeSuccessSchema),
        },
      },
      async (request) =>
        success(
          request,
          await sandbox.probeProfile(
            await actor(request),
            request.params.providerKey,
            request.params.revision,
          ),
        ),
    );
  }
  if (dependencies.runs !== undefined) {
    registerRunExplorerRoutes(app, dependencies.runs, {
      actor,
      success,
      cliAccess: workspaceRunAccess,
    });
    registerRunExplorerRoutes(app, dependencies.runs, {
      actor,
      success,
      cliAccess: userAppRunAccess,
      userApp: true,
    });
  }
  if (dependencies.runScreening !== undefined) {
    registerRunScreeningRoutes(
      app,
      dependencies.runScreening,
      actor,
      success,
      requireIdempotencyKey,
      workspaceRunAccess,
    );
    registerRunScreeningRoutes(
      app,
      dependencies.runScreening,
      actor,
      success,
      requireIdempotencyKey,
      userAppRunAccess,
      true,
    );
  }
  if (dependencies.userApp) {
    const userApp = dependencies.userApp;
    app.post<{ Params: { definitionId: string }; Body: CliUserAppBindingRequest }>(
      adminOperations.previewUserAppBinding.path,
      {
        preValidation: async (request) => {
          requireJson(request);
          if (!Value.Check(CliUserAppBindingRequestSchema, request.body))
            throw new AdminControlApiFailure("bad_request");
        },
        schema: {
          params: Type.Object({ definitionId: IdSchema }, strict),
          body: CliUserAppBindingRequestSchema,
          response: responseSchemas(CliUserAppBindingSuccessEnvelopeSchema),
        },
      },
      async (request) => {
        const userId = await requireAdministrator(request);
        if (userApp.previewBinding === undefined) throw new AdminControlApiFailure("not_found");
        const { definitionId } = request.params;
        const { expectedGeneration } = request.body;
        const { agent, revisionId } = await userApp.previewBinding(
          userId,
          definitionId,
          expectedGeneration,
        );
        const params = new URLSearchParams({
          bind: definitionId,
          revision: revisionId,
          generation: String(expectedGeneration),
        });
        return success(request, {
          status: "pending_confirmation",
          expectedGeneration,
          agent,
          confirmationUrl: `${dependencies.adminWebUrl ?? "/admin/"}user-app?${params}`,
        });
      },
    );
    app.get(
      "/v1/admin/control/user-app",
      {
        schema: { response: responseSchemas(AdminUserAppSuccessEnvelopeSchema) },
      },
      async (request) => success(request, await userApp.read(await actor(request))),
    );
    app.put<{ Body: SaveUserAppRequest }>(
      "/v1/admin/control/user-app",
      {
        preValidation: async (request) => requireJson(request),
        schema: {
          body: SaveUserAppRequestSchema,
          response: responseSchemas(AdminUserAppSuccessEnvelopeSchema),
        },
      },
      async (request) => success(request, await userApp.save(await actor(request), request.body)),
    );
  }
  if (dependencies.userAppFeatures) {
    const features = dependencies.userAppFeatures;
    const path = "/v1/admin/control/user-app/features";
    const mail = async (userId: string) => ({
      configured: await features.mailConfigured(userId).catch(() => false),
      configurationPath: "/user-app?tab=auth" as const,
    });
    const response = responseSchemas(AdminUserAppFeatureSettingsSuccessEnvelopeSchema);
    app.get(path, { schema: { response } }, async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const userId = await actor(request);
      const settings = await features.read(userId);
      return success(request, { ...settings, mail: await mail(userId) });
    });
    app.put<{ Body: SaveUserAppFeatureSettingsRequest }>(
      path,
      {
        preValidation: async (request) => {
          requireJson(request);
          if (!Value.Check(SaveUserAppFeatureSettingsRequestSchema, request.body)) {
            throw new AdminControlApiFailure("bad_request");
          }
        },
        schema: { body: SaveUserAppFeatureSettingsRequestSchema, response },
      },
      async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const userId = await actor(request);
        const settings = await features.save(userId, request.body);
        return success(request, { ...settings, mail: await mail(userId) });
      },
    );
  }
  if (dependencies.teamCreatorDirectory) {
    const directory = dependencies.teamCreatorDirectory;
    app.get<{ Querystring: TeamCreatorSearchQuery }>(
      "/v1/admin/control/user-app/features/team-creators",
      {
        schema: {
          querystring: TeamCreatorSearchQuerySchema,
          response: responseSchemas(TeamCreatorSearchSuccessEnvelopeSchema),
        },
      },
      async (request) =>
        success(request, {
          items: await directory.listTeamCreators(await actor(request), request.query),
        }),
    );
  }
  if (dependencies.branding) {
    const branding = dependencies.branding;
    app.get("/v1/admin/control/branding", async (request) =>
      success(request, await branding.read(await actor(request))),
    );
    app.put<{ Body: SaveBrandingRequest }>(
      "/v1/admin/control/branding",
      {
        preValidation: async (request) => requireJson(request),
        schema: { body: SaveBrandingRequestSchema },
      },
      async (request) => success(request, await branding.save(await actor(request), request.body)),
    );
  }
  if (dependencies.externalTools) {
    registerExternalToolRoutes(app, dependencies.externalTools, {
      httpTools: dependencies.httpTools,
      principal: async (request) => {
        const principal = await resolvePrincipal(request);
        if (!principal) throw new AdminControlApiFailure("unauthorized");
        return principal;
      },
      success,
      requireJson,
      idempotencyKey: requireIdempotencyKey,
      responseSchemas,
      isCliRequest: (request) =>
        singleHeader(request, "authorization")?.startsWith("Bearer hoox_at_") === true,
      adminWebUrl: dependencies.adminWebUrl ?? "/admin/",
    });
  }
  if (dependencies.integrations) {
    registerIntegrationRoutes(app, dependencies.integrations, {
      actor,
      success,
      requireJson,
      responseSchemas,
      badRequest: () => {
        throw new AdminControlApiFailure("bad_request");
      },
      cliWorkspace: (request) => tokenPrincipals.get(request)?.adminAccessToken?.workspaceId,
    });
  }
  if (dependencies.agents) {
    registerAgentDefinitionRoutes(app, dependencies.agents, {
      actor,
      administrator: requireAdministrator,
      success,
      requireJson,
      idempotencyKey: requireIdempotencyKey,
      responseSchemas,
      notFound: () => {
        throw new AdminControlApiFailure("not_found");
      },
      forbidden: () => {
        throw new AdminControlApiFailure("forbidden");
      },
      cliWorkspace: (request) => tokenPrincipals.get(request)?.adminAccessToken?.workspaceId,
    });
  }
  if (dependencies.independentEvaluations || dependencies.agents) {
    registerEvaluationRedesignRoutes(
      app,
      {
        ...(dependencies.independentEvaluations
          ? { evaluations: dependencies.independentEvaluations }
          : {}),
        ...(dependencies.agents ? { agents: dependencies.agents } : {}),
      },
      {
        actor,
        requireJson,
        cliWorkspace: (request) => tokenPrincipals.get(request)?.adminAccessToken?.workspaceId,
        cliTokenId: (request) => tokenPrincipals.get(request)?.adminAccessToken?.id,
        cliRunAccess: async (request) =>
          tokenPrincipals.get(request)?.adminAccessToken === undefined
            ? undefined
            : userAppRunAccess(request),
        ...(dependencies.adminWebUrl === undefined
          ? {}
          : { adminWebUrl: dependencies.adminWebUrl }),
      },
    );
  }
  app.get(
    "/v1/admin/control/identity",
    { schema: { response: responseSchemas(IdentityAdminConfigurationSuccessEnvelopeSchema) } },
    async (request) =>
      success(request, identityDto(await dependencies.identity.read(await actor(request)))),
  );
  app.put<{ Body: UpdateIdentityAdminConfigurationRequest }>(
    "/v1/admin/control/identity",
    {
      preValidation: async (request) => requireJson(request),
      schema: {
        body: UpdateIdentityAdminConfigurationRequestSchema,
        response: responseSchemas(IdentityAdminConfigurationSuccessEnvelopeSchema),
      },
    },
    async (request) => {
      const providers = Object.fromEntries(
        request.body.providers.map((provider) => [provider.key, provider]),
      ) as Record<"google" | "github" | "wechat" | "qq", (typeof request.body.providers)[number]>;
      if (
        ["google", "github", "wechat", "qq"].some(
          (key) => providers[key as keyof typeof providers] === undefined,
        )
      ) {
        throw new AdminControlApiFailure("bad_request");
      }
      return success(
        request,
        identityDto(
          await dependencies.identity.update(mutationContext(request, await actor(request)), {
            ...request.body,
            providers,
          }),
        ),
      );
    },
  );
  app.get(
    "/v1/admin/control/model-providers",
    { schema: { response: responseSchemas(ModelProviderRevisionListSuccessEnvelopeSchema) } },
    async (request) => {
      const principal = await resolvePrincipal(request);
      if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
      const items = await dependencies.control.listModelProviders(principal.userId);
      return success(request, {
        items: principal.adminAccessToken === undefined ? items : items.map(cliModelRevision),
      });
    },
  );
  app.get(
    "/v1/admin/control/model-catalog/providers",
    { schema: { response: responseSchemas(PiModelCatalogProviderListSuccessEnvelopeSchema) } },
    async (request) => {
      const userId = await actor(request);
      await dependencies.control.listModelProviders(userId);
      return success(request, { items: dependencies.modelCatalog.listProviders() });
    },
  );
  app.get<{
    Querystring: { readonly providerId?: string; readonly query?: string; readonly limit?: number };
  }>(
    "/v1/admin/control/model-catalog/models",
    {
      schema: {
        querystring: PiModelCatalogQuerySchema,
        response: responseSchemas(PiModelCatalogModelListSuccessEnvelopeSchema),
      },
    },
    async (request) => {
      const userId = await actor(request);
      await dependencies.control.listModelProviders(userId);
      return success(request, {
        items: dependencies.modelCatalog.findModels({
          ...(request.query.providerId === undefined
            ? {}
            : { providerId: request.query.providerId }),
          ...(request.query.query === undefined ? {} : { query: request.query.query }),
          limit: request.query.limit ?? 50,
        }),
      });
    },
  );
  app.get(
    "/v1/admin/control/memory-providers",
    { schema: { response: responseSchemas(MemoryProviderRevisionListSuccessEnvelopeSchema) } },
    async (request) =>
      success(request, {
        items: await dependencies.control.listMemoryProviders(await actor(request)),
      }),
  );
  app.get(
    "/v1/admin/control/runtime-settings",
    { schema: { response: responseSchemas(RuntimeSettingsRevisionListSuccessEnvelopeSchema) } },
    async (request) =>
      success(request, {
        items: await dependencies.control.listRuntimeSettings(await actor(request)),
      }),
  );
  app.get<{ Querystring: { readonly limit?: number } }>(
    "/v1/admin/control/audits",
    {
      schema: {
        querystring: AuditQuerySchema,
        response: responseSchemas(ControlAuditListSuccessEnvelopeSchema),
      },
    },
    async (request) =>
      success(request, {
        items: await dependencies.control.listAudits(await actor(request), request.query.limit),
      }),
  );
  app.get<{
    Querystring: { readonly query?: string; readonly limit?: number };
  }>(
    "/v1/admin/control/users",
    {
      schema: {
        querystring: PlatformUserQuerySchema,
        response: responseSchemas(PlatformUserPageSuccessEnvelopeSchema),
      },
    },
    async (request) =>
      success(
        request,
        await dependencies.control.listUsers(
          await actor(request),
          request.query.query,
          request.query.limit,
        ),
      ),
  );

  app.post<{ Body: DiscoverModelProviderModelsRequest }>(
    "/v1/admin/control/model-providers/discover",
    {
      schema: {
        body: DiscoverModelProviderModelsRequestSchema,
        response: responseSchemas(DiscoverModelProviderModelsSuccessEnvelopeSchema),
      },
    },
    async (request) => {
      requireJson(request);
      const userId = await actor(request);
      if (dependencies.control.discoverModels === undefined) {
        throw new AdminControlServiceError("PROBE_FAILED", "当前服务未启用模型列表探测");
      }
      return success(request, await dependencies.control.discoverModels(userId, request.body));
    },
  );
  app.post<{ Body: CliModelDraftRequest }>(
    adminOperations.createCliModelDraft.path,
    {
      preValidation: async (request) => {
        requireJson(request);
        if (!Value.Check(CliModelDraftRequestSchema, request.body))
          throw new AdminControlApiFailure("bad_request");
      },
      schema: {
        body: CliModelDraftRequestSchema,
        response: responseSchemas(CliModelDraftSuccessEnvelopeSchema),
      },
    },
    async (request, reply) => {
      const userId = await actor(request);
      if (dependencies.control.createModelDraftForCredentialSetup === undefined)
        throw new AdminControlApiFailure("not_found");
      const result = await dependencies.control.createModelDraftForCredentialSetup(
        mutationContext(request, userId),
        request.body,
      );
      return reply.code(201).send(
        success(request, {
          ...result,
          credentialStatus: "pending_credential",
          credentialSetupUrl: `${dependencies.adminWebUrl ?? "/admin/"}models?provider=${encodeURIComponent(result.configuration.providerKey)}&revision=${result.revision}`,
        }),
      );
    },
  );
  app.put<{ Body: SaveModelProviderConfigurationRequest }>(
    "/v1/admin/control/model-providers/current",
    {
      schema: {
        body: SaveModelProviderConfigurationRequestSchema,
        response: responseSchemas(ModelProviderRevisionSuccessEnvelopeSchema),
      },
    },
    async (request) => {
      requireJson(request);
      const userId = await actor(request);
      return success(
        request,
        await dependencies.control.saveModelConfiguration(
          mutationContext(request, userId),
          request.body,
        ),
      );
    },
  );
  app.put<{ Body: SaveMemoryProviderConfigurationRequest }>(
    "/v1/admin/control/memory-providers/current",
    {
      schema: {
        body: SaveMemoryProviderConfigurationRequestSchema,
        response: responseSchemas(MemoryProviderRevisionSuccessEnvelopeSchema),
      },
    },
    async (request) => {
      requireJson(request);
      const userId = await actor(request);
      return success(
        request,
        await dependencies.control.saveMemoryConfiguration(
          mutationContext(request, userId),
          request.body,
        ),
      );
    },
  );
  app.put<{ Body: SaveRuntimeSettingsConfigurationRequest }>(
    "/v1/admin/control/runtime-settings/current",
    {
      preValidation: async (request) => {
        requireJson(request);
        // Fastify 的默认数组 coercion 不能把字符串工具名升级成管理员授权清单。
        normalizeRuntimeToolSelection(request.body?.enabledTools);
      },
      schema: {
        body: SaveRuntimeSettingsConfigurationRequestSchema,
        response: responseSchemas(RuntimeSettingsRevisionSuccessEnvelopeSchema),
      },
    },
    async (request) => {
      requireJson(request);
      const userId = await actor(request);
      return success(
        request,
        await dependencies.control.saveRuntimeSettingsConfiguration(
          mutationContext(request, userId),
          request.body,
        ),
      );
    },
  );
  app.post<{ Params: PlatformUserPath; Body: UpdatePlatformUserStatusRequest }>(
    "/v1/admin/control/users/:userId/status",
    {
      schema: {
        params: PlatformUserPathSchema,
        body: UpdatePlatformUserStatusRequestSchema,
        response: responseSchemas(PlatformUserSummarySuccessEnvelopeSchema),
      },
    },
    async (request) => {
      requireJson(request);
      const userId = await actor(request);
      return success(
        request,
        await dependencies.control.updateUserStatus(mutationContext(request, userId), {
          targetUserId: request.params.userId,
          status: request.body.status,
          ...(request.body.reason === undefined ? {} : { reason: request.body.reason }),
        }),
      );
    },
  );
  registerProviderActions(app, dependencies, resolvePrincipal, "model_provider", "model-providers");
  registerProviderActions(
    app,
    dependencies,
    resolvePrincipal,
    "memory_provider",
    "memory-providers",
  );
  registerSkillAdminApiRoutes(
    app,
    { auth: dependencies.auth, ...dependencies.skills },
    {
      shouldDelegateError: (error) => error instanceof AdminControlApiFailure,
      resolveActor: async (request) => (await resolvePrincipal(request))?.userId,
    },
  );
  if (dependencies.skillNamespaces !== undefined) {
    registerSkillNamespaceRoutes(app, {
      auth: dependencies.auth,
      publications: dependencies.skillNamespaces,
      ...(dependencies.controlAccess === undefined ? {} : { names: dependencies.controlAccess }),
    });
  }
  if (dependencies.controlAccess !== undefined) {
    app.get("/v1/admin/control/access", async (request) => {
      const principal = await resolvePrincipal(request);
      if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
      const userId = principal.userId;
      const role = await dependencies.controlAccess?.resolveRole(userId);
      const allowed = role !== undefined;
      // 本人资料和发布 ID 不给委托出去的命令行令牌。不能按请求头前缀判断会话：
      // 部署代理可能在核实登录后换成自己的后台凭据。
      const isOperator = principal.adminAccessToken === undefined;
      const actorProfile =
        allowed && isOperator
          ? await dependencies.controlAccess?.resolveActor?.(userId)
          : undefined;
      return success(request, {
        allowed,
        ...(role === "admin" && principal.adminSession && dependencies.httpTools
          ? { canManageHttpTools: true }
          : {}),
        ...(role === "admin" && dependencies.runtimeConfig
          ? { canTransferRuntimeConfig: true }
          : {}),
        ...(actorProfile === undefined ? {} : { actor: { userId, ...actorProfile } }),
        ...(allowed && isOperator && dependencies.demoReleaseId !== undefined
          ? { demoReleaseId: dependencies.demoReleaseId }
          : {}),
      });
    });
  }
  app.get(
    adminOperations.getAgentAccess.path,
    {
      schema: {
        response: responseSchemas(
          successEnvelopeSchema(
            Type.Object(
              {
                canRead: Type.Boolean(),
                canWrite: Type.Boolean(),
                canPublish: Type.Boolean(),
                expiresAt: Type.Optional(Type.String({ format: "date-time" })),
                autoRenew: Type.Optional(Type.Boolean()),
                workspaceId: Type.Optional(IdSchema),
                delegatedScopes: Type.Optional(CliDelegatedScopesSchema),
              },
              strict,
            ),
          ),
        ),
      },
    },
    async (request) => {
      const principal = await resolvePrincipal(request);
      if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
      const role = await dependencies.controlAccess?.resolveRole(principal.userId);
      const roleCanRead = role !== undefined;
      const roleCanWrite = role === "operator" || role === "admin";
      const tokenScopes = principal.adminAccessToken?.scopes;
      const canRead =
        roleCanRead && (tokenScopes === undefined || tokenScopes.includes("agent-config:read"));
      const canWrite =
        roleCanWrite && (tokenScopes === undefined || tokenScopes.includes("agent-config:write"));
      const workspaceId = principal.adminAccessToken?.workspaceId;
      const delegatedScopes = principal.adminAccessToken?.delegatedScopes;
      const tokenId = principal.adminAccessToken?.id;
      const lifetime =
        tokenId === undefined ? undefined : await dependencies.accessTokens?.readLifetime(tokenId);
      if (tokenId !== undefined && dependencies.accessTokens && lifetime === undefined)
        throw new AdminControlApiFailure("unauthorized");
      return success(request, {
        ...lifetime,
        canRead,
        canWrite,
        canPublish: workspaceId !== undefined || (tokenScopes === undefined && canWrite),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(role !== "admin" || delegatedScopes === undefined ? {} : { delegatedScopes }),
      });
    },
  );
  if (dependencies.accessTokens !== undefined) {
    registerCliLoginRoutes(
      app,
      dependencies.accessTokens,
      requireAdministrator,
      requireJson,
      dependencies.adminWebUrl,
    );
    app.get<{
      Querystring: {
        status?: "active" | "expired" | "revoked";
        cursor?: string;
        limit?: number;
      };
    }>(
      "/v1/admin/control/access-tokens",
      {
        schema: {
          querystring: Type.Object(
            {
              status: Type.Optional(
                Type.Union([
                  Type.Literal("active"),
                  Type.Literal("expired"),
                  Type.Literal("revoked"),
                ]),
              ),
              cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
              limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
            },
            strict,
          ),
        },
      },
      async (request) => {
        await requireAdministrator(request);
        return success(request, await dependencies.accessTokens?.list(request.query));
      },
    );
    app.post<{
      Body: { name: string; scopes: AdminAccessTokenScope[]; expiresAt?: string; workflow?: true };
    }>(
      "/v1/admin/control/access-tokens",
      {
        preValidation: async (request) => requireJson(request),
        schema: {
          body: Type.Object(
            {
              name: Type.String({ minLength: 1, maxLength: 120 }),
              scopes: Type.Array(
                Type.Union([Type.Literal("agent-config:read"), Type.Literal("agent-config:write")]),
                { minItems: 1, maxItems: 2, uniqueItems: true },
              ),
              expiresAt: Type.Optional(Type.String({ maxLength: 64 })),
              workflow: Type.Optional(Type.Literal(true)),
            },
            strict,
          ),
        },
      },
      async (request, reply) => {
        const creator = await requireAdministrator(request);
        const { workflow, ...input } = request.body;
        const workspaceId = workflow
          ? await dependencies.accessTokens?.personalWorkspace(creator)
          : undefined;
        if (workflow && !workspaceId) throw new AdminControlApiFailure("forbidden");
        const created = await dependencies.accessTokens?.create(creator, {
          ...input,
          ...(workspaceId === undefined ? {} : { workspaceId }),
        });
        return reply.code(201).send(success(request, created));
      },
    );
    app.delete<{ Params: { tokenId: string } }>(
      "/v1/admin/control/access-tokens/:tokenId",
      { schema: { params: Type.Object({ tokenId: Type.String({ format: "uuid" }) }, strict) } },
      async (request) => {
        await requireAdministrator(request);
        const revoked = await dependencies.accessTokens?.revoke(request.params.tokenId);
        if (!revoked) throw new AdminControlApiFailure("not_found");
        return success(request, { revoked: true });
      },
    );
  }

  async function actor(request: FastifyRequest): Promise<string> {
    const principal = await resolvePrincipal(request);
    if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
    return principal.userId;
  }

  async function workspaceRunAccess(request: FastifyRequest) {
    const principal = tokenPrincipals.get(request);
    return principal?.adminAccessToken === undefined ? undefined : { kind: "workspace" as const };
  }

  async function userAppRunAccess(request: FastifyRequest) {
    const principal = await resolvePrincipal(request);
    if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
    const token = principal.adminAccessToken;
    if (!token?.delegatedScopes?.includes("user-app-runs:read") || token.workspaceId === undefined)
      throw new AdminControlApiFailure("forbidden");
    return { kind: "user-app" as const, tokenId: token.id };
  }

  async function requireAdministrator(request: FastifyRequest): Promise<string> {
    const principal = await resolvePrincipal(request);
    if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
    const role = await dependencies.controlAccess?.resolveRole(principal.userId);
    if (role !== "admin") throw new AdminControlApiFailure("forbidden");
    return principal.userId;
  }

  async function resolvePrincipal(request: FastifyRequest) {
    if (tokenPrincipals.has(request)) return tokenPrincipals.get(request);
    return resolveAdminPrincipal(request, dependencies);
  }

  return app;
}

function registerProviderActions(
  app: FastifyInstance,
  dependencies: AdminControlApiDependencies,
  resolvePrincipal: (request: FastifyRequest) => ReturnType<AuthContextResolver["resolve"]>,
  kind: "model_provider" | "memory_provider",
  route: "model-providers" | "memory-providers",
): void {
  const response =
    kind === "model_provider"
      ? ModelProviderRevisionSuccessEnvelopeSchema
      : MemoryProviderRevisionSuccessEnvelopeSchema;
  app.post<{
    Params: ControlRevisionPath;
    Body: ProbeControlRevisionRequest | ModelProviderControlRevisionRequest;
  }>(
    `/v1/admin/control/${route}/:providerKey/revisions/:revision/probe`,
    {
      schema: {
        params: ControlRevisionPathSchema,
        body:
          kind === "model_provider"
            ? ModelProviderControlRevisionRequestSchema
            : ProbeControlRevisionRequestSchema,
        response: responseSchemas(response),
      },
    },
    async (request) => {
      requireJson(request);
      const principal = await resolvePrincipal(request);
      if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
      const revisions =
        kind === "model_provider"
          ? await dependencies.control.listModelProviders(principal.userId)
          : await dependencies.control.listMemoryProviders(principal.userId);
      const revision = revisions.find(
        (candidate) =>
          candidate.configuration.providerKey === request.params.providerKey &&
          candidate.revision === request.params.revision,
      );
      if (revision === undefined) throw new AdminControlApiFailure("not_found");
      const probed = await dependencies.control.probe(mutationContext(request, principal.userId), {
        kind,
        revision: revision as typeof revision & {
          readonly configuration: ModelProviderConfiguration | MemoryProviderConfiguration;
        },
        expectedVersionToken: request.body.expectedVersionToken,
        ...(principal.adminAccessToken === undefined ? {} : { safeDiagnostics: true as const }),
        ...(kind === "model_provider"
          ? {}
          : (request.body as ProbeControlRevisionRequest).reason === undefined
            ? {}
            : { reason: (request.body as ProbeControlRevisionRequest).reason as string }),
      });
      // 历史网页配置可能在地址查询参数中保存供应商的访问参数。
      return success(
        request,
        kind === "model_provider" && principal.adminAccessToken !== undefined
          ? cliModelRevision(probed)
          : probed,
      );
    },
  );
  app.post<{
    Params: ControlRevisionPath;
    Body: PublishControlRevisionRequest | ModelProviderControlRevisionRequest;
  }>(
    `/v1/admin/control/${route}/:providerKey/revisions/:revision/publish`,
    {
      schema: {
        params: ControlRevisionPathSchema,
        body:
          kind === "model_provider"
            ? ModelProviderControlRevisionRequestSchema
            : PublishControlRevisionRequestSchema,
        response: responseSchemas(response),
      },
    },
    async (request) => {
      requireJson(request);
      const principal = await resolvePrincipal(request);
      if (principal === undefined) throw new AdminControlApiFailure("unauthorized");
      const published = await dependencies.control.publish(
        mutationContext(request, principal.userId),
        {
          kind,
          objectKey: request.params.providerKey,
          revision: request.params.revision,
          command:
            kind === "model_provider"
              ? {
                  expectedVersionToken: request.body.expectedVersionToken,
                  reason: "切换当前模型配置",
                }
              : (request.body as PublishControlRevisionRequest),
        },
      );
      // 这两条路由只发布供应商配置，返回值不会是运行设置。
      return success(
        request,
        published as
          | ControlRevision<ModelProviderConfiguration>
          | ControlRevision<MemoryProviderConfiguration>,
      );
    },
  );
}

function cliModelRevision<T extends { readonly configuration: { readonly baseUrl: string } }>(
  revision: T,
) {
  const url = new URL(revision.configuration.baseUrl);
  return {
    ...revision,
    configuration: { ...revision.configuration, baseUrl: `${url.origin}${url.pathname}` },
  };
}

function identityDto(configuration: import("@hoox/identity").IdentityConfiguration) {
  return {
    versionToken: configuration.versionToken,
    emailPasswordEnabled: configuration.emailPasswordEnabled,
    emailVerificationEnabled: configuration.emailVerificationEnabled,
    ...(configuration.emailFromAddress === undefined
      ? {}
      : { emailFromAddress: configuration.emailFromAddress }),
    ...(configuration.emailFromName === undefined
      ? {}
      : { emailFromName: configuration.emailFromName }),
    ...(configuration.smtpHost === undefined ? {} : { smtpHost: configuration.smtpHost }),
    smtpPort: configuration.smtpPort,
    smtpSecure: configuration.smtpSecure,
    ...(configuration.smtpUsername === undefined
      ? {}
      : { smtpUsername: configuration.smtpUsername }),
    smtpPasswordConfigured: configuration.smtpPasswordConfigured,
    registrationEnabled: configuration.registrationEnabled,
    phoneEnabled: configuration.phoneEnabled,
    ...(configuration.smsWebhookUrl === undefined
      ? {}
      : { smsWebhookUrl: configuration.smsWebhookUrl }),
    smsWebhookSecretConfigured: configuration.smsWebhookSecretConfigured,
    ...(configuration.customOidc === undefined ? {} : { customOidc: configuration.customOidc }),
    providers: (["google", "github", "wechat", "qq"] as const).map((key) => ({
      key,
      enabled: configuration.providers[key].enabled,
      clientId: configuration.providers[key].clientId,
      secretConfigured: configuration.providers[key].secretConfigured,
    })),
    ...(configuration.updatedAt === undefined ? {} : { updatedAt: configuration.updatedAt }),
    ...(configuration.updatedBy === undefined ? {} : { updatedBy: configuration.updatedBy }),
  };
}
function failureKind(error: unknown, request: FastifyRequest): FailureKind {
  if (error instanceof GenerationConflictError) return "conflict";
  if (error instanceof UserAppFeatureSettingsError) {
    if (error.kind === "forbidden") return "forbidden";
    if (error.kind === "invalid_creator") return "bad_request";
    return "conflict";
  }
  if (error instanceof UserAppSettingsError) {
    if (error.kind === "bound") return "agent_bound_to_user_app";
    if (error.kind === "forbidden") return "forbidden";
    if (error.kind === "invalid_agent") return "bad_request";
  }
  if (error instanceof BrandingError)
    return error.kind === "forbidden" ? "unauthorized" : "conflict";
  if (error instanceof AgentConfigurationError) return "bad_request";
  if (
    request.routeOptions.url?.startsWith("/v1/admin/control/integrations/") &&
    error instanceof DomainError
  )
    return "bad_request";
  if (error instanceof IntegrationAdminError) {
    if (error.code === "NOT_AUTHORIZED") return "unauthorized";
    if (error.code === "NOT_FOUND") return "not_found";
    if (error.code === "TEAMS_DISABLED") return "forbidden";
    if (error.code === "TEAM_MEMBER_LIMIT_REACHED") return "conflict";
    return "dependency_unavailable";
  }
  if (error instanceof AdminAccessTokenQuotaError) return "conflict";
  if (error instanceof AdminControlApiFailure) return error.kind;
  if (error instanceof EvaluationRedesignError && error.code === "INVALID_REQUEST")
    return "bad_request";
  if (error instanceof EvaluationRedesignError && error.code === "FORBIDDEN") return "forbidden";
  if (error instanceof EvaluationRedesignError && error.code === "NOT_FOUND") return "not_found";
  if (error instanceof Error && error.message === "IDENTITY_ADMIN_NOT_AUTHORIZED")
    return "unauthorized";
  if (error instanceof Error && error.message === "IDENTITY_ADMIN_CONFLICT") return "conflict";
  if (error instanceof TypeError && error.message.startsWith("IDENTITY_")) return "bad_request";
  if (error instanceof TypeError) return "bad_request";
  if (error instanceof ExternalToolAdminError) {
    switch (error.code) {
      case "NOT_AUTHORIZED":
        return "unauthorized";
      case "NOT_FOUND":
        return "not_found";
      case "CONFLICT":
        return "conflict";
      case "PROBE_UNAVAILABLE":
        return "dependency_unavailable";
      case "PUBLISH_RESULT_UNKNOWN":
        return "transaction_outcome_unknown";
      case "INVALID":
      case "PUBLISH_REJECTED":
        return "bad_request";
    }
  }
  if (error instanceof AgentDefinitionAccessError) return "unauthorized";
  if (error instanceof TransactionCommitUnknownError) return "transaction_outcome_unknown";
  if (error instanceof PersistenceError) {
    if (error.code === "OUTCOME_UNKNOWN") return "transaction_outcome_unknown";
    if (error.code === "UNAVAILABLE") return "dependency_unavailable";
    if (
      request.routeOptions.url === "/v1/admin/control/user-app" ||
      request.routeOptions.url?.startsWith("/v1/admin/control/user-app/features") ||
      request.url.startsWith("/v1/admin/control/agent-definitions") ||
      request.routeOptions.url?.startsWith("/v1/admin/control/agent-metrics") ||
      request.routeOptions.url?.startsWith(EXTERNAL_TOOL_ROUTE_PREFIX) ||
      request.routeOptions.url?.startsWith("/v1/admin/control/integrations/")
    ) {
      if (error.code === "CONFLICT") return "conflict";
      if (error.code === "CONSTRAINT_VIOLATION") return "bad_request";
    }
  }
  if (error instanceof RunExplorerError) {
    if (error.code === "NOT_AUTHORIZED") return "unauthorized";
    if (error.code === "UNAVAILABLE") return "dependency_unavailable";
    return "not_found";
  }
  if (error instanceof AdminControlServiceError) {
    if (error.code === "NOT_AUTHORIZED") return "unauthorized";
    if (error.code === "NOT_FOUND") return "not_found";
    if (error.code === "CONFLICT" || error.code === "KEY_CONFLICT") return "conflict";
    if (error.code === "PROBE_FAILED") return "dependency_unavailable";
    if (error.code === "INVALID_INPUT") return "bad_request";
  }
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { readonly code?: unknown }).code)
      : undefined;
  if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") return "unsupported_media_type";
  if (
    (typeof error === "object" &&
      error !== null &&
      "validation" in error &&
      Array.isArray((error as { readonly validation?: unknown }).validation)) ||
    code === "FST_ERR_CTP_BODY_TOO_LARGE" ||
    code === "FST_ERR_CTP_INVALID_JSON_BODY" ||
    code === "FST_ERR_CTP_EMPTY_JSON_BODY"
  ) {
    return "bad_request";
  }
  if (code === "FST_ERR_HANDLER_TIMEOUT") return "dependency_unavailable";
  return "internal";
}

const controlFieldLabels: Readonly<Record<string, string>> = Object.freeze({
  displayName: "显示名称",
  protocol: "接口协议",
  baseUrl: "接口地址",
  apiKey: "API Key",
  defaultModelId: "默认模型 ID",
  models: "模型列表",
  id: "模型 ID",
  name: "模型名称",
  contextWindow: "上下文窗口",
  maxTokens: "最大输出 Token",
  currency: "计价币种",
  inputPerMillion: "输入单价",
  outputPerMillion: "输出单价",
  cacheReadPerMillion: "缓存读取单价",
  requestTimeoutMs: "记忆请求超时",
  workerMaxConcurrentRuns: "单 Worker 并行 Run 上限",
  userMaxConcurrentRunsPerTenant: "单用户在 Tenant 内并行 Run 上限",
  compactionSoftLimitPercent: "压缩软上限",
  compactionTargetPercent: "压缩目标",
  compactionRecentUserTokens: "保留用户 Token",
  compactionMaxOutputTokens: "压缩最大输出 Token",
  compactionTimeoutMs: "压缩超时",
});

function fastifyValidationDetail(error: unknown): string | undefined {
  if (
    typeof error !== "object" ||
    error === null ||
    !("validation" in error) ||
    !Array.isArray((error as { readonly validation?: unknown }).validation)
  ) {
    return undefined;
  }
  const first = (error as { readonly validation: readonly unknown[] }).validation[0];
  if (typeof first !== "object" || first === null) return undefined;
  const item = first as {
    readonly instancePath?: unknown;
    readonly keyword?: unknown;
    readonly params?: unknown;
  };
  const path = typeof item.instancePath === "string" ? item.instancePath : "";
  const segment = path.split("/").filter(Boolean).at(-1);
  const params =
    typeof item.params === "object" && item.params !== null
      ? (item.params as Record<string, unknown>)
      : undefined;
  const label = segment === undefined ? undefined : controlFieldLabels[segment];
  if (item.keyword === "required" && typeof params?.missingProperty === "string") {
    const missing = controlFieldLabels[params.missingProperty];
    if (missing !== undefined) return `缺少必填项：${missing}`;
  }
  if (label === undefined) return undefined;
  if (item.keyword === "maximum" && typeof params?.limit === "number") {
    return `${label}不能超过 ${params.limit}`;
  }
  if (item.keyword === "minimum" && typeof params?.limit === "number") {
    return `${label}不能小于 ${params.limit}`;
  }
  if (item.keyword === "maxItems" && typeof params?.limit === "number") {
    return `${label}最多允许 ${params.limit} 项`;
  }
  if (item.keyword === "minItems" && typeof params?.limit === "number") {
    return `${label}至少需要 ${params.limit} 项`;
  }
  if (item.keyword === "type") {
    return `${label}格式无效`;
  }
  return undefined;
}

function validationMessage(
  error: unknown,
  request: FastifyRequest,
  kind: FailureKind,
): string | undefined {
  if (error instanceof UserAppSettingsError && error.kind === "invalid_agent")
    return "请选择已发布的 Agent";
  if (error instanceof AgentConfigurationError) return "Agent 配置文件校验失败";
  if (error instanceof GenerationConflictError) return error.message;
  if (kind === "transaction_outcome_unknown") return undefined;
  if (error instanceof ExternalToolAdminError || error instanceof AdminAccessTokenQuotaError)
    return error.message;
  if (error instanceof AdminControlServiceError && error.detail !== undefined) {
    return error.detail;
  }
  if (kind !== "bad_request" || request.routeOptions.url?.startsWith(EXTERNAL_TOOL_ROUTE_PREFIX))
    return undefined;
  if (error instanceof AgentDefinitionValidationError) return error.message;
  if (request.routeOptions.url === "/v1/admin/control/web-tools" && error instanceof TypeError)
    return "网页工具配置无效；启用的网页服务须配置 API Key";
  if (request.url.startsWith("/v1/admin/control/agent-definitions")) {
    return "Agent 配置字段或当前状态不符合要求";
  }
  const isSandboxRoute = request.routeOptions.url?.startsWith("/v1/admin/control/sandbox");
  if (isSandboxRoute) {
    // 只放行沙箱路由下我们自己构造的受控校验原因，避免透出内部 TypeError、厂商异常或凭据。
    if (error instanceof SandboxConfigurationValidationError) return error.message;
    const schemaMessage = fastifyValidationDetail(error);
    if (schemaMessage !== undefined) return schemaMessage;
    return undefined;
  }
  const isModelRoute = request.url.includes("/model-providers");
  const isRuntimeSettingsRoute = request.url.includes("/runtime-settings");
  const isMemoryRoute = request.url.includes("/memory-providers");
  if (!isModelRoute && !isRuntimeSettingsRoute && !isMemoryRoute) return undefined;
  if (error instanceof TypeError) return error.message;
  const schemaMessage = fastifyValidationDetail(error);
  if (schemaMessage !== undefined) return schemaMessage;
  if (isModelRoute) return "模型配置字段不符合要求，请检查必填项、地址和数值范围";
  if (isRuntimeSettingsRoute) return "运行设置字段不符合要求，请检查必填项和数值范围";
  return "记忆配置字段不符合要求，请检查必填项、地址和数值范围";
}

function failureResponse(requestId: string, kind: FailureKind, message?: string) {
  const status = {
    bad_request: 400,
    unsupported_media_type: 415,
    unauthorized: 401,
    forbidden: 403,
    not_found: 404,
    conflict: 409,
    agent_bound_to_user_app: 409,
    dependency_unavailable: 503,
    transaction_outcome_unknown: 500,
    internal: 500,
  }[kind];
  const envelope = createErrorEnvelope(requestId, { kind });
  const boundedMessage =
    message === undefined || message.length <= 500 ? message : `${message.slice(0, 499)}…`;
  return {
    status,
    body:
      boundedMessage === undefined
        ? envelope
        : { ...envelope, error: { ...envelope.error, message: boundedMessage } },
  } as const;
}

function responseSchemas(successSchema: object) {
  return {
    200: successSchema,
    201: successSchema,
    400: ErrorEnvelopeSchema,
    401: ErrorEnvelopeSchema,
    403: ErrorEnvelopeSchema,
    404: ErrorEnvelopeSchema,
    409: ErrorEnvelopeSchema,
    415: ErrorEnvelopeSchema,
    500: ErrorEnvelopeSchema,
    503: ErrorEnvelopeSchema,
  };
}

async function resolveAdminPrincipal(
  request: FastifyRequest,
  dependencies: AdminControlApiDependencies,
) {
  const path = request.routeOptions.url ?? "";
  const body = request.body;
  const principal = await dependencies.auth.resolve({
    authorization: singleHeader(request, "authorization"),
    requestId: String(request.id),
    route: {
      method: request.method,
      path,
      dryRun: typeof body === "object" && body !== null && "dryRun" in body && body.dryRun === true,
    },
  });
  if (principal?.adminAccessToken === undefined) return principal;
  const token = principal.adminAccessToken;
  const role = await dependencies.controlAccess?.resolveRole(principal.userId);
  const workspaceId = token.workspaceId;
  const scope = requiredAgentConfigurationScope(request.method, path, body);
  const isAgentAccessProbe = request.method === "GET" && path === "/v1/admin/control/agent-access";
  const legacyAllowed =
    role !== undefined &&
    scope !== undefined &&
    (token.scopes.includes(scope) ||
      (isAgentAccessProbe && token.scopes.includes("agent-config:write"))) &&
    (scope !== "agent-config:write" || role === "admin" || role === "operator");
  const operation = Object.values(adminOperations).find(
    (entry) => entry.method === request.method && entry.path === path,
  );
  const permission = operation?.permission;
  const delegatedAllowed =
    workspaceId !== undefined &&
    role === "admin" &&
    permission !== undefined &&
    token.delegatedScopes?.includes(permission) === true;
  const workflowPermission =
    permission !== undefined &&
    [
      "agent:publish",
      "agent-config:write",
      "catalog:read",
      "workspace:read",
      "evaluations:read",
      "evaluations:write",
      "evaluations:run",
      "run:content",
      "screening:read",
      "screening:run",
    ].includes(permission);
  const workflowAllowed =
    workspaceId !== undefined && role === "admin" && (legacyAllowed || workflowPermission);
  const scopeAllowed =
    delegatedAllowed || (workspaceId === undefined ? legacyAllowed : workflowAllowed);
  let authorized = false;
  let usable: boolean | undefined;
  try {
    if (!scopeAllowed) {
      const hiddenSuite =
        workspaceId !== undefined &&
        permission?.startsWith("evaluations:") &&
        (request.params as { suiteId?: string } | undefined)?.suiteId !== undefined &&
        (role === undefined || role === "viewer");
      throw new AdminControlApiFailure(hiddenSuite ? "not_found" : "forbidden");
    }
    if (workspaceId !== undefined) {
      const params = request.params as
        | { tenantId?: string; definitionId?: string; suiteId?: string }
        | undefined;
      const scopedBody = body as
        | {
            tenantId?: string;
            selection?: string;
            limit?: number;
            runIds?: string[];
            targets?: Array<{ definitionId: string }>;
            suiteId?: string;
          }
        | undefined;
      if (
        permission !== "user-app-runs:read" &&
        ((params?.tenantId !== undefined && params.tenantId !== workspaceId) ||
          (scopedBody?.tenantId !== undefined && scopedBody.tenantId !== workspaceId))
      )
        throw new AdminControlApiFailure("not_found");
      if (operation === adminOperations.listRuns && scopedBody?.tenantId !== workspaceId)
        throw new AdminControlApiFailure("bad_request", [
          {
            path: "/tenantId",
            code: "REQUIRED",
            message: "个人空间凭据查询 Run 时必须指定 tenantId",
          },
        ]);
      if (
        operation === adminOperations.launchScreening ||
        operation === adminOperations.previewScreening
      ) {
        const maximum = 50;
        const { selection, limit, runIds } = scopedBody ?? {};
        if (selection === "all")
          throw new AdminControlApiFailure("bad_request", [
            {
              path: "/selection",
              code: "INVALID_VALUE",
              message: `个人空间凭据每次最多筛查 ${maximum} 条，请将 selection 设为 suspect、recent 或 random，或省略该字段`,
            },
          ]);
        if ((runIds?.length ?? 0) > maximum)
          throw new AdminControlApiFailure("bad_request", [
            {
              path: "/runIds",
              code: "INVALID_VALUE",
              message: `个人空间凭据每次最多筛查 ${maximum} 条，请减少 runIds 的数量`,
            },
          ]);
        if ((limit === undefined && runIds === undefined) || (limit ?? 0) > maximum)
          throw new AdminControlApiFailure("bad_request", [
            {
              path: "/limit",
              code: limit === undefined ? "REQUIRED" : "INVALID_VALUE",
              message: `个人空间凭据每次最多筛查 ${maximum} 条，请填写不超过 ${maximum} 的 limit，或省略 limit 并提供不超过 ${maximum} 个 runIds`,
            },
          ]);
      }
      const agentIds = [
        ...(params?.definitionId ? [params.definitionId] : []),
        ...(scopedBody?.targets?.map((target) => target.definitionId) ?? []),
      ];
      if (
        !(await dependencies.accessTokens?.allowsWorkflowObjects(
          principal.userId,
          workspaceId,
          agentIds,
          params?.suiteId ??
            (operation === adminOperations.draftEvaluationImportCases
              ? scopedBody?.suiteId
              : undefined),
        ))
      )
        throw new AdminControlApiFailure("not_found");
    }
    authorized = true;
  } finally {
    usable = await dependencies.accessTokens?.finishUse(
      {
        id: token.id,
        creatorUserId: principal.userId,
        scopes: token.scopes,
        auditId: token.auditId,
        route: token.route,
      },
      authorized,
    );
  }
  if (usable === false) throw new AdminControlApiFailure("unauthorized");
  return principal;
}

function requiredAgentConfigurationScope(
  method: string,
  route: string,
  body: unknown,
): AdminAccessTokenScope | undefined {
  const operation = Object.values(adminOperations).find(
    (candidate) => candidate.method === method && candidate.path === route,
  );
  if (operation?.permission === "agent-config:read") return "agent-config:read";
  // 旧令牌只委托 YAML 导入。新增管理写入须通过独立凭据契约授权。
  if (operation?.idempotency !== "exceptDryRun") return undefined;
  return typeof body === "object" && body !== null && "dryRun" in body && body.dryRun === true
    ? "agent-config:read"
    : "agent-config:write";
}

function success(request: FastifyRequest, data: unknown) {
  return createSuccessEnvelope(String(request.id), data);
}

const requestHeaderGuards = createRequestHeaderGuards({
  badRequest: () => {
    throw new AdminControlApiFailure("bad_request");
  },
  unsupportedMediaType: () => {
    throw new AdminControlApiFailure("unsupported_media_type");
  },
  authorizationSpecialCase: true,
});
const { singleHeader, requireJson, requireIdempotencyKey } = requestHeaderGuards;

function mutationContext(request: FastifyRequest, actorUserId: string): ControlMutationContext {
  return Object.freeze({
    actorUserId,
    idempotencyKey: requireIdempotencyKey(request),
    requestDigest: digestCanonical({
      method: request.method,
      url: request.url,
      body: request.body,
    }),
  });
}
