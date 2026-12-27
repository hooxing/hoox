import { aliyunSandboxDomain, ALIYUN_SANDBOX_MIN_TTL_SECONDS } from "@hoox/domain/aliyun-sandbox";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import {
  DEFAULT_USER_MAX_CONCURRENT_RUNS_PER_TENANT,
  DEFAULT_WORKER_MAX_CONCURRENT_RUNS,
  MAX_WORKER_MAX_CONCURRENT_RUNS,
  type ModelProviderModelConfiguration,
} from "@hoox/admin-control";
import {
  createArtifactExecutionAuthorizationAuthority,
  PgSimpleDeliveredFileRepository,
  SimpleArtifactDeliveryService,
} from "@hoox/artifact";
import { digestCanonical, tenantId } from "@hoox/domain";
import {
  type Mem0DevelopmentConfiguration,
  Mem0PlatformMemoryProvider,
  MemoryIngestionConsumer,
  parseMem0DevelopmentEnvironment,
} from "@hoox/memory";
import {
  ModelProviderCredentialCipher,
  PgRuntimeControlConfigurationRepository,
  PgSandboxConfigurationResolver,
} from "@hoox/persistence/admin";
import {
  BlobStoreError,
  createS3BlobStore,
  createS3StableBlobGarbageCollector,
  DurableResourceBlobWriter,
  DurableTraceBlobPersistenceAdapter,
  DurableWorkspaceCandidateBlobWriter,
  MAX_IN_MEMORY_BLOB_SIZE_BYTES,
  PgBlobLifecycleRepository,
  parseS3ConditionalWrite,
  probeS3BlobStore,
  RUNTIME_BLOB_OBJECT_PREFIX,
  type S3ConditionalWrite,
} from "@hoox/persistence/blob";
import {
  PgSchedulerRetentionHealth,
  schedulerRetentionStorageScope,
} from "@hoox/persistence/maintenance";
import {
  createPostgresPool,
  PersistenceError,
  PgTeamRuntimeAccess,
  probePostgres,
  UserAppFeatureDisabledError,
} from "@hoox/persistence/postgres";
import {
  ExternalToolCredentialDecryptor,
  PgAgentControlRepository,
  PgBackedSandboxSessionRegistry,
  PgClientToolCallHistoryReader,
  PgExecutionPersistence,
  PgExternalToolSnapshotReader,
  PgMemoryIngestionStore,
  PgModelCallFailures,
  PgModelWireTraceRepository,
  PgRecoveryMetrics,
  PgRunCancellationReader,
  PgRunCompactionSettingsRepository,
  PgRunDispatchOutbox,
  PgRuntimeRolloutRepository,
  PgRuntimeWebToolsConfigurationRepository,
  PgScheduledTaskDueConsumer,
  PgScheduledTaskRepository,
  PgThreadContextCompactionRepository,
  PgThreadContextHistoryRepository,
  PgThreadSandboxSessionLifecycle,
  PgWorkerDispatchWakeListener,
  PgWorkerTenantAssignments,
  PgWorkspaceCandidateHandoff,
  PgWorkspaceManifestRepository,
  PgWorkspaceStableBlobAccess,
  ThreadContextBodyPersistence,
  WORKER_DISPATCH_POLL_INTERVAL_BOUNDS,
} from "@hoox/persistence/run-execution";
import {
  BlobSkillContentStore,
  DEFAULT_HISTORY_DIRECTORY_TIME_ZONE,
  PgPersonalizationSettingsRepository,
  PgResourceFilesystemCatalog,
  PgSandboxResourceVolumes,
  PgSkillFilesystemCatalog,
  PgSkillRuntimeRepository,
  PgThreadContinuityMetrics,
  PgThreadTitleGenerationStore,
  readSandboxResourceAccess,
} from "@hoox/persistence/thread";
import { PgRunTrajectoryStore, RunTrajectoryCipher } from "@hoox/persistence/trajectory";
import {
  bindTrustedPiModelContextCapability,
  createModelPiProvider,
  createProtocolThreadTitleInvoker,
  isOfficialDeepSeekV4FlashModel,
  loadTrustedModelTokenizerCapability,
  probeModelProvider,
  type TrustedPiModelContextCapability,
} from "@hoox/pi-adapter";
import {
  assertProductionHasNoDevelopmentIdentity,
  assertProductionInheritedEnvironment,
  booleanEnvironmentField,
  cubeSandboxApiKeyEnvironmentField,
  EnvironmentConfigurationError,
  integerEnvironmentField,
  objectStorageEnvironmentFields,
  type ProcessSignalSource,
  parseProductionPostgresTransport,
  parseStrictEnvironment,
  type RunningServiceProcess,
  type RuntimeEnvironment,
  readRequiredEnvironmentValue,
  type ServiceAssemblyFactory,
  selectDeclaredEnvironment,
  externalToolPlatformHosts,
  startServiceProcess,
  stringEnvironmentField,
  aliyunSandboxCredentialEnvironmentFields,
  tencentAgsCredentialEnvironmentFields,
  urlEnvironmentField,
} from "@hoox/process-runtime";
import type { ModelProviderProtocol } from "@hoox/protocol";

import {
  CubeTenantResourceVolume,
  parseSandboxProviderSelection,
  resolveCubeProxyRouting,
  type SandboxProviderKey,
} from "@hoox/sandbox";
import { SkillRuntimeService } from "@hoox/skill";
import { ModelThreadTitleGenerator, ThreadTitleGenerationConsumer } from "@hoox/thread-title";
import { DeliverFileToolRouterFactory, WebToolRuntime } from "@hoox/tool-router";
import type {
  InternalTrajectoryDiagnosticRecord,
  InternalTrajectoryDiagnosticsPort,
} from "@hoox/trajectory";
import { ConcurrencyBudget } from "./concurrency-budget.js";
import { SandboxDeliverFileSource } from "./deliver-file-source.js";
import { HeartbeatRenewalBatcher } from "./heartbeat-scheduler.js";
import { createManagedSandboxRegistry } from "./managed-sandbox-registry.js";
import { ModelWireRetentionGate } from "./model-wire-retention-gate.js";
import { installModelWireFetchInstrumentation, ModelWireTraceSession } from "./model-wire-trace.js";
import { createPgDurableObservationSession } from "./pg-observation-assembly.js";
import { PiWorkerSessionFactory } from "./pi-session-factory.js";
import {
  AgentWorkerPollingLoop,
  CubeSandboxSessionRegistry,
  DatabaseRunCancellation,
  E2BSandboxSessionRegistry,
  ProcessShutdown,
  SandboxSessionRegistryRouter,
  type ScopedCubeVolumePort,
  SystemWorkerClock,
  AliyunSandboxSessionRegistry,
  TencentAgsSandboxSessionRegistry,
} from "./production-worker-runtime.js";
import {
  createDevelopmentProjectInternalTrajectoryMirror,
  createDevelopmentProjectRunEventMirror,
  createDevelopmentProjectRunPhaseTimingMirror,
  createDevelopmentProjectRunStartupTimingMirror,
  withDevelopmentProjectModelWireTraceMirror,
} from "./project-model-wire-trace.js";
import { BlobPromptImageLoader } from "./prompt-image-loader.js";
import { RunWorker } from "./run-worker.js";
import { RuntimeCompactionCoordinator } from "./runtime-compaction.js";
import {
  RuntimeConfiguredMemoryProvider,
  RuntimeConfiguredSessionFactory,
  type RuntimeModelProbeConfiguration,
  resolveRuntimeModelProbeConfiguration,
} from "./runtime-configured-providers.js";
import { ManagedResourceFilesystemSnapshotMaterializer } from "./sandbox-resource-filesystem-materializer.js";
import {
  assembleWorkerTelemetry,
  parseTelemetryConfiguration,
  type TelemetryConfiguration,
  telemetryEnvironmentFields,
} from "./telemetry/configuration.js";
import type { WorkerTelemetry } from "./telemetry/runtime.js";
import { DEFAULT_PER_TENANT_CLAIM_LIMIT } from "./tenant-fairness.js";
import { createThreadHistoryReader } from "./thread-history-reader.js";
import { WorkerAdmissionController } from "./worker-admission.js";
import { performWorkerMaintenance } from "./worker-maintenance.js";
import { ManifestWorkspaceRuntime } from "./workspace-runtime.js";

/** Artifact 服务请求的 TTL 必须不超过同一 Worker BlobStore 的预签名策略上限。 */
const WORKER_ARTIFACT_DOWNLOAD_TTL_SECONDS = 60;
/** Worker 需要读取中心校验过的 Skill 包文件；写侧服务仍保留各自更小的业务配额。 */
const WORKER_MAX_BLOB_SIZE_BYTES = MAX_IN_MEMORY_BLOB_SIZE_BYTES;

