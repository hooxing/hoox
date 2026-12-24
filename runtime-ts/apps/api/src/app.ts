import { randomUUID } from "node:crypto";
import { beijingPinoTimestamp, FASTIFY_LOG_REDACT_PATHS } from "@hoox/process-runtime";
import {
  DEFAULT_BRANDING,
  MAX_RESOURCE_UPLOAD_BYTES,
  MAX_RUN_INPUT_UTF8_BYTES,
  normalizeBranding,
  PublicUserAppFeaturesSuccessEnvelopeSchema,
  PublicUserAppSuccessEnvelopeSchema,
} from "@hoox/protocol";
import Fastify, { type FastifyInstance, LogController, type onRouteHookHandler } from "fastify";
import { isApiCreateCapability } from "./capabilities.js";
import type { ApiDependencies } from "./dependencies.js";
import { success } from "./http.js";
import { registerHttpMiddleware } from "./http-middleware.js";
import { createRequestAuthentication } from "./request-auth.js";
import { registerResourceFilesystemHttp } from "./resource-filesystem-http.js";
import { registerAgentRoutes } from "./routes/agents.js";
import { registerArtifactRoutes } from "./routes/artifacts.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerAutomationRoutes } from "./routes/automations.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerHistoryFileRoutes } from "./routes/history-files.js";
import { registerModelWireTraceRoutes } from "./routes/model-wire-traces.js";
import {
  registerDisplayPreferencesRoutes,
  registerPersonalizationRoutes,
} from "./routes/personalization.js";
import {
  registerEvaluationAttachmentCommandRoute,
  registerEvaluationCommandRoute,
  registerPlaygroundRoutes,
} from "./routes/playground.js";
import { registerResourceUploadRoutes } from "./routes/resource-uploads.js";
import { registerRunEventRoutes } from "./routes/run-events.js";
import { registerRunFeedbackRoutes } from "./routes/run-feedback.js";
import { registerSkillRoutes } from "./routes/skills.js";
import { registerTeamInvitationRoutes } from "./routes/team-invitations.js";
import { registerTeamRoutes } from "./routes/teams.js";
import { registerThreadSearchRoute } from "./routes/thread-search.js";
import { registerThreadAndRunRoutes } from "./routes/threads-and-runs.js";
import { ApiFailure, ApiService } from "./service.js";

export type { ApiDependencies } from "./dependencies.js";

export interface ApiAppOptions {
  readonly logger?: boolean;
  readonly onRoute?: onRouteHookHandler;
  readonly bodyLimitBytes?: number;
  readonly requestTimeoutMs?: number;
  /** production 仅允许由明确 CIDR 匹配器启用反向代理语义。 */
  readonly trustProxy?: false | ((address: string, hop: number) => boolean);
  /** 生产直连模式在 Fastify 建立 listener 前提供已校验的 TLS 凭据。 */
  readonly https?: Readonly<{
    readonly key: Buffer;
    readonly cert: Buffer;
    readonly minVersion: "TLSv1.2";
  }>;
}

