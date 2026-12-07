import {
  evaluationAttachmentProxyClient,
  evaluationCommandClient,
  startEvaluationLoop,
} from "./evaluation-loop.js";
import { prepareEvaluationReviewer } from "./evaluation-reviewer.js";
import {
  createAdminAccessTokenAuthResolver,
  createAdminSessionAuthResolver,
} from "./session-auth.js";
import { randomUUID } from "node:crypto";
import {
  AdminControlService,
  ExternalToolAdminService,
  type DeploymentSettingDescriptor,
  type MemoryProviderConfiguration,
  type ModelProviderConfiguration,
  ProviderProbeError,
  type ProviderProbePort,
  redactProbeMessage,
  RunExplorerService,
} from "@hoox/admin-control";
import { bytesEqualConstantTime, userId } from "@hoox/domain";
import { readTeamInvitationPublicOrigin } from "@hoox/identity";
import { type AuthContextResolver, createProductionJwtAuthResolver } from "@hoox/identity/auth";
import {
  ModelProviderCredentialCipher,
  ExternalToolCredentialCipher,
  ExternalToolDraftCredentialCipher,
  PgExternalToolAdminRepository,
  PgAdminControlRepository,
  PgAdminAccessTokenRepository,
  PgBrandingRepository,
  PgUserAppRepository,
  PgUserAppFeatureSettingsRepository,
  PgIntegrationAdminRepository,
  PgAdminRunExplorerRepository,
  PgAgentDefinitionRepository,
  PgEvaluationRepository,
  PgEvaluationDriver,
  PgIdentityConfigurationRepository,
  PgSandboxControlRepository,
  PgSkillPublicationAuthorization,
  PgSkillPublicationRepository,
  probeS3StableSkillPublisher,
  S3StableSkillPublisher,
} from "@hoox/persistence/admin";
import {
  createS3BlobStore,
  PgBlobLifecycleRepository,
  RUNTIME_BLOB_OBJECT_PREFIX,
} from "@hoox/persistence/blob";
import { PgRunTrajectoryStore } from "@hoox/persistence/trajectory";
import { createPostgresPool, probePostgres, WebhookSecretCipher } from "@hoox/persistence/postgres";
import {
  loadProductionTlsCredentials,
  type ProcessSignalSource,
  productionTrustProxy,
  type ServiceAssemblyFactory,
  startServiceProcess,
} from "@hoox/process-runtime";
import { probeConfiguredSandbox } from "@hoox/sandbox";
import { previewHttpToolDeclaration, probeMcpEndpoint } from "@hoox/tool-router";
import { SkillPublicationService } from "@hoox/skill";
import { type AdminControlApiAppOptions, createAdminControlApiApp } from "./app.js";
import { createIdentityAdminService } from "./identity-configuration.js";
import { createPiModelCatalog } from "./pi-model-catalog.js";
import type { AdminControlApiProcessConfiguration } from "./process-entry.js";

interface ProcessOptions {
  readonly signalSource?: ProcessSignalSource;
  readonly onShutdownFailure?: (error: Error) => void;
}

const productionAssembler: ServiceAssemblyFactory<AdminControlApiProcessConfiguration> = {
  async assemble(configuration) {
    if (
      configuration.runtimeEnvironment !== "production" ||
      configuration.production === undefined ||
      configuration.developmentAuth !== undefined ||
      configuration.databaseAdminControlRole === undefined ||
      configuration.databaseSkillPublisherRole === undefined ||
      configuration.databaseSsl === undefined ||
      configuration.skillPublisherDatabaseSsl === undefined
    ) {
      throw new Error("PRODUCTION_ADMIN_CONTROL_ASSEMBLY_FORBIDDEN");
    }
    const tls = await loadProductionTlsCredentials(configuration.production.transport);
    return assembleRealService(configuration, {
      auth: createAdminSessionAuthResolver(
        configuration.identityApiUrl ?? "http://127.0.0.1:3001",
        createProductionJwtAuthResolver(configuration.production.jwt),
      ),
      appOptions: {
        logger: true,
        trustProxy: productionTrustProxy(configuration.production.transport),
        ...(tls === undefined ? {} : { https: tls }),
      },
      expectedRole: configuration.databaseAdminControlRole,
      expectedPublisherRole: configuration.databaseSkillPublisherRole,
      applicationName: "hoox-admin-control-api-production",
    });
  },
};