const workerEnvironmentSchema = Object.freeze({
  ...telemetryEnvironmentFields,
  DATABASE_URL: urlEnvironmentField({
    secret: true,
    protocols: ["postgres:", "postgresql:"],
    allowCredentials: true,
    maxLength: 8_192,
  }),
  DATABASE_SCHEMA: stringEnvironmentField({ maxLength: 63 }),
  DATABASE_RUNTIME_ROLE: stringEnvironmentField({ maxLength: 63 }),
  DATABASE_WORKER_COORDINATOR_URL: urlEnvironmentField({
    secret: true,
    protocols: ["postgres:", "postgresql:"],
    allowCredentials: true,
    maxLength: 8_192,
  }),
  DATABASE_WORKER_COORDINATOR_ROLE: stringEnvironmentField({ maxLength: 63 }),
  ...objectStorageEnvironmentFields(parseS3ConditionalWrite),
  SANDBOX_DEFAULT_PROVIDER: stringEnvironmentField({ maxLength: 16, requiredIn: [] }),
  SANDBOX_ENABLED_PROVIDERS: stringEnvironmentField({ maxLength: 64, requiredIn: [] }),
  E2B_API_KEY: stringEnvironmentField({ secret: true, maxLength: 8_192, requiredIn: [] }),
  E2B_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  E2B_BROWSER_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  E2B_DOMAIN: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  E2B_SESSION_TTL_SECONDS: integerEnvironmentField({
    minimum: 1,
    maximum: 86_400,
    requiredIn: [],
  }),
  ...aliyunSandboxCredentialEnvironmentFields,
  ...tencentAgsCredentialEnvironmentFields,
  ALIYUN_SANDBOX_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  ALIYUN_SANDBOX_SESSION_TTL_SECONDS: integerEnvironmentField({
    minimum: ALIYUN_SANDBOX_MIN_TTL_SECONDS,
    maximum: 86_400,
    requiredIn: [],
  }),
  TENCENT_AGS_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  TENCENT_AGS_BROWSER_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  TENCENT_AGS_SESSION_TTL_SECONDS: integerEnvironmentField({
    minimum: 1,
    maximum: 86_400,
    requiredIn: [],
  }),
  CUBESANDBOX_API_URL: urlEnvironmentField({ requiredIn: [] }),
  CUBESANDBOX_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  CUBESANDBOX_BROWSER_TEMPLATE_ID: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  CUBESANDBOX_API_KEY: cubeSandboxApiKeyEnvironmentField(4_096),
  CUBESANDBOX_PROXY_NODE_IP: stringEnvironmentField({ maxLength: 255, requiredIn: [] }),
  CUBESANDBOX_PROXY_PORT: integerEnvironmentField({
    minimum: 1,
    maximum: 65_535,
    requiredIn: [],
  }),
  CUBESANDBOX_PROXY_SCHEME: stringEnvironmentField({ maxLength: 5, requiredIn: [] }),
  CUBESANDBOX_RESOURCE_VOLUME_DRIVER: stringEnvironmentField({ requiredIn: [], maxLength: 128 }),
  MODEL_BASE_URL: urlEnvironmentField({ requiredIn: [] }),
  MODEL_API_KEY: stringEnvironmentField({ requiredIn: [], secret: true, maxLength: 8_192 }),
  MODEL_CREDENTIAL_ENCRYPTION_KEY: stringEnvironmentField({
    requiredIn: ["production"],
    secret: true,
    maxLength: 4_096,
  }),
  MODEL_ID: stringEnvironmentField({ requiredIn: [], maxLength: 255 }),
  MODEL_SUPPORTS_IMAGES: booleanEnvironmentField({ requiredIn: [] }),
  MODEL_CONTEXT_WINDOW: integerEnvironmentField({
    requiredIn: [],
    minimum: 1,
    maximum: 10_000_000,
  }),
  MODEL_MAX_OUTPUT_TOKENS: integerEnvironmentField({
    requiredIn: [],
    minimum: 1,
    maximum: 10_000_000,
  }),
  MODEL_WIRE_TRACE_ENABLED: booleanEnvironmentField(),
  EXTERNAL_TOOLS_ALLOW_PRIVATE_ADDRESSES: booleanEnvironmentField({ requiredIn: [] }),
  EXTERNAL_TOOL_IDENTITY_ROOT_KEY: stringEnvironmentField({
    requiredIn: ["production"],
    secret: true,
    maxLength: 4096,
  }),
  MODEL_WIRE_TRACE_RETENTION_DAYS: integerEnvironmentField({ minimum: 1, maximum: 365 }),
  RUN_TRAJECTORY_RETENTION_DAYS: integerEnvironmentField({
    requiredIn: [],
    minimum: 1,
    maximum: 365,
  }),
  // 每个 request/response 原始字节独立上限；超过后保存精确前缀并标为 truncated。
  MODEL_WIRE_TRACE_MAX_BYTES: integerEnvironmentField({ minimum: 1, maximum: 8 * 1024 * 1024 }),
  MEM0_MEMORY_ENABLED: booleanEnvironmentField({ requiredIn: [] }),
  MEM0_API_BASE_URL: urlEnvironmentField({ requiredIn: [] }),
  MEM0_API_KEY: stringEnvironmentField({ secret: true, maxLength: 8_192, requiredIn: [] }),
  MEM0_SCOPE_HMAC_KEY: stringEnvironmentField({ secret: true, maxLength: 8_192, requiredIn: [] }),
  MEM0_REQUEST_TIMEOUT_MS: integerEnvironmentField({
    minimum: 100,
    maximum: 120_000,
    requiredIn: [],
  }),
  AGENT_WORKER_TENANT_ID: stringEnvironmentField({ maxLength: 200 }),
  AGENT_WORKER_ID: stringEnvironmentField({ maxLength: 200 }),
  AGENT_WORKER_MAX_CONCURRENT_RUNS: integerEnvironmentField({
    minimum: 1,
    maximum: MAX_WORKER_MAX_CONCURRENT_RUNS,
    requiredIn: [],
  }),
  AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT: integerEnvironmentField({
    minimum: 1,
    maximum: 100,
    requiredIn: [],
  }),
  AGENT_WORKER_DISPATCH_CLAIM_BATCH_SIZE: integerEnvironmentField({
    minimum: 1,
    maximum: 100,
    requiredIn: [],
  }),
  AGENT_WORKER_PER_TENANT_CLAIM_LIMIT: integerEnvironmentField({
    minimum: 1,
    maximum: 100,
    requiredIn: [],
  }),
  AGENT_WORKER_TENANT_MAINTENANCE_CONCURRENCY: integerEnvironmentField({
    minimum: 1,
    maximum: 32,
    requiredIn: [],
  }),
  AGENT_WORKER_STARTUP_CONCURRENCY: integerEnvironmentField({
    minimum: 1,
    maximum: MAX_WORKER_MAX_CONCURRENT_RUNS,
    requiredIn: [],
  }),
  AGENT_WORKER_TOOL_EXECUTION_CONCURRENCY: integerEnvironmentField({
    minimum: 1,
    maximum: MAX_WORKER_MAX_CONCURRENT_RUNS,
    requiredIn: [],
  }),
  AGENT_WORKER_SANDBOX_PREPARE_CONCURRENCY: integerEnvironmentField({
    minimum: 1,
    maximum: MAX_WORKER_MAX_CONCURRENT_RUNS,
    requiredIn: [],
  }),
  AGENT_WORKER_ADMISSION_MAX_RSS_MB: integerEnvironmentField({
    minimum: 64,
    maximum: 65_536,
    requiredIn: [],
  }),
  AGENT_WORKER_ADMISSION_MAX_HEAP_MB: integerEnvironmentField({
    minimum: 64,
    maximum: 65_536,
    requiredIn: [],
  }),
  AGENT_WORKER_ADMISSION_MAX_EVENT_LOOP_P99_MS: integerEnvironmentField({
    minimum: 20,
    maximum: 10_000,
    requiredIn: [],
  }),
  AGENT_WORKER_ADMISSION_MAX_POOL_WAITERS: integerEnvironmentField({
    minimum: 1,
    maximum: 100,
    requiredIn: [],
  }),
  AGENT_WORKER_HEARTBEAT_POOL_MAX_CONNECTIONS: integerEnvironmentField({
    minimum: 1,
    maximum: 8,
    requiredIn: [],
  }),
  AGENT_WORKER_HEARTBEAT_BATCH_ENABLED: booleanEnvironmentField({ requiredIn: [] }),
  AGENT_WORKER_HEARTBEAT_BATCH_MAX_SIZE: integerEnvironmentField({
    minimum: 1,
    maximum: 64,
    requiredIn: [],
  }),
  AGENT_WORKER_CANCEL_FALLBACK_INTERVAL_MS: integerEnvironmentField({
    minimum: 1_000,
    maximum: 30_000,
    requiredIn: [],
  }),
  AGENT_WORKER_POLL_INTERVAL_MS: integerEnvironmentField(WORKER_DISPATCH_POLL_INTERVAL_BOUNDS),
  AGENT_WORKER_DISPATCH_LEASE_MS: integerEnvironmentField({ minimum: 1_000, maximum: 300_000 }),
  AGENT_WORKER_RUN_LEASE_MS: integerEnvironmentField({ minimum: 9_000, maximum: 300_000 }),
  AGENT_WORKER_RUN_TIMEOUT_MS: integerEnvironmentField({ minimum: 1_000, maximum: 86_400_000 }),
  THREAD_CONTEXT_INLINE_BODY_MAX_BYTES: integerEnvironmentField({
    minimum: 256,
    maximum: 1_048_576,
    requiredIn: [],
  }),
  THREAD_CONTEXT_COMPACTION_ENABLED: booleanEnvironmentField({ requiredIn: [] }),
  THREAD_CONTEXT_COMPACTION_PATH: stringEnvironmentField({ maxLength: 16, requiredIn: [] }),
  THREAD_CONTEXT_COMPACTION_SOFT_LIMIT_PERCENT: integerEnvironmentField({
    minimum: 1,
    maximum: 99,
    requiredIn: [],
  }),
  THREAD_CONTEXT_COMPACTION_TARGET_PERCENT: integerEnvironmentField({
    minimum: 1,
    maximum: 98,
    requiredIn: [],
  }),
  THREAD_CONTEXT_COMPACTION_RECENT_USER_TOKENS: integerEnvironmentField({
    minimum: 1,
    maximum: 10_000_000,
    requiredIn: [],
  }),
  THREAD_CONTEXT_COMPACTION_MAX_OUTPUT_TOKENS: integerEnvironmentField({
    minimum: 1,
    maximum: 10_000_000,
    requiredIn: [],
  }),
  THREAD_CONTEXT_COMPACTION_TIMEOUT_MS: integerEnvironmentField({
    minimum: 1,
    maximum: 600_000,
    requiredIn: [],
  }),
  THREAD_SANDBOX_SESSION_REUSE_ENABLED: booleanEnvironmentField({ requiredIn: [] }),
  HISTORY_FILESYSTEM_ENABLED: booleanEnvironmentField({ requiredIn: [] }),
  HISTORY_DIRECTORY_TIME_ZONE: stringEnvironmentField({ requiredIn: [], maxLength: 128 }),
  SUBAGENTS_ENABLED: booleanEnvironmentField({ requiredIn: [] }),
  CUBESANDBOX_SESSION_TTL_SECONDS: integerEnvironmentField({
    minimum: 1,
    maximum: 86_400,
    requiredIn: [],
  }),
  THREAD_SANDBOX_PAUSED_RETENTION_SECONDS: integerEnvironmentField({
    minimum: 1,
    maximum: 31_536_000,
    requiredIn: [],
  }),
  THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS: integerEnvironmentField({
    minimum: 1,
    maximum: 600_000,
    requiredIn: [],
  }),
  // 这些字段在 production 显式禁止；保留在投影视图中是为了让遗留部署携带开发身份时也失败关闭。
  DEV_AUTH_ENABLED: booleanEnvironmentField({ requiredIn: ["development"] }),
  DEV_AUTH_USER_A_ID: stringEnvironmentField({ requiredIn: [], maxLength: 128 }),
  DEV_AUTH_USER_A_TENANT_ID: stringEnvironmentField({
    requiredIn: ["development"],
    maxLength: 128,
  }),
  DEV_AUTH_USER_B_ID: stringEnvironmentField({ requiredIn: [], maxLength: 128 }),
  DEV_AUTH_USER_B_TENANT_ID: stringEnvironmentField({ requiredIn: [], maxLength: 128 }),
  PROCESS_SHUTDOWN_TIMEOUT_MS: integerEnvironmentField({ minimum: 1, maximum: 600_000 }),
});
export const workerProcessEnvironmentKeys = Object.freeze(Object.keys(workerEnvironmentSchema));

export interface WorkerProcessConfiguration {
  readonly telemetry?: TelemetryConfiguration;
  readonly runtimeEnvironment: RuntimeEnvironment;
  readonly databaseUrl: string;
  readonly databaseSsl?: Readonly<{ readonly rejectUnauthorized: true }>;
  readonly databaseWorkerCoordinatorUrl: string;
  readonly databaseWorkerCoordinatorSsl?: Readonly<{ readonly rejectUnauthorized: true }>;
  readonly databaseSchema: string;
  /** 仅用于启动时证明连接 URL 未误用 Migrator/Owner；服务永不 SET ROLE。 */
  readonly databaseRuntimeRole: string;
  /** 仅登录无业务载荷的全局 assignment claim 控制面。 */
  readonly databaseWorkerCoordinatorRole: string;
  readonly objectStorage: Readonly<{
    endpoint: string;
    bucket: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
    conditionalWrite?: S3ConditionalWrite;
  }>;
  readonly sandbox: Readonly<{
    defaultProviderKey: SandboxProviderKey;
    enabledProviderKeys: readonly SandboxProviderKey[];
    resourceVolumeDriver: string;
    e2b?: Readonly<{
      apiKey: string;
      templateId: string;
      browserTemplateId?: string;
      domain?: string;
      sessionTtlSeconds: number;
    }>;
    tencentAgs?: Readonly<{
      apiKey: string;
      templateId: string;
      browserTemplateId?: string;
      domain: string;
      sessionTtlSeconds: number;
    }>;
    aliyun?: Readonly<{
      apiKey: string;
      templateId: string;
      browserTemplateId?: string;
      domain: string;
      sessionTtlSeconds: number;
    }>;
    apiUrl?: string;
    templateId?: string;
    browserTemplateId?: string;
    apiKey?: string;
    proxyNodeIp?: string;
    proxyPort?: number;
    proxyScheme?: "http" | "https";
  }>;
  readonly externalToolsAllowPrivateAddresses: boolean;
  readonly externalToolPlatformHosts: readonly string[];
  readonly externalToolIdentityRootKey?: string;
  readonly model: Readonly<{
    baseUrl: string;
    apiKey: string;
    credentialEncryptionKey: string;
    modelId: string;
    supportsImages: boolean;
    contextWindow: number;
    maxOutputTokens: number;
    wireTraceMaxBytes: number;
    wireTraceEnabled: boolean;
    wireTraceRetentionDays: number;
    trajectoryRetentionDays: number;
  }>;
  readonly worker: Readonly<{
    tenantId: string;
    workerId: string;
    maxConcurrentRuns: number;
    userMaxConcurrentRunsPerTenant: number;
    dispatchClaimBatchSize: number;
    perTenantClaimLimit: number;
    tenantMaintenanceConcurrency: number;
    startupConcurrency: number;
    toolExecutionConcurrency: number;
    sandboxPrepareConcurrency: number;
    admission: Readonly<{
      maxRssBytes?: number;
      maxHeapBytes?: number;
      maxEventLoopDelayP99Ms: number;
      maxPoolWaitingCount: number;
    }>;
    heartbeatPoolMaxConnections: number;
    heartbeatBatchEnabled: boolean;
    heartbeatBatchMaxSize: number;
    cancelFallbackIntervalMs: number;
    pollIntervalMs: number;
    dispatchLeaseMs: number;
    runLeaseMs: number;
    runTimeoutMs: number;
  }>;
  readonly threadContext: Readonly<{
    inlineBodyMaxBytes: number;
    compaction: Readonly<{
      enabled: boolean;
      path: "local" | "remote";
      softLimitPercent: number;
      targetPercent: number;
      recentUserTokens: number;
      maxOutputTokens: number;
      timeoutMs: number;
    }>;
  }>;
  readonly threadSandbox: Readonly<{
    reuseEnabled: boolean;
    sessionTtlSeconds: number;
    pausedRetentionSeconds: number;
    lifecycleTimeoutMs: number;
  }>;
  readonly historyFilesystemEnabled: boolean;
  readonly historyDirectoryTimeZone: string;
  readonly subagents: Readonly<{ enabled: boolean }>;
  readonly memory: Mem0DevelopmentConfiguration;
  readonly memoryDeploymentSecrets?: Readonly<{
    readonly apiKey: string;
    readonly scopeHmacKey: string;
  }>;
  readonly development?: Readonly<{
    readonly userATenantId: string;
  }>;
  readonly shutdownTimeoutMilliseconds: number;
}

function requireOptionalEnvironment(value: string | undefined, name: string): string {
  if (value === undefined) throw new TypeError(`${name} 在启用 E2B Provider 时必填`);
  return value;
}

