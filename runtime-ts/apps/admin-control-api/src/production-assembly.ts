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
import { DEFAULT_AGENT_HARNESS_PROMPT } from "@hoox/prompt-builder";
import {
  AdminControlService,
  ExternalToolAdminService,
  HttpToolAdminService,
  type DeploymentSettingDescriptor,
  type MemoryProviderConfiguration,
  type ModelProviderConfiguration,
  ProviderProbeError,
  type ProviderProbePort,
  RunExplorerService,
} from "@hoox/admin-control";
import {
  discoverProviderModels,
  formatProtocolHttpStatus,
  formatProtocolTransportError,
  ModelProtocolProbeError,
  probeModelProvider,
} from "@hoox/pi-adapter/model-protocol";
import { bytesEqualConstantTime, userId } from "@hoox/domain";
import { readTeamInvitationPublicOrigin } from "@hoox/identity";
import { type AuthContextResolver, createProductionJwtAuthResolver } from "@hoox/identity/auth";
import {
  ModelProviderCredentialCipher,
  ExternalToolCredentialCipher,
  ExternalToolDraftCredentialCipher,
  PgExternalToolAdminRepository,
  PgAdminControlRepository,
  PgRuntimeConfigTransfer,
  PgAdminWebToolsConfigurationRepository,
  PgAdminAccessTokenRepository,
  PgBrandingRepository,
  PgUserAppRepository,
  PgUserAppFeatureSettingsRepository,
  PgIntegrationAdminRepository,
  PgAdminRunExplorerRepository,
  PgRunScreeningRepository,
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
  MAX_IN_MEMORY_BLOB_SIZE_BYTES,
  PgBlobLifecycleRepository,
  RUNTIME_BLOB_OBJECT_PREFIX,
} from "@hoox/persistence/blob";
import { PgRunTrajectoryStore, RunTrajectoryCipher } from "@hoox/persistence/trajectory";
import { createPostgresPool, probePostgres, WebhookSecretCipher } from "@hoox/persistence/postgres";
import {
  loadProductionTlsCredentials,
  type ProcessSignalSource,
  productionTrustProxy,
  type ServiceAssemblyFactory,
  startServiceProcess,
} from "@hoox/process-runtime";
import { probeConfiguredSandbox, SandboxProbeError } from "@hoox/sandbox";
import {
  checkHttpToolTarget,
  runHttpToolTrial,
  previewHttpToolDeclaration,
  probeMcpEndpoint,
  WebProviderClient,
} from "@hoox/tool-router";
import { SkillPublicationService } from "@hoox/skill";
import { type AdminControlApiAppOptions, createAdminControlApiApp } from "./app.js";
import { createIdentityAdminService } from "./identity-configuration.js";
import { createPiModelCatalog } from "./pi-model-catalog.js";
import { startRunScreeningLoop } from "./run-screening-loop.js";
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
      appOptions: { logger: true, trustProxy: false },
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
    const cipher = new ModelProviderCredentialCipher(
      configuration.providerSecrets.modelCredentialEncryptionKey,
    );
    const probes = createProviderProbes(configuration);
    const probeSandbox: Parameters<PgSandboxControlRepository["probeProfile"]>[3] = async (
      profile,
      apiKey,
    ) => {
      try {
        return await probeConfiguredSandbox({
          providerKey: profile.providerKey,
          endpoint: profile.endpoint,
          ...(profile.cubeProxy === undefined ? {} : { cubeProxy: profile.cubeProxy }),
          ...(apiKey === undefined ? {} : { apiKey }),
          ...profile.policy,
        });
      } catch (error) {
        if (error instanceof SandboxProbeError) {
          return {
            healthy: false,
            browserReady: false,
            failureCode: error.code,
            ...(error.browserMemoryMb === undefined
              ? {}
              : { browserMemoryMb: error.browserMemoryMb }),
          };
        }
        throw error;
      }
    };
    const repository = new PgAdminControlRepository(
      controlPool,
      cipher,
      configuration.providerSecrets.modelApiKey,
    );
    const accessTokens = new PgAdminAccessTokenRepository(controlPool);
    const trajectoryBlobs = createS3BlobStore(
      {
        ...configuration.trajectoryObjectStorage,
        prefix: RUNTIME_BLOB_OBJECT_PREFIX,
        maxBlobSizeBytes: MAX_IN_MEMORY_BLOB_SIZE_BYTES,
      },
      new PgBlobLifecycleRepository(controlPool, { objectPrefix: RUNTIME_BLOB_OBJECT_PREFIX }),
    );
    const trajectoryStore = new PgRunTrajectoryStore(controlPool, trajectoryBlobs, undefined, {
      cipher: new RunTrajectoryCipher(configuration.providerSecrets.modelCredentialEncryptionKey),
    });
    const controlPostgresProbe = () => probePostgres(controlPool, input.expectedRole);
    const skillPostgresProbe = () => probePostgres(skillPublisherPool, input.expectedPublisherRole);
    const objectStorageProbe = () => probeS3StableSkillPublisher(activePublisher);
    const sandboxRepository = new PgSandboxControlRepository(controlPool, cipher);
    const explorer = new PgAdminRunExplorerRepository(controlPool, trajectoryBlobs);
    const runScreening = new PgRunScreeningRepository(controlPool, cipher, undefined, {
      trajectories: trajectoryStore,
      blobs: trajectoryBlobs,
      skills: activePublisher,
      defaultHarness: DEFAULT_AGENT_HARNESS_PROMPT,
      platformSecrets: [
        configuration.betterAuthSecret,
        ...Object.values(configuration.providerSecrets),
        ...[configuration.objectStorage, configuration.trajectoryObjectStorage].flatMap(
          (storage) => [
            storage.accessKeyId,
            storage.secretAccessKey,
            new URL(storage.endpoint).hostname,
          ],
        ),
        ...(configuration.identityApiUrl ? [new URL(configuration.identityApiUrl).hostname] : []),
      ].filter((value): value is string => typeof value === "string" && value.length > 0),
    });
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
    const toolRepository = new PgExternalToolAdminRepository(
      controlPool,
      new ExternalToolCredentialCipher(configuration.providerSecrets.modelCredentialEncryptionKey),
      new ExternalToolDraftCredentialCipher(
        configuration.providerSecrets.modelCredentialEncryptionKey,
      ),
    );
    const toolPolicy = {
      allowPrivate: configuration.externalToolsAllowPrivateAddresses,
      platformHosts: [
        ...new Set(
          [
            configuration.databaseUrl,
            configuration.skillPublisherDatabaseUrl,
            configuration.objectStorage.endpoint,
            configuration.trajectoryObjectStorage.endpoint,
            configuration.identityApiUrl,
            configuration.adminWebUrl,
          ]
            .flatMap((value) => {
              const host = value ? new URL(value).hostname : "";
              return host ? [host] : [];
            })
            .concat(configuration.cubePlatformHosts ?? []),
        ),
      ],
    };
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
        ) => sandboxRepository.probeProfile(userId, providerKey, revision, probeSandbox),
      },
      httpTools: new HttpToolAdminService(toolRepository, {
        check: async (endpoint, timeoutMs) => {
          await checkHttpToolTarget(endpoint, timeoutMs, toolPolicy);
        },
        trial: (input) => runHttpToolTrial(input, toolPolicy),
      }),
      externalTools: new ExternalToolAdminService(
        toolRepository,
        (input) => probeMcpEndpoint(input, toolPolicy.allowPrivate, toolPolicy.platformHosts),
        (input) => {
          const { credentialRef: _credentialRef, ...preview } = previewHttpToolDeclaration(input);
          return { ...preview, publishable: false };
        },
      ),
      agents: new PgAgentDefinitionRepository(controlPool),
      independentEvaluations: evaluations,
      runScreening,
      runs: new RunExplorerService(
        explorer,
        () => `run_content_${randomUUID().replaceAll("-", "")}`,
        trajectoryStore,
      ),
      auth: createAdminAccessTokenAuthResolver(accessTokens, input.auth),
      controlAccess: repository,
      runtimeConfig: new PgRuntimeConfigTransfer(controlPool, cipher, probes, probeSandbox),
      accessTokens,
      ...(configuration.adminWebUrl === undefined
        ? {}
        : { adminWebUrl: configuration.adminWebUrl }),
      identity: createIdentityAdminService({
        repository: new PgIdentityConfigurationRepository(controlPool),
        roles: repository,
        secret: configuration.betterAuthSecret,
      }),
      control: new AdminControlService(
        repository,
        repository,
        probes,
        deploymentSettings(configuration),
        configuration.runtimeEnvironment,
      ),
      modelCatalog: createPiModelCatalog(),
      webTools: {
        repository: new PgAdminWebToolsConfigurationRepository(controlPool, cipher),
        client: new WebProviderClient(),
      },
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
    const evaluationConcurrency = configuration.evaluationGlobalConcurrency ?? 8;
    const stopScreening = startRunScreeningLoop(runScreening);
    const stopLoop = startEvaluationLoop(
      new PgEvaluationDriver(
        controlPool,
        evaluationCommandClient(configuration.identityApiUrl ?? "http://127.0.0.1:3001"),
        (user, tenant, run, deadline) => explorer.evaluationEvidence(user, tenant, run, deadline),
        {
          pollMs,
          globalLimit: evaluationConcurrency,
          leaseMs: 30000,
          onArgumentRetentionIssue: (issue) => console.warn("评测参数留存清理未完成", { issue }),
        },
        async ({
          userId,
          model,
          rubric,
          assertionIndex,
          caseInput,
          priorTurns,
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
            ...(priorTurns === undefined ? {} : { priorTurns }),
            evidence,
            signal,
          });
        },
        () => evaluations.cleanupReleasedAttachments(),
      ),
      pollMs,
      Math.min(evaluationConcurrency, 8),
    );
    return Object.freeze({
      stopAccepting: async () => {
        await Promise.all([stopLoop(), stopScreening(), listeningApp.close()]);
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
      try {
        await probeModelProvider({
          providerKey: model.providerKey,
          protocol: model.protocol,
          baseUrl: model.baseUrl,
          apiKey,
          defaultModelId: model.defaultModelId,
          models: model.models,
          timeoutMs: modelProbeTimeoutMs,
        });
      } catch (error) {
        if (error instanceof ModelProtocolProbeError) {
          throw new ProviderProbeError(error.message);
        }
        throw error;
      }
    },
    discoverModels: async (
      input: Parameters<NonNullable<ProviderProbePort["discoverModels"]>>[0],
    ) => {
      try {
        return await discoverProviderModels({
          ...input,
          timeoutMs: 10_000,
        });
      } catch (error) {
        if (error instanceof ModelProtocolProbeError) {
          throw new ProviderProbeError(error.message);
        }
        throw error;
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
          formatProtocolTransportError("记忆", error, memory.requestTimeoutMs, apiKey),
        );
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ProviderProbeError(
          `记忆连接测试失败：${formatProtocolHttpStatus(response.status)}`,
        );
      }
      await response.body?.cancel();
    },
  });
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
    descriptor(
      "MODEL_API_KEY",
      "secret",
      configuration.providerSecrets.modelApiKey !== "",
      "没有 active 模型配置时的兼容回退凭据",
    ),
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