const developmentAssembler: ServiceAssemblyFactory<AdminControlApiProcessConfiguration> = {
  async assemble(configuration) {
    if (
      configuration.runtimeEnvironment === "production" ||
      configuration.production !== undefined ||
      configuration.databaseSsl !== undefined
    ) {
      throw new Error("DEVELOPMENT_ADMIN_CONTROL_ASSEMBLY_FORBIDDEN");
    }
    return assembleRealService(configuration, {
      auth: createAdminSessionAuthResolver(
        configuration.identityApiUrl ?? "http://127.0.0.1:3001",
        configuration.developmentAuth === undefined ? undefined : developmentAuth(configuration),
      ),
      appOptions: { logger: false, trustProxy: false },
      ...(configuration.databaseAdminControlRole === undefined
        ? {}
        : { expectedRole: configuration.databaseAdminControlRole }),
      ...(configuration.databaseSkillPublisherRole === undefined
        ? {}
        : { expectedPublisherRole: configuration.databaseSkillPublisherRole }),
      applicationName: "hoox-admin-control-api-development",
    });
  },
};

async function assembleRealService(
  configuration: AdminControlApiProcessConfiguration,
  input: {
    readonly auth: AuthContextResolver;
    readonly appOptions: AdminControlApiAppOptions;
    readonly expectedRole?: string;
    readonly expectedPublisherRole?: string;
    readonly applicationName: string;
  },
) {
  const controlPool = createPostgresPool({
    connectionString: configuration.databaseUrl,
    ...(configuration.databaseSsl === undefined ? {} : { ssl: configuration.databaseSsl }),
    schema: configuration.databaseSchema,
    ...(input.expectedRole === undefined ? {} : { expectedRuntimeRole: input.expectedRole }),
    applicationName: input.applicationName,
  });
  const skillPublisherPool = createPostgresPool({
    connectionString: configuration.skillPublisherDatabaseUrl,
    ...(configuration.skillPublisherDatabaseSsl === undefined
      ? {}
      : { ssl: configuration.skillPublisherDatabaseSsl }),
    schema: configuration.databaseSchema,
    ...(input.expectedPublisherRole === undefined
      ? {}
      : { expectedRuntimeRole: input.expectedPublisherRole }),
    applicationName: `${input.applicationName}-skill-publisher`,
  });
  let publisher: S3StableSkillPublisher | undefined;
  let app: ReturnType<typeof createAdminControlApiApp> | undefined;
  try {
    publisher = new S3StableSkillPublisher({
      endpoint: configuration.objectStorage.endpoint,
      bucket: configuration.objectStorage.bucket,
      region: configuration.objectStorage.region,
      accessKeyId: configuration.objectStorage.accessKeyId,
      secretAccessKey: configuration.objectStorage.secretAccessKey,
      forcePathStyle: configuration.objectStorage.forcePathStyle,
      ...(configuration.objectStorage.conditionalWrite === undefined
        ? {}
        : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
    });
    const activePublisher = publisher;
    const repository = new PgAdminControlRepository(
      controlPool,
      new ModelProviderCredentialCipher(configuration.providerSecrets.modelCredentialEncryptionKey),
      configuration.providerSecrets.modelApiKey,
    );
    const accessTokens = new PgAdminAccessTokenRepository(controlPool);
    const trajectoryBlobs = createS3BlobStore(
      {
        ...configuration.trajectoryObjectStorage,
        prefix: RUNTIME_BLOB_OBJECT_PREFIX,
        maxBlobSizeBytes: 32 * 1024 * 1024,
      },
      new PgBlobLifecycleRepository(controlPool, { objectPrefix: RUNTIME_BLOB_OBJECT_PREFIX }),
    );
    const trajectoryStore = new PgRunTrajectoryStore(controlPool, trajectoryBlobs, undefined, 30);
    const controlPostgresProbe = () => probePostgres(controlPool, input.expectedRole);
    const skillPostgresProbe = () => probePostgres(skillPublisherPool, input.expectedPublisherRole);
    const objectStorageProbe = () => probeS3StableSkillPublisher(activePublisher);
    const sandboxRepository = new PgSandboxControlRepository(
      controlPool,
      new ModelProviderCredentialCipher(configuration.providerSecrets.modelCredentialEncryptionKey),
    );
    const explorer = new PgAdminRunExplorerRepository(controlPool);
    const publications = new SkillPublicationService(
      new PgSkillPublicationAuthorization(skillPublisherPool),
      new PgSkillPublicationRepository(skillPublisherPool, activePublisher),
    );
    const evaluations = new PgEvaluationRepository(
      controlPool,
      evaluationAttachmentProxyClient(configuration.identityApiUrl ?? "http://127.0.0.1:3001"),
    );
    const userAppFeatures = new PgUserAppFeatureSettingsRepository(controlPool);
    const hasInvitationOrigin =
      readTeamInvitationPublicOrigin(configuration.invitationPublicOrigin) !== undefined;
    const dependencies = {
      ...(configuration.demoReleaseId === undefined
        ? {}
        : { demoReleaseId: configuration.demoReleaseId }),
      branding: new PgBrandingRepository(controlPool),
      userApp: new PgUserAppRepository(controlPool),
      teamCreatorDirectory: userAppFeatures,
      userAppFeatures: {
        read: userAppFeatures.read.bind(userAppFeatures),
        save: userAppFeatures.save.bind(userAppFeatures),
        mailConfigured: async (userId: string) =>
          hasInvitationOrigin && (await userAppFeatures.isInvitationMailConfigured(userId)),
      },
      integrations: new PgIntegrationAdminRepository(
        controlPool,
        configuration.providerSecrets.webhookSecretEncryptionKey === undefined
          ? undefined
          : new WebhookSecretCipher(configuration.providerSecrets.webhookSecretEncryptionKey),
      ),
      sandbox: {
        overview: sandboxRepository.overview.bind(sandboxRepository),
        saveProfile: sandboxRepository.saveProfile.bind(sandboxRepository),
        publishRouting: sandboxRepository.publishRouting.bind(sandboxRepository),
        probeProfile: (
          userId: string,
          providerKey: Parameters<typeof sandboxRepository.probeProfile>[1],
          revision: number,
        ) =>
          sandboxRepository.probeProfile(userId, providerKey, revision, async (profile, apiKey) =>
            probeConfiguredSandbox({
              providerKey: profile.providerKey,
              endpoint: profile.endpoint,
              ...(profile.cubeProxy === undefined ? {} : { cubeProxy: profile.cubeProxy }),
              ...(apiKey === undefined ? {} : { apiKey }),
              ...profile.policy,
            }),
          ),
      },
      externalTools: new ExternalToolAdminService(
        new PgExternalToolAdminRepository(
          controlPool,
          new ExternalToolCredentialCipher(
            configuration.providerSecrets.modelCredentialEncryptionKey,
          ),
          new ExternalToolDraftCredentialCipher(
            configuration.providerSecrets.modelCredentialEncryptionKey,
          ),
        ),
        (input) => probeMcpEndpoint(input, configuration.externalToolsAllowPrivateAddresses),
        (input) => {
          const { credentialRef: _credentialRef, ...preview } = previewHttpToolDeclaration(input);
          return { ...preview, publishable: false };
        },
      ),
      agents: new PgAgentDefinitionRepository(controlPool),
      independentEvaluations: evaluations,
      runs: new RunExplorerService(
        explorer,
        () => `run_content_${randomUUID().replaceAll("-", "")}`,
        trajectoryStore,
      ),
      auth: createAdminAccessTokenAuthResolver(accessTokens, input.auth),
      controlAccess: repository,
      accessTokens,
      identity: createIdentityAdminService({
        repository: new PgIdentityConfigurationRepository(controlPool),
        roles: repository,
        secret: configuration.betterAuthSecret,
      }),
      control: new AdminControlService(
        repository,
        repository,
        createProviderProbes(configuration),
        deploymentSettings(configuration),
        configuration.runtimeEnvironment,
      ),
      modelCatalog: createPiModelCatalog(),
      skills: {
        publications,
      },
      skillNamespaces: publications,
      readiness: {
        probe: async () => {
          await controlPostgresProbe();
          // 发布角色失效时不得继续携带对象存储凭据探测 MinIO/S3。
          await skillPostgresProbe();
          await objectStorageProbe();
        },
      },
    };
    app = createAdminControlApiApp(dependencies, input.appOptions);
    await dependencies.readiness.probe();
    await app.listen({ host: configuration.listenHost, port: configuration.listenPort });
    const listeningApp = app;
    const pollMs = configuration.evaluationPollMs ?? 1000;
    const stopLoop = startEvaluationLoop(
      new PgEvaluationDriver(
        controlPool,
        evaluationCommandClient(configuration.identityApiUrl ?? "http://127.0.0.1:3001"),
        (user, tenant, run, deadline) => explorer.evaluationEvidence(user, tenant, run, deadline),
        {
          pollMs,
          globalLimit: configuration.evaluationGlobalConcurrency ?? 8,
          leaseMs: 30000,
          onArgumentRetentionIssue: (issue) => console.warn("评测参数留存清理未完成", { issue }),
        },
        async ({
          userId,
          model,
          rubric,
          assertionIndex,
          caseInput,
          evidence,
          signal,
          deadline,
        }) => {
          const resolved = await repository.resolveEvaluationReviewerProvider(
            userId,
            model,
            deadline,
          );
          if (!resolved) throw new Error("reviewer_revision_or_credential_unavailable");
          return prepareEvaluationReviewer({
            model,
            configuration: resolved.configuration,
            apiKey: resolved.apiKey,
            rubric,
            assertionIndex,
            caseInput,
            evidence,
            signal,
          });
        },
        () => evaluations.cleanupReleasedAttachments(),
      ),
      pollMs,
    );
    return Object.freeze({
      stopAccepting: async () => {
        await Promise.all([stopLoop(), listeningApp.close()]);
      },
      resources: Object.freeze([
        {
          name: "evaluation-attachments",
          close: async () => {
            evaluations.close();
          },
        },
        { name: "object-storage", close: async () => activePublisher.close() },
        { name: "skill-publisher-postgres", close: () => skillPublisherPool.end() },
        { name: "admin-control-postgres", close: () => controlPool.end() },
      ]),
      readiness: Object.freeze([
        { name: "admin-control-postgres", probe: controlPostgresProbe },
        { name: "skill-publisher-postgres", probe: skillPostgresProbe },
        { name: "object-storage", probe: objectStorageProbe },
      ]),
    });
  } catch (error) {
    if (app !== undefined) await app.close().catch(() => undefined);
    if (publisher !== undefined) {
      try {
        publisher.close();
      } catch {
        // S3 客户端关闭失败不能阻止两个 PG pool 的启动失败清理。
      }
    }
    await skillPublisherPool.end().catch(() => undefined);
    await controlPool.end().catch(() => undefined);
    throw error;
  }
}

export function createProviderProbes(
  configuration: AdminControlApiProcessConfiguration,
): ProviderProbePort {
  const modelProbeTimeoutMs = 5_000;
  return Object.freeze({
    probeModel: async (model: ModelProviderConfiguration, apiKey: string) => {
      const base = new URL(model.baseUrl);
      const endpoint = new URL(
        "chat/completions",
        base.href.endsWith("/") ? base : `${base.href}/`,
      );
      const configuredModel = model.models.find(
        (candidate) => candidate.id === model.defaultModelId && candidate.enabled,
      );
      if (configuredModel === undefined) {
        throw new ProviderProbeError("模型连接测试失败：默认模型未配置或未启用");
      }
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: model.defaultModelId,
            messages: [{ role: "user", content: "Reply with OK." }],
            max_tokens: Math.min(configuredModel.maxTokens, 32),
            stream: false,
          }),
          redirect: "error",
          signal: AbortSignal.timeout(modelProbeTimeoutMs),
        });
      } catch (error) {
        throw new ProviderProbeError(
          formatProbeTransportError("模型", error, modelProbeTimeoutMs, apiKey),
        );
      }
      if (!response.ok) {
        const snippet = await readProviderErrorSnippet(response, 8 * 1024, apiKey);
        const summary = formatProbeHttpStatus(response.status, model.defaultModelId);
        throw new ProviderProbeError(
          redactProbeMessage(
            snippet === undefined
              ? `模型连接测试失败：${summary}`
              : `模型连接测试失败：${summary}：${snippet}`,
            apiKey,
            320,
          ),
        );
      }
      let payload: unknown;
      try {
        payload = JSON.parse(await readBoundedText(response, 64 * 1024)) as unknown;
      } catch (error) {
        if (error instanceof Error && error.message === "PROVIDER_RESPONSE_TOO_LARGE") {
          throw new ProviderProbeError("模型连接测试失败：上游响应超过 64 KiB 限制");
        }
        throw new ProviderProbeError(
          "模型连接测试失败：上游返回非 JSON 响应，请检查接口地址是否为 OpenAI 兼容端点",
        );
      }
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("choices" in payload) ||
        !Array.isArray(payload.choices) ||
        !payload.choices.some((choice) => {
          if (typeof choice !== "object" || choice === null || !("message" in choice)) return false;
          const message = choice.message;
          if (typeof message !== "object" || message === null) return false;
          const content = "content" in message ? message.content : undefined;
          const reasoning = "reasoning_content" in message ? message.reasoning_content : undefined;
          return typeof content === "string" || typeof reasoning === "string";
        })
      ) {
        throw new ProviderProbeError(
          "模型连接测试失败：上游返回格式不符合 OpenAI Chat Completions 协议（缺少 choices[].message）",
        );
      }
    },
    probeMemory: async (memory: MemoryProviderConfiguration, managedApiKey?: string) => {
      const apiKey =
        memory.apiSecretRef === "managed:memory-api"
          ? managedApiKey
          : configuration.providerSecrets.memoryApiKey;
      if (apiKey === undefined) {
        throw new ProviderProbeError("记忆连接测试失败：未找到已配置的 API Key");
      }
      let response: Response;
      try {
        response = await fetch(new URL(memory.baseUrl), {
          method: "HEAD",
          headers: { authorization: `Token ${apiKey}` },
          redirect: "error",
          signal: AbortSignal.timeout(memory.requestTimeoutMs),
        });
      } catch (error) {
        throw new ProviderProbeError(
          formatProbeTransportError("记忆", error, memory.requestTimeoutMs, apiKey),
        );
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ProviderProbeError(`记忆连接测试失败：${formatProbeHttpStatus(response.status)}`);
      }
      await response.body?.cancel();
    },
  });
}