export function selectWorkerProcessEnvironment(
  source: NodeJS.ProcessEnv,
): Readonly<Record<string, string | undefined>> {
  assertProductionInheritedEnvironment(source);
  return selectDeclaredEnvironment(source, workerProcessEnvironmentKeys);
}

export function parseWorkerProcessEnvironment(
  source: Readonly<Record<string, string | undefined>>,
  platformHosts?: readonly string[],
): WorkerProcessConfiguration {
  assertProductionInheritedEnvironment(source);
  const memory = parseMem0DevelopmentEnvironment(source);
  const parsed = parseStrictEnvironment(source, workerEnvironmentSchema);
  const identityRootKey = parsed.values.EXTERNAL_TOOL_IDENTITY_ROOT_KEY;
  // 身份派生不能使用公开样例，也不能与供应商鉴权或凭据加密共用密钥。
  if (
    identityRootKey !== undefined &&
    (Buffer.byteLength(identityRootKey, "utf8") < 32 ||
      identityRootKey.startsWith("replace-") ||
      /^<[^>]+>$/u.test(identityRootKey) ||
      identityRootKey === parsed.values.MODEL_CREDENTIAL_ENCRYPTION_KEY ||
      identityRootKey === parsed.values.MODEL_API_KEY)
  ) {
    throw new EnvironmentConfigurationError([
      { code: "INVALID", key: "EXTERNAL_TOOL_IDENTITY_ROOT_KEY" },
    ]);
  }
  if (parsed.runtimeEnvironment === "production") {
    assertProductionHasNoDevelopmentIdentity(source);
  }
  const { defaultProviderKey, enabledProviderKeys } = parseSandboxProviderSelection(parsed.values);
  const e2b = enabledProviderKeys.includes("e2b")
    ? Object.freeze({
        apiKey: requireOptionalEnvironment(parsed.values.E2B_API_KEY, "E2B_API_KEY"),
        templateId: requireOptionalEnvironment(parsed.values.E2B_TEMPLATE_ID, "E2B_TEMPLATE_ID"),
        ...(parsed.values.E2B_BROWSER_TEMPLATE_ID === undefined
          ? {}
          : { browserTemplateId: parsed.values.E2B_BROWSER_TEMPLATE_ID }),
        sessionTtlSeconds: parsed.values.E2B_SESSION_TTL_SECONDS ?? 3_600,
        ...(parsed.values.E2B_DOMAIN === undefined ? {} : { domain: parsed.values.E2B_DOMAIN }),
      })
    : undefined;
  const tencentAgs = enabledProviderKeys.includes("tencent-ags")
    ? Object.freeze({
        apiKey: requireOptionalEnvironment(
          parsed.values.TENCENT_AGS_API_KEY,
          "TENCENT_AGS_API_KEY",
        ),
        templateId: requireOptionalEnvironment(
          parsed.values.TENCENT_AGS_TEMPLATE_ID,
          "TENCENT_AGS_TEMPLATE_ID",
        ),
        ...(parsed.values.TENCENT_AGS_BROWSER_TEMPLATE_ID === undefined
          ? {}
          : { browserTemplateId: parsed.values.TENCENT_AGS_BROWSER_TEMPLATE_ID }),
        sessionTtlSeconds: parsed.values.TENCENT_AGS_SESSION_TTL_SECONDS ?? 3_600,
        domain: requireOptionalEnvironment(parsed.values.TENCENT_AGS_DOMAIN, "TENCENT_AGS_DOMAIN"),
      })
    : undefined;
  const aliyun = enabledProviderKeys.includes("aliyun")
    ? Object.freeze({
        apiKey: requireOptionalEnvironment(
          parsed.values.ALIYUN_SANDBOX_API_KEY,
          "ALIYUN_SANDBOX_API_KEY",
        ),
        templateId: requireOptionalEnvironment(
          parsed.values.ALIYUN_SANDBOX_TEMPLATE_ID,
          "ALIYUN_SANDBOX_TEMPLATE_ID",
        ),
        ...(parsed.values.ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID === undefined
          ? {}
          : { browserTemplateId: parsed.values.ALIYUN_SANDBOX_BROWSER_TEMPLATE_ID }),
        sessionTtlSeconds: parsed.values.ALIYUN_SANDBOX_SESSION_TTL_SECONDS ?? 3_600,
        domain: aliyunSandboxDomain(
          requireOptionalEnvironment(parsed.values.ALIYUN_SANDBOX_REGION, "ALIYUN_SANDBOX_REGION"),
        ),
      })
    : undefined;
  const proxyScheme = parsed.values.CUBESANDBOX_PROXY_SCHEME;
  const configuredDatabaseUrl = readRequiredEnvironmentValue(parsed, "DATABASE_URL");
  const configuredWorkerCoordinatorUrl = readRequiredEnvironmentValue(
    parsed,
    "DATABASE_WORKER_COORDINATOR_URL",
  );
  const productionDatabase =
    parsed.runtimeEnvironment === "production"
      ? parseProductionPostgresTransport(configuredDatabaseUrl)
      : undefined;
  const productionWorkerCoordinatorDatabase =
    parsed.runtimeEnvironment === "production"
      ? parseProductionPostgresTransport(configuredWorkerCoordinatorUrl)
      : undefined;
  if (proxyScheme !== undefined && proxyScheme !== "http" && proxyScheme !== "https") {
    throw new TypeError("CUBESANDBOX_PROXY_SCHEME 只能是 http 或 https");
  }
  if (parsed.runtimeEnvironment === "development") {
    if (
      readRequiredEnvironmentValue(parsed, "AGENT_WORKER_TENANT_ID") !==
      readRequiredEnvironmentValue(parsed, "DEV_AUTH_USER_A_TENANT_ID")
    ) {
      throw new TypeError("AGENT_WORKER_TENANT_ID 必须与 DEV_AUTH_USER_A_TENANT_ID 一致");
    }
  }
  const configuredTenantId = readRequiredEnvironmentValue(parsed, "AGENT_WORKER_TENANT_ID");
  tenantId(configuredTenantId);
  const configuredWorkerId = readRequiredEnvironmentValue(parsed, "AGENT_WORKER_ID");
  if (Buffer.byteLength(configuredWorkerId, "utf8") > 200) {
    throw new TypeError("AGENT_WORKER_ID UTF-8 字节长度不能超过 200");
  }
  const configuredRuntimeRole = readRequiredEnvironmentValue(parsed, "DATABASE_RUNTIME_ROLE");
  if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(configuredRuntimeRole)) {
    throw new TypeError("DATABASE_RUNTIME_ROLE 格式无效");
  }
  const configuredWorkerCoordinatorRole = readRequiredEnvironmentValue(
    parsed,
    "DATABASE_WORKER_COORDINATOR_ROLE",
  );
  if (!/^[a-z_][a-z0-9_]{0,62}$/u.test(configuredWorkerCoordinatorRole)) {
    throw new TypeError("DATABASE_WORKER_COORDINATOR_ROLE 格式无效");
  }
  if (configuredWorkerCoordinatorRole === configuredRuntimeRole) {
    throw new TypeError("DATABASE_WORKER_COORDINATOR_ROLE 必须与 DATABASE_RUNTIME_ROLE 不同");
  }
  const modelKeys = ["MODEL_BASE_URL", "MODEL_API_KEY", "MODEL_ID"] as const;
  const deploymentModelConfigured = modelKeys.some((key) => parsed.values[key] !== undefined);
  if (deploymentModelConfigured) {
    const missing = modelKeys.filter((key) => parsed.values[key] === undefined);
    if (missing.length > 0)
      throw new EnvironmentConfigurationError(
        missing.map((key) => ({ code: "MISSING" as const, key })),
      );
  }
  const contextWindow = deploymentModelConfigured
    ? readRequiredEnvironmentValue(parsed, "MODEL_CONTEXT_WINDOW")
    : 128_000;
  const maxOutputTokens = deploymentModelConfigured
    ? readRequiredEnvironmentValue(parsed, "MODEL_MAX_OUTPUT_TOKENS")
    : 8_192;
  const wireTraceEnabled = readRequiredEnvironmentValue(parsed, "MODEL_WIRE_TRACE_ENABLED");
  if (maxOutputTokens > contextWindow) {
    throw new TypeError("MODEL_MAX_OUTPUT_TOKENS 不能大于 MODEL_CONTEXT_WINDOW");
  }
  const compactionEnabled = parsed.values.THREAD_CONTEXT_COMPACTION_ENABLED ?? true;
  const sandboxSessionReuseEnabled = parsed.values.THREAD_SANDBOX_SESSION_REUSE_ENABLED ?? true;
  const historyFilesystemEnabled = parsed.values.HISTORY_FILESYSTEM_ENABLED ?? false;
  const historyDirectoryTimeZone =
    parsed.values.HISTORY_DIRECTORY_TIME_ZONE ?? DEFAULT_HISTORY_DIRECTORY_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: historyDirectoryTimeZone }).format(new Date(0));
  } catch {
    throw new TypeError("HISTORY_DIRECTORY_TIME_ZONE 无效");
  }
  const subagentsEnabled = parsed.values.SUBAGENTS_ENABLED ?? true;
  const runTimeoutMs = parsed.values.AGENT_WORKER_RUN_TIMEOUT_MS ?? 12 * 60 * 60_000;
  const sessionTtlSeconds = parsed.values.CUBESANDBOX_SESSION_TTL_SECONDS ?? 12 * 60 * 60 + 600;
  const sandboxLifecycleTimeoutMs = parsed.values.THREAD_SANDBOX_LIFECYCLE_TIMEOUT_MS ?? 90_000;
  const compactionPath = parsed.values.THREAD_CONTEXT_COMPACTION_PATH ?? "local";
  if (compactionPath !== "local" && compactionPath !== "remote") {
    throw new TypeError("THREAD_CONTEXT_COMPACTION_PATH 只能是 local 或 remote");
  }
  // Provider TTL 从创建时开始倒计时；它必须覆盖整个 Run 以及超时后的安全收敛窗口，
  // 否则活跃任务会在 Worker 截止时间前被平台主动销毁。
  if (sessionTtlSeconds * 1_000 < runTimeoutMs + sandboxLifecycleTimeoutMs) {
    throw new TypeError(
      "CUBESANDBOX_SESSION_TTL_SECONDS 必须覆盖 AGENT_WORKER_RUN_TIMEOUT_MS 与 Sandbox 收敛窗口",
    );
  }
  const compactionSoftLimitPercent =
    parsed.values.THREAD_CONTEXT_COMPACTION_SOFT_LIMIT_PERCENT ?? 80;
  const compactionTargetPercent = parsed.values.THREAD_CONTEXT_COMPACTION_TARGET_PERCENT ?? 55;
  if (compactionTargetPercent >= compactionSoftLimitPercent) {
    throw new TypeError("THREAD_CONTEXT_COMPACTION_TARGET_PERCENT 必须小于 soft limit");
  }
  const memoryApiKey = parsed.values.MEM0_API_KEY;
  const memoryScopeHmacKey = parsed.values.MEM0_SCOPE_HMAC_KEY;
  if ((memoryApiKey === undefined) !== (memoryScopeHmacKey === undefined)) {
    throw new TypeError("MEM0_API_KEY 与 MEM0_SCOPE_HMAC_KEY 必须同时配置");
  }
  const sandboxApiUrl = parsed.values.CUBESANDBOX_API_URL;
  if (enabledProviderKeys.includes("cube")) {
    readRequiredEnvironmentValue(parsed, "CUBESANDBOX_API_URL");
    readRequiredEnvironmentValue(parsed, "CUBESANDBOX_TEMPLATE_ID");
  }
  if (parsed.runtimeEnvironment === "production") {
    assertProductionWorkerTransport({
      modelBaseUrl: parsed.values.MODEL_BASE_URL,
      objectStorageEndpoint: readRequiredEnvironmentValue(parsed, "S3_ENDPOINT"),
      sandboxApiUrl,
    });
  }
  const proxyRouting: Partial<ReturnType<typeof resolveCubeProxyRouting>> =
    sandboxApiUrl === undefined
      ? {}
      : resolveCubeProxyRouting({
          apiUrl: sandboxApiUrl,
          ...(parsed.values.CUBESANDBOX_PROXY_NODE_IP === undefined
            ? {}
            : { proxyNodeIp: parsed.values.CUBESANDBOX_PROXY_NODE_IP }),
          ...(parsed.values.CUBESANDBOX_PROXY_PORT === undefined
            ? {}
            : { proxyPort: parsed.values.CUBESANDBOX_PROXY_PORT }),
          ...(proxyScheme === undefined ? {} : { proxyScheme }),
        });
  if (
    parsed.runtimeEnvironment === "production" &&
    sandboxApiUrl !== undefined &&
    proxyRouting.proxyScheme !== "https"
  ) {
    throw new TypeError("CUBESANDBOX_PROXY_SCHEME 在 production 必须为 https");
  }
  const telemetry = parseTelemetryConfiguration(parsed.values);
  return Object.freeze({
    ...(telemetry === undefined ? {} : { telemetry }),
    runtimeEnvironment: parsed.runtimeEnvironment,
    databaseUrl: productionDatabase?.connectionString ?? configuredDatabaseUrl,
    ...(productionDatabase === undefined ? {} : { databaseSsl: productionDatabase.ssl }),
    databaseWorkerCoordinatorUrl:
      productionWorkerCoordinatorDatabase?.connectionString ?? configuredWorkerCoordinatorUrl,
    ...(productionWorkerCoordinatorDatabase === undefined
      ? {}
      : { databaseWorkerCoordinatorSsl: productionWorkerCoordinatorDatabase.ssl }),
    databaseSchema: readRequiredEnvironmentValue(parsed, "DATABASE_SCHEMA"),
    databaseRuntimeRole: configuredRuntimeRole,
    databaseWorkerCoordinatorRole: configuredWorkerCoordinatorRole,
    objectStorage: Object.freeze({
      endpoint: readRequiredEnvironmentValue(parsed, "S3_ENDPOINT"),
      bucket: readRequiredEnvironmentValue(parsed, "S3_BUCKET"),
      region: readRequiredEnvironmentValue(parsed, "S3_REGION"),
      accessKeyId: readRequiredEnvironmentValue(parsed, "S3_ACCESS_KEY_ID"),
      secretAccessKey: readRequiredEnvironmentValue(parsed, "S3_SECRET_ACCESS_KEY"),
      forcePathStyle: readRequiredEnvironmentValue(parsed, "S3_FORCE_PATH_STYLE"),
      ...(parsed.values.S3_CONDITIONAL_WRITE === undefined
        ? {}
        : { conditionalWrite: parsed.values.S3_CONDITIONAL_WRITE }),
    }),
    sandbox: Object.freeze({
      defaultProviderKey,
      enabledProviderKeys,
      resourceVolumeDriver:
        parsed.values.CUBESANDBOX_RESOURCE_VOLUME_DRIVER ?? "runtime-resourcefs",
      ...(e2b === undefined ? {} : { e2b }),
      ...(aliyun === undefined ? {} : { aliyun }),
      ...(tencentAgs === undefined ? {} : { tencentAgs }),
      ...(sandboxApiUrl === undefined ? {} : { apiUrl: sandboxApiUrl }),
      ...(parsed.values.CUBESANDBOX_TEMPLATE_ID === undefined
        ? {}
        : { templateId: parsed.values.CUBESANDBOX_TEMPLATE_ID }),
      ...(parsed.values.CUBESANDBOX_BROWSER_TEMPLATE_ID === undefined
        ? {}
        : { browserTemplateId: parsed.values.CUBESANDBOX_BROWSER_TEMPLATE_ID }),
      ...(parsed.values.CUBESANDBOX_API_KEY === undefined
        ? {}
        : { apiKey: parsed.values.CUBESANDBOX_API_KEY }),
      ...proxyRouting,
    }),
    externalToolPlatformHosts: externalToolPlatformHosts(source, platformHosts),
    externalToolsAllowPrivateAddresses:
      parsed.values.EXTERNAL_TOOLS_ALLOW_PRIVATE_ADDRESSES ?? false,
    ...(identityRootKey === undefined ? {} : { externalToolIdentityRootKey: identityRootKey }),
    model: Object.freeze({
      baseUrl: parsed.values.MODEL_BASE_URL ?? "https://unconfigured.invalid/v1",
      apiKey: parsed.values.MODEL_API_KEY ?? "",
      credentialEncryptionKey:
        parsed.values.MODEL_CREDENTIAL_ENCRYPTION_KEY ??
        readRequiredEnvironmentValue(parsed, "MODEL_API_KEY"),
      modelId: parsed.values.MODEL_ID ?? "unconfigured",
      supportsImages: deploymentModelConfigured
        ? readRequiredEnvironmentValue(parsed, "MODEL_SUPPORTS_IMAGES")
        : false,
      contextWindow,
      maxOutputTokens,
      wireTraceMaxBytes: readRequiredEnvironmentValue(parsed, "MODEL_WIRE_TRACE_MAX_BYTES"),
      wireTraceEnabled,
      wireTraceRetentionDays: readRequiredEnvironmentValue(
        parsed,
        "MODEL_WIRE_TRACE_RETENTION_DAYS",
      ),
      trajectoryRetentionDays: parsed.values.RUN_TRAJECTORY_RETENTION_DAYS ?? 30,
    }),
    worker: Object.freeze({
      tenantId: configuredTenantId,
      workerId: configuredWorkerId,
      maxConcurrentRuns:
        parsed.values.AGENT_WORKER_MAX_CONCURRENT_RUNS ?? DEFAULT_WORKER_MAX_CONCURRENT_RUNS,
      userMaxConcurrentRunsPerTenant:
        parsed.values.AGENT_WORKER_USER_MAX_CONCURRENT_RUNS_PER_TENANT ??
        DEFAULT_USER_MAX_CONCURRENT_RUNS_PER_TENANT,
      dispatchClaimBatchSize: parsed.values.AGENT_WORKER_DISPATCH_CLAIM_BATCH_SIZE ?? 25,
      perTenantClaimLimit:
        parsed.values.AGENT_WORKER_PER_TENANT_CLAIM_LIMIT ?? DEFAULT_PER_TENANT_CLAIM_LIMIT,
      tenantMaintenanceConcurrency: parsed.values.AGENT_WORKER_TENANT_MAINTENANCE_CONCURRENCY ?? 4,
      startupConcurrency: parsed.values.AGENT_WORKER_STARTUP_CONCURRENCY ?? 16,
      toolExecutionConcurrency: parsed.values.AGENT_WORKER_TOOL_EXECUTION_CONCURRENCY ?? 16,
      sandboxPrepareConcurrency: parsed.values.AGENT_WORKER_SANDBOX_PREPARE_CONCURRENCY ?? 8,
      admission: Object.freeze({
        ...(parsed.values.AGENT_WORKER_ADMISSION_MAX_RSS_MB === undefined
          ? {}
          : { maxRssBytes: parsed.values.AGENT_WORKER_ADMISSION_MAX_RSS_MB * 1024 * 1024 }),
        ...(parsed.values.AGENT_WORKER_ADMISSION_MAX_HEAP_MB === undefined
          ? {}
          : { maxHeapBytes: parsed.values.AGENT_WORKER_ADMISSION_MAX_HEAP_MB * 1024 * 1024 }),
        maxEventLoopDelayP99Ms: parsed.values.AGENT_WORKER_ADMISSION_MAX_EVENT_LOOP_P99_MS ?? 250,
        maxPoolWaitingCount: parsed.values.AGENT_WORKER_ADMISSION_MAX_POOL_WAITERS ?? 32,
      }),
      heartbeatPoolMaxConnections: parsed.values.AGENT_WORKER_HEARTBEAT_POOL_MAX_CONNECTIONS ?? 2,
      heartbeatBatchEnabled: parsed.values.AGENT_WORKER_HEARTBEAT_BATCH_ENABLED ?? true,
      heartbeatBatchMaxSize: parsed.values.AGENT_WORKER_HEARTBEAT_BATCH_MAX_SIZE ?? 16,
      cancelFallbackIntervalMs: parsed.values.AGENT_WORKER_CANCEL_FALLBACK_INTERVAL_MS ?? 10_000,
      pollIntervalMs: readRequiredEnvironmentValue(parsed, "AGENT_WORKER_POLL_INTERVAL_MS"),
      dispatchLeaseMs: readRequiredEnvironmentValue(parsed, "AGENT_WORKER_DISPATCH_LEASE_MS"),
      runLeaseMs: Math.min(
        readRequiredEnvironmentValue(parsed, "AGENT_WORKER_RUN_LEASE_MS"),
        60_000,
      ),
      runTimeoutMs,
    }),
    threadContext: Object.freeze({
      inlineBodyMaxBytes: parsed.values.THREAD_CONTEXT_INLINE_BODY_MAX_BYTES ?? 16 * 1024,
      compaction: Object.freeze({
        enabled: compactionEnabled,
        path: compactionPath,
        softLimitPercent: compactionSoftLimitPercent,
        targetPercent: compactionTargetPercent,
        recentUserTokens: parsed.values.THREAD_CONTEXT_COMPACTION_RECENT_USER_TOKENS ?? 4_096,
        maxOutputTokens:
          parsed.values.THREAD_CONTEXT_COMPACTION_MAX_OUTPUT_TOKENS ?? maxOutputTokens,
        timeoutMs: parsed.values.THREAD_CONTEXT_COMPACTION_TIMEOUT_MS ?? 60_000,
      }),
    }),
    threadSandbox: Object.freeze({
      reuseEnabled: sandboxSessionReuseEnabled,
      sessionTtlSeconds,
      pausedRetentionSeconds: parsed.values.THREAD_SANDBOX_PAUSED_RETENTION_SECONDS ?? 86_400,
      lifecycleTimeoutMs: sandboxLifecycleTimeoutMs,
    }),
    historyFilesystemEnabled,
    historyDirectoryTimeZone,
    subagents: Object.freeze({ enabled: subagentsEnabled }),
    memory,
    ...(memoryApiKey === undefined || memoryScopeHmacKey === undefined
      ? {}
      : {
          memoryDeploymentSecrets: Object.freeze({
            apiKey: memoryApiKey,
            scopeHmacKey: memoryScopeHmacKey,
          }),
        }),
    ...(parsed.runtimeEnvironment === "development"
      ? {
          development: Object.freeze({
            userATenantId: readRequiredEnvironmentValue(parsed, "DEV_AUTH_USER_A_TENANT_ID"),
          }),
        }
      : {}),
    shutdownTimeoutMilliseconds: readRequiredEnvironmentValue(
      parsed,
      "PROCESS_SHUTDOWN_TIMEOUT_MS",
    ),
  });
}

