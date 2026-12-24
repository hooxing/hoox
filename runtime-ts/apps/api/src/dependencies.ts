import type { ScheduledTaskManagementPort } from "@hoox/automation";
import type { InstallationRepository } from "@hoox/identity";
import type { BlobStore } from "@hoox/persistence/blob";
import type {
  AgentDefinitionRepositoryPort,
  ApiPersistenceRuntime,
  CoreRepositories,
  DisplayPreferencesPort,
  PersonalizationSettingsPort,
  PgApiKeyRepository,
  PgClientToolResults,
  PgEvaluationAttachmentCommandHandler,
  PgEvaluationCommand,
  PgPlaygroundRepository,
  PgRunFeedbackRepository,
  RunExperienceReadPort,
  TeamCollaborationPort,
  TeamEmailInvitationPort,
  TeamInvitationPort,
  ThreadContextReadPort,
  ThreadContinuityReadPort,
  ThreadForkPort,
} from "@hoox/persistence/postgres";
import type { ModelWireTraceReadPort } from "@hoox/persistence/thread";
import type { BrandConfiguration, PublicUserApp, UserAppFeatures } from "@hoox/protocol";
import type {
  CurrentThreadResourceFilesystemCatalog,
  ScopedResourceVolumeAccess,
  HistoryFileLibraryService,
  HistoryFilesystemCatalog,
  ResourceAttachmentResolverPort,
  ResourceFilesystemCapabilityCodec,
  ResourceFilesystemCatalog,
  ResourceUploadPort,
  ThreadAttachmentFilesystemCatalog,
} from "@hoox/resource";
import type { SkillCenterService, SkillContentStore, SkillFilesystemCatalog } from "@hoox/skill";
import type { ApiCreateCapability } from "./capabilities.js";
import type { EmbeddedIdentityAuthService } from "./embedded-identity-auth.js";
import type { LocalAccountAuthService } from "./local-account-auth.js";
import type {
  ApiClock,
  ApiIdGenerator,
  ArchiveThreadCommandPort,
  AuthContextResolver,
  ReadinessPort,
  RenamePersonalThreadCommandPort,
  ThreadCursorCodec,
} from "./ports.js";

export interface ApiDependencies {
  readonly publicUserApp?: {
    read(): Promise<PublicUserApp | undefined>;
    usesTenantSkills?(): Promise<boolean | undefined>;
  };
  readonly readUserAppFeaturePolicy?: () => Promise<UserAppFeatures>;
  readonly publicBranding?: { read(): Promise<BrandConfiguration> };
  readonly auth: AuthContextResolver;
  readonly clientToolResults?: Pick<PgClientToolResults, "submit">;
  readonly evaluationCommand?: Pick<PgEvaluationCommand, "execute">;
  readonly evaluationAttachmentCommand?: Pick<PgEvaluationAttachmentCommandHandler, "execute">;
  readonly runFeedback?: Pick<PgRunFeedbackRepository, "execute">;
  readonly playground?: Pick<PgPlaygroundRepository, "accept"> &
    Partial<Pick<PgPlaygroundRepository, "acceptCli">>;
  readonly apiKeys?: PgApiKeyRepository;
  readonly localAccounts?: LocalAccountAuthService;
  readonly localAccountPasswordRoutes?: boolean;
  readonly embeddedIdentity?: EmbeddedIdentityAuthService;
  readonly demoAdminUserId?: string;
  readonly installation?: Readonly<{
    repository: InstallationRepository;
    administratorAccounts: LocalAccountAuthService;
    runtimeEnvironment: string;
    setupToken?: string;
  }>;
  readonly repositories: CoreRepositories;
  readonly agentDefinitions?: Pick<
    AgentDefinitionRepositoryPort,
    "listAvailable" | "readVisibleCurrent"
  >;
  readonly createCapability?: ApiCreateCapability;
  readonly archiveThread: ArchiveThreadCommandPort;
  readonly renamePersonalThread: RenamePersonalThreadCommandPort;
  readonly cursorCodec: ThreadCursorCodec;
  readonly readiness: ReadinessPort;
  readonly clock: ApiClock;
  readonly ids: ApiIdGenerator;
  readonly experience?: RunExperienceReadPort;
  readonly modelWireTraces?: ModelWireTraceReadPort;
  readonly blobs?: BlobStore;
  readonly downloadBlobsByHost?: (host: string | undefined) => BlobStore | undefined;
  readonly threadContext?: ThreadContextReadPort;
  readonly threadSearch?: Pick<ApiPersistenceRuntime["threadSearch"], "search">;
  readonly threadContinuity?: ThreadContinuityReadPort;
  readonly teamCollaboration?: TeamCollaborationPort;
  readonly teamInvitations?: TeamInvitationPort;
  readonly teamEmailInvitations?: Readonly<{
    repository: TeamEmailInvitationPort;
    configured(): Promise<boolean>;
  }>;
  readonly teamRuntimeAccess?: { requireEnabled(tenantId: string): Promise<void> };
  readonly personalizations?: PersonalizationSettingsPort;
  readonly displayPreferences?: DisplayPreferencesPort;
  readonly scheduledTasks?: ScheduledTaskManagementPort;
  readonly threadForks?: ThreadForkPort;
  readonly resourceUploads?: ResourceUploadPort;
  readonly resourceAttachments?: ResourceAttachmentResolverPort;
  readonly historyFiles?: HistoryFileLibraryService;
  readonly resourceFilesystem?: Readonly<{
    catalog: ResourceFilesystemCatalog;
    currentFiles?: CurrentThreadResourceFilesystemCatalog;
    scopedVolume?: { resolve(name: string): Promise<ScopedResourceVolumeAccess | undefined> };
    readFeaturePolicy?: () => Promise<Readonly<{ cloudDrive: boolean; skillCenter: boolean }>>;
    resolveCloudDownload?: ResourceFilesystemCatalog["resolve"];
    threadAttachments?: ThreadAttachmentFilesystemCatalog;
    capabilities: ResourceFilesystemCapabilityCodec;
    history?: HistoryFilesystemCatalog;
    skills?: Readonly<{
      catalog: SkillFilesystemCatalog;
      contents: SkillContentStore;
    }>;
  }>;
  readonly skillCenter?: SkillCenterService;
}