function formatProbeHttpStatus(status: number, modelId?: string): string {
  switch (status) {
    case 400:
      return "HTTP 400（请求参数或模型不兼容）";
    case 401:
      return "HTTP 401（API Key 无效或未授权）";
    case 403:
      return "HTTP 403（无权访问该接口或模型）";
    case 404:
      return modelId === undefined
        ? "HTTP 404（接口地址不存在）"
        : `HTTP 404（接口地址或默认模型「${modelId}」不存在）`;
    case 408:
      return "HTTP 408（上游请求超时）";
    case 422:
      return "HTTP 422（请求参数无法处理）";
    case 429:
      return "HTTP 429（请求限流或配额不足）";
    default:
      return status >= 500 ? `HTTP ${status}（上游服务异常）` : `HTTP ${status}`;
  }
}

function formatProbeTransportError(
  label: "模型" | "记忆",
  error: unknown,
  timeoutMs: number,
  apiKey: string,
): string {
  const err = error instanceof Error ? error : undefined;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    return `${label}连接测试失败：请求超时（超过 ${seconds} 秒）`;
  }
  const cause =
    err !== undefined && "cause" in err && typeof err.cause === "object" && err.cause !== null
      ? (err.cause as { readonly code?: unknown; readonly message?: unknown })
      : undefined;
  const causeMessage = typeof cause?.message === "string" ? cause.message : (err?.message ?? "");
  if (/redirect/iu.test(causeMessage)) {
    return `${label}连接测试失败：接口返回重定向，请填写最终 HTTPS 地址`;
  }
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return `${label}连接测试失败：无法解析域名（${code}）`;
  }
  if (code === "ECONNREFUSED") {
    return `${label}连接测试失败：目标服务拒绝连接（${code}）`;
  }
  if (code === "ECONNRESET") {
    return `${label}连接测试失败：连接被远端重置（${code}）`;
  }
  if (
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT"
  ) {
    return `${label}连接测试失败：连接超时（${code}）`;
  }
  if (
    code !== undefined &&
    (code.startsWith("CERT_") ||
      code.startsWith("ERR_TLS_") ||
      code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
      code === "DEPTH_ZERO_SELF_SIGNED_CERT")
  ) {
    return `${label}连接测试失败：TLS 证书校验失败（${code}）`;
  }
  const safeCode = code === undefined ? "" : redactProbeMessage(code, apiKey, 48);
  return safeCode === ""
    ? `${label}连接测试失败：无法连接目标服务`
    : `${label}连接测试失败：无法连接目标服务（${safeCode}）`;
}