/**
 * 本地 Provider 已由真实探针证明实现 Chat Completions；这里同时固定 Provider 与 Model 的
 * Pi 协议，避免其中一处漂移后静默改走不受支持的 Responses 路由。
 */
export async function createRuntimeModel(
  configuration: Pick<
    WorkerProcessConfiguration["model"],
    "baseUrl" | "apiKey" | "modelId" | "supportsImages" | "contextWindow" | "maxOutputTokens"
  > & {
    readonly providerKey?: string;
    readonly protocol?: ModelProviderProtocol;
  },
): Promise<
  Readonly<{
    modelRuntime: Models;
    model: Model<ModelProviderProtocol>;
  }>
> {
  const protocol = configuration.protocol ?? "openai-completions";
  return await createRuntimeModelProvider({
    ...(configuration.providerKey === undefined ? {} : { providerKey: configuration.providerKey }),
    protocol,
    baseUrl: configuration.baseUrl,
    apiKey: configuration.apiKey,
    defaultModelId: configuration.modelId,
    models: [
      {
        id: configuration.modelId,
        name: configuration.modelId,
        enabled: true,
        reasoning:
          protocol === "openai-completions" &&
          isOfficialDeepSeekV4FlashModel(configuration.modelId),
        input: configuration.supportsImages ? ["text", "image"] : ["text"],
        contextWindow: configuration.contextWindow,
        maxTokens: configuration.maxOutputTokens,
      },
    ],
  });
}

/** Pi Provider 拥有启用模型目录；当前 Session 使用显式默认模型并按协议分发。 */
export async function createRuntimeModelProvider(configuration: {
  readonly providerKey?: string;
  readonly displayName?: string;
  readonly protocol: ModelProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly defaultModelId: string;
  readonly models: readonly ModelProviderModelConfiguration[];
}): Promise<
  Readonly<{
    modelRuntime: Models;
    model: Model<ModelProviderProtocol>;
  }>
> {
  return await createModelPiProvider(configuration);
}

/** 模型计数能力由 Worker 自动解析；未知模型使用本地估算，不能阻断已发布 Provider。 */
export async function createRuntimeModelContextCapability(
  modelRuntime: Models,
  model: Model<Api>,
): Promise<TrustedPiModelContextCapability> {
  const tokenizer = await loadTrustedModelTokenizerCapability(model.id);
  return bindTrustedPiModelContextCapability(modelRuntime, model, tokenizer);
}

/**
 * 仅本地 development 使用的真实装配：PG dispatch、CubeSandbox、S3 durable observation 和
 * OpenAI-compatible provider 均为外部事实源；这里没有内存队列或 Sandbox 替身。
 */
export const developmentWorkerAssembler: ServiceAssemblyFactory<WorkerProcessConfiguration> = {
  async assemble(configuration) {
    if (
      configuration.runtimeEnvironment !== "development" ||
      configuration.development === undefined ||
      configuration.development.userATenantId !== configuration.worker.tenantId
    ) {
      throw new Error("DEVELOPMENT_WORKER_ASSEMBLY_FORBIDDEN");
    }
    return assembleWorkerRuntime(configuration, "development");
  },
};

/**
 * 将开关判断、fetch instrumentation 安装与 Session 创建收束为一个可验证的装配边界。
 * disabled 必须零副作用；enabled 必须先安装 instrumentation，再创建具体 Session。
 */
export function assembleModelWireTraceIfEnabled<T>(
  enabled: boolean,
  dependencies: Readonly<{
    readonly installFetchInstrumentation: () => void;
    readonly createSession: () => T;
  }>,
): T | undefined {
  if (!enabled) return undefined;
  dependencies.installFetchInstrumentation();
  return dependencies.createSession();
}

