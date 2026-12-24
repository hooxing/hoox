import { randomUUID } from "node:crypto";
import { isoTimestamp, runId, tenantId, threadId, userId, workspaceId } from "@hoox/domain";
import {
  createS3BlobStore,
  createS3EvaluationAttachmentObjectStore,
  createS3EvaluationProtectedCopyReadStore,
  createS3StableBlobGarbageCollector,
  DurableResourceBlobWriter,
  RUNTIME_BLOB_OBJECT_PREFIX,
} from "@hoox/persistence/blob";
import {
  createApiPersistenceRuntime,
  createEvaluationProtectedAttachmentMaterializer,
  PgInstallationRepository,
  PgPublicBrandingRepository,
  PgPublicUserAppRepository,
} from "@hoox/persistence/postgres";
import { BlobSkillContentStore, DurableResourceUploadBlobAdapter } from "@hoox/persistence/thread";
import type { ServiceAssemblyFactory } from "@hoox/process-runtime";
import { MAX_RESOURCE_UPLOAD_BYTES } from "@hoox/protocol";
import {
  createResourceFilesystemCapabilityCodec,
  HistoryFileLibraryService,
  ResourceAttachmentResolver,
  ResourceUploadService,
} from "@hoox/resource";
import { SkillCenterService } from "@hoox/skill";
import {
  type RunningDevelopmentResourceFsProxy,
  startDevelopmentResourceFsProxy,
} from "../development-resourcefs-proxy.mjs";
import { createApiApp } from "./app.js";
import { createApiCreateCapability } from "./capabilities.js";
import { createThreadCursorCodec, parseThreadCursorSigningKeys } from "./cursor.js";
import { createDevelopmentAuthResolver } from "./development-auth.js";
import {
  assertDevelopmentPrincipalsIsolated,
  assertDevelopmentPublicObjectStorageEndpoint,
  normalizeDevelopmentLoopbackHost,
} from "./development-boundary.js";
import { createEmbeddedIdentityAuthService } from "./embedded-identity-auth.js";
import { demoDownloadBlobsByHost } from "./file-delivery.js";
import { createLocalAccountAuthService } from "./local-account-auth.js";
import type { ApiProcessConfiguration } from "./process-entry.js";
import { createTeamInvitationMail } from "./team-invitation-mail.js";

const cursorTtlMilliseconds = 15 * 60_000;
const cursorMaximumTtlMilliseconds = 60 * 60_000;
// BlobStore 当前会在完整校验后才交付内存对象；开发 API 不得绕过其 16 MiB 绝对边界。
const developmentApiMaxSkillBlobSizeBytes = 32 * 1_024 * 1_024;

export { parseThreadCursorSigningKeys } from "./cursor.js";