async function readProviderErrorSnippet(
  response: Response,
  maximumBytes: number,
  apiKey: string,
): Promise<string | undefined> {
  let raw = "";
  try {
    const reader = response.body?.getReader();
    if (reader === undefined) return undefined;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      const remaining = maximumBytes - size;
      if (remaining <= 0) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (item.value.byteLength > remaining) {
        chunks.push(item.value.subarray(0, remaining));
        size += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(item.value);
      size += item.value.byteLength;
    }
    const merged = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    raw = new TextDecoder("utf-8", { fatal: false }).decode(merged).trim();
  } catch {
    return undefined;
  }
  if (raw === "") return undefined;
  let extracted: string | undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    extracted = extractUpstreamErrorMessage(parsed);
  } catch {
    if (!/^<(?:!doctype|html|[a-z])/iu.test(raw)) {
      extracted = raw;
    }
  }
  if (extracted === undefined) return undefined;
  const sanitized = redactProbeMessage(extracted, apiKey, 160);
  return sanitized === "" ? undefined : sanitized;
}

function extractUpstreamErrorMessage(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const record = payload as Record<string, unknown>;
  if (typeof record.error === "object" && record.error !== null) {
    const nested = record.error as Record<string, unknown>;
    if (typeof nested.message === "string" && nested.message.trim() !== "") return nested.message;
    if (typeof nested.code === "string" && nested.code.trim() !== "") return nested.code;
    if (typeof nested.type === "string" && nested.type.trim() !== "") return nested.type;
  }
  for (const key of ["error", "message", "detail", "msg"] as const) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  }
  return undefined;
}