type TrajectoryFailureReason =
  | "queue_overflow"
  | "deadline_exceeded"
  | "unexpected_error"
  | `persistence:${string}`
  | `blob:${string}`;

interface TrajectoryFailureSummary {
  readonly attemptId: string;
  readonly count: number;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly reasons: Readonly<Partial<Record<TrajectoryFailureReason, number>>>;
}

function classifyTrajectoryFailureReason(
  error: unknown,
  aborted: boolean,
): TrajectoryFailureReason {
  if (aborted) return "deadline_exceeded";
  if (error instanceof PersistenceError) return `persistence:${error.code}`;
  if (error instanceof BlobStoreError) return `blob:${error.code}`;
  return "unexpected_error";
}

function isReadOnlyFilesystemError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === "EROFS"
  );
}

/**
 * 装配运行轨迹持久化端口：权威 PostgreSQL/S3 存储为主，开发期本地文件镜像为 best-effort。
 * 只读容器（如 Demo `read_only: true`）命中 EROFS 时跳过后续本地镜像写入，绝不让镜像失败污染
 * 权威写入结果；失败日志仅输出固定错误类别，不记录原始消息、路径或凭据。
 */
export function createInternalTrajectoryDiagnosticsPort(input: {
  readonly authoritative: Pick<InternalTrajectoryDiagnosticsPort, "persist">;
  readonly localMirror?: Pick<InternalTrajectoryDiagnosticsPort, "persist"> | undefined;
  readonly initialSecrets?: readonly string[];
  readonly maxConcurrentWrites?: number;
  /** 同一 Attempt 的写入失败在该窗口内汇总成一条日志。 */
  readonly failureLogWindowMs?: number;
  readonly logError?: (message: string, fields: TrajectoryFailureSummary) => void;
  readonly logWarn?: (message: string) => void;
}): InternalTrajectoryDiagnosticsPort & {
  readonly knownSecrets: readonly string[];
  addKnownSecrets(secrets: readonly string[]): void;
  trackDrain(pending: Promise<void>): void;
  drain(): Promise<void>;
} {
  const trajectorySecrets = new Set(
    (input.initialSecrets ?? []).filter((value) => value.length > 0),
  );
  const logError =
    input.logError ??
    ((message, fields) => {
      console.error(message, fields);
    });
  const logWarn =
    input.logWarn ??
    ((message) => {
      console.warn(message);
    });
  let localMirrorDisabled = false;
  const writes = new Set<Promise<void>>();
  const sessionDrains = new Set<Promise<void>>();
  const writeLimit = input.maxConcurrentWrites ?? Number.POSITIVE_INFINITY;
  const inFlightCounts = new Map<string, number>();
  const failureReasons = new Map<string, TrajectoryFailureReason>();
  const failureKey = (attemptId: string, sequence: number) => `${attemptId}:${sequence}`;
  const rememberFailureReason = (key: string, reason: TrajectoryFailureReason) => {
    if (failureReasons.size >= 512) {
      const oldest = failureReasons.keys().next().value;
      if (oldest !== undefined) failureReasons.delete(oldest);
    }
    failureReasons.set(key, reason);
  };
  const failureSummaries = new Map<
    string,
    { summary: TrajectoryFailureSummary; timer: ReturnType<typeof setTimeout> }
  >();
  const flushFailureSummary = (attemptId: string) => {
    const pending = failureSummaries.get(attemptId);
    if (pending === undefined) return;
    failureSummaries.delete(attemptId);
    clearTimeout(pending.timer);
    logError("运行轨迹事件写入失败", pending.summary);
  };
  const summarizeFailure = (
    attemptId: string,
    sequence: number,
    reason: TrajectoryFailureReason,
  ) => {
    let pending = failureSummaries.get(attemptId);
    if (pending === undefined) {
      const timer = setTimeout(
        () => flushFailureSummary(attemptId),
        input.failureLogWindowMs ?? 30_000,
      );
      timer.unref?.();
      pending = {
        timer,
        summary: {
          attemptId,
          count: 0,
          firstSequence: sequence,
          lastSequence: sequence,
          reasons: {},
        },
      };
      failureSummaries.set(attemptId, pending);
    }
    const { summary } = pending;
    pending.summary = {
      attemptId,
      count: summary.count + 1,
      firstSequence: Math.min(summary.firstSequence, sequence),
      lastSequence: Math.max(summary.lastSequence, sequence),
      reasons: { ...summary.reasons, [reason]: (summary.reasons[reason] ?? 0) + 1 },
    };
  };
  const decrementInFlight = (key: string): boolean => {
    const count = inFlightCounts.get(key) ?? 0;
    if (count <= 0) return false;
    if (count === 1) inFlightCounts.delete(key);
    else inFlightCounts.set(key, count - 1);
    return true;
  };

  return Object.freeze({
    get knownSecrets() {
      return [...trajectorySecrets];
    },
    addKnownSecrets: (secrets: readonly string[]) => {
      for (const secret of secrets) {
        if (secret.length > 0) trajectorySecrets.add(secret);
      }
    },
    trackDrain(pending: Promise<void>) {
      sessionDrains.add(pending);
      const remove = () => sessionDrains.delete(pending);
      void pending.then(remove, remove);
    },
    async drain() {
      await Promise.allSettled(sessionDrains);
      for (const attemptId of [...failureSummaries.keys()]) flushFailureSummary(attemptId);
    },
    persist: async (
      record: InternalTrajectoryDiagnosticRecord,
      options?: { readonly signal: AbortSignal },
    ) => {
      if (options?.signal.aborted) return;
      const key = failureKey(record.context.attemptId, record.event.sequence);
      inFlightCounts.set(key, (inFlightCounts.get(key) ?? 0) + 1);
      let stillTracked = true;
      try {
        while (writes.size >= writeLimit && !options?.signal.aborted)
          await Promise.race(writes).catch(() => undefined);
        if (options?.signal.aborted) return;
        const authoritativePromise = input.authoritative.persist(record, options);
        writes.add(authoritativePromise);
        const remove = () => writes.delete(authoritativePromise);
        void authoritativePromise.then(remove, remove);
        const mirrorPromise =
          input.localMirror === undefined || localMirrorDisabled
            ? undefined
            : input.localMirror.persist(record);
        const [authoritativeResult, mirrorResult] =
          mirrorPromise === undefined
            ? await Promise.allSettled([authoritativePromise])
            : await Promise.allSettled([authoritativePromise, mirrorPromise]);
        if (
          mirrorResult?.status === "rejected" &&
          isReadOnlyFilesystemError(mirrorResult.reason) &&
          !localMirrorDisabled
        ) {
          localMirrorDisabled = true;
          logWarn("本地运行轨迹镜像目录只读，已跳过本地文件镜像写入；权威轨迹存储不受影响");
        }
        if (authoritativeResult.status === "rejected") {
          const aborted = options?.signal.aborted === true;
          // 若 writeDeadlineMs 已先触发 onFailure 并消耗掉 inFlight 计数，这里不再重复留存原因。
          if (decrementInFlight(key)) {
            stillTracked = false;
            rememberFailureReason(
              key,
              classifyTrajectoryFailureReason(authoritativeResult.reason, aborted),
            );
          } else {
            stillTracked = false;
          }
          throw new Error("RUN_TRAJECTORY_PERSISTENCE_FAILED");
        }
      } finally {
        if (stillTracked) decrementInFlight(key);
      }
    },
    onFailure: ({
      attemptId,
      sequence,
    }: {
      readonly attemptId: string;
      readonly sequence: number;
    }) => {
      const key = failureKey(attemptId, sequence);
      const recordedReason = failureReasons.get(key);
      if (recordedReason !== undefined) {
        failureReasons.delete(key);
        summarizeFailure(attemptId, sequence, recordedReason);
        return;
      }
      const reason: TrajectoryFailureReason = decrementInFlight(key)
        ? "deadline_exceeded"
        : "queue_overflow";
      summarizeFailure(attemptId, sequence, reason);
    },
  });
}

interface WorkerStartupProbes {
  readonly postgres: () => Promise<void>;
  readonly workerCoordinatorPostgres: () => Promise<void>;
  readonly objectStorage: () => Promise<void>;
  readonly sandbox: () => Promise<void>;
  readonly model: () => Promise<void>;
}

/** production 必须先独占完成数据库角色证明，才允许携带其他服务凭据发起远端探针。 */
export async function startWorkerLoopAfterDependencyProbes(
  runtimeMode: "development" | "production",
  probes: WorkerStartupProbes,
  startLoop: () => void,
): Promise<void> {
  if (runtimeMode === "production") {
    // 两个数据库登录身份都必须先证明为预期的非特权角色，再触达携带其他秘密的远端依赖。
    await Promise.all([probes.postgres(), probes.workerCoordinatorPostgres()]);
    await Promise.all([probes.objectStorage(), probes.sandbox(), probes.model()]);
  } else {
    await Promise.all([
      probes.postgres(),
      probes.workerCoordinatorPostgres(),
      probes.objectStorage(),
      probes.sandbox(),
      probes.model(),
    ]);
  }
  startLoop();
}

/**
 * 生产 assembler 是模块私有封闭依赖图：startWorkerProcess 从不接受调用方提供的替身。
 * 它与 development 共用持久化语义，但绝不继承 development 身份、明文下载或宽松模型探针。
 */
const productionWorkerAssembler: ServiceAssemblyFactory<WorkerProcessConfiguration> = {
  async assemble(configuration) {
    if (
      configuration.runtimeEnvironment !== "production" ||
      configuration.development !== undefined ||
      configuration.databaseSsl === undefined ||
      configuration.databaseWorkerCoordinatorSsl === undefined
    ) {
      throw new Error("PRODUCTION_WORKER_ASSEMBLY_FORBIDDEN");
    }
    if (process.platform !== "linux") throw new Error("PRODUCTION_WORKER_LINUX_REQUIRED");
    return assembleWorkerRuntime(configuration, "production");
  },
};