export function createApiApp(
  dependencies: ApiDependencies,
  options: ApiAppOptions = {},
): FastifyInstance {
  // 只读取调用方依赖一次；后续路由注册和 Service 必须共享同一个不可变快照。
  const normalizedDependencies = Object.freeze({ ...dependencies });
  const createCapability = normalizedDependencies.createCapability;
  if (createCapability !== undefined && !isApiCreateCapability(createCapability)) {
    throw new TypeError("API 创建能力必须由 createApiCreateCapability 签发");
  }
  const app = Fastify({
    // 输入以解码后的 UTF-8 字节计量。JSON 的 \u0000 等转义最多占六倍 wire 字节，
    // 因此 HTTP 上限不能错误地把合法的 1 MiB 解码输入挡在解析器之前。
    bodyLimit:
      options.bodyLimitBytes ??
      Math.max(MAX_RUN_INPUT_UTF8_BYTES * 6 + 16 * 1024, MAX_RESOURCE_UPLOAD_BYTES),
    requestTimeout: options.requestTimeoutMs ?? 15_000,
    handlerTimeout: options.requestTimeoutMs ?? 15_000,
    connectionTimeout: 5_000,
    trustProxy: options.trustProxy ?? false,
    ...(options.https === undefined ? {} : { https: options.https }),
    onProtoPoisoning: "error",
    onConstructorPoisoning: "error",
    logController: new LogController({ disableRequestLogging: true }),
    genReqId: () => randomUUID(),
    ajv: {
      customOptions: { removeAdditional: false },
      onCreate: (ajv) => {
        ajv.addFormat("hoox-iso-utc-timestamp-v1", true);
      },
    },
    serializerOpts: {
      ajv: { formats: { "hoox-iso-utc-timestamp-v1": true } },
    },
    logger:
      options.logger === false
        ? false
        : {
            level: "info",
            timestamp: beijingPinoTimestamp,
            redact: {
              paths: [...FASTIFY_LOG_REDACT_PATHS],
              censor: "[REDACTED]",
            },
          },
  });
  if (options.onRoute) app.addHook("onRoute", options.onRoute);
  const service = new ApiService(normalizedDependencies);
  app.get(
    "/v1/public/user-app",
    { schema: { response: { 200: PublicUserAppSuccessEnvelopeSchema } } },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const reader = normalizedDependencies.publicUserApp;
      if (reader === undefined) throw new ApiFailure("dependency_unavailable");
      const settings = await reader.read();
      if (!settings) throw new ApiFailure("not_found");
      return success(request, settings);
    },
  );
  app.get(
    "/v1/public/user-app/features",
    { schema: { response: { 200: PublicUserAppFeaturesSuccessEnvelopeSchema } } },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const policy = await normalizedDependencies.readUserAppFeaturePolicy?.();
      if (policy === undefined) throw new ApiFailure("not_found");
      // 绑定 Agent 不使用已安装 Skill 时，技能中心的开关对运行无效，按关闭处理。
      const agentIgnoresSkills =
        policy.skillCenter &&
        (await normalizedDependencies.publicUserApp?.usesTenantSkills?.()) === false;
      return success(request, {
        teams: policy.teams && normalizedDependencies.teamCollaboration !== undefined,
        personalization:
          policy.personalization && normalizedDependencies.personalizations !== undefined,
        cloudDrive: policy.cloudDrive && normalizedDependencies.historyFiles !== undefined,
        scheduledTasks:
          policy.scheduledTasks && normalizedDependencies.scheduledTasks !== undefined,
        skillCenter:
          policy.skillCenter &&
          !agentIgnoresSkills &&
          normalizedDependencies.skillCenter !== undefined,
      });
    },
  );
  app.get("/v1/public/branding", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const branding = normalizeBranding(
      (await normalizedDependencies.publicBranding?.read()) ?? DEFAULT_BRANDING,
    );
    return success(request, branding);
  });
  const {
    authenticate,
    authenticateDefaultTenant,
    authenticateSelectedTenant,
    authenticateRunEventPage,
    tryAuthenticateExistingRunEventEndUser,
    identifyHuman,
  } = createRequestAuthentication(service);

  if (normalizedDependencies.resourceUploads !== undefined) {
    app.addContentTypeParser(
      "application/octet-stream",
      { parseAs: "buffer", bodyLimit: MAX_RESOURCE_UPLOAD_BYTES },
      (_request, body, done) => done(null, body),
    );
  }
  registerHttpMiddleware(app);

  registerHealthRoutes(app, normalizedDependencies);
  registerAutomationRoutes(app, normalizedDependencies.scheduledTasks, authenticate);
  registerAuthRoutes(app, normalizedDependencies);
  registerPersonalizationRoutes(
    app,
    normalizedDependencies.personalizations,
    authenticate,
    authenticateSelectedTenant,
  );
  registerDisplayPreferencesRoutes(app, normalizedDependencies.displayPreferences, identifyHuman);
  registerTeamRoutes(app, normalizedDependencies, authenticate, identifyHuman);
  registerThreadSearchRoute(app, normalizedDependencies.threadSearch, authenticateDefaultTenant);
  registerTeamInvitationRoutes(
    app,
    normalizedDependencies.teamInvitations,
    authenticateSelectedTenant,
    identifyHuman,
    normalizedDependencies.teamEmailInvitations,
  );
  registerSkillRoutes(app, normalizedDependencies.skillCenter, authenticate);
  registerEvaluationCommandRoute(app, normalizedDependencies.evaluationCommand);
  registerEvaluationAttachmentCommandRoute(app, normalizedDependencies.evaluationAttachmentCommand);
  registerPlaygroundRoutes(app, normalizedDependencies.playground, authenticate);
  registerAgentRoutes(app, normalizedDependencies, service, authenticate);
  registerHistoryFileRoutes(app, normalizedDependencies, authenticate, authenticateSelectedTenant);

  if (
    normalizedDependencies.resourceFilesystem !== undefined &&
    normalizedDependencies.blobs !== undefined
  ) {
    registerResourceFilesystemHttp(app, {
      ...normalizedDependencies.resourceFilesystem,
      ...(normalizedDependencies.teamRuntimeAccess === undefined
        ? {}
        : { teamRuntimeAccess: normalizedDependencies.teamRuntimeAccess }),
      blobs: normalizedDependencies.blobs,
    });
  }
  registerResourceUploadRoutes(
    app,
    normalizedDependencies.resourceUploads,
    authenticate,
    normalizedDependencies.resourceFilesystem === undefined ||
      normalizedDependencies.blobs === undefined
      ? undefined
      : {
          ...(normalizedDependencies.resourceFilesystem.resolveCloudDownload === undefined
            ? {}
            : {
                resolveCloudDownload:
                  normalizedDependencies.resourceFilesystem.resolveCloudDownload,
              }),
          ...(normalizedDependencies.resourceFilesystem.threadAttachments === undefined
            ? {}
            : { threadAttachments: normalizedDependencies.resourceFilesystem.threadAttachments }),
          ...(normalizedDependencies.downloadBlobsByHost === undefined
            ? {}
            : { downloadBlobsByHost: normalizedDependencies.downloadBlobsByHost }),
          blobs: normalizedDependencies.blobs,
        },
  );
  registerThreadAndRunRoutes(
    app,
    normalizedDependencies,
    createCapability,
    service,
    authenticate,
    authenticateSelectedTenant,
  );
  registerRunEventRoutes(
    app,
    normalizedDependencies,
    service,
    authenticate,
    authenticateRunEventPage,
    tryAuthenticateExistingRunEventEndUser,
  );
  registerRunFeedbackRoutes(app, normalizedDependencies, authenticate);
  registerArtifactRoutes(app, normalizedDependencies, service, authenticate);
  registerModelWireTraceRoutes(app, normalizedDependencies, service, authenticate);

  return app;
}