async function readBoundedText(response: Response, maximumBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const item = await reader.read();
    if (item.done) break;
    size += item.value.byteLength;
    if (size > maximumBytes) {
      await reader.cancel();
      throw new Error("PROVIDER_RESPONSE_TOO_LARGE");
    }
    chunks.push(item.value);
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(merged);
}

function deploymentSettings(
  configuration: AdminControlApiProcessConfiguration,
): readonly DeploymentSettingDescriptor[] {
  return Object.freeze([
    descriptor(
      "ADMIN_CONTROL_DATABASE_URL",
      "bootstrap",
      true,
      "后台控制面数据库连接，仅部署时修改",
    ),
    descriptor(
      "DATABASE_ADMIN_CONTROL_ROLE",
      "bootstrap",
      configuration.databaseAdminControlRole !== undefined,
      "后台控制面最小权限数据库角色",
    ),
    descriptor(
      "SKILL_PUBLISHER_DATABASE_URL",
      "bootstrap",
      true,
      "Skill 发布专用数据库连接，与控制面角色隔离",
    ),
    descriptor(
      "DATABASE_SKILL_PUBLISHER_ROLE",
      "bootstrap",
      configuration.databaseSkillPublisherRole !== undefined,
      "Skill 发布最小权限数据库角色",
    ),
    descriptor(
      "SKILL_PUBLISHER_S3_*",
      "secret",
      true,
      "Skill 发布对象存储凭据，只能通过部署系统轮换",
    ),
    descriptor(
      "ADMIN_CONTROL_JWT_SIGNING_KEYS",
      "secret",
      configuration.production !== undefined,
      "管理身份签名密钥，只能轮换部署",
    ),
    descriptor(
      "MODEL_CREDENTIAL_ENCRYPTION_KEY",
      "secret",
      true,
      "模型与记忆凭据的稳定平台主密钥，不能调用任何 Provider",
    ),
    descriptor("MODEL_API_KEY", "secret", true, "没有 active 模型配置时的兼容回退凭据"),
    descriptor(
      "MEM0_API_KEY",
      "secret",
      configuration.providerSecrets.memoryApiKey !== undefined,
      "记忆 Provider 兼容回退密钥，日常可在后台配置托管密钥",
    ),
    descriptor(
      "MEM0_SCOPE_HMAC_KEY",
      "secret",
      configuration.runtimeDeploymentSettings.memoryScopeKeyConfigured,
      "既有 Mem0 用户作用域密钥，迁移 API Key 后须保持稳定；新部署可由平台派生",
    ),
    descriptor(
      "THREAD_CONTEXT_COMPACTION_ENABLED",
      "restart_required",
      configuration.runtimeDeploymentSettings.compactionEnabledConfigured,
      "Runtime compaction 总开关；百分比和预算可在线保存，该开关需要重新部署",
    ),
    descriptor(
      "THREAD_CONTEXT_COMPACTION_PATH",
      "restart_required",
      configuration.runtimeDeploymentSettings.compactionPathConfigured,
      "Runtime compaction 执行路径，需要重新部署",
    ),
    descriptor(
      "HISTORY_DIRECTORY_TIME_ZONE",
      "restart_required",
      configuration.runtimeDeploymentSettings.historyTimeZoneConfigured,
      "历史目录和定时任务时区，需要重新部署",
    ),
  ]);
}