async function assembleWorkerRuntime(
  configuration: WorkerProcessConfiguration,
  runtimeMode: "development" | "production",
) {
  const runtimePoolApplicationName =
    runtimeMode === "production" ? "hoox-agent-worker-production" : "hoox-agent-worker-development";
  let poolRef: { readonly waitingCount: number } | undefined;
  const admissionController = new WorkerAdmissionController({
    ...configuration.worker.admission,
    poolApplicationName: runtimePoolApplicationName,
    readPoolWaitingCount: () => poolRef?.waitingCount ?? 0,
  });
  const pool = createPostgresPool({
    connectionString: configuration.databaseUrl,
    ...(configuration.databaseSsl === undefined ? {} : { ssl: configuration.databaseSsl }),
    schema: configuration.databaseSchema,
    expectedRuntimeRole: configuration.databaseRuntimeRole,
    applicationName: runtimePoolApplicationName,
    // Worker 反复按 Tenant、Thread 与 Attempt 键访问带 RLS 的同一组查询。
    preparedStatements: "generic",
  });
  poolRef = pool;
  // 为续租与取消复核保留受限专用连接池，避免高并发启动或写入排队挤占租约心跳。
  const heartbeatPool = createPostgresPool({
    connectionString: configuration.databaseUrl,
    ...(configuration.databaseSsl === undefined ? {} : { ssl: configuration.databaseSsl }),
    schema: configuration.databaseSchema,
    expectedRuntimeRole: configuration.databaseRuntimeRole,
    applicationName:
      runtimeMode === "production"
        ? "hoox-agent-worker-heartbeat-production"
        : "hoox-agent-worker-heartbeat-development",
    maxConnections: configuration.worker.heartbeatPoolMaxConnections,
    preparedStatements: "generic",
  });
  const coordinatorPool = createPostgresPool({
    connectionString: configuration.databaseWorkerCoordinatorUrl,
    ...(configuration.databaseWorkerCoordinatorSsl === undefined
      ? {}
      : { ssl: configuration.databaseWorkerCoordinatorSsl }),
    schema: configuration.databaseSchema,
    expectedRuntimeRole: configuration.databaseWorkerCoordinatorRole,
    applicationName:
      runtimeMode === "production"
        ? "hoox-agent-worker-coordinator-production"
        : "hoox-agent-worker-coordinator-development",
    maxConnections: 2,
  });
  let telemetry: WorkerTelemetry | undefined;
  let retentionGate: ModelWireRetentionGate | undefined;
  try {
    telemetry = await assembleWorkerTelemetry(configuration.telemetry);
    const blobRepository = new PgBlobLifecycleRepository(pool, {
      objectPrefix: RUNTIME_BLOB_OBJECT_PREFIX,
    });
    const s3Config = {
      bucket: configuration.objectStorage.bucket,
      endpoint: configuration.objectStorage.endpoint,
      region: configuration.objectStorage.region,
      accessKeyId: configuration.objectStorage.accessKeyId,
      secretAccessKey: configuration.objectStorage.secretAccessKey,
      forcePathStyle: configuration.objectStorage.forcePathStyle,
      ...(configuration.objectStorage.conditionalWrite === undefined
        ? {}
        : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
      prefix: RUNTIME_BLOB_OBJECT_PREFIX,
      maxPresignTtlSeconds: WORKER_ARTIFACT_DOWNLOAD_TTL_SECONDS,
      // Resource 上传仍由 API 限制为 16 MiB；Worker 还需读取中心校验过的 32 MiB Skill 资源。
      maxBlobSizeBytes: WORKER_MAX_BLOB_SIZE_BYTES,
    } as const;
    const blobs = createS3BlobStore(s3Config, blobRepository);
    const resourceFilesystem = new PgResourceFilesystemCatalog(pool);
    const skillFilesystem = new PgSkillFilesystemCatalog(pool);
    const skillContents = new BlobSkillContentStore(blobs);
    const skillRuntime = new SkillRuntimeService(new PgSkillRuntimeRepository(pool), skillContents);
    const rolloutRepository = new PgRuntimeRolloutRepository(pool);
    const durableObservation = createPgDurableObservationSession({
      blobRepository,
      blobs,
      rolloutRepository,
      policy: { maxModelObservationBytes: 4 * 1024 },
    });
    const threadContextHistory = new PgThreadContextHistoryRepository(pool, blobs);
    const clientToolCallHistory = new PgClientToolCallHistoryReader(pool);
    const threadContextBodies = new ThreadContextBodyPersistence(
      new DurableTraceBlobPersistenceAdapter(blobRepository, blobs),
      configuration.threadContext.inlineBodyMaxBytes,
    );
    if (configuration.model.wireTraceEnabled) {
      const retentionHealth = new PgSchedulerRetentionHealth(
        pool,
        schedulerRetentionStorageScope(configuration.objectStorage, RUNTIME_BLOB_OBJECT_PREFIX),
      );
      retentionGate = new ModelWireRetentionGate(
        () => retentionHealth.freshForMs(),
        (status) => {
          if (status === "ready") console.info("模型原始请求诊断已启用：Scheduler 保留心跳有效");
          else console.warn(`模型原始请求诊断已暂停：Scheduler 保留心跳 ${status}`);
        },
      );
      await retentionGate.start();
    }
    const createModelWireTraceSession = (baseUrl: string) =>
      new ModelWireTraceSession(
        withDevelopmentProjectModelWireTraceMirror(
          runtimeMode,
          new PgModelWireTraceRepository(
            pool,
            blobRepository,
            blobs,
            configuration.model.wireTraceRetentionDays,
          ),
        ),
        configuration.model.wireTraceMaxBytes,
        baseUrl,
        () => retentionGate?.canCapture() === true,
      );
    const modelWireTraces = assembleModelWireTraceIfEnabled(configuration.model.wireTraceEnabled, {
      installFetchInstrumentation: installModelWireFetchInstrumentation,
      createSession: () => createModelWireTraceSession(configuration.model.baseUrl),
    });
    const runEventDiagnostics = createDevelopmentProjectRunEventMirror(
      runtimeMode,
      configuration.model.wireTraceEnabled,
    );
    const localInternalTrajectoryDiagnostics = createDevelopmentProjectInternalTrajectoryMirror(
      runtimeMode,
      configuration.model.wireTraceEnabled,
    );
    const trajectoryStore = new PgRunTrajectoryStore(
      pool,
      blobs,
      new DurableTraceBlobPersistenceAdapter(blobRepository, blobs),
      {
        retentionDays: configuration.model.trajectoryRetentionDays,
        cipher: new RunTrajectoryCipher(configuration.model.credentialEncryptionKey),
      },
    );
    const internalTrajectoryDiagnostics = createInternalTrajectoryDiagnosticsPort({
      authoritative: trajectoryStore,
      maxConcurrentWrites: 4,
      localMirror: localInternalTrajectoryDiagnostics,
      initialSecrets: [
        configuration.model.apiKey,
        configuration.model.credentialEncryptionKey,
        configuration.objectStorage.accessKeyId,
        configuration.objectStorage.secretAccessKey,
        configuration.sandbox.apiKey,
        configuration.sandbox.e2b?.apiKey,
        configuration.sandbox.aliyun?.apiKey,
        configuration.sandbox.tencentAgs?.apiKey,
        configuration.externalToolIdentityRootKey,
      ].filter((value): value is string => typeof value === "string" && value.length > 0),
    });
    const phaseTimingMirror = createDevelopmentProjectRunPhaseTimingMirror(
      runtimeMode,
      configuration.model.wireTraceEnabled,
    );
    const startupTimingMirror = createDevelopmentProjectRunStartupTimingMirror(
      runtimeMode,
      configuration.model.wireTraceEnabled,
    );
    const workerTelemetry = telemetry;
    const { modelRuntime, model } = await createRuntimeModel(configuration.model);
    telemetry?.instrumentModelRuntime(modelRuntime, model);
    const modelContext = await createRuntimeModelContextCapability(modelRuntime, model);
    const threadContinuityMetrics = new PgThreadContinuityMetrics(pool);
    const modelCallFailures = new PgModelCallFailures(pool);
    const runtimeCompaction = new RuntimeCompactionCoordinator(
      {
        ...configuration.threadContext.compaction,
        maxOutputTokens: Math.min(
          configuration.threadContext.compaction.maxOutputTokens,
          model.maxTokens,
        ),
      },
      model,
      modelRuntime,
      modelContext,
      new PgThreadContextCompactionRepository(pool, blobs),
      undefined,
      threadContinuityMetrics,
    );
    const artifactAuthorization = createArtifactExecutionAuthorizationAuthority();
    const resourceFilesystemMaterializer = new ManagedResourceFilesystemSnapshotMaterializer({
      currentFiles: resourceFilesystem,
      readAccess: async () => {
        const features = await readSandboxResourceAccess(pool);
        return {
          generation: features.generation,
          cloudDrive: configuration.historyFilesystemEnabled && features.cloudDrive,
          skillCenter: features.skillCenter,
        };
      },
      listAgentSkillPackages: (scope) => skillFilesystem.listAgentPackages(scope),
      listHiddenSkillKeys: (scope) => skillFilesystem.listHiddenSkillKeys(scope),
      resources: resourceFilesystem,
      history: resourceFilesystem,
      blobs,
      skills: skillFilesystem,
      skillContents,
    });
    const upstreamSandboxes = createConfiguredSandboxRouter(
      configuration,
      resourceFilesystemMaterializer,
      new PgSandboxConfigurationResolver(
        pool,
        new ModelProviderCredentialCipher(configuration.model.credentialEncryptionKey),
      ),
      new PgSandboxResourceVolumes(pool),
    );
    const sandboxes = new PgBackedSandboxSessionRegistry(pool, upstreamSandboxes);
    const threadSandboxes = new PgThreadSandboxSessionLifecycle(
      pool,
      upstreamSandboxes,
      {
        pausedRetentionSeconds: configuration.threadSandbox.pausedRetentionSeconds,
        transitionWaitMs: configuration.threadSandbox.lifecycleTimeoutMs,
        historyFilesystemEnabled: configuration.historyFilesystemEnabled,
      },
      threadContinuityMetrics,
    );
    const workspacePolicy = Object.freeze({
      maxEntries: 1_024,
      maxFiles: 1_000,
      maxTotalBytes: 8 * 1024 * 1024,
      maxSingleFileBytes: 8 * 1024 * 1024,
      maxChunkBytes: 256 * 1024,
      maxPathUtf8Bytes: 4_096,
      historicalManifest: Object.freeze({
        maxFiles: 1_000,
        maxTotalBytes: 8 * 1024 * 1024,
        maxSingleFileBytes: 8 * 1024 * 1024,
        maxPathUtf8Bytes: 4_096,
      }),
    });
    const workspaceManifest = new PgWorkspaceManifestRepository(pool, workspacePolicy);
    const workspaceRuntime = new ManifestWorkspaceRuntime({
      journal: workspaceManifest,
      revisions: workspaceManifest,
      stableBlobs: new PgWorkspaceStableBlobAccess(pool, blobs),
      candidateBlobs: new DurableWorkspaceCandidateBlobWriter(
        blobRepository,
        blobs,
        workspacePolicy.maxSingleFileBytes,
      ),
      candidates: new PgWorkspaceCandidateHandoff(pool, workspacePolicy),
      openSandboxWorkspace: async (input) =>
        upstreamSandboxes.connectWorkspace(
          upstreamSandboxes.workspaceCapability({
            scope: input.executionScope,
            session: input.session,
          }),
          {
            maxEntries: workspacePolicy.maxEntries,
            maxFileBytes: workspacePolicy.maxSingleFileBytes,
            maxTotalBytes: workspacePolicy.maxTotalBytes,
            maxPathUtf8Bytes: workspacePolicy.maxPathUtf8Bytes,
            maxCommandOutputBytes: Math.ceil((workspacePolicy.maxSingleFileBytes * 4) / 3) + 1_024,
            readChunkBytes: workspacePolicy.maxChunkBytes,
            maxSnapshots: 4,
            operationTimeoutMs: 30_000,
          },
          input.signal === undefined ? {} : { signal: input.signal },
        ),
      policy: workspacePolicy,
    });
    const resourceBlobWriter = new DurableResourceBlobWriter(
      blobRepository,
      blobs,
      workspacePolicy.maxSingleFileBytes,
      createS3StableBlobGarbageCollector(s3Config, blobRepository),
    );
    const deliverFileTools = new DeliverFileToolRouterFactory({
      source: new SandboxDeliverFileSource(
        async ({ binding, signal }) =>
          upstreamSandboxes.connectWorkspace(
            upstreamSandboxes.workspaceCapability({
              scope: binding.scope,
              session: binding.sandbox,
            }),
            {
              maxEntries: workspacePolicy.maxEntries,
              maxFileBytes: workspacePolicy.maxSingleFileBytes,
              maxTotalBytes: workspacePolicy.maxTotalBytes,
              maxPathUtf8Bytes: workspacePolicy.maxPathUtf8Bytes,
              maxCommandOutputBytes:
                Math.ceil((workspacePolicy.maxSingleFileBytes * 4) / 3) + 1_024,
              readChunkBytes: workspacePolicy.maxChunkBytes,
              maxSnapshots: 4,
              operationTimeoutMs: 30_000,
            },
            signal === undefined ? {} : { signal },
          ),
        workspacePolicy.maxSingleFileBytes,
      ),
      publications: new SimpleArtifactDeliveryService(
        new PgSimpleDeliveredFileRepository(pool, {
          historyFilesystemEnabled: configuration.historyFilesystemEnabled,
          historyDirectoryTimeZone: configuration.historyDirectoryTimeZone,
        }),
        resourceBlobWriter,
      ),
      authorizationVerifier: artifactAuthorization.verifier,
    });
    const scheduledTasks = new PgScheduledTaskRepository(pool);
    const scheduledTaskConsumer = new PgScheduledTaskDueConsumer(pool, {
      historyFilesystemEnabled: configuration.historyFilesystemEnabled,
      historyDirectoryTimeZone: configuration.historyDirectoryTimeZone,
    });
    const deploymentSessions = new PiWorkerSessionFactory(
      model,
      modelRuntime,
      durableObservation.createRecorder,
      artifactAuthorization.issuer,
      durableObservation.prepare,
      modelWireTraces,
      deliverFileTools,
      createThreadHistoryReader(threadContextHistory, threadContinuityMetrics),
      async (input, compatibility, history, availableHistoryTokens, additionalVisibleTokens) =>
        await runtimeCompaction.prepare({
          fence: input.fence,
          attemptId: input.attemptId,
          compatibilityDigest: digestCanonical(compatibility),
          history,
          availableHistoryTokens,
          additionalVisibleTokens,
          ...(input.startCompactionRequest === undefined
            ? {}
            : { startRequest: input.startCompactionRequest }),
        }),
      new BlobPromptImageLoader(resourceFilesystem, blobs),
      skillRuntime,
      modelContext,
      internalTrajectoryDiagnostics,
      async (input) => {
        const result = await scheduledTasks.mutateFromRun(input).catch((error: unknown) => {
          if (error instanceof UserAppFeatureDisabledError)
            throw new Error("AUTOMATION_FEATURE_DISABLED");
          throw error;
        });
        if (result.outcome === "applied" || result.outcome === "replayed") return result.task;
        const code =
          result.outcome === "not_found"
            ? "AUTOMATION_NOT_FOUND"
            : result.outcome === "not_authorized"
              ? "AUTOMATION_NOT_AUTHORIZED"
              : result.outcome === "invalid_state"
                ? "AUTOMATION_INVALID_STATE"
                : "AUTOMATION_KEY_CONFLICT";
        throw new Error(code);
      },
      threadContinuityMetrics,
      undefined,
      undefined,
      telemetry,
      {
        snapshots: new PgExternalToolSnapshotReader(
          coordinatorPool,
          new ExternalToolCredentialDecryptor(configuration.model.credentialEncryptionKey),
        ),
        ...(configuration.externalToolIdentityRootKey === undefined
          ? {}
          : {
              httpIdentityRootKey: Buffer.from(configuration.externalToolIdentityRootKey, "utf8"),
            }),
        allowPrivateAddresses: configuration.externalToolsAllowPrivateAddresses,
        platformHosts: configuration.externalToolPlatformHosts,
      },
      async (scope) =>
        await clientToolCallHistory.hasClientToolHistoryForThread({
          tenantId: scope.tenantId,
          threadId: scope.threadId,
        }),
      new WebToolRuntime(
        new PgRuntimeWebToolsConfigurationRepository(
          pool,
          new ModelProviderCredentialCipher(configuration.model.credentialEncryptionKey),
        ),
      ),
    );
    const runtimeConfigurations = new PgRuntimeControlConfigurationRepository(
      pool,
      new ModelProviderCredentialCipher(configuration.model.credentialEncryptionKey),
      configuration.model.apiKey,
    );
    const titleConsumer = new ThreadTitleGenerationConsumer(
      new PgThreadTitleGenerationStore(pool),
      undefined,
      `${configuration.worker.workerId}-titles`,
      60_000,
      3,
      5_000,
      async () => {
        const titleModel = await runtimeConfigurations.resolveTitleModelConfiguration();
        return titleModel == null
          ? titleModel
          : new ModelThreadTitleGenerator({
              modelId: titleModel.modelId,
              maximumOutputTokens: titleModel.maximumOutputTokens,
              complete: createProtocolThreadTitleInvoker({
                protocol: titleModel.protocol,
                baseUrl: titleModel.baseUrl,
                apiKey: titleModel.apiKey,
                modelId: titleModel.modelId,
              }),
            });
      },
    );
    const sessions = new RuntimeConfiguredSessionFactory(
      runtimeConfigurations,
      new PgRunCompactionSettingsRepository(pool),
      configuration.threadContext.compaction,
      configuration.model.maxOutputTokens,
      async (snapshot, compactionSettings, tools) => {
        if (snapshot?.modelApiKey !== undefined)
          internalTrajectoryDiagnostics.addKnownSecrets([snapshot.modelApiKey]);
        if (snapshot?.model === undefined && configuration.model.apiKey === "")
          throw new Error("MODEL_CONFIGURATION_REQUIRED");
        const configuredProvider = snapshot?.model?.configuration;
        const dynamicModel =
          snapshot?.model === undefined || snapshot.modelApiKey === undefined
            ? { model, modelRuntime }
            : await createRuntimeModelProvider({
                providerKey: snapshot.model.configuration.providerKey,
                displayName: snapshot.model.configuration.displayName,
                protocol: snapshot.model.configuration.protocol,
                baseUrl: snapshot.model.configuration.baseUrl,
                apiKey: snapshot.modelApiKey,
                defaultModelId: snapshot.model.configuration.defaultModelId,
                models: snapshot.model.configuration.models,
              });
        telemetry?.instrumentModelRuntime(dynamicModel.modelRuntime, dynamicModel.model);
        const dynamicModelContext =
          snapshot?.model === undefined
            ? modelContext
            : await createRuntimeModelContextCapability(
                dynamicModel.modelRuntime,
                dynamicModel.model,
              );
        const dynamicCompaction = new RuntimeCompactionCoordinator(
          {
            ...configuration.threadContext.compaction,
            ...compactionSettings,
            enabled:
              configuration.threadContext.compaction.enabled &&
              (snapshot?.runtimeSettings?.configuration.compactionEnabled ?? true),
          },
          dynamicModel.model,
          dynamicModel.modelRuntime,
          dynamicModelContext,
          new PgThreadContextCompactionRepository(pool, blobs),
          undefined,
          threadContinuityMetrics,
        );
        return deploymentSessions.withModel({
          ...tools,
          model: dynamicModel.model,
          modelRuntime: dynamicModel.modelRuntime,
          modelContext: dynamicModelContext,
          modelWireTraces: configuration.model.wireTraceEnabled
            ? createModelWireTraceSession(
                configuredProvider?.baseUrl ?? configuration.model.baseUrl,
              )
            : undefined,
          prepareRuntimeCompaction: async (
            input,
            compatibility,
            history,
            availableHistoryTokens,
            additionalVisibleTokens,
          ) =>
            await dynamicCompaction.prepare({
              fence: input.fence,
              attemptId: input.attemptId,
              compatibilityDigest: digestCanonical(compatibility),
              history,
              availableHistoryTokens,
              additionalVisibleTokens,
              ...(input.startCompactionRequest === undefined
                ? {}
                : { startRequest: input.startCompactionRequest }),
            }),
        });
      },
    );
    const shutdown = new ProcessShutdown();
    const deploymentMemoryProvider = configuration.memory.enabled
      ? new Mem0PlatformMemoryProvider(configuration.memory)
      : undefined;
    const memoryProvider = new RuntimeConfiguredMemoryProvider(
      runtimeConfigurations,
      configuration.memoryDeploymentSecrets,
      deploymentMemoryProvider,
      new ModelProviderCredentialCipher(
        configuration.model.credentialEncryptionKey,
      ).memoryScopeHmacKey(),
    );
    const memoryConsumer = new MemoryIngestionConsumer(
      new PgMemoryIngestionStore(pool, blobs),
      memoryProvider,
      `${configuration.worker.workerId}-memory`,
      30_000,
      5,
      1_000,
      2_000,
    );
    const runCancellationReader = new PgRunCancellationReader(heartbeatPool);
    const runCancellation = new DatabaseRunCancellation(
      runCancellationReader.isCancelled.bind(runCancellationReader),
      configuration.worker.cancelFallbackIntervalMs,
      { wakeDriven: true },
    );
    const executionPersistence = new PgExecutionPersistence(pool, {
      heartbeatPool,
      evaluationArgumentRetentionDays: configuration.model.trajectoryRetentionDays,
      threadSandboxSessionReuseEnabled: configuration.threadSandbox.reuseEnabled,
      threadSandboxHandoffLeaseMs: configuration.worker.runLeaseMs,
      historyFilesystemEnabled: configuration.historyFilesystemEnabled,
      historyDirectoryTimeZone: configuration.historyDirectoryTimeZone,
      // 没有 active memory 的 Run 会被 resolver 明确完成，避免配置切换形成悬挂 outbox。
      memoryIngestionEnabled: true,
    });
    const heartbeatBatcher = new HeartbeatRenewalBatcher(executionPersistence, {
      enabled: configuration.worker.heartbeatBatchEnabled,
      maxBatchSize: configuration.worker.heartbeatBatchMaxSize,
    });
    const worker = new RunWorker(
      {
        persistence: executionPersistence,
        heartbeatBatcher,
        revisions: workspaceRuntime,
        sandboxes,
        orphanSandboxes: sandboxes,
        sessions,
        personalizations: new PgPersonalizationSettingsRepository(pool),
        cancellation: runCancellation,
        shutdownSignal: shutdown.signal,
        clock: new SystemWorkerClock(),
        metrics: new PgRecoveryMetrics(pool),
        ...(telemetry === undefined ? {} : { telemetry }),
        concurrencyBudgets: Object.freeze({
          startup: new ConcurrencyBudget(configuration.worker.startupConcurrency, "Run 启动"),
          sandboxPrepare: new ConcurrencyBudget(
            configuration.worker.sandboxPrepareConcurrency,
            "Sandbox 准备",
          ),
          toolExecution: new ConcurrencyBudget(
            configuration.worker.toolExecutionConcurrency,
            "工具执行",
          ),
        }),
        continuityMetrics: threadContinuityMetrics,
        modelCallFailures,
        ...(runEventDiagnostics === undefined ? {} : { runEventDiagnostics }),
        ...(startupTimingMirror === undefined && workerTelemetry === undefined
          ? {}
          : {
              startupTimingDiagnostics: {
                async persist(record) {
                  workerTelemetry?.recordStartup(record);
                  await startupTimingMirror?.persist(record);
                },
              },
            }),
        ...(phaseTimingMirror === undefined && workerTelemetry === undefined
          ? {}
          : {
              phaseTimingDiagnostics: {
                async persist(record) {
                  workerTelemetry?.recordPhase(record);
                  await phaseTimingMirror?.persist(record);
                },
              },
            }),
        threadContextBodies,
        ...(configuration.threadSandbox.reuseEnabled ? { threadSandboxes } : {}),
        ...(configuration.subagents.enabled
          ? { agentControl: new PgAgentControlRepository(pool) }
          : {}),
        memoryRetriever: memoryProvider,
      },
      {
        workerId: configuration.worker.workerId,
        leaseDurationMs: configuration.worker.runLeaseMs,
        heartbeatMs: Math.floor(configuration.worker.runLeaseMs / 3),
        runTimeoutMs: configuration.worker.runTimeoutMs,
        threadSandboxSessionReuseEnabled: configuration.threadSandbox.reuseEnabled,
        historyFilesystemEnabled: configuration.historyFilesystemEnabled,
        subagentsEnabled: configuration.subagents.enabled,
      },
    );
    const tenantAssignments = new PgWorkerTenantAssignments({
      runtime: pool,
      coordinator: coordinatorPool,
    });
    const dispatchWakeListener = new PgWorkerDispatchWakeListener(
      coordinatorPool,
      configuration.worker.pollIntervalMs,
    );
    // 兼容固定 Tenant 部署的启动维护，同时所有新 dispatch 都会在同一事务动态唤醒其 Tenant。
    await tenantAssignments.wake(configuration.worker.tenantId);
    const teamRuntimeAccess = new PgTeamRuntimeAccess(pool);
    const loop = new AgentWorkerPollingLoop(
      tenantAssignments,
      new PgRunDispatchOutbox(pool),
      worker,
      {
        workerId: configuration.worker.workerId,
        pollIntervalMs: configuration.worker.pollIntervalMs,
        tenantAssignmentLeaseMs: configuration.worker.dispatchLeaseMs,
        dispatchLeaseMs: configuration.worker.dispatchLeaseMs,
        concurrencySettings: {
          workerMaxConcurrentRuns: configuration.worker.maxConcurrentRuns,
          userMaxConcurrentRunsPerTenant: configuration.worker.userMaxConcurrentRunsPerTenant,
        },
        dispatchClaimBatchSize: configuration.worker.dispatchClaimBatchSize,
        perTenantClaimLimit: configuration.worker.perTenantClaimLimit,
        tenantMaintenanceLimit: configuration.worker.tenantMaintenanceConcurrency,
        canAdmit: () => admissionController.canAdmit(),
        resolveConcurrencySettings: () => runtimeConfigurations.resolveActiveRuntimeSettings(),
        reconcileInterruptedRuns: () => tenantAssignments.reconcileInterruptedRuns(),
        canClaim: async () =>
          (await upstreamSandboxes.isConfigured()) &&
          ((await runtimeConfigurations.resolveActiveModelConfiguration()) !== undefined ||
            configuration.model.apiKey !== ""),
        maintenance: async (tenantId) => {
          try {
            await teamRuntimeAccess.requireEnabled(tenantId);
          } catch (error) {
            if (error instanceof UserAppFeatureDisabledError) return;
            throw error;
          }
          return performWorkerMaintenance({
            resourceBlobBatchLimit: 16,
            recoverResourceBlobs: () =>
              resourceBlobWriter.recoverPending({
                tenantId,
                limit: 16,
                orphanGraceSeconds: 300,
              }),
            drainMemory: () => memoryConsumer.drainTenant(tenantId),
            drainTitles: () => titleConsumer.drainTenant(tenantId),
            drainScheduledTasks: () => scheduledTaskConsumer.drainTenant(tenantId),
          });
        },
      },
    );
    const probes = Object.freeze({
      postgres: () => probePostgres(pool, configuration.databaseRuntimeRole),
      workerCoordinatorPostgres: () =>
        probePostgres(coordinatorPool, configuration.databaseWorkerCoordinatorRole),
      objectStorage: () => probeS3BlobStore(s3Config),
      sandbox: () => upstreamSandboxes.probe(),
      model: async () => {
        const active = await runtimeConfigurations.resolveActiveModelConfiguration();
        if (active === undefined && configuration.model.apiKey === "")
          throw new Error("MODEL_CONFIGURATION_REQUIRED");
      },
    });
    // 模型与沙箱是否已配置只影响领取资格；安装期间保留进程和动态配置读取。
    await startWorkerLoopAfterDependencyProbes(
      runtimeMode,
      { ...probes, model: async () => undefined, sandbox: async () => undefined },
      () => {
        loop.start();
        dispatchWakeListener.start(() => loop.wake(), {
          onCancelWake: (wakeKey) => runCancellation.wakeByKey(wakeKey),
          onReconnect: () => runCancellation.wakeAll(),
        });
      },
    );
    return Object.freeze({
      stopAccepting: async () => {
        loop.stopAccepting();
        shutdown.request();
        heartbeatBatcher.flushAll();
        await Promise.all([retentionGate?.close(), dispatchWakeListener.close()]);
        await loop.drain();
        await Promise.all([internalTrajectoryDiagnostics.drain(), modelCallFailures.drain()]);
        await titleConsumer.close();
      },
      resources: Object.freeze([
        Object.freeze({
          name: "worker-admission",
          close: async () => {
            admissionController.close();
          },
        }),
        ...(workerTelemetry === undefined
          ? []
          : [{ name: "opentelemetry", close: () => workerTelemetry.close() }]),
        Object.freeze({ name: "postgres", close: () => pool.end() }),
        Object.freeze({ name: "worker-heartbeat-postgres", close: () => heartbeatPool.end() }),
        Object.freeze({ name: "worker-coordinator-postgres", close: () => coordinatorPool.end() }),
      ]),
      readiness: Object.freeze([
        Object.freeze({ name: "postgres", probe: probes.postgres }),
        Object.freeze({
          name: "worker-coordinator-postgres",
          probe: probes.workerCoordinatorPostgres,
        }),
        Object.freeze({ name: "object-storage", probe: probes.objectStorage }),
        Object.freeze({ name: "sandbox", probe: probes.sandbox }),
        Object.freeze({ name: "model-runtime", probe: probes.model }),
      ]),
    });
  } catch (error) {
    admissionController.close();
    await retentionGate?.close();
    await Promise.all([
      telemetry?.close(),
      pool.end().catch(() => undefined),
      heartbeatPool.end().catch(() => undefined),
      coordinatorPool.end().catch(() => undefined),
    ]);
    throw error;
  }
}

function createConfiguredSandboxRouter(
  configuration: WorkerProcessConfiguration,
  resourceFilesystemMaterializer?: ManagedResourceFilesystemSnapshotMaterializer,
  managedResolver?: PgSandboxConfigurationResolver,
  scopedVolumes?: PgSandboxResourceVolumes,
): SandboxSessionRegistryRouter {
  const registries = [];
  const createCubeVolume =
    scopedVolumes === undefined
      ? undefined
      : (options: { apiUrl: string; apiKey: string | null }): ScopedCubeVolumePort => {
          const volume = new CubeTenantResourceVolume({
            ...options,
            driver: configuration.sandbox.resourceVolumeDriver,
            requestTimeoutMs: 5_000,
          });
          return {
            ensure: async (scope, signal) =>
              volume.ensureScoped(
                await scopedVolumes.register(scope, configuration.historyFilesystemEnabled),
                signal,
              ),
            probe: () => volume.probe(),
          };
        };
  if (configuration.sandbox.enabledProviderKeys.includes("cube")) {
    if (!configuration.sandbox.apiUrl || !configuration.sandbox.templateId)
      throw new Error("SANDBOX_CONFIGURATION_REQUIRED");
    registries.push(
      new CubeSandboxSessionRegistry(
        {
          apiUrl: configuration.sandbox.apiUrl,
          apiKey: configuration.sandbox.apiKey ?? null,
          ...(configuration.sandbox.proxyNodeIp === undefined
            ? {}
            : { proxyNodeIp: configuration.sandbox.proxyNodeIp }),
          ...(configuration.sandbox.proxyPort === undefined
            ? {}
            : { proxyPort: configuration.sandbox.proxyPort }),
          ...(configuration.sandbox.proxyScheme === undefined
            ? {}
            : { proxyScheme: configuration.sandbox.proxyScheme }),
          defaultOperationTimeoutMs: 5_000,
        },
        configuration.sandbox.templateId,
        configuration.threadSandbox.sessionTtlSeconds,
        configuration.threadSandbox.lifecycleTimeoutMs,
        resourceFilesystemMaterializer,
        createCubeVolume?.({
          apiUrl: configuration.sandbox.apiUrl,
          apiKey: configuration.sandbox.apiKey ?? null,
        }),
        configuration.sandbox.browserTemplateId,
      ),
    );
  }
  if (configuration.sandbox.enabledProviderKeys.includes("e2b")) {
    const e2b = configuration.sandbox.e2b;
    if (e2b === undefined) throw new TypeError("E2B Provider 配置缺失");
    registries.push(
      new E2BSandboxSessionRegistry(
        {
          apiKey: e2b.apiKey,
          ...(e2b.domain === undefined ? {} : { domain: e2b.domain }),
        },
        e2b.templateId,
        e2b.sessionTtlSeconds,
        configuration.threadSandbox.lifecycleTimeoutMs,
        resourceFilesystemMaterializer,
        e2b.browserTemplateId,
      ),
    );
  }
  if (configuration.sandbox.enabledProviderKeys.includes("tencent-ags")) {
    const tencentAgs = configuration.sandbox.tencentAgs;
    if (tencentAgs === undefined) throw new TypeError("腾讯云 AGS Provider 配置缺失");
    registries.push(
      new TencentAgsSandboxSessionRegistry(
        {
          apiKey: tencentAgs.apiKey,
          domain: tencentAgs.domain,
        },
        tencentAgs.templateId,
        tencentAgs.sessionTtlSeconds,
        configuration.threadSandbox.lifecycleTimeoutMs,
        resourceFilesystemMaterializer,
        tencentAgs.browserTemplateId,
      ),
    );
  }
  if (configuration.sandbox.enabledProviderKeys.includes("aliyun")) {
    const aliyun = configuration.sandbox.aliyun;
    if (aliyun === undefined) throw new TypeError("阿里云 Agent Sandbox Provider 配置缺失");
    registries.push(
      new AliyunSandboxSessionRegistry(
        {
          apiKey: aliyun.apiKey,
          domain: aliyun.domain,
        },
        aliyun.templateId,
        aliyun.sessionTtlSeconds,
        configuration.threadSandbox.lifecycleTimeoutMs,
        resourceFilesystemMaterializer,
        aliyun.browserTemplateId,
      ),
    );
  }
  return new SandboxSessionRegistryRouter(
    configuration.sandbox.defaultProviderKey,
    registries,
    managedResolver === undefined
      ? undefined
      : {
          resolver: managedResolver,
          createRegistry: (profile) =>
            createManagedSandboxRegistry(profile, resourceFilesystemMaterializer, createCubeVolume),
        },
  );
}

/**
 * 开发预检只能读取依赖就绪状态；绝不能复用 assembler，因为后者会启动 polling loop，可能领取
 * 尚在队列中的真实 Run。这里不构造 RunWorker、Dispatch Outbox 或 Sandbox create 调用。
 */
/** 只携带失败的依赖类别；底层错误仅进入显式诊断模式的脱敏输出。 */
export class DevelopmentPreflightError extends Error {
  constructor(
    readonly stage: string,
    override readonly cause: unknown,
  ) {
    super(`${stage}检查未通过`);
  }
}

export async function runDevelopmentPreflightStage(
  stage: string,
  probe: () => Promise<unknown>,
): Promise<void> {
  try {
    await probe();
  } catch (error) {
    throw new DevelopmentPreflightError(stage, error);
  }
}

export async function probeDevelopmentWorkerDependencies(
  configuration: WorkerProcessConfiguration,
): Promise<void> {
  if (
    configuration.runtimeEnvironment !== "development" ||
    configuration.development === undefined ||
    configuration.development.userATenantId !== configuration.worker.tenantId
  ) {
    throw new Error("DEVELOPMENT_WORKER_ASSEMBLY_FORBIDDEN");
  }
  const pool = createPostgresPool({
    connectionString: configuration.databaseUrl,
    ...(configuration.databaseSsl === undefined ? {} : { ssl: configuration.databaseSsl }),
    schema: configuration.databaseSchema,
    expectedRuntimeRole: configuration.databaseRuntimeRole,
    applicationName: "hoox-agent-worker-preflight",
  });
  const coordinatorPool = createPostgresPool({
    connectionString: configuration.databaseWorkerCoordinatorUrl,
    ...(configuration.databaseWorkerCoordinatorSsl === undefined
      ? {}
      : { ssl: configuration.databaseWorkerCoordinatorSsl }),
    schema: configuration.databaseSchema,
    expectedRuntimeRole: configuration.databaseWorkerCoordinatorRole,
    applicationName: "hoox-agent-worker-coordinator-preflight",
    maxConnections: 1,
  });
  try {
    const s3Config = {
      bucket: configuration.objectStorage.bucket,
      endpoint: configuration.objectStorage.endpoint,
      region: configuration.objectStorage.region,
      accessKeyId: configuration.objectStorage.accessKeyId,
      secretAccessKey: configuration.objectStorage.secretAccessKey,
      forcePathStyle: configuration.objectStorage.forcePathStyle,
      ...(configuration.objectStorage.conditionalWrite === undefined
        ? {}
        : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
      prefix: RUNTIME_BLOB_OBJECT_PREFIX,
      maxPresignTtlSeconds: WORKER_ARTIFACT_DOWNLOAD_TTL_SECONDS,
      // Readiness 必须使用与真实 Worker 相同的绝对读取边界，避免预检成功、装配失败。
      maxBlobSizeBytes: WORKER_MAX_BLOB_SIZE_BYTES,
    } as const;
    const sandbox = createConfiguredSandboxRouter(
      configuration,
      undefined,
      new PgSandboxConfigurationResolver(
        pool,
        new ModelProviderCredentialCipher(configuration.model.credentialEncryptionKey),
      ),
    );
    await Promise.all([
      runDevelopmentPreflightStage("数据库（Runtime 角色）", () =>
        probePostgres(pool, configuration.databaseRuntimeRole),
      ),
      runDevelopmentPreflightStage("数据库（Worker Coordinator 角色）", () =>
        probePostgres(coordinatorPool, configuration.databaseWorkerCoordinatorRole),
      ),
      runDevelopmentPreflightStage("对象存储", () => probeS3BlobStore(s3Config)),
      runDevelopmentPreflightStage("沙箱", async () => {
        if (await sandbox.isConfigured()) await sandbox.probeExecution();
      }),
      runDevelopmentPreflightStage("模型", async () => {
        const configurations = new PgRuntimeControlConfigurationRepository(
          pool,
          new ModelProviderCredentialCipher(configuration.model.credentialEncryptionKey),
          configuration.model.apiKey,
        );
        const model = await resolveRuntimeModelProbeConfiguration(
          configuration.model,
          configurations,
        );
        if (model.apiKey !== "") await probeRuntimeModel(model, "development");
      }),
    ]);
  } finally {
    await Promise.all([
      pool.end().catch(() => undefined),
      coordinatorPool.end().catch(() => undefined),
    ]);
  }
}

export async function probeRuntimeModel(
  model: RuntimeModelProbeConfiguration,
  _mode: "development" | "production",
): Promise<void> {
  await probeModelProvider({
    ...(model.providerKey === undefined ? {} : { providerKey: model.providerKey }),
    protocol: model.protocol ?? "openai-completions",
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    defaultModelId: model.modelId,
    models: [{ id: model.modelId, enabled: true, maxTokens: model.maxOutputTokens }],
    timeoutMs: 5_000,
  });
}

/** 凭据会随请求头发送，生产网络边界不能把模型/S3 密钥降为明文传输。 */
function assertProductionWorkerTransport(input: {
  readonly modelBaseUrl: string | undefined;
  readonly objectStorageEndpoint: string;
  readonly sandboxApiUrl: string | undefined;
}): void {
  const endpoints: Array<readonly [string, string | undefined]> = [
    ["MODEL_BASE_URL", input.modelBaseUrl],
    ["S3_ENDPOINT", input.objectStorageEndpoint],
    ["CUBESANDBOX_API_URL", input.sandboxApiUrl],
  ];
  for (const [key, value] of endpoints) {
    if (value === undefined) continue;
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
      throw new TypeError(`${key} 在 production 必须为无凭据的 HTTPS URL`);
    }
  }
}

export async function startWorkerProcess(input: {
  readonly platformHosts?: readonly string[];
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly assembler?: ServiceAssemblyFactory<WorkerProcessConfiguration>;
  readonly signalSource?: ProcessSignalSource;
  readonly onShutdownFailure?: (error: Error) => void;
}): Promise<RunningServiceProcess> {
  const configuration = parseWorkerProcessEnvironment(input.environment, input.platformHosts);
  if (configuration.runtimeEnvironment === "production") {
    if (input.assembler !== undefined) {
      // 外部调用方无法把测试 Fake 塞进 production；真实依赖图仅由本模块私有 assembler 取得。
      throw new Error("PRODUCTION_ASSEMBLY_UNAVAILABLE:agent-worker");
    }
    return startServiceProcess({
      serviceName: "agent-worker",
      configuration,
      shutdownTimeoutMilliseconds: configuration.shutdownTimeoutMilliseconds,
      assembler: productionWorkerAssembler,
      ...(input.signalSource === undefined ? {} : { signalSource: input.signalSource }),
      ...(input.onShutdownFailure === undefined
        ? {}
        : { onShutdownFailure: input.onShutdownFailure }),
    });
  }
  const assembler =
    input.assembler ??
    (configuration.runtimeEnvironment === "development" ? developmentWorkerAssembler : undefined);
  return startServiceProcess({
    serviceName: "agent-worker",
    configuration,
    shutdownTimeoutMilliseconds: configuration.shutdownTimeoutMilliseconds,
    ...(assembler === undefined ? {} : { assembler }),
    ...(input.signalSource === undefined ? {} : { signalSource: input.signalSource }),
    ...(input.onShutdownFailure === undefined
      ? {}
      : { onShutdownFailure: input.onShutdownFailure }),
  });
}