/** development 装配保持回环监听；固定身份仅在显式启用时注入。 */
export const developmentApiAssembler: ServiceAssemblyFactory<ApiProcessConfiguration> = {
  async assemble(configuration) {
    if (configuration.runtimeEnvironment !== "development") {
      throw new Error("DEVELOPMENT_API_ASSEMBLY_FORBIDDEN");
    }
    // 即使调用方绕过进程配置解析直接调用装配器，API 也只能由宿主机反向代理从回环地址转发。
    const listenHost = normalizeDevelopmentLoopbackHost(configuration.listenHost);
    if (configuration.developmentPrincipals !== undefined) {
      assertDevelopmentPrincipalsIsolated(configuration.developmentPrincipals);
      assertDevelopmentPublicObjectStorageEndpoint(
        configuration.objectStorage.publicEndpoint,
        listenHost,
        configuration.listenPort,
      );
    }
    const persistence = createApiPersistenceRuntime({
      connectionString: configuration.databaseUrl,
      schema: configuration.databaseSchema,
      applicationName: "hoox-api-development",
      teamCoordinator: {
        connectionString: configuration.databaseTeamCoordinatorUrl,
        schema: configuration.databaseSchema,
        ...(configuration.databaseTeamCoordinatorRole === undefined
          ? {}
          : { expectedRuntimeRole: configuration.databaseTeamCoordinatorRole }),
        applicationName: "hoox-api-team-coordinator-development",
      },
      historyDirectoryTimeZone: configuration.historyDirectoryTimeZone,
      historyFilesystemEnabled: configuration.historyFilesystemEnabled,
      historyTitleGenerationEnabled: configuration.historyTitleGenerationEnabled,
      // PG 签发的 canonical physicalObjectKey 必须与 S3 客户端使用同一持久前缀。
      blobLifecycle: { objectPrefix: RUNTIME_BLOB_OBJECT_PREFIX },
    });
    let app: ReturnType<typeof createApiApp> | undefined;
    let resourceFilesystemProxy: RunningDevelopmentResourceFsProxy | undefined;
    let evaluationAttachmentStore:
      | ReturnType<typeof createS3EvaluationAttachmentObjectStore>
      | undefined;
    let evaluationProtectedCopyReader:
      | ReturnType<typeof createS3EvaluationProtectedCopyReadStore>
      | undefined;
    try {
      const clock = Object.freeze({ now: () => isoTimestamp(new Date().toISOString()) });
      const principals =
        configuration.developmentPrincipals === undefined
          ? undefined
          : Object.freeze([
              Object.freeze({
                userId: userId(configuration.developmentPrincipals[0].userId),
                tenantId: tenantId(configuration.developmentPrincipals[0].tenantId),
              }),
              Object.freeze({
                userId: userId(configuration.developmentPrincipals[1].userId),
                tenantId: tenantId(configuration.developmentPrincipals[1].tenantId),
              }),
            ] as const);
      const cursorCodec = createThreadCursorCodec({
        activeKid: configuration.cursorActiveKeyId,
        keys: parseThreadCursorSigningKeys(configuration.cursorSigningKeys),
        clock,
        ttlMilliseconds: cursorTtlMilliseconds,
        maximumTtlMilliseconds: cursorMaximumTtlMilliseconds,
      });
      const createRuntimeBlobs = (publicEndpoint: string) =>
        createS3BlobStore(
          {
            endpoint: configuration.objectStorage.endpoint,
            publicEndpoint,
            bucket: configuration.objectStorage.bucket,
            region: configuration.objectStorage.region,
            accessKeyId: configuration.objectStorage.accessKeyId,
            secretAccessKey: configuration.objectStorage.secretAccessKey,
            forcePathStyle: configuration.objectStorage.forcePathStyle,
            ...(configuration.objectStorage.conditionalWrite === undefined
              ? {}
              : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
            // Worker 将 Workspace/Artifact 对象置于这个受控前缀；下载端必须解析同一物理命名空间。
            prefix: RUNTIME_BLOB_OBJECT_PREFIX,
            maxBlobSizeBytes: MAX_RESOURCE_UPLOAD_BYTES,
          },
          persistence.blobLifecycle,
        );
      const blobs = createRuntimeBlobs(configuration.objectStorage.publicEndpoint);
      const downloadBlobsByHost =
        configuration.demoPublicAccessEnabled && configuration.objectStorage.forcePathStyle
          ? demoDownloadBlobsByHost({
              trustedOrigins: configuration.identityAuth.trustedOrigins,
              publicEndpoint: configuration.objectStorage.publicEndpoint,
              create: createRuntimeBlobs,
            })
          : undefined;
      const skillBlobs = createS3BlobStore(
        {
          endpoint: configuration.objectStorage.endpoint,
          publicEndpoint: configuration.objectStorage.publicEndpoint,
          bucket: configuration.objectStorage.bucket,
          region: configuration.objectStorage.region,
          accessKeyId: configuration.objectStorage.accessKeyId,
          secretAccessKey: configuration.objectStorage.secretAccessKey,
          forcePathStyle: configuration.objectStorage.forcePathStyle,
          ...(configuration.objectStorage.conditionalWrite === undefined
            ? {}
            : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
          prefix: RUNTIME_BLOB_OBJECT_PREFIX,
          maxBlobSizeBytes: developmentApiMaxSkillBlobSizeBytes,
        },
        persistence.blobLifecycle,
      );
      const resourceFilesystemCapabilities = createResourceFilesystemCapabilityCodec({
        secret: configuration.resourceFilesystemSigningKey,
      });
      const blobGc = createS3StableBlobGarbageCollector(
        {
          endpoint: configuration.objectStorage.endpoint,
          publicEndpoint: configuration.objectStorage.publicEndpoint,
          bucket: configuration.objectStorage.bucket,
          region: configuration.objectStorage.region,
          accessKeyId: configuration.objectStorage.accessKeyId,
          secretAccessKey: configuration.objectStorage.secretAccessKey,
          forcePathStyle: configuration.objectStorage.forcePathStyle,
          ...(configuration.objectStorage.conditionalWrite === undefined
            ? {}
            : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
          prefix: RUNTIME_BLOB_OBJECT_PREFIX,
          maxBlobSizeBytes: MAX_RESOURCE_UPLOAD_BYTES,
        },
        persistence.blobLifecycle,
      );
      const blobWriter = new DurableResourceBlobWriter(
        persistence.blobLifecycle,
        blobs,
        MAX_RESOURCE_UPLOAD_BYTES,
        blobGc,
        blobs,
      );
      const stagingCleanup = { blobLifecycle: persistence.blobLifecycle, blobGc, blobWriter };
      const resourceUploads = new ResourceUploadService(
        new DurableResourceUploadBlobAdapter(blobWriter),
        persistence.resourceUploads,
        { maxBytes: MAX_RESOURCE_UPLOAD_BYTES, now: clock.now },
      );
      evaluationAttachmentStore = createS3EvaluationAttachmentObjectStore({
        endpoint: configuration.objectStorage.endpoint,
        bucket: configuration.objectStorage.bucket,
        region: configuration.objectStorage.region,
        accessKeyId: configuration.objectStorage.accessKeyId,
        secretAccessKey: configuration.objectStorage.secretAccessKey,
        forcePathStyle: configuration.objectStorage.forcePathStyle,
        ...(configuration.objectStorage.conditionalWrite === undefined
          ? {}
          : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
        maxBlobSizeBytes: MAX_RESOURCE_UPLOAD_BYTES,
      });
      evaluationProtectedCopyReader = createS3EvaluationProtectedCopyReadStore({
        endpoint: configuration.objectStorage.endpoint,
        bucket: configuration.objectStorage.bucket,
        region: configuration.objectStorage.region,
        accessKeyId: configuration.objectStorage.accessKeyId,
        secretAccessKey: configuration.objectStorage.secretAccessKey,
        forcePathStyle: configuration.objectStorage.forcePathStyle,
        ...(configuration.objectStorage.conditionalWrite === undefined
          ? {}
          : { conditionalWrite: configuration.objectStorage.conditionalWrite }),
        maxBlobSizeBytes: MAX_RESOURCE_UPLOAD_BYTES,
      });
      const evaluationCommand = persistence.evaluationCommandWithAttachments(
        createEvaluationProtectedAttachmentMaterializer(
          evaluationProtectedCopyReader,
          resourceUploads,
          stagingCleanup,
        ),
      );
      const evaluationAttachmentCommand = persistence.evaluationAttachmentCommandWithStore(
        evaluationAttachmentStore,
        stagingCleanup,
      );
      const localAccounts = createLocalAccountAuthService({
        repository: persistence.localAccounts,
        clock,
      });
      const embeddedIdentity = createEmbeddedIdentityAuthService({
        database: persistence.identityDatabase,
        configurations: persistence.identityConfigurations,
        localAccounts,
        baseURL: configuration.identityAuth.baseURL,
        secret: configuration.identityAuth.secret,
        trustedOrigins: configuration.identityAuth.trustedOrigins,
        useTrustedHost: configuration.demoPublicAccessEnabled,
      });
      const teamInvitationMail = createTeamInvitationMail({
        persistence,
        configurations: persistence.identityConfigurations,
        secret: configuration.identityAuth.secret,
        publicOrigin: configuration.identityAuth.baseURL,
      });
      app = createApiApp(
        {
          auth:
            principals === undefined
              ? localAccounts
              : createDevelopmentAuthResolver({
                  runtimeEnvironment: configuration.runtimeEnvironment,
                  principals,
                  fallback: localAccounts,
                }),
          localAccounts,
          publicBranding: new PgPublicBrandingRepository(persistence.identityDatabase),
          publicUserApp: new PgPublicUserAppRepository(persistence.identityDatabase),
          readUserAppFeaturePolicy: persistence.userAppFeatures,
          threadSearch: persistence.threadSearch,
          installation: {
            repository: new PgInstallationRepository(persistence.identityDatabase),
            administratorAccounts: createLocalAccountAuthService({
              repository: persistence.localAccounts,
              clock,
              initialAdministrator: true,
            }),
            runtimeEnvironment: configuration.runtimeEnvironment,
            ...(configuration.installationSetupToken === undefined
              ? {}
              : { setupToken: configuration.installationSetupToken }),
          },
          localAccountPasswordRoutes: principals !== undefined,
          embeddedIdentity,
          ...(teamInvitationMail === undefined
            ? {}
            : { teamEmailInvitations: teamInvitationMail.dependencies }),
          ...(configuration.demoAdminUserId === undefined
            ? {}
            : { demoAdminUserId: configuration.demoAdminUserId }),
          repositories: persistence.repositories,
          agentDefinitions: persistence.agentDefinitions,
          clientToolResults: persistence.clientToolResults,
          runFeedback: persistence.runFeedback,
          playground: persistence.playground,
          evaluationCommand,
          evaluationAttachmentCommand,
          apiKeys: persistence.apiKeys,
          personalizations: persistence.personalizations,
          displayPreferences: persistence.personalizations,
          scheduledTasks: persistence.scheduledTasks,
          teamRuntimeAccess: persistence.teamRuntimeAccess,
          ...(persistence.teamCollaboration === undefined
            ? {}
            : { teamCollaboration: persistence.teamCollaboration }),
          ...(persistence.teamInvitations === undefined
            ? {}
            : { teamInvitations: persistence.teamInvitations }),
          threadForks: persistence.threadForks,
          createCapability: createApiCreateCapability({
            threadCreation: persistence.threadCreation,
            enqueueOutbox: persistence.runDispatchCreation,
            threadInputs: persistence.threadInputs,
          }),
          archiveThread: persistence.archiveThread,
          renamePersonalThread: persistence.renamePersonalThread,
          experience: persistence.experience,
          modelWireTraces: persistence.modelWireTraces,
          blobs,
          ...(downloadBlobsByHost === undefined ? {} : { downloadBlobsByHost }),
          resourceUploads,
          resourceAttachments: new ResourceAttachmentResolver(persistence.resourceCatalog),
          ...(configuration.historyFilesystemEnabled
            ? { historyFiles: new HistoryFileLibraryService(persistence.resourceFilesystem) }
            : {}),
          skillCenter: new SkillCenterService(persistence.skillCenter),
          resourceFilesystem: {
            catalog: persistence.resourceFilesystem,
            currentFiles: persistence.resourceFilesystem,
            scopedVolume: persistence.sandboxResourceVolumes,
            readFeaturePolicy: persistence.userAppFeatures,
            resolveCloudDownload: (input) =>
              persistence.resourceFilesystem.resolveCloudDownload(input),
            threadAttachments: persistence.resourceFilesystem,
            capabilities: resourceFilesystemCapabilities,
            ...(configuration.historyFilesystemEnabled
              ? { history: persistence.resourceFilesystem }
              : {}),
            skills: {
              catalog: persistence.skillFilesystem,
              contents: new BlobSkillContentStore(skillBlobs),
            },
          },
          threadContext: persistence.threadContext(blobs),
          threadContinuity: persistence.threadContinuity,
          cursorCodec,
          readiness: Object.freeze({ probe: () => persistence.probe() }),
          clock,
          ids: Object.freeze({
            thread: () => threadId(`thread_${randomUUID()}`),
            run: () => runId(`run_${randomUUID()}`),
            workspace: () => workspaceId(`workspace_${randomUUID()}`),
          }),
        },
        { logger: true },
      );
      await persistence.probe();
      teamInvitationMail?.start(app);
      await app.listen({ host: listenHost, port: configuration.listenPort });
      if (configuration.developmentResourceFilesystemProxy !== undefined) {
        resourceFilesystemProxy = await startDevelopmentResourceFsProxy(
          configuration.developmentResourceFilesystemProxy,
        );
      }
      const listeningApp = app;
      const listeningResourceFilesystemProxy = resourceFilesystemProxy;
      const ownedEvaluationAttachmentStore = evaluationAttachmentStore;
      const ownedEvaluationProtectedCopyReader = evaluationProtectedCopyReader;
      return Object.freeze({
        // 先停止 Sidecar 并等待转发结束，再关闭它依赖的 Fastify upstream。
        stopAccepting: async () => {
          await listeningResourceFilesystemProxy?.close();
          await listeningApp.close();
          ownedEvaluationAttachmentStore?.close();
          ownedEvaluationProtectedCopyReader?.close?.();
        },
        resources: Object.freeze([
          Object.freeze({ name: "postgres", close: () => persistence.close() }),
        ]),
        readiness: Object.freeze([
          Object.freeze({ name: "postgres", probe: () => persistence.probe() }),
          ...(listeningResourceFilesystemProxy === undefined
            ? []
            : [
                Object.freeze({
                  name: "resourcefs-proxy",
                  probe: () => listeningResourceFilesystemProxy.probe(),
                }),
              ]),
        ]),
      });
    } catch (error) {
      evaluationAttachmentStore?.close();
      evaluationProtectedCopyReader?.close?.();
      if (resourceFilesystemProxy !== undefined) {
        await resourceFilesystemProxy.close().catch(() => undefined);
      }
      if (app !== undefined) await app.close().catch(() => undefined);
      await persistence.close().catch(() => undefined);
      throw error;
    }
  },
};