function descriptor(
  key: string,
  category: DeploymentSettingDescriptor["category"],
  configured: boolean,
  description: string,
): DeploymentSettingDescriptor {
  return Object.freeze({
    key,
    category,
    source: "environment",
    configured,
    mutable: false,
    description,
  });
}

function developmentAuth(configuration: AdminControlApiProcessConfiguration): AuthContextResolver {
  if (
    configuration.runtimeEnvironment === "production" ||
    configuration.developmentAuth === undefined
  ) {
    throw new Error("DEVELOPMENT_ADMIN_CONTROL_AUTH_FORBIDDEN");
  }
  const accepted = Buffer.from(`Bearer ${configuration.developmentAuth.token}`, "utf8");
  const principal = Object.freeze({ userId: userId(configuration.developmentAuth.userId) });
  return Object.freeze({
    resolve: async (request: { readonly authorization: string | undefined }) => {
      if (request.authorization === undefined) return undefined;
      const presented = Buffer.from(request.authorization, "utf8");
      return bytesEqualConstantTime(presented, accepted) ? principal : undefined;
    },
  });
}

export function startProductionAdminControlApiProcess(
  configuration: AdminControlApiProcessConfiguration,
  options: ProcessOptions = {},
) {
  return startServiceProcess({
    serviceName: "admin-control-api",
    configuration,
    shutdownTimeoutMilliseconds: configuration.shutdownTimeoutMilliseconds,
    assembler: productionAssembler,
    ...(options.signalSource === undefined ? {} : { signalSource: options.signalSource }),
    ...(options.onShutdownFailure === undefined
      ? {}
      : { onShutdownFailure: options.onShutdownFailure }),
  });
}

export function startDevelopmentAdminControlApiProcess(
  configuration: AdminControlApiProcessConfiguration,
  options: ProcessOptions = {},
) {
  return startServiceProcess({
    serviceName: "admin-control-api",
    configuration,
    shutdownTimeoutMilliseconds: configuration.shutdownTimeoutMilliseconds,
    assembler: developmentAssembler,
    ...(options.signalSource === undefined ? {} : { signalSource: options.signalSource }),
    ...(options.onShutdownFailure === undefined
      ? {}
      : { onShutdownFailure: options.onShutdownFailure }),
  });
}
