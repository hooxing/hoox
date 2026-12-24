import {
  CalendarClock,
  Cloud,
  LoaderCircle,
  PanelLeftOpen,
  Puzzle,
  RotateCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { type Message, message, useWorkspaceCopy, zh } from "./i18n/copy.js";
import "./file-preview.css";
import {
  appendFileReferences,
  type FileReference,
  type FileSelection,
  type FileSource,
  MAX_FILE_REFERENCES,
} from "@hoox/protocol/file-references";
import { MAX_ATTACHMENTS_PER_INPUT } from "@hoox/protocol/upload-limits";
import { BrandingFooter, BrandLogo, moduleVisible, useBranding } from "@hoox/ui-theme/branding";
import {
  AccountAccess,
  AccountMenu,
  type AccountProfile,
  type AccountSession,
  clearAccountSession,
  persistAccountSession,
  readAccountSession,
} from "./account-access.js";
import {
  ApiError,
  type ArtifactPreview,
  type AvailableAgent,
  apiErrorCopy,
  type HistoryFile,
  type PendingTeamEmailInvitationDto,
  type RunStatus,
  RuntimeApi,
  type TeamCapabilities,
  type TeamSummary,
  type Thread,
  type ThreadInputReceipt,
  type UploadedResource,
  type UserAppFeatures,
} from "./api.js";
import { type AutomationCenterApi, AutomationCenterDialog } from "./automation-center.js";
import { HOOX_HORIZONTAL_DARK_PATH, HOOX_HORIZONTAL_PATH } from "./brand.js";
import { type CloudDriveApi, CloudDriveDialog } from "./cloud-drive.js";
import { clearAccountDrafts, useConversationDraft } from "./conversation-draft.js";
import { type DisplayPreferencesApi, useDisplayDetail } from "./display-detail.js";
import { downloadResolvedUrl } from "./download.js";
import { buildRunProgress } from "./event-view.js";
import { FilePreviewPanel, type PreviewTarget } from "./file-preview-panel.js";
import {
  DraftFileReferences,
  FilePreviewContext,
  useFileReferenceDraft,
} from "./file-reference-view.js";
import { recoverLatestRunForNavigation, WorkspaceNavigation } from "./navigation.js";
import { type PersonalizationApi, PersonalizationDialog } from "./personalization.js";
import { CurrentRunPoll, drainEventPages, loadAllRunEvents, loadRunEventRange } from "./polling.js";
import { openResolvedUrl, PopupBlockedError } from "./popup.js";
import { followRunOutput } from "./run-output.js";
import {
  clearPendingInviteToken,
  consumeInviteTokenFromWindow,
  isTeamJoinRoute,
  readWorkspaceLocation,
  updateWorkspaceLocation,
} from "./site-route.js";
import { type SkillCenterApi, SkillCenterDialog } from "./skill-center.js";
import { initialWorkspaceState, isRunRecovering, workspaceReducer } from "./state.js";
import { TeamInvitePage, type TeamInvitePageApi } from "./team-invite-page.js";
import {
  CreateTeamDialog,
  readTeamSidebarExpandPreference,
  TeamManagementDialog,
  type TeamSidebarExpandPreference,
  TeamSidebarSection,
  type TeamWorkspaceApi,
  writeTeamSidebarExpandPreference,
} from "./team-workspace.js";
import {
  isApplePlatform,
  isSearchShortcut,
  locateSearchMessage,
  type ThreadOpenOutcome,
  type ThreadSearchAnchor,
  ThreadSearchDialog,
  type ThreadSearchItem,
} from "./thread-search.js";
import { useOnline } from "./use-online.js";
import {
  CONSERVATIVE_USER_APP_FEATURES,
  DEFAULT_USER_APP_FEATURES,
  initialUserAppFeatures,
} from "./user-app-client.js";
import "@hoox/ui-theme/theme.css";
import "@hoox/ui-theme/user-avatar.css";
import "@hoox/chat-ui/styles.css";
import "./styles.css";
import "./process-timeline.css";

import { useActionDialog } from "./action-dialog.js";
import {
  ConversationComposer,
  compactWorkspaceMedia,
  EmptyConversation,
  NavigationSidebar,
  NewThreadAgentWelcome,
  type PendingThreadInputView,
  pollingRunStatuses,
  RunRecoveryLoading,
  RunTimeline,
  ThreadCreate,
  ThreadHeader,
  ThreadNavigation,
  ThreadNavigationRow,
  ThreadTranscript,
} from "./workspace-view.js";

const api = new RuntimeApi();
const externalRunDiscoveryIntervalMs = 15_000;
const awaitingReplyDiscoveryIntervalMs = 1_200;
const streamedRunReconciliationIntervalMs = 15_000;

type PendingConversationInput = PendingThreadInputView & {
  readonly expectedUserOccurrence: number;
  readonly receipt?: ThreadInputReceipt;
};

export function nextExpectedUserOccurrence(
  messages: readonly { readonly role: string; readonly text: string }[],
  pending: readonly {
    readonly text: string;
    readonly disposition: PendingThreadInputView["disposition"];
    readonly expectedUserOccurrence: number;
  }[],
  text: string,
): number {
  const persisted = messages.filter(
    (message) => message.role === "user" && message.text === text,
  ).length;
  const activeDispositions = new Set<PendingThreadInputView["disposition"]>([
    "submitting",
    "pending_steer",
    "steered",
    "queued",
  ]);
  return (
    pending.reduce(
      (highest, message) =>
        message.text === text &&
        activeDispositions.has(message.disposition) &&
        message.expectedUserOccurrence > persisted
          ? Math.max(highest, message.expectedUserOccurrence)
          : highest,
      persisted,
    ) + 1
  );
}

/** 首条请求在浏览器侧生成稳定标题，既满足现有必填协议，也不把取名工作交给用户。 */
export function deriveThreadTitle(query: string): string {
  const cleaned = query
    .replace(/[\r\n\t]+/gu, " ")
    .replace(/[`*_#>[\]()]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length === 0) return zh("newTask");
  return compactThreadTitle(cleaned, 18);
}

export function compactThreadTitle(title: string, limit = 16): string {
  const normalized = title.replace(/\s+/gu, " ").trim();
  const characters = Array.from(normalized);
  return characters.length > limit ? `${characters.slice(0, limit).join("")}…` : normalized;
}

type WorkspaceApi = Pick<
  RuntimeApi,
  | "archiveThread"
  | "cancelRun"
  | "submitThreadInput"
  | "getThreadInputReceipt"
  | "createThread"
  | "downloadArtifact"
  | "getRun"
  | "listArtifacts"
  | "listEvents"
  | "listLatestRuns"
  | "listThreads"
  | "previewArtifact"
  | "uploadResource"
> & {
  readonly getPublicUserApp?: RuntimeApi["getPublicUserApp"];
  readonly getPublicUserAppFeatures?: RuntimeApi["getPublicUserAppFeatures"];
  readonly getRunFeedback?: RuntimeApi["getRunFeedback"];
  readonly putRunFeedback?: RuntimeApi["putRunFeedback"];
  readonly deleteRunFeedback?: RuntimeApi["deleteRunFeedback"];
  readonly readArtifactContent?: RuntimeApi["readArtifactContent"];
  readonly streamEvents?: RuntimeApi["streamEvents"];
  readonly listThreadContext?: RuntimeApi["listThreadContext"];
  readonly previewHistoryFile?: RuntimeApi["previewHistoryFile"];
  readonly getThread?: RuntimeApi["getThread"];
  readonly searchThreads?: RuntimeApi["searchThreads"];
  readonly getThreadContinuity?: RuntimeApi["getThreadContinuity"];
  readonly listAvailableAgents?: RuntimeApi["listAvailableAgents"];
} & Partial<SkillCenterApi & CloudDriveApi & AutomationCenterApi>;

type TeamAwareWorkspaceApi = WorkspaceApi &
  Partial<PersonalizationApi & DisplayPreferencesApi> &
  Partial<
    TeamWorkspaceApi &
      Pick<
        RuntimeApi,
        | "forkThread"
        | "downloadHistoryFileForTenant"
        | "getTenantId"
        | "importTeamFile"
        | "listHistoryFilesForTenant"
        | "listThreadsForTenant"
        | "archiveThreadForTenant"
        | "renamePersonalThread"
        | "renamePersonalThreadForTenant"
        | "setTenantId"
      >
  > &
  Partial<
    Pick<
      RuntimeApi,
      | "beginSocialSignIn"
      | "exchangeIdentitySession"
      | "getCurrentAccount"
      | "getIdentityConfiguration"
      | "loginAccount"
      | "logoutAccount"
      | "registerAccount"
      | "resendEmailVerificationOtp"
      | "sendPhoneOtp"
      | "setAccessToken"
      | "setSessionInvalidationHandler"
      | "signInWithEmail"
      | "signUpWithEmail"
      | "verifyEmailOtp"
      | "verifyPhoneOtp"
    >
  >;

function resolveSkillCenterApi(client: WorkspaceApi): SkillCenterApi | undefined {
  const { listSkills, listInstalledSkills, installSkill, setSkillEnabled, uninstallSkill } = client;
  if (
    listSkills === undefined ||
    listInstalledSkills === undefined ||
    installSkill === undefined ||
    setSkillEnabled === undefined ||
    uninstallSkill === undefined
  ) {
    return undefined;
  }
  return {
    listSkills: listSkills.bind(client),
    listInstalledSkills: listInstalledSkills.bind(client),
    installSkill: installSkill.bind(client),
    setSkillEnabled: setSkillEnabled.bind(client),
    uninstallSkill: uninstallSkill.bind(client),
  };
}

function resolveAutomationCenterApi(client: WorkspaceApi): AutomationCenterApi | undefined {
  const { listScheduledTasks, createScheduledTask, updateScheduledTask } = client;
  if (
    listScheduledTasks === undefined ||
    createScheduledTask === undefined ||
    updateScheduledTask === undefined
  ) {
    return undefined;
  }
  return {
    listScheduledTasks: listScheduledTasks.bind(client),
    createScheduledTask: createScheduledTask.bind(client),
    updateScheduledTask: updateScheduledTask.bind(client),
  };
}

function resolveCloudDriveApi(client: WorkspaceApi): CloudDriveApi | undefined {
  const { listHistoryFiles, downloadHistoryFile } = client;
  if (listHistoryFiles === undefined || downloadHistoryFile === undefined) return undefined;
  return {
    listHistoryFiles: listHistoryFiles.bind(client),
    downloadHistoryFile: downloadHistoryFile.bind(client),
  };
}

function resolveTeamWorkspaceApi(client: TeamAwareWorkspaceApi): TeamWorkspaceApi | undefined {
  const {
    listTeams,
    createTeam,
    renameTeam,
    leaveTeam,
    listTeamMembers,
    changeTeamMemberRole,
    removeTeamMember,
    dissolveTeam,
    getTeamPersonalization,
    updateTeamPersonalization,
    getTeamCapabilities,
    createTeamLinkInvitation,
    listTeamInvitations,
    revokeTeamInvitation,
    createTeamEmailInvitation,
    resendTeamEmailInvitation,
    listPendingTeamInvitations,
    previewTeamInvitation,
    acceptTeamInvitation,
    ignoreTeamEmailInvitation,
  } = client;
  if (
    listTeams === undefined ||
    createTeam === undefined ||
    listTeamMembers === undefined ||
    changeTeamMemberRole === undefined ||
    removeTeamMember === undefined ||
    dissolveTeam === undefined
  ) {
    return undefined;
  }
  return {
    listTeams: listTeams.bind(client),
    createTeam: createTeam.bind(client),
    listTeamMembers: listTeamMembers.bind(client),
    changeTeamMemberRole: changeTeamMemberRole.bind(client),
    removeTeamMember: removeTeamMember.bind(client),
    dissolveTeam: dissolveTeam.bind(client),
    ...(renameTeam === undefined ? {} : { renameTeam: renameTeam.bind(client) }),
    ...(leaveTeam === undefined ? {} : { leaveTeam: leaveTeam.bind(client) }),
    ...(getTeamPersonalization === undefined
      ? {}
      : { getTeamPersonalization: getTeamPersonalization.bind(client) }),
    ...(updateTeamPersonalization === undefined
      ? {}
      : { updateTeamPersonalization: updateTeamPersonalization.bind(client) }),
    ...(getTeamCapabilities === undefined
      ? {}
      : { getTeamCapabilities: getTeamCapabilities.bind(client) }),
    ...(createTeamLinkInvitation === undefined
      ? {}
      : { createTeamLinkInvitation: createTeamLinkInvitation.bind(client) }),
    ...(listTeamInvitations === undefined
      ? {}
      : { listTeamInvitations: listTeamInvitations.bind(client) }),
    ...(revokeTeamInvitation === undefined
      ? {}
      : { revokeTeamInvitation: revokeTeamInvitation.bind(client) }),
    ...(createTeamEmailInvitation === undefined
      ? {}
      : { createTeamEmailInvitation: createTeamEmailInvitation.bind(client) }),
    ...(resendTeamEmailInvitation === undefined
      ? {}
      : { resendTeamEmailInvitation: resendTeamEmailInvitation.bind(client) }),
    ...(listPendingTeamInvitations === undefined
      ? {}
      : { listPendingTeamInvitations: listPendingTeamInvitations.bind(client) }),
    ...(previewTeamInvitation === undefined
      ? {}
      : { previewTeamInvitation: previewTeamInvitation.bind(client) }),
    ...(acceptTeamInvitation === undefined
      ? {}
      : { acceptTeamInvitation: acceptTeamInvitation.bind(client) }),
    ...(ignoreTeamEmailInvitation === undefined
      ? {}
      : { ignoreTeamEmailInvitation: ignoreTeamEmailInvitation.bind(client) }),
  };
}

function resolvePersonalizationApi(client: TeamAwareWorkspaceApi): PersonalizationApi | undefined {
  const { getPersonalPersonalization, updatePersonalPersonalization } = client;
  if (getPersonalPersonalization === undefined || updatePersonalPersonalization === undefined) {
    return undefined;
  }
  return {
    getPersonalPersonalization: getPersonalPersonalization.bind(client),
    updatePersonalPersonalization: updatePersonalPersonalization.bind(client),
  };
}

function resolveDisplayPreferencesApi(
  client: TeamAwareWorkspaceApi,
): DisplayPreferencesApi | undefined {
  const { getDisplayPreferences, updateDisplayPreferences } = client;
  if (getDisplayPreferences === undefined || updateDisplayPreferences === undefined) {
    return undefined;
  }
  return {
    getDisplayPreferences: getDisplayPreferences.bind(client),
    updateDisplayPreferences: updateDisplayPreferences.bind(client),
  };
}

type RecoveryUiState = {
  readonly threadId: string;
  readonly selectionGeneration: number;
  readonly requestVersion: number;
  readonly status: "pending" | "loading" | "error";
  readonly error?: ApiError;
};

/** waiting 已由 Worker 持久化为用户输入边界，不能继续短轮询。 */
export function shouldContinueRunPolling(
  hasMoreEvents: boolean,
  status: RunStatus,
  sandboxState?: "running" | "pausing" | "paused" | "resuming" | "terminated" | "unknown",
): boolean {
  return (
    hasMoreEvents ||
    pollingRunStatuses.has(status) ||
    sandboxState === "pausing" ||
    sandboxState === "resuming"
  );
}

export function shouldFollowLatest(
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number,
  threshold = 96,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

function workspaceError(reason: unknown, message: Message): ApiError {
  return reason instanceof ApiError ? reason : new ApiError(message, 0, true);
}

function isUnavailableResource(reason: unknown): boolean {
  return reason instanceof ApiError && [401, 403, 404, 410].includes(reason.status);
}

function clearTeamWorkspaceLocation(): void {
  if (readWorkspaceLocation(window.location).teamId !== undefined) {
    updateWorkspaceLocation(undefined, undefined, "replace");
  }
}

export function AuthenticatedWorkspace({
  apiClient,
  accountProfile,
  onSignOut,
  initialThreadId,
}: {
  readonly apiClient: TeamAwareWorkspaceApi;
  readonly accountProfile: AccountProfile;
  readonly onSignOut: () => void;
  /** 仅用于嵌入式展示页或独立测试夹具指定默认打开的会话；真实工作台入口不传此项。 */
  readonly initialThreadId?: string;
}) {
  const { t, text } = useWorkspaceCopy();
  const initialCompact = window.matchMedia(compactWorkspaceMedia).matches;
  const { configuration: branding } = useBranding();
  const [initialLocation] = useState(() => readWorkspaceLocation(window.location));
  const initialSelectedThreadId = initialLocation.threadId ?? initialThreadId;
  const initialWorkspaceTeamId = initialLocation.teamId;
  const [state, dispatch] = useReducer(workspaceReducer, {
    ...initialWorkspaceState,
    selectedThreadId: initialSelectedThreadId,
  });
  const [uploadFiles, setUploadFiles] = useState<readonly File[]>([]);
  const [upload, setUpload] = useState<
    { readonly status: "uploading" } | { readonly status: "failed"; readonly reason: unknown }
  >();
  const [historyFiles, setHistoryFiles] = useState<readonly HistoryFile[]>([]);
  const [pendingInputs, setPendingInputs] = useState<readonly PendingConversationInput[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();
  const online = useOnline();
  const [textPreview, setTextPreview] = useState<ArtifactPreview | undefined>();
  const [filePreview, setFilePreview] = useState<PreviewTarget>();
  const [recoveryUi, setRecoveryUi] = useState<RecoveryUiState | undefined>();
  const [recoveryNonce, setRecoveryNonce] = useState(0);
  const [isCompact, setIsCompact] = useState(initialCompact);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [skillCenterOpen, setSkillCenterOpen] = useState(false);
  const [automationCenterOpen, setAutomationCenterOpen] = useState(false);
  const [cloudDriveOpen, setCloudDriveOpen] = useState(false);
  const [personalizationOpen, setPersonalizationOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchReturnFocusRef = useRef<HTMLElement | null>(null);
  const [searchJump, setSearchJump] = useState<{
    readonly threadId: string;
    readonly anchor: ThreadSearchAnchor;
    readonly title: string;
    readonly query: string;
  }>();
  const [markedSequence, setMarkedSequence] = useState<number>();
  const [teams, setTeams] = useState<readonly TeamSummary[]>([]);
  const [teamCapabilities, setTeamCapabilities] = useState<TeamCapabilities>();
  const [pendingInvitations, setPendingInvitations] = useState<
    readonly PendingTeamEmailInvitationDto[]
  >([]);
  const [userAppFeatures, setUserAppFeatures] = useState<UserAppFeatures>(() =>
    initialUserAppFeatures(apiClient.getPublicUserAppFeatures !== undefined),
  );
  const [teamPolicyResolved, setTeamPolicyResolved] = useState(
    apiClient.getPublicUserAppFeatures === undefined,
  );
  const [activeTeamId, setActiveTeamId] = useState(initialWorkspaceTeamId);
  const workspaceTenantRef = useRef(initialWorkspaceTeamId);
  const threadListRequests = useRef({ active: false, sequence: 0 });
  const deletedThreadIdsRef = useRef(new Map<string | undefined, Set<string>>());
  const {
    input,
    setInput,
    moveInputTo,
    restoreInputFrom,
    clearSentInput,
    idempotencyKey,
    draftPersistenceFailed,
  } = useConversationDraft(accountProfile.id, activeTeamId, state.selectedThreadId);
  const referenceDraft = useFileReferenceDraft(
    accountProfile.id,
    activeTeamId,
    state.selectedThreadId,
  );
  const snapshotUploads = useRef(new Map<string, UploadedResource>());
  const readPreviewContent = useMemo(
    () => apiClient.readArtifactContent?.bind(apiClient),
    [apiClient],
  );
  const previewContext = useMemo(
    () => ({
      open(source: FileSource, selection?: FileSelection) {
        setFilePreview({ source, ...(selection === undefined ? {} : { selection }) });
      },
    }),
    [],
  );
  const { ask, dialog } = useActionDialog();
  const [selectedTeamId, setSelectedTeamId] = useState(initialWorkspaceTeamId);
  const [personalThreads, setPersonalThreads] = useState<readonly Thread[]>([]);
  const [browsedTeamThreads, setBrowsedTeamThreads] = useState<{
    readonly teamId: string;
    readonly threads: readonly Thread[];
  }>();
  const [boundAgent, setBoundAgent] = useState<AvailableAgent>();
  const [userAppDisabled, setUserAppDisabled] = useState(false);
  const [canAccessAdmin, setCanAccessAdmin] = useState(false);
  const [personalThreadsLoading, setPersonalThreadsLoading] = useState(false);
  const [teamThreadsLoading, setTeamThreadsLoading] = useState(false);
  const [cloudTeamId, setCloudTeamId] = useState(initialWorkspaceTeamId);
  const [createTeamOpen, setCreateTeamOpen] = useState(false);
  const [teamManagementOpen, setTeamManagementOpen] = useState(false);
  const [teamSidebarPreferences, setTeamSidebarPreferences] = useState<
    Readonly<Record<string, TeamSidebarExpandPreference>>
  >({});
  const lastTeamSyncAtRef = useRef(0);
  const eventAfterRef = useRef(-1);
  const eventAttemptRef = useRef<string | undefined>(undefined);
  const currentRunPollRef = useRef(new CurrentRunPoll());
  const runReconcileRef = useRef<(() => void) | undefined>(undefined);
  const [navigation] = useState(() => new WorkspaceNavigation(initialSelectedThreadId));
  const navigationRef = useRef(navigation);
  const mobileNavigationToggleRef = useRef<HTMLButtonElement>(null);
  const runAreaRef = useRef<HTMLElement>(null);
  const runContentRef = useRef<HTMLDivElement>(null);
  const followLatestRef = useRef(true);
  const followedThreadRef = useRef<string | undefined>(undefined);
  const sendInFlightRef = useRef(false);
  const uploadIdempotencyKeysRef = useRef(new WeakMap<File, string>());
  const skillCenterApi = useMemo(() => resolveSkillCenterApi(apiClient), [apiClient]);
  const automationCenterApi = useMemo(() => resolveAutomationCenterApi(apiClient), [apiClient]);
  const cloudDriveApi = useMemo(() => resolveCloudDriveApi(apiClient), [apiClient]);
  const teamWorkspaceApi = useMemo(() => resolveTeamWorkspaceApi(apiClient), [apiClient]);
  const personalizationApi = useMemo(() => resolvePersonalizationApi(apiClient), [apiClient]);
  const displayPreferencesApi = useMemo(() => resolveDisplayPreferencesApi(apiClient), [apiClient]);
  const runFeedbackApi = useMemo(() => {
    if (
      apiClient.getRunFeedback === undefined ||
      apiClient.putRunFeedback === undefined ||
      apiClient.deleteRunFeedback === undefined
    )
      return undefined;
    return {
      getRunFeedback: apiClient.getRunFeedback.bind(apiClient),
      putRunFeedback: apiClient.putRunFeedback.bind(apiClient),
      deleteRunFeedback: apiClient.deleteRunFeedback.bind(apiClient),
    };
  }, [apiClient]);
  const attachmentPreviewLoader = useMemo(
    () => apiClient.previewHistoryFile?.bind(apiClient),
    [apiClient],
  );
  const teamsEnabled = userAppFeatures.teams;
  const personalizationEnabled = userAppFeatures.personalization;
  const displayDetail = useDisplayDetail(
    personalizationEnabled ? displayPreferencesApi : undefined,
    accountProfile.id,
  );
  const cloudDriveEnabled = userAppFeatures.cloudDrive;
  const scheduledTasksEnabled = userAppFeatures.scheduledTasks;
  const skillCenterEnabled = userAppFeatures.skillCenter;
  const activeTeam = teamsEnabled ? teams.find((team) => team.id === activeTeamId) : undefined;
  const confirmedTeamId = activeTeam?.id;
  const teamScopePending = activeTeamId !== undefined && activeTeam === undefined;
  const selectedTeam = teamsEnabled
    ? (teams.find((team) => team.id === selectedTeamId) ?? teams[0])
    : undefined;
  const browsedTeamId = selectedTeam?.id;
  const teamThreads = (
    browsedTeamId === activeTeamId && activeTeamId !== undefined
      ? state.threads
      : browsedTeamThreads?.teamId === browsedTeamId
        ? (browsedTeamThreads?.threads ?? [])
        : []
  ).filter(
    (thread) =>
      thread.status === "active" && !deletedThreadIdsRef.current.get(browsedTeamId)?.has(thread.id),
  );
  const visiblePersonalThreads = personalThreads.filter(
    (thread) =>
      thread.status === "active" && !deletedThreadIdsRef.current.get(undefined)?.has(thread.id),
  );
  const canDeleteTeamThread =
    apiClient.archiveThreadForTenant !== undefined &&
    (selectedTeam?.role === "owner" || selectedTeam?.role === "admin");
  const selectTeam = (teamId: string) => {
    setSelectedTeamId(teamId);
    setCloudTeamId(teamId);
    if (activeTeamId !== undefined && activeTeamId !== teamId) switchWorkspace(teamId);
  };
  const selectedTeamPreferenceKey =
    selectedTeam === undefined
      ? undefined
      : `${encodeURIComponent(accountProfile.id)}:${encodeURIComponent(selectedTeam.id)}`;
  const savedTeamSidebarPreference =
    selectedTeam === undefined || selectedTeamPreferenceKey === undefined
      ? undefined
      : (teamSidebarPreferences[selectedTeamPreferenceKey] ??
        readTeamSidebarExpandPreference(accountProfile.id, selectedTeam.id));
  const isViewingSelectedTeamThread =
    selectedTeam !== undefined &&
    activeTeamId === selectedTeam.id &&
    state.selectedThreadId !== undefined;
  const teamSidebarExpanded =
    savedTeamSidebarPreference !== undefined
      ? savedTeamSidebarPreference === "expanded"
      : isViewingSelectedTeamThread;
  const managedTeam = teams.find((team) => team.id === selectedTeamId);
  const personalCloudDriveApi = useMemo<CloudDriveApi | undefined>(() => {
    if (
      apiClient.listHistoryFilesForTenant !== undefined &&
      apiClient.downloadHistoryFileForTenant !== undefined
    ) {
      return {
        listHistoryFiles: (options) =>
          apiClient.listHistoryFilesForTenant?.(undefined, options) as ReturnType<
            CloudDriveApi["listHistoryFiles"]
          >,
        downloadHistoryFile: (file) =>
          apiClient.downloadHistoryFileForTenant?.(undefined, file) as Promise<string>,
      };
    }
    return activeTeamId === undefined ? cloudDriveApi : undefined;
  }, [activeTeamId, apiClient, cloudDriveApi]);
  const teamCloudDriveSources = useMemo(() => {
    if (
      apiClient.listHistoryFilesForTenant === undefined ||
      apiClient.downloadHistoryFileForTenant === undefined
    ) {
      return [];
    }
    return teams.map((team) => ({
      id: team.id,
      name: team.displayName,
      selectable: activeTeamId === undefined || activeTeamId === team.id,
      api: {
        listHistoryFiles: (options: Parameters<CloudDriveApi["listHistoryFiles"]>[0]) =>
          apiClient.listHistoryFilesForTenant?.(team.id, options) as ReturnType<
            CloudDriveApi["listHistoryFiles"]
          >,
        downloadHistoryFile: (file: Parameters<CloudDriveApi["downloadHistoryFile"]>[0]) =>
          apiClient.downloadHistoryFileForTenant?.(team.id, file) as Promise<string>,
      },
    }));
  }, [activeTeamId, apiClient, teams]);

  const selectThread = useCallback((threadId: string | undefined, updateLocation = true) => {
    if (updateLocation) updateWorkspaceLocation(threadId, workspaceTenantRef.current);
    navigationRef.current.navigate(threadId);
    currentRunPollRef.current.invalidate();
    dispatch({ type: "select", threadId });
    setPendingInputs([]);
    setRecoveryUi(undefined);
    setUploadFiles([]);
    setUpload(undefined);
    setHistoryFiles([]);
    setTextPreview(undefined);
    setFilePreview(undefined);
    snapshotUploads.current.clear();
    setError(undefined);
    setNavigationOpen(false);
    setSearchJump(undefined);
    setMarkedSequence(undefined);
  }, []);

  const switchWorkspace = useCallback(
    (teamId: string | undefined, threadId?: string, updateLocation = true) => {
      const previousTeamId = workspaceTenantRef.current;
      apiClient.setTenantId?.(teamId);
      workspaceTenantRef.current = teamId;
      setActiveTeamId(teamId);
      if (teamId !== undefined) {
        setSelectedTeamId(teamId);
        setCloudTeamId(teamId);
      }
      // 同一空间内新建空会话只清除选择，不清空已加载的导航投影；否则重复点击会让团队任务永久消失。
      if (previousTeamId !== teamId) {
        threadListRequests.current.sequence += 1;
        dispatch({ type: "threads", threads: [] });
      }
      selectThread(threadId, updateLocation);
    },
    [apiClient, selectThread],
  );

  useEffect(() => {
    const restoreLocation = () => {
      if (isTeamJoinRoute(window.location)) return;
      const { threadId, teamId } = readWorkspaceLocation(window.location);
      switchWorkspace(teamId, threadId, false);
    };
    window.addEventListener("popstate", restoreLocation);
    return () => window.removeEventListener("popstate", restoreLocation);
  }, [switchWorkspace]);

  const selectWorkspaceThread = useCallback(
    (teamId: string | undefined, threadId: string) => {
      if (activeTeamId === teamId) selectThread(threadId);
      else switchWorkspace(teamId, threadId);
    },
    [activeTeamId, selectThread, switchWorkspace],
  );

  useEffect(() => {
    const media = window.matchMedia(compactWorkspaceMedia);
    const updateLayout = (event: MediaQueryListEvent) => {
      setIsCompact(event.matches);
      if (event.matches) setNavigationOpen(false);
    };
    media.addEventListener("change", updateLayout);
    return () => media.removeEventListener("change", updateLayout);
  }, []);

  const syncUserAppFeatures = useCallback(async () => {
    if (apiClient.getPublicUserAppFeatures === undefined) {
      setUserAppFeatures(DEFAULT_USER_APP_FEATURES);
      setTeamPolicyResolved(true);
      return;
    }
    try {
      const result = await apiClient.getPublicUserAppFeatures();
      if (result.status === "ready") {
        setUserAppFeatures(result.features);
      } else {
        // 契约约定：新路由 404 或不可用时绝不把 404 当作团队已启用。
        setUserAppFeatures(CONSERVATIVE_USER_APP_FEATURES);
      }
      setTeamPolicyResolved(true);
    } catch {
      // 网络抖动时保留上次已确认的功能状态，不误删用户当前视图。
    }
  }, [apiClient]);

  useEffect(() => {
    apiClient.setTenantId?.(workspaceTenantRef.current);
  }, [apiClient]);

  useEffect(() => {
    void syncUserAppFeatures();
  }, [syncUserAppFeatures]);

  useEffect(() => {
    if (!personalizationEnabled) setPersonalizationOpen(false);
    if (!cloudDriveEnabled) setCloudDriveOpen(false);
    if (!scheduledTasksEnabled) setAutomationCenterOpen(false);
    if (!skillCenterEnabled) setSkillCenterOpen(false);
    if (teamPolicyResolved && !teamsEnabled) {
      setCreateTeamOpen(false);
      setTeamManagementOpen(false);
      if (workspaceTenantRef.current !== undefined) {
        switchWorkspace(undefined);
      }
    }
  }, [
    cloudDriveEnabled,
    personalizationEnabled,
    scheduledTasksEnabled,
    skillCenterEnabled,
    switchWorkspace,
    teamPolicyResolved,
    teamsEnabled,
  ]);

  const refreshTeams = useCallback(async () => {
    if (teamWorkspaceApi === undefined || !teamsEnabled) {
      setTeams([]);
      setTeamCapabilities(undefined);
      setPendingInvitations([]);
      return;
    }
    lastTeamSyncAtRef.current = Date.now();
    try {
      const [items, capabilities, pendingPage] = await Promise.all([
        teamWorkspaceApi.listTeams(),
        teamWorkspaceApi.getTeamCapabilities?.().catch(() => undefined) ??
          Promise.resolve(undefined),
        teamWorkspaceApi.listPendingTeamInvitations?.().catch(() => undefined) ??
          Promise.resolve(undefined),
      ]);
      setTeams(items);
      if (capabilities !== undefined) setTeamCapabilities(capabilities);
      if (pendingPage !== undefined) setPendingInvitations(pendingPage.items);
      // 团队目录属于个人身份；退出、解散或库重建后，旧活动 Tenant 必须立即失效，
      // 否则后续全局请求会继续携带不可恢复的 X-Tenant-ID。
      const currentTeamId = workspaceTenantRef.current;
      if (currentTeamId !== undefined && !items.some((team) => team.id === currentTeamId)) {
        switchWorkspace(undefined);
      }
      setSelectedTeamId((current) =>
        current !== undefined && items.some((team) => team.id === current) ? current : items[0]?.id,
      );
      setCloudTeamId((current) =>
        current !== undefined && items.some((team) => team.id === current) ? current : items[0]?.id,
      );
      setError(undefined);
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === "FEATURE_DISABLED") {
        setUserAppFeatures((current) => ({ ...current, teams: false }));
        return;
      }
      setError(
        reason instanceof ApiError ? reason : new ApiError(message("loadTeamsError"), 0, true),
      );
    }
  }, [switchWorkspace, teamWorkspaceApi, teamsEnabled]);

  useEffect(() => {
    void refreshTeams();
  }, [refreshTeams]);

  // 窗口重新聚焦或标签页恢复可见时自动同步功能开关、团队列表与待处理邀请，无需手动刷新按钮。
  useEffect(() => {
    const syncOnResume = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastTeamSyncAtRef.current < 3_000) return;
      void syncUserAppFeatures();
      void refreshTeams();
    };
    window.addEventListener("focus", syncOnResume);
    document.addEventListener("visibilitychange", syncOnResume);
    return () => {
      window.removeEventListener("focus", syncOnResume);
      document.removeEventListener("visibilitychange", syncOnResume);
    };
  }, [refreshTeams, syncUserAppFeatures]);

  useEffect(() => {
    if (apiClient.listThreadsForTenant === undefined || activeTeamId === undefined) {
      setPersonalThreadsLoading(false);
      return;
    }
    let stopped = false;
    setPersonalThreadsLoading(true);
    void apiClient
      .listThreadsForTenant(undefined)
      .then((threads) => {
        if (!stopped) setPersonalThreads(threads);
      })
      .catch((reason: unknown) => {
        if (!stopped && !isUnavailableResource(reason))
          setError(workspaceError(reason, message("loadPersonalTasksError")));
      })
      .finally(() => {
        if (!stopped) setPersonalThreadsLoading(false);
      });
    return () => {
      stopped = true;
    };
  }, [activeTeamId, apiClient]);

  useEffect(() => {
    if (
      apiClient.listThreadsForTenant === undefined ||
      browsedTeamId === undefined ||
      browsedTeamId === activeTeamId
    ) {
      setTeamThreadsLoading(false);
      return;
    }
    let stopped = false;
    setTeamThreadsLoading(true);
    void apiClient
      .listThreadsForTenant(browsedTeamId)
      .then((threads) => {
        if (!stopped) setBrowsedTeamThreads({ teamId: browsedTeamId, threads });
      })
      .catch((reason: unknown) => {
        if (!stopped && !isUnavailableResource(reason))
          setError(workspaceError(reason, message("loadTeamTasksError")));
      })
      .finally(() => {
        if (!stopped) setTeamThreadsLoading(false);
      });
    return () => {
      stopped = true;
    };
  }, [activeTeamId, apiClient, browsedTeamId]);

  useEffect(() => {
    let stopped = false;
    setCanAccessAdmin(false);
    if (!accountProfile.id || apiClient.getCurrentAccount === undefined) return;
    void apiClient
      .getCurrentAccount()
      .then((profile) => {
        if (!stopped && profile.id === accountProfile.id) {
          setCanAccessAdmin(profile.canAccessAdmin === true);
        }
      })
      .catch(() => {
        if (!stopped) setCanAccessAdmin(false);
      });
    return () => {
      stopped = true;
    };
  }, [accountProfile.id, apiClient]);

  useEffect(() => {
    let stopped = false;
    if (apiClient.getPublicUserApp === undefined) {
      setUserAppDisabled(false);
      setBoundAgent(undefined);
      return () => {
        stopped = true;
      };
    }

    void apiClient
      .getPublicUserApp()
      .then((result) => {
        if (stopped) return;
        setUserAppDisabled(result.status === "disabled");
        setBoundAgent(result.status === "enabled" ? result.agent : undefined);
      })
      .catch((reason: unknown) => {
        if (stopped) return;
        setUserAppDisabled(false);
        setBoundAgent(undefined);
        setError(workspaceError(reason, message("loadAppSettingsError")));
      });

    return () => {
      stopped = true;
    };
  }, [apiClient]);

  useEffect(() => {
    eventAfterRef.current =
      state.events.length > (state.priorEventCount ?? 0)
        ? (state.events.at(-1)?.sequence ?? -1)
        : -1;
    eventAttemptRef.current = state.eventAttemptId;
  }, [state.eventAttemptId, state.priorEventCount, state.events]);

  const refreshThreads = useCallback(
    async (background = false) => {
      const requestedTeamId = activeTeamId;
      const requests = threadListRequests.current;
      if (!requests.active || requestedTeamId !== workspaceTenantRef.current) return;
      const request = ++requests.sequence;
      const isCurrent = () =>
        request === requests.sequence && requestedTeamId === workspaceTenantRef.current;
      const expectedNavigation = navigationRef.current.capture();
      if (!background) setLoading(true);
      try {
        const threads =
          apiClient.listThreadsForTenant === undefined
            ? await apiClient.listThreads()
            : await apiClient.listThreadsForTenant(requestedTeamId);
        // 后台快照可能早于正在发送的新会话，发送结束后会重新读取。
        if (!isCurrent() || (background && sendInFlightRef.current)) return;
        dispatch({ type: "threads", threads });
        if (!background && navigationRef.current.isCurrent(expectedNavigation)) setError(undefined);
      } catch (reason) {
        if (!background && isCurrent() && navigationRef.current.isCurrent(expectedNavigation)) {
          setError(workspaceError(reason, message("loadConversationError")));
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [activeTeamId, apiClient],
  );

  useEffect(() => {
    const threadId = state.selectedThreadId;
    if (
      loading ||
      threadId === undefined ||
      state.threads.some((thread) => thread.id === threadId) ||
      apiClient.getThread === undefined
    )
      return;
    const expected = navigation.capture();
    let stopped = false;
    void apiClient.getThread(threadId).then(
      (thread) => {
        if (!stopped && navigation.isCurrent(expected)) dispatch({ type: "threadCreated", thread });
      },
      (reason: unknown) => {
        if (!stopped && navigation.isCurrent(expected))
          setError(workspaceError(reason, message("loadConversationError")));
      },
    );
    return () => {
      stopped = true;
    };
  }, [apiClient, loading, navigation, state.selectedThreadId, state.threads]);

  useEffect(() => {
    const requests = threadListRequests.current;
    requests.active = true;
    void refreshThreads();
    return () => {
      requests.active = false;
      requests.sequence += 1;
    };
  }, [refreshThreads]);

  useEffect(() => {
    if (confirmedTeamId === undefined || loading || apiClient.listThreadsForTenant === undefined)
      return;
    let inFlight = false;
    const syncOnResume = () => {
      if (document.visibilityState === "hidden" || sendInFlightRef.current || inFlight) return;
      inFlight = true;
      void refreshThreads(true).finally(() => {
        inFlight = false;
      });
    };
    window.addEventListener("focus", syncOnResume);
    document.addEventListener("visibilitychange", syncOnResume);
    return () => {
      window.removeEventListener("focus", syncOnResume);
      document.removeEventListener("visibilitychange", syncOnResume);
    };
  }, [apiClient, confirmedTeamId, loading, refreshThreads]);

  useEffect(() => {
    if (activeTeamId === undefined) setPersonalThreads(state.threads);
  }, [activeTeamId, state.threads]);

  useEffect(() => {
    const threadId = state.selectedThreadId;
    if (threadId === undefined) {
      setRecoveryUi(undefined);
      return;
    }
    const expectedNavigation = navigationRef.current.capture();
    const selectionGeneration = state.selectionGeneration;
    let stopped = false;
    const request = { threadId, selectionGeneration, requestVersion: recoveryNonce };
    setRecoveryUi({ ...request, status: "pending" });
    const loadingTimer = window.setTimeout(() => {
      if (navigationRef.current.isCurrent(expectedNavigation))
        setRecoveryUi({ ...request, status: "loading" });
    }, 200);

    void recoverLatestRunForNavigation(navigationRef.current, expectedNavigation, () =>
      apiClient.listLatestRuns(threadId, 1),
    )
      .then((runs) => {
        if (stopped || runs === undefined) return;
        dispatch({
          type: "recoverLatestRun",
          threadId,
          selectionGeneration,
          run: runs[0],
        });
        setRecoveryUi((current) =>
          current?.threadId === threadId &&
          current.selectionGeneration === selectionGeneration &&
          current.requestVersion === recoveryNonce
            ? undefined
            : current,
        );
      })
      .catch((reason: unknown) => {
        if (stopped || !navigationRef.current.isCurrent(expectedNavigation)) return;
        setRecoveryUi({
          ...request,
          status: "error",
          error:
            reason instanceof ApiError ? reason : new ApiError(message("recoverRunError"), 0, true),
        });
      })
      .finally(() => window.clearTimeout(loadingTimer));

    return () => {
      stopped = true;
      window.clearTimeout(loadingTimer);
    };
  }, [apiClient, recoveryNonce, state.selectedThreadId, state.selectionGeneration]);

  const persistedUserOccurrences = new Map<string, number>();
  for (const message of state.threadContext ?? []) {
    if (message.role !== "user") continue;
    persistedUserOccurrences.set(
      message.text,
      (persistedUserOccurrences.get(message.text) ?? 0) + 1,
    );
  }
  const visiblePendingInputs = pendingInputs.filter(
    (message) => (persistedUserOccurrences.get(message.text) ?? 0) < message.expectedUserOccurrence,
  );
  // 运行中追加或同时发送的输入可能落在本页还没发现的 Run 上；回复到达前不能沿用上一轮的「已完成」。
  const awaitingReply = visiblePendingInputs.some((item) => item.disposition !== "rejected");

  useEffect(() => {
    const threadId = state.selectedThreadId;
    if (threadId === undefined || pollingRunStatuses.has(state.run?.status ?? "succeeded")) return;
    const expectedNavigation = navigationRef.current.capture();
    let stopped = false;
    let timer: number | undefined;
    let delay = awaitingReply ? awaitingReplyDiscoveryIntervalMs : externalRunDiscoveryIntervalMs;
    const discoverExternalRun = async () => {
      if (stopped || !navigationRef.current.isCurrent(expectedNavigation)) return;
      try {
        if (document.visibilityState !== "hidden") {
          const [latest] = await apiClient.listLatestRuns(threadId, 1);
          delay = awaitingReply
            ? Math.min(delay * 2, externalRunDiscoveryIntervalMs)
            : externalRunDiscoveryIntervalMs;
          if (
            !stopped &&
            navigationRef.current.isCurrent(expectedNavigation) &&
            latest !== undefined &&
            latest.id !== state.run?.id
          ) {
            eventAfterRef.current = -1;
            eventAttemptRef.current = undefined;
            dispatch({ type: "startRun", run: latest });
            return;
          }
          // 追加也可能已并入本页认得的 Run，此时只需读回对话内容。
          if (awaitingReply && apiClient.listThreadContext !== undefined) {
            const items = await apiClient.listThreadContext(threadId);
            if (!stopped && navigationRef.current.isCurrent(expectedNavigation))
              dispatch({ type: "threadContext", items });
          }
        }
      } catch (reason) {
        if (stopped || !navigationRef.current.isCurrent(expectedNavigation)) return;
        if (isUnavailableResource(reason)) return;
        const failure = workspaceError(reason, message("discoverNextRunError"));
        setError(failure);
        if (!failure.retryable) return;
        delay = Math.min(delay * 2, 60_000);
      }
      if (!stopped && navigationRef.current.isCurrent(expectedNavigation))
        timer = window.setTimeout(() => void discoverExternalRun(), delay);
    };
    timer = window.setTimeout(() => void discoverExternalRun(), delay);
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [apiClient, awaitingReply, state.run?.id, state.run?.status, state.selectedThreadId]);

  useEffect(() => {
    const threadId = state.selectedThreadId;
    if (threadId === undefined) return;
    const expected = navigationRef.current.capture();
    let stopped = false;
    const currentRunId = state.run?.id;
    const runIds = new Set<string>();
    for (const message of state.threadContext ?? []) {
      if (message.runId !== undefined && message.runId !== currentRunId) runIds.add(message.runId);
    }
    const retryTimers: ReturnType<typeof setTimeout>[] = [];
    const isCurrent = () => !stopped && navigationRef.current.isCurrent(expected);
    const loadArtifacts = async (runId: string, retry: boolean) => {
      if (!isCurrent()) return;
      try {
        const artifacts = await apiClient.listArtifacts(threadId, runId);
        if (isCurrent()) dispatch({ type: "artifacts", runId, artifacts });
      } catch (reason) {
        if (
          retry &&
          isCurrent() &&
          !isUnavailableResource(reason) &&
          (!(reason instanceof ApiError) || reason.retryable)
        ) {
          retryTimers.push(setTimeout(() => void loadArtifacts(runId, false), 500));
        }
      }
    };
    for (const runId of runIds) void loadArtifacts(runId, true);
    return () => {
      stopped = true;
      for (const timer of retryTimers) clearTimeout(timer);
    };
  }, [apiClient, state.selectedThreadId, state.threadContext, state.run?.id]);

  useEffect(() => {
    const threadId = state.selectedThreadId;
    if (threadId === undefined || apiClient.listThreadContext === undefined) {
      dispatch({ type: "threadContext", items: undefined });
      return;
    }
    const expected = navigationRef.current.capture();
    let stopped = false;
    void apiClient
      .listThreadContext(threadId)
      .then((items) => {
        if (!stopped && navigationRef.current.isCurrent(expected)) {
          dispatch({ type: "threadContext", items });
        }
      })
      .catch((reason: unknown) => {
        if (!stopped && navigationRef.current.isCurrent(expected))
          setError(workspaceError(reason, message("loadConversationHistoryError")));
      });
    return () => {
      stopped = true;
    };
  }, [apiClient, state.selectedThreadId]);

  useEffect(() => {
    const threadId = state.selectedThreadId;
    const runId = state.run?.id;
    if (runId === undefined || threadId === undefined) return;
    const pollGeneration = currentRunPollRef.current.activate(threadId, runId);
    let stopped = false;
    let timer: number | undefined;
    const outputController = new AbortController();
    let outputSettled = apiClient.streamEvents === undefined;
    let polling = false;
    let pollingStopped = false;
    let failures = 0;
    let pollError: ApiError | undefined;
    let outputError: ApiError | undefined;
    let terminalObserved = false;
    let artifactRequest = 0;
    let artifactRetryTimer: number | undefined;
    const clearOutputError = () => {
      if (stopped || !currentRunPollRef.current.isCurrent(pollGeneration)) return;
      const resolved = outputError;
      outputError = undefined;
      if (resolved !== undefined)
        setError((current) => (current === resolved ? undefined : current));
    };
    const refreshArtifacts = async (retry = true) => {
      if (stopped || !currentRunPollRef.current.isCurrent(pollGeneration)) return;
      const request = ++artifactRequest;
      const isCurrent = () =>
        !stopped &&
        currentRunPollRef.current.isCurrent(pollGeneration) &&
        request === artifactRequest;
      if (artifactRetryTimer !== undefined) window.clearTimeout(artifactRetryTimer);
      try {
        const artifacts = await apiClient.listArtifacts(threadId, runId);
        if (isCurrent()) dispatch({ type: "artifacts", runId, artifacts });
      } catch (reason) {
        if (
          retry &&
          isCurrent() &&
          !isUnavailableResource(reason) &&
          (!(reason instanceof ApiError) || reason.retryable)
        ) {
          artifactRetryTimer = window.setTimeout(() => void refreshArtifacts(false), 500);
        }
      }
    };
    const observeTerminalStatus = (status: RunStatus) => {
      if (!["succeeded", "failed", "cancelled"].includes(status)) return;
      // 终态帧确认交付已提交，文件读取不能等待在途的会话状态对账或 SSE 排空。
      if (!terminalObserved) void refreshArtifacts();
      terminalObserved = true;
      clearOutputError();
    };
    let refreshRequested = false;
    let checkedForFollowUp = false;
    let observedRunVersion = 0;
    const reconciliationIntervalMs =
      apiClient.streamEvents === undefined ? 1_200 : streamedRunReconciliationIntervalMs;
    const poll = async (retry = false): Promise<void> => {
      if (
        pollingStopped ||
        (!retry && failures > 0) ||
        !currentRunPollRef.current.isCurrent(pollGeneration)
      )
        return;
      if (timer !== undefined) window.clearTimeout(timer);
      if (polling) {
        refreshRequested = true;
        return;
      }
      polling = true;

      try {
        const requestedRunVersion = observedRunVersion;
        const latest = await apiClient.getRun(threadId, runId);
        if (stopped || !currentRunPollRef.current.isCurrent(pollGeneration)) return;
        if (requestedRunVersion === observedRunVersion) {
          observeTerminalStatus(latest.status);
          if (!terminalObserved) void refreshArtifacts();
        }

        const [eventPage, threadContext, continuityStatus, threadSnapshot] = await Promise.all([
          apiClient.streamEvents === undefined
            ? drainEventPages(
                (after, limit) =>
                  currentRunPollRef.current.isCurrent(pollGeneration)
                    ? apiClient.listEvents(threadId, runId, after, limit)
                    : Promise.reject(new DOMException(zh("runChanged"), "AbortError")),
                eventAfterRef.current,
                eventAttemptRef.current,
              )
            : Promise.resolve(undefined),
          apiClient.listThreadContext?.(threadId),
          apiClient.getThreadContinuity?.(threadId),
          apiClient.getThread?.(threadId),
        ]);
        if (!stopped && currentRunPollRef.current.isCurrent(pollGeneration)) {
          if (failures > 0) setError((current) => (current === pollError ? undefined : current));
          failures = 0;
          if (eventPage !== undefined) {
            eventAttemptRef.current = eventPage.attemptId;
            eventAfterRef.current = eventPage.nextAfter;
            dispatch({ type: "events", page: eventPage });
          }
          // 请求期间若收到实时状态更新，迟到的快照不得回退顶栏。
          const stateIsCurrent = requestedRunVersion === observedRunVersion;
          if (stateIsCurrent) dispatch({ type: "run", run: latest });
          if (threadSnapshot !== undefined) {
            dispatch({ type: "threadUpdated", thread: threadSnapshot });
          }
          if (apiClient.listThreadContext !== undefined) {
            dispatch({ type: "threadContext", items: threadContext });
          }
          if (
            stateIsCurrent &&
            !checkedForFollowUp &&
            (apiClient.streamEvents === undefined ? !eventPage?.hasMore : outputSettled) &&
            (latest.status === "succeeded" ||
              latest.status === "failed" ||
              latest.status === "cancelled")
          ) {
            const [nextRun] = await apiClient.listLatestRuns(threadId, 1);
            checkedForFollowUp = true;
            if (
              nextRun !== undefined &&
              nextRun.id !== runId &&
              !stopped &&
              currentRunPollRef.current.isCurrent(pollGeneration)
            ) {
              // follow-up 被激活后继续追踪新 Run；对话历史本身不切换、不清空。
              currentRunPollRef.current.invalidate(pollGeneration);
              eventAfterRef.current = -1;
              eventAttemptRef.current = undefined;
              dispatch({ type: "startRun", run: nextRun });
              return;
            }
          }
          if (
            shouldContinueRunPolling(
              eventPage?.hasMore ?? false,
              latest.status,
              continuityStatus?.sandboxState,
            )
          ) {
            timer = window.setTimeout(() => void poll(), reconciliationIntervalMs);
          }
        }
      } catch (reason) {
        if (!stopped && currentRunPollRef.current.isCurrent(pollGeneration)) {
          pollError = workspaceError(reason, message("pollRunError"));
          setError(pollError);
          pollingStopped = !pollError.retryable;
          if (pollingStopped) outputController.abort();
          else {
            failures += 1;
            refreshRequested = false;
            timer = window.setTimeout(
              () => void poll(true),
              Math.max(
                1_000,
                Math.min(60_000, reconciliationIntervalMs * 2 ** Math.min(failures, 6)),
              ),
            );
          }
        }
      } finally {
        polling = false;
        if (refreshRequested && !stopped && !pollingStopped && failures === 0) {
          refreshRequested = false;
          if (timer !== undefined) window.clearTimeout(timer);
          timer = window.setTimeout(() => void poll(), 0);
        }
      }
    };
    const requestReconciliation = () => void poll();
    runReconcileRef.current = requestReconciliation;
    // 网络恢复后立即对账，不等退避计时器。
    const resumeAfterOffline = () => {
      if (!pollingStopped) void poll(true);
    };
    window.addEventListener("online", resumeAfterOffline);
    if (apiClient.streamEvents !== undefined) {
      let observedStatus: string | undefined;
      void followRunOutput({
        api: {
          streamEvents: apiClient.streamEvents.bind(apiClient),
        },
        threadId,
        runId,
        signal: outputController.signal,
        onPage: (page) => {
          if (stopped || !currentRunPollRef.current.isCurrent(pollGeneration)) return;
          if (eventAttemptRef.current !== page.attemptId) eventAfterRef.current = -1;
          eventAttemptRef.current = page.attemptId;
          eventAfterRef.current = page.items.at(-1)?.sequence ?? eventAfterRef.current;
          dispatch({ type: "events", page });
          if (
            !terminalObserved &&
            page.items.some(
              (event) =>
                event.type === "tool.completed" &&
                typeof event.payload === "object" &&
                event.payload !== null &&
                "name" in event.payload &&
                event.payload.name === "deliver_file" &&
                !("isError" in event.payload && event.payload.isError === true),
            )
          )
            void refreshArtifacts();
        },
        onRun: (run) => {
          if (stopped || !currentRunPollRef.current.isCurrent(pollGeneration)) return;
          dispatch({ type: "run", run });
          const status = run.status;
          observeTerminalStatus(status);
          if (observedStatus !== status) {
            observedRunVersion += 1;
            if (observedStatus !== undefined && pollingRunStatuses.has(run.status)) void poll();
            observedStatus = status;
          }
        },
        onSettled: () => {
          clearOutputError();
          outputSettled = true;
          if (!stopped) void poll();
        },
        onError: (error) => {
          if (stopped || !currentRunPollRef.current.isCurrent(pollGeneration)) return;
          if (error.retryable) {
            if (terminalObserved) return;
            outputError = error;
            setError((current) => current ?? error);
          } else {
            clearOutputError();
            setError(error);
          }
        },
        onReconnected: clearOutputError,
      });
    }
    void poll();
    return () => {
      stopped = true;
      window.removeEventListener("online", resumeAfterOffline);
      if (runReconcileRef.current === requestReconciliation) runReconcileRef.current = undefined;
      outputController.abort();
      currentRunPollRef.current.invalidate(pollGeneration);
      if (timer !== undefined) window.clearTimeout(timer);
      if (artifactRetryTimer !== undefined) window.clearTimeout(artifactRetryTimer);
    };
  }, [apiClient, state.run?.id, state.selectedThreadId]);

  useEffect(() => {
    const pendingReceipts = pendingInputs
      .map((item) => item.receipt)
      .filter((receipt): receipt is ThreadInputReceipt => receipt?.disposition === "pending_steer");
    if (pendingReceipts.length === 0 || state.selectedThreadId === undefined) return;
    const threadId = state.selectedThreadId;
    const getThreadInputReceipt = apiClient.getThreadInputReceipt.bind(apiClient);
    const expected = navigationRef.current.capture();
    let stopped = false;
    let delay = 1_200;
    const isCurrent = () => !stopped && navigationRef.current.isCurrent(expected);
    const pollReceipts = async () => {
      if (!isCurrent()) return;
      try {
        const receipts = await Promise.all(
          pendingReceipts.map((receipt) => getThreadInputReceipt(threadId, receipt.receiptId)),
        );
        if (!isCurrent()) return;
        delay = 1_200;
        const byId = new Map(receipts.map((receipt) => [receipt.receiptId, receipt]));
        setPendingInputs((current) => {
          const next = current.map((item) => {
            const receipt = item.receipt && byId.get(item.receipt.receiptId);
            if (receipt === undefined || JSON.stringify(receipt) === JSON.stringify(item.receipt))
              return item;
            return {
              ...item,
              receipt,
              disposition: receipt.disposition,
            };
          });
          return next.every((item, index) => item === current[index]) ? current : next;
        });
      } catch (reason) {
        if (!isCurrent() || isUnavailableResource(reason)) return;
        const failure = workspaceError(reason, message("readSubmissionReceiptError"));
        setError(failure);
        if (!failure.retryable) return;
        delay = Math.min(delay * 2, 60_000);
      }
      if (isCurrent()) timer = window.setTimeout(() => void pollReceipts(), delay);
    };
    let timer = window.setTimeout(() => void pollReceipts(), delay);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [apiClient, pendingInputs, state.selectedThreadId]);

  const createConversation = () => {
    if (activeTeamId !== undefined) switchWorkspace(undefined);
    else selectThread(undefined);
  };
  const acceptPendingInvitation = useCallback(
    async (inviteId: string) => {
      if (teamWorkspaceApi?.acceptTeamInvitation === undefined) return;
      const result = await teamWorkspaceApi.acceptTeamInvitation({ inviteId });
      setTeams((current) => [...current.filter((item) => item.id !== result.team.id), result.team]);
      setPendingInvitations((current) => current.filter((item) => item.id !== inviteId));
      switchWorkspace(result.team.id);
      void refreshTeams();
    },
    [refreshTeams, switchWorkspace, teamWorkspaceApi],
  );
  const ignorePendingInvitation = useCallback(
    async (inviteId: string) => {
      if (teamWorkspaceApi?.ignoreTeamEmailInvitation === undefined) return;
      await teamWorkspaceApi.ignoreTeamEmailInvitation(inviteId);
      setPendingInvitations((current) => current.filter((item) => item.id !== inviteId));
    },
    [teamWorkspaceApi],
  );
  const send = async () => {
    if (
      (!input.trim() &&
        uploadFiles.length === 0 &&
        historyFiles.length === 0 &&
        referenceDraft.items.length === 0) ||
      actionLoading ||
      teamScopePending ||
      sendInFlightRef.current
    )
      return;
    sendInFlightRef.current = true;
    let expectedNavigation = navigationRef.current.capture();
    setActionLoading(true);
    let createdNewThreadId: string | undefined;
    let createdTeamThread = false;
    let uploading =
      uploadFiles.length > 0 ||
      referenceDraft.items.some(
        (draft) => draft.snapshotDataUrl && !snapshotUploads.current.has(draft.id),
      );
    setUpload(uploading ? { status: "uploading" } : undefined);
    try {
      // 仅附件任务使用固定请求正文，界面语言不能影响发送给模型的内容。
      const request = input.trim() || zh("attachmentOnlyPrompt");
      const fileReferences: FileReference[] = [];
      const snapshotAttachments: UploadedResource[] = [];
      for (const draft of referenceDraft.items) {
        let snapshot = snapshotUploads.current.get(draft.id);
        if (draft.snapshotDataUrl && snapshot === undefined) {
          const encoded = draft.snapshotDataUrl.split(",")[1] ?? "";
          const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
          snapshot = await apiClient.uploadResource(
            new File([bytes], zh("referenceScreenshotName", draft.id), { type: "image/png" }),
            draft.id,
          );
          if (!navigationRef.current.isCurrent(expectedNavigation)) return;
          snapshotUploads.current.set(draft.id, snapshot);
        }
        if (snapshot) snapshotAttachments.push(snapshot);
        fileReferences.push({
          ...draft.reference,
          ...(snapshot
            ? { snapshot: { resourceId: snapshot.resourceId, versionId: snapshot.versionId } }
            : {}),
        });
      }
      const expectedUserOccurrence = nextExpectedUserOccurrence(
        state.threadContext ?? [],
        pendingInputs,
        appendFileReferences(request, fileReferences),
      );
      const localId = crypto.randomUUID();
      const uploaded: readonly UploadedResource[] = await Promise.all(
        uploadFiles.map((file) => {
          let idempotencyKey = uploadIdempotencyKeysRef.current.get(file);
          if (idempotencyKey === undefined) {
            idempotencyKey = crypto.randomUUID();
            uploadIdempotencyKeysRef.current.set(file, idempotencyKey);
          }
          return apiClient.uploadResource(file, idempotencyKey);
        }),
      );
      uploading = false;
      setUpload(undefined);
      const attachments = [...uploaded, ...historyFiles, ...snapshotAttachments];
      if (!navigationRef.current.isCurrent(expectedNavigation)) return;
      if (
        attachments.length +
          new Set(fileReferences.map((reference) => reference.source.versionId)).size >
        MAX_ATTACHMENTS_PER_INPUT
      )
        throw new ApiError(
          message("combinedAttachmentLimit", MAX_ATTACHMENTS_PER_INPUT),
          400,
          false,
        );
      let threadId = state.selectedThreadId;
      if (threadId === undefined) {
        const thread = await apiClient.createThread(deriveThreadTitle(request));
        if (!navigationRef.current.isCurrent(expectedNavigation)) return;
        createdNewThreadId = thread.id;
        createdTeamThread = activeTeamId !== undefined;
        dispatch({ type: "threadCreated", thread });
        moveInputTo(thread.id);
        expectedNavigation = navigationRef.current.navigate(thread.id);
        currentRunPollRef.current.invalidate();
        dispatch({ type: "select", threadId: thread.id });
        updateWorkspaceLocation(thread.id, workspaceTenantRef.current);
        setPendingInputs([]);
        threadId = thread.id;
      }
      const currentRun = state.run?.status === "running" ? state.run : undefined;
      const receipt = await apiClient.submitThreadInput(
        threadId,
        request,
        currentRun?.id,
        attachments,
        fileReferences,
        idempotencyKey(threadId),
      );
      createdNewThreadId = undefined;
      if (receipt.disposition !== "rejected") clearSentInput(threadId, request);
      if (!navigationRef.current.isCurrent(expectedNavigation)) return;
      const run =
        receipt.queuedRun ??
        (receipt.queuedRunId === undefined
          ? undefined
          : await apiClient.getRun(threadId, receipt.queuedRunId));
      if (!navigationRef.current.isCurrent(expectedNavigation)) return;
      setPendingInputs((current) => [
        ...current,
        {
          localId,
          text: appendFileReferences(request, fileReferences),
          attachments,
          expectedUserOccurrence,
          disposition: receipt.disposition,
          receipt,
          queuedForCurrentRun:
            receipt.disposition === "queued" &&
            (state.run === undefined ||
              ["succeeded", "failed", "cancelled"].includes(state.run.status)),
        },
      ]);
      if (receipt.disposition === "rejected") return;
      referenceDraft.setItems([]);
      snapshotUploads.current.clear();
      if (run === undefined || currentRun !== undefined) {
        setUploadFiles([]);
        setHistoryFiles([]);
        setError(undefined);
        return;
      }
      // 新 Run 已成为当前事实时同步推进导航代次，使同 Thread 在途恢复响应立即失效。
      navigationRef.current.navigate(threadId);
      setRecoveryUi(undefined);
      // 新 Run 不能继承上一 Run 的 Attempt 或 sequence 游标。
      currentRunPollRef.current.activate(threadId, run.id);
      eventAfterRef.current = -1;
      eventAttemptRef.current = undefined;
      dispatch({ type: "startRun", run });
      setUploadFiles([]);
      setHistoryFiles([]);
      setError(undefined);
    } catch (reason) {
      // 新建会话首条输入被确定性、不可重试的 4xx 拒绝（如关闭浏览器能力后发 /browser 返回 422）时，
      // 归档 0 消息空会话并把未发出的草稿还原到新会话输入框，避免侧栏残留空白孤儿会话。
      if (
        createdNewThreadId !== undefined &&
        reason instanceof ApiError &&
        reason.status >= 400 &&
        reason.status < 500 &&
        !reason.retryable &&
        reason.status !== 409 &&
        reason.status !== 429 &&
        reason.code !== "TRANSACTION_OUTCOME_UNKNOWN"
      ) {
        const orphanThreadId = createdNewThreadId;
        const archived = await apiClient
          .archiveThread(orphanThreadId)
          .then(() => true)
          .catch(() => false);
        if (archived) {
          setPersonalThreads((current) => current.filter((item) => item.id !== orphanThreadId));
          dispatch({ type: "threadArchived", threadId: orphanThreadId });
          if (navigationRef.current.isCurrent(expectedNavigation)) {
            restoreInputFrom(orphanThreadId, undefined);
            expectedNavigation = navigationRef.current.navigate(undefined);
            dispatch({ type: "select", threadId: undefined });
            updateWorkspaceLocation(undefined, workspaceTenantRef.current, "replace");
          }
        }
      }
      if (navigationRef.current.isCurrent(expectedNavigation)) {
        // 上传失败发生在提交之前：原因显示在输入框旁，草稿和附件原样保留。
        if (uploading) setUpload({ status: "failed", reason });
        else setError(reason as ApiError);
      }
    } finally {
      setUpload((current) => (current?.status === "uploading" ? undefined : current));
      sendInFlightRef.current = false;
      setActionLoading(false);
      if (createdTeamThread) void refreshThreads(true);
    }
  };
  const renamePersonalTask = async (thread: Thread) => {
    const requestedTitle = await ask({
      title: message("renamePersonalTask"),
      confirmLabel: message("save"),
      field: { label: message("taskName"), initialValue: thread.title },
    });
    if (requestedTitle === null) return;
    const title = requestedTitle.trim();
    if (title.length === 0) {
      setError(new ApiError(message("taskNameRequired"), 400, false));
      return;
    }
    const rename = apiClient.renamePersonalThreadForTenant;
    if (rename === undefined) return;
    setActionLoading(true);
    try {
      const renamed = await rename.call(apiClient, thread.id, title, undefined);
      setPersonalThreads((current) =>
        current.map((item) => (item.id === renamed.id ? renamed : item)),
      );
      if (activeTeamId === undefined) dispatch({ type: "threadUpdated", thread: renamed });
      setError(undefined);
    } catch (reason) {
      setError(
        reason instanceof ApiError ? reason : new ApiError(message("renameTaskError"), 0, true),
      );
    } finally {
      setActionLoading(false);
    }
  };

  const deleteTask = async (thread: Thread, teamId?: string) => {
    if (
      (await ask({
        title: teamId === undefined ? message("deletePersonalTask") : message("deleteTeamTask"),
        description:
          teamId === undefined
            ? message("deletePersonalTaskConfirmation", thread.title)
            : message("deleteTeamTaskConfirmation", thread.title),
        confirmLabel: message("delete"),
        danger: true,
      })) === null
    )
      return;
    const archiveForTenant = apiClient.archiveThreadForTenant;
    if (archiveForTenant === undefined) return;
    setActionLoading(true);
    try {
      await archiveForTenant.call(apiClient, thread.id, teamId);
      // 跨空间切换时，在途列表仍可能返回删除前的快照。
      const deletedThreadIds = deletedThreadIdsRef.current.get(teamId) ?? new Set<string>();
      deletedThreadIds.add(thread.id);
      deletedThreadIdsRef.current.set(teamId, deletedThreadIds);
      if (teamId === undefined) {
        setPersonalThreads((current) => current.filter((item) => item.id !== thread.id));
      } else {
        setBrowsedTeamThreads((current) =>
          current?.teamId === teamId
            ? { teamId, threads: current.threads.filter((item) => item.id !== thread.id) }
            : current,
        );
      }
      if (workspaceTenantRef.current === teamId) {
        dispatch({ type: "threadArchived", threadId: thread.id });
        if (navigationRef.current.isSelected(thread.id)) selectThread(undefined);
      }
      setError(undefined);
    } catch (reason) {
      setError(
        reason instanceof ApiError ? reason : new ApiError(message("deleteTaskError"), 0, true),
      );
    } finally {
      setActionLoading(false);
    }
  };

  const fork = async (targetTeamId?: string) => {
    if (state.selectedThreadId === undefined || apiClient.forkThread === undefined) return;
    const sourceThreadId = state.selectedThreadId;
    setActionLoading(true);
    try {
      const child = await apiClient.forkThread(sourceThreadId, targetTeamId);
      if (targetTeamId !== undefined && targetTeamId !== activeTeamId) {
        switchWorkspace(targetTeamId);
      }
      dispatch({ type: "threadCreated", thread: child });
      selectThread(child.id);
      if (activeTeamId !== undefined) void refreshThreads(true);
    } catch (reason) {
      setError(
        reason instanceof ApiError
          ? reason
          : new ApiError(message("createTaskBranchError"), 0, true),
      );
    } finally {
      setActionLoading(false);
    }
  };
  const publishToTeam = async () => {
    if (teams.length === 0) {
      setError(new ApiError(message("teamRequired"), 422, false));
      return;
    }
    const describePublish = (team: TeamSummary) =>
      message(
        team.role === "owner" || team.role === "admin"
          ? "publishToTeamConfirmation"
          : "publishToTeamConfirmationMember",
        team.displayName,
      );
    const singleTeam = teams.length === 1 ? teams[0] : undefined;
    const selectedId =
      singleTeam !== undefined
        ? (await ask({
            title: message("publishToTeam"),
            description: describePublish(singleTeam),
            confirmLabel: message("publish"),
          })) === null
          ? null
          : singleTeam.id
        : await ask({
            title: message("publishToTeam"),
            description: (teamId) => {
              const picked = teams.find((team) => team.id === teamId) ?? teams[0];
              return picked ? describePublish(picked) : "";
            },
            confirmLabel: message("publish"),
            field: {
              label: message("targetTeam"),
              initialValue: teams[0]?.id ?? "",
              choices: teams.map((team) => ({ value: team.id, label: team.displayName })),
            },
          });
    const target = teams.find((team) => team.id === selectedId);
    if (target === undefined) return;
    void fork(target.id);
  };
  const selectPersonalCloudFile = useCallback(
    (file: HistoryFile) =>
      setHistoryFiles((current) =>
        current.some(
          (item) => item.resourceId === file.resourceId && item.versionId === file.versionId,
        ) || current.length + uploadFiles.length >= MAX_ATTACHMENTS_PER_INPUT
          ? current
          : [...current, file],
      ),
    [uploadFiles.length],
  );
  const selectTeamCloudFile = useCallback(
    async (teamId: string, file: HistoryFile) => {
      if (activeTeamId === teamId) {
        setHistoryFiles((current) =>
          current.some(
            (item) => item.resourceId === file.resourceId && item.versionId === file.versionId,
          ) || current.length + uploadFiles.length >= MAX_ATTACHMENTS_PER_INPUT
            ? current
            : [...current, file],
        );
        return;
      }
      if (activeTeamId !== undefined || apiClient.importTeamFile === undefined) return;
      setActionLoading(true);
      try {
        const imported = await apiClient.importTeamFile(teamId, file);
        const personalSnapshot: HistoryFile = {
          ...file,
          resourceId: imported.resourceId,
          versionId: imported.versionId,
          name: imported.name,
          path: imported.path,
          mediaType: imported.mediaType,
          sizeBytes: imported.sizeBytes,
        };
        setHistoryFiles((current) => [...current, personalSnapshot]);
      } catch (reason) {
        setError(
          reason instanceof ApiError
            ? reason
            : new ApiError(message("importTeamFileError"), 0, true),
        );
      } finally {
        setActionLoading(false);
      }
    },
    [activeTeamId, apiClient, uploadFiles.length],
  );
  const cancel = async () => {
    if (!state.run || !state.selectedThreadId) return;
    const cancelledRun = state.run;
    const expectedNavigation = navigationRef.current.capture();
    setActionLoading(true);
    try {
      const run = await apiClient.cancelRun(state.selectedThreadId, cancelledRun.id);
      if (navigationRef.current.isCurrent(expectedNavigation) && run.id === cancelledRun.id) {
        dispatch({ type: "run", run });
        runReconcileRef.current?.();
      }
    } catch (reason) {
      if (navigationRef.current.isCurrent(expectedNavigation)) setError(reason as ApiError);
    } finally {
      setActionLoading(false);
    }
  };
  const openArtifact = async (resolveUrl: () => Promise<string>, fallbackMessage: Message) => {
    try {
      await openResolvedUrl(() => window.open("about:blank", "_blank"), resolveUrl);
    } catch (reason) {
      if (reason instanceof PopupBlockedError) {
        setError(new ApiError(message("popupBlocked"), 0, false));
      } else {
        setError(reason instanceof ApiError ? reason : new ApiError(fallbackMessage, 0, true));
      }
    }
  };
  const artifactRunId = (artifactId: string) =>
    Object.entries(state.artifactsByRun).find(([, artifacts]) =>
      artifacts.some((artifact) => artifact.id === artifactId),
    )?.[0] ?? state.run?.id;
  const saveFile = async (resolveUrl: () => Promise<string>, fallbackMessage: Message) => {
    try {
      await downloadResolvedUrl(resolveUrl);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason : new ApiError(fallbackMessage, 0, true));
    }
  };
  const download = async (artifactId: string) => {
    if (!state.selectedThreadId || !state.run) return;
    const threadId = state.selectedThreadId;
    const runId = artifactRunId(artifactId);
    if (runId === undefined) return;
    await saveFile(
      () => apiClient.downloadArtifact(threadId, runId, artifactId),
      message("getDownloadUrlError"),
    );
  };
  const preview = async (artifactId: string) => {
    if (!state.selectedThreadId || !state.run) return;
    const threadId = state.selectedThreadId;
    const runId = artifactRunId(artifactId);
    if (runId === undefined) return;
    const expectedNavigation = navigationRef.current.capture();
    const artifact = state.artifactsByRun[runId]?.find((item) => item.id === artifactId);
    if (readPreviewContent && artifact?.resourceVersionId) {
      previewContext.open({
        threadId,
        runId,
        artifactId,
        versionId: artifact.resourceVersionId,
        name: artifact.name,
        ...(artifact.mediaType === undefined ? {} : { mediaType: artifact.mediaType }),
      });
      return;
    }
    try {
      const resolved = await apiClient.previewArtifact(threadId, runId, artifactId);
      if (!navigationRef.current.isCurrent(expectedNavigation)) return;
      if (resolved.kind === "text") {
        setTextPreview(resolved);
      } else {
        await openArtifact(() => Promise.resolve(resolved.url), message("getPreviewUrlError"));
      }
    } catch (reason) {
      if (navigationRef.current.isCurrent(expectedNavigation))
        setError(workspaceError(reason, message("getPreviewUrlError")));
    }
  };
  const selected = state.threads.find((thread) => thread.id === state.selectedThreadId);
  const searchThreads = useMemo(() => apiClient.searchThreads?.bind(apiClient), [apiClient]);
  const openSearch = useCallback(() => {
    searchReturnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSearchOpen(true);
  }, []);
  const closeSearch = () => {
    setSearchOpen(false);
    const previous = searchReturnFocusRef.current;
    if (previous?.isConnected) previous.focus();
  };
  useEffect(() => {
    if (searchThreads === undefined) return;
    const onShortcut = (event: KeyboardEvent) => {
      if (!isSearchShortcut(event)) return;
      // 面板已打开时只拦下浏览器默认行为；其他弹窗打开时不叠加。
      const modal = document.querySelector('[aria-modal="true"], dialog[open]');
      if (modal !== null && !modal.classList.contains("thread-search-dialog")) return;
      event.preventDefault();
      if (modal === null) openSearch();
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [openSearch, searchThreads]);
  const loadRecentThreads = async (): Promise<readonly ThreadSearchItem[]> => {
    const spaces: readonly (TeamSummary | undefined)[] = [
      undefined,
      ...(teamsEnabled ? teams : []),
    ];
    const results = await Promise.allSettled(
      spaces.map(async (team) => {
        const threads =
          apiClient.listThreadsForTenant === undefined
            ? await apiClient.listThreads()
            : await apiClient.listThreadsForTenant(team?.id);
        return threads
          .filter(
            (thread) =>
              thread.status === "active" &&
              !deletedThreadIdsRef.current.get(team?.id)?.has(thread.id),
          )
          .map(
            (thread): ThreadSearchItem => ({
              threadId: thread.id,
              space:
                team === undefined
                  ? { kind: "personal" }
                  : { kind: "team", teamId: team.id, displayName: team.displayName },
              title: thread.title,
              updatedAt: thread.updatedAt,
              hasActiveRun: thread.hasActiveRun === true,
            }),
          );
      }),
    );
    // 某个团队暂时读不到时仍显示其余对话。
    const loaded = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
    const failure = results.find((result) => result.status === "rejected");
    if (loaded.length === 0 && failure?.status === "rejected") throw failure.reason;
    return loaded.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 8);
  };
  const openSearchResult = async (
    item: ThreadSearchItem,
    query: string,
    isCurrent: () => boolean,
  ): Promise<ThreadOpenOutcome> => {
    const teamId = item.space.kind === "team" ? item.space.teamId : undefined;
    const anchor = item.message?.anchor;
    let thread: Thread | undefined;
    let freshContext: Awaited<ReturnType<NonNullable<WorkspaceApi["listThreadContext"]>>>;
    const sameThread = activeTeamId === teamId && state.selectedThreadId === item.threadId;
    try {
      thread = await apiClient.getThread?.(item.threadId, teamId ?? null);
      // 当前对话不会重新选择，命中的消息不在已加载内容里时单独读一次。
      if (
        sameThread &&
        anchor !== undefined &&
        locateSearchMessage(state.threadContext ?? [], anchor, query, item.title) === undefined
      )
        freshContext = await apiClient.listThreadContext?.(item.threadId);
    } catch (reason) {
      return isUnavailableResource(reason) ? "gone" : "failed";
    }
    if (thread !== undefined && thread.status !== "active") return "gone";
    if (!isCurrent()) return "failed";
    setSearchOpen(false);
    if (teamId !== undefined && !teams.some((team) => team.id === teamId)) void refreshTeams();
    if (sameThread) {
      setNavigationOpen(false);
      if (freshContext !== undefined) dispatch({ type: "threadContext", items: freshContext });
    } else {
      selectWorkspaceThread(teamId, item.threadId);
      if (thread !== undefined && activeTeamId === teamId)
        dispatch({ type: "threadCreated", thread });
    }
    setMarkedSequence(undefined);
    setSearchJump(
      anchor === undefined
        ? undefined
        : { threadId: item.threadId, anchor, query, title: item.title },
    );
    return "opened";
  };
  useEffect(() => {
    // 等对话和全部历史分页就绪后再定位。
    if (searchJump === undefined || loading || selected?.id !== searchJump.threadId) return;
    if (state.threadContext === undefined) return;
    setMarkedSequence(
      locateSearchMessage(
        state.threadContext,
        searchJump.anchor,
        searchJump.query,
        searchJump.title,
      ),
    );
    setSearchJump(undefined);
  }, [loading, searchJump, selected?.id, state.threadContext]);
  useEffect(() => {
    if (markedSequence === undefined) return;
    const target = runAreaRef.current?.querySelector<HTMLElement>(
      `[data-context-sequence="${markedSequence}"]`,
    );
    if (target) {
      // 停止跟随最新内容，否则后续刷新会把页面拉回底部。
      followLatestRef.current = false;
      followedThreadRef.current = state.selectedThreadId;
      target.scrollIntoView?.({ block: "center" });
      target.focus({ preventScroll: true });
    }
    const timer = window.setTimeout(() => setMarkedSequence(undefined), 2_600);
    return () => window.clearTimeout(timer);
  }, [markedSequence, state.selectedThreadId]);
  const currentRecovery =
    recoveryUi !== undefined &&
    recoveryUi.threadId === state.selectedThreadId &&
    recoveryUi.selectionGeneration === state.selectionGeneration &&
    recoveryUi.requestVersion === recoveryNonce
      ? recoveryUi
      : undefined;
  const latestError = currentRecovery?.status === "error" ? currentRecovery.error : error;
  // 离线时的网络类错误由状态栏的断网提示代替；其他错误照常显示。
  const visibleError = !online && latestError?.status === 0 ? undefined : latestError;
  const recoveringRun = isRunRecovering(state);
  // 停止状态只保留一处：回合内已显示时收起底部状态栏；有任务清单时状态栏仍承载进度。
  const stoppedShownInTranscript =
    state.run?.status === "cancelled" &&
    !awaitingReply &&
    state.eventsComplete === true &&
    buildRunProgress(state.events).todo === undefined;
  const renderedContentVersion = [
    state.artifacts.length,
    state.events.length,
    state.run?.updatedAt ?? "",
    state.threadContext?.length ?? 0,
    visiblePendingInputs.length,
  ].join(":");
  useLayoutEffect(() => {
    const runArea = runAreaRef.current;
    if (runArea === null) return;
    // 内容版本只负责触发本次布局同步；滚动是否跟随仍由用户当前位置决定。
    void renderedContentVersion;
    if (followedThreadRef.current !== state.selectedThreadId) {
      followedThreadRef.current = state.selectedThreadId;
      followLatestRef.current = true;
    }
    const bottom = Math.max(0, runArea.scrollHeight - runArea.clientHeight);
    if (followLatestRef.current && Math.abs(runArea.scrollTop - bottom) > 1)
      runArea.scrollTop = bottom;
  }, [renderedContentVersion, state.selectedThreadId]);
  useLayoutEffect(() => {
    if (selected?.id === undefined) return;
    const area = runAreaRef.current;
    const content = runContentRef.current;
    if (area === null || content === null || typeof ResizeObserver === "undefined") return;
    // 图片解码、折叠展开也可能改变高度，但不能把正在回看的用户拉回底部。
    const observer = new ResizeObserver(() => {
      const bottom = Math.max(0, area.scrollHeight - area.clientHeight);
      if (followLatestRef.current && Math.abs(area.scrollTop - bottom) > 1) area.scrollTop = bottom;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [selected?.id]);

  const selectedThreadActiveRun =
    state.selectedThreadId !== undefined &&
    ((state.run !== undefined && pollingRunStatuses.has(state.run.status)) ||
      visiblePendingInputs.length > 0);
  const isThreadRunning = (thread: Thread, scopeTeamId: string | undefined): boolean =>
    activeTeamId === scopeTeamId && thread.id === state.selectedThreadId
      ? selectedThreadActiveRun ||
        (state.run === undefined &&
          recoveryUi?.status === "loading" &&
          thread.hasActiveRun === true)
      : thread.hasActiveRun === true;
  const teamHasRunningThread = teamThreads.some((thread) =>
    isThreadRunning(thread, selectedTeam?.id),
  );
  const hasAnyRunningThread =
    teamHasRunningThread ||
    visiblePersonalThreads.some((thread) => isThreadRunning(thread, undefined));
  const hasBackgroundRunningThread =
    visiblePersonalThreads.some(
      (thread) =>
        !(activeTeamId === undefined && thread.id === state.selectedThreadId) &&
        thread.hasActiveRun === true,
    ) ||
    teamThreads.some(
      (thread) =>
        !(activeTeamId === selectedTeam?.id && thread.id === state.selectedThreadId) &&
        thread.hasActiveRun === true,
    );

  useEffect(() => {
    if (!hasBackgroundRunningThread || loading) return;
    let stopped = false;
    let inFlight = false;
    const syncRunningThreads = () => {
      if (stopped || inFlight || document.visibilityState === "hidden" || sendInFlightRef.current)
        return;
      inFlight = true;
      const tasks: Promise<unknown>[] = [refreshThreads(true)];
      if (apiClient.listThreadsForTenant !== undefined) {
        if (activeTeamId !== undefined) {
          tasks.push(
            apiClient
              .listThreadsForTenant(undefined)
              .then((threads) => {
                if (!stopped) setPersonalThreads(threads);
              })
              .catch(() => undefined),
          );
        }
        if (browsedTeamId !== undefined && browsedTeamId !== activeTeamId) {
          const teamId = browsedTeamId;
          tasks.push(
            apiClient
              .listThreadsForTenant(teamId)
              .then((threads) => {
                if (!stopped) setBrowsedTeamThreads({ teamId, threads });
              })
              .catch(() => undefined),
          );
        }
      }
      void Promise.all(tasks).finally(() => {
        inFlight = false;
      });
    };
    const timer = window.setInterval(syncRunningThreads, externalRunDiscoveryIntervalMs);
    window.addEventListener("focus", syncRunningThreads);
    document.addEventListener("visibilitychange", syncRunningThreads);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", syncRunningThreads);
      document.removeEventListener("visibilitychange", syncRunningThreads);
    };
  }, [activeTeamId, apiClient, browsedTeamId, hasBackgroundRunningThread, loading, refreshThreads]);

  if (userAppDisabled) {
    return (
      <main className="empty primary" aria-label={t("workspaceDisabled")}>
        <h1>404</h1>
        <p>{t("workspaceDisabledDescription")}</p>
      </main>
    );
  }
  return (
    <FilePreviewContext.Provider value={previewContext}>
      <main
        className={`workspace ${navigationOpen ? "navigation-open" : ""} ${filePreview ? "has-file-preview" : ""}`}
      >
        {dialog}
        <NavigationSidebar
          isCompact={isCompact}
          isOpen={navigationOpen}
          returnFocusRef={mobileNavigationToggleRef}
          onClose={() => setNavigationOpen(false)}
        >
          <ThreadCreate actionLoading={actionLoading} onCreate={createConversation} />
          {searchThreads !== undefined && (
            <button
              type="button"
              className="thread-search-entry"
              aria-label={t("searchConversations")}
              aria-keyshortcuts={isApplePlatform() ? "Meta+K" : "Control+K"}
              onClick={(event) => {
                // Safari 点击按钮不会聚焦，关闭后要能回到这里。
                event.currentTarget.focus();
                openSearch();
              }}
            >
              <Search size={17} aria-hidden="true" />
              {t("searchConversations")}
              <kbd>{isApplePlatform() ? "⌘K" : "Ctrl K"}</kbd>
            </button>
          )}
          {personalizationEnabled && personalizationApi !== undefined && (
            <button
              type="button"
              className="personalization-entry"
              onClick={() => {
                setPersonalizationOpen(true);
                setNavigationOpen(false);
              }}
            >
              <SlidersHorizontal size={17} />
              {t("personalization")}
            </button>
          )}
          {skillCenterEnabled && skillCenterApi !== undefined && (
            <button
              type="button"
              className="skill-center-entry"
              onClick={() => {
                setSkillCenterOpen(true);
                setNavigationOpen(false);
              }}
            >
              <Puzzle size={17} />
              {activeTeam === undefined ? t("skillCenter") : t("teamSkills")}
            </button>
          )}
          {scheduledTasksEnabled && automationCenterApi !== undefined && (
            <button
              type="button"
              className="automation-entry"
              onClick={() => {
                setAutomationCenterOpen(true);
                setNavigationOpen(false);
              }}
            >
              <CalendarClock size={17} />
              {t("scheduledTasks")}
            </button>
          )}
          {cloudDriveEnabled && cloudDriveApi !== undefined && (
            <button
              type="button"
              className="cloud-drive-entry"
              onClick={(event) => {
                if (!isCompact) event.currentTarget.focus();
                setCloudDriveOpen(true);
                setNavigationOpen(false);
              }}
            >
              <Cloud size={17} />
              {t("drive")}
            </button>
          )}
          {teamsEnabled && teamWorkspaceApi !== undefined && selectedTeam !== undefined && (
            <TeamSidebarSection
              team={selectedTeam}
              teams={teams}
              onSelectTeam={selectTeam}
              taskCount={teamThreads.length}
              hasRunningThread={teamHasRunningThread}
              expanded={teamSidebarExpanded}
              onToggleExpanded={() => {
                const next: TeamSidebarExpandPreference = teamSidebarExpanded
                  ? "collapsed"
                  : "expanded";
                const preferenceKey = `${encodeURIComponent(accountProfile.id)}:${encodeURIComponent(selectedTeam.id)}`;
                setTeamSidebarPreferences((current) => ({ ...current, [preferenceKey]: next }));
                writeTeamSidebarExpandPreference(accountProfile.id, selectedTeam.id, next);
              }}
              onOpenSettings={() => {
                setSelectedTeamId(selectedTeam.id);
                setTeamManagementOpen(true);
                if (isCompact) setNavigationOpen(false);
              }}
              onNewTeamThread={() => switchWorkspace(selectedTeam.id)}
            >
              <ThreadNavigation ariaLabel={t("teamConversationList")}>
                {(browsedTeamId === activeTeamId ? loading : teamThreadsLoading) ? (
                  <div className="empty compact">
                    <LoaderCircle className="spin" size={18} />
                    {t("loadingTeamConversations")}
                  </div>
                ) : teamThreads.length === 0 ? (
                  <div className="empty compact">{t("noTeamConversations")}</div>
                ) : (
                  teamThreads.map((thread) => (
                    <ThreadNavigationRow
                      key={thread.id}
                      thread={thread}
                      selected={
                        activeTeamId === selectedTeam.id && thread.id === state.selectedThreadId
                      }
                      running={isThreadRunning(thread, selectedTeam.id)}
                      scope="team"
                      actionLoading={actionLoading}
                      onSelect={() => selectWorkspaceThread(selectedTeam.id, thread.id)}
                      {...(canDeleteTeamThread
                        ? { onDelete: () => void deleteTask(thread, selectedTeam.id) }
                        : {})}
                    />
                  ))
                )}
              </ThreadNavigation>
            </TeamSidebarSection>
          )}
          <div className="thread-heading">
            <span>{t("personalTasks")}</span>
            <span>{visiblePersonalThreads.length}</span>
          </div>
          <ThreadNavigation ariaLabel={t("personalTaskList")}>
            {personalThreadsLoading || (activeTeamId === undefined && loading) ? (
              <div className="empty compact">
                <LoaderCircle className="spin" size={18} />
                {t("loadingConversations")}
              </div>
            ) : visiblePersonalThreads.length === 0 ? (
              <div className="empty compact">{t("noPersonalConversations")}</div>
            ) : (
              visiblePersonalThreads.map((thread) => (
                <ThreadNavigationRow
                  key={thread.id}
                  thread={thread}
                  selected={activeTeamId === undefined && thread.id === state.selectedThreadId}
                  running={isThreadRunning(thread, undefined)}
                  scope="personal"
                  actionLoading={actionLoading}
                  onSelect={() => selectWorkspaceThread(undefined, thread.id)}
                  {...(apiClient.renamePersonalThreadForTenant === undefined ||
                  apiClient.archiveThreadForTenant === undefined
                    ? {}
                    : {
                        onRename: () => void renamePersonalTask(thread),
                        onDelete: () => void deleteTask(thread),
                      })}
                />
              ))
            )}
          </ThreadNavigation>
          <AccountMenu
            profile={accountProfile}
            canAccessAdmin={canAccessAdmin}
            teamsEnabled={teamsEnabled && teamWorkspaceApi !== undefined}
            teams={teams}
            {...(selectedTeam === undefined ? {} : { selectedTeamId: selectedTeam.id })}
            {...(teamCapabilities === undefined ? {} : { teamCapabilities })}
            pendingInvitations={pendingInvitations}
            onMenuOpen={() => {
              void syncUserAppFeatures();
              void refreshTeams();
            }}
            onSelectTeam={selectTeam}
            onOpenTeamSettings={(teamId) => {
              setSelectedTeamId(teamId);
              setTeamManagementOpen(true);
              if (isCompact) setNavigationOpen(false);
            }}
            onOpenCreateTeam={() => {
              setCreateTeamOpen(true);
              if (isCompact) setNavigationOpen(false);
            }}
            {...(teamWorkspaceApi?.acceptTeamInvitation === undefined
              ? {}
              : { onAcceptPendingInvitation: acceptPendingInvitation })}
            {...(teamWorkspaceApi?.ignoreTeamEmailInvitation === undefined
              ? {}
              : { onIgnorePendingInvitation: ignorePendingInvitation })}
            onSignOut={onSignOut}
          />
          <BrandingFooter label={t("platformLinks")} />
        </NavigationSidebar>
        <section className="content" aria-label={t("conversationWorkspace")}>
          <button
            ref={mobileNavigationToggleRef}
            className={
              hasAnyRunningThread
                ? "mobile-nav-toggle icon-button has-running"
                : "mobile-nav-toggle icon-button"
            }
            type="button"
            onClick={() => setNavigationOpen(true)}
            aria-label={t("openConversationNavigation")}
            hidden={navigationOpen}
          >
            <PanelLeftOpen size={18} />
          </button>
          {visibleError && (
            <div role="alert" className="error" aria-live="assertive">
              <span>
                <strong>{t("operationIncomplete")}</strong>
                {text(apiErrorCopy(visibleError, "requestError"))}
              </span>
              {visibleError.retryable && (
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => {
                    if (currentRecovery?.status === "error") {
                      setRecoveryNonce((nonce) => nonce + 1);
                    } else {
                      void refreshThreads();
                    }
                  }}
                  title={t("retry")}
                  aria-label={t("retryLoading")}
                >
                  <RotateCw size={16} />
                </button>
              )}
            </div>
          )}
          {!selected ? (
            <div className="empty primary">
              <BrandLogo
                className="welcome-logo"
                src={HOOX_HORIZONTAL_PATH}
                darkSrc={HOOX_HORIZONTAL_DARK_PATH}
                alt=""
                aria-hidden="true"
              />
              <h1>{t("teamWorkspaceWelcome")}</h1>
              {activeTeam !== undefined && (
                <p>{t("teamWorkspaceWelcomeDescription", activeTeam.displayName)}</p>
              )}
              <NewThreadAgentWelcome agent={boundAgent} onSuggestedQuestion={setInput} />
            </div>
          ) : (
            <>
              <ThreadHeader
                thread={selected}
                run={state.run}
                actionLoading={actionLoading}
                onCancel={() => void cancel()}
                {...(apiClient.forkThread === undefined || !teamsEnabled
                  ? {}
                  : activeTeamId === undefined
                    ? teams.length > 0
                      ? { onPublishToTeam: publishToTeam }
                      : {}
                    : { onFork: () => void fork() })}
              />
              <section
                ref={runAreaRef}
                className="run-area"
                aria-live="polite"
                onScroll={(event) => {
                  const area = event.currentTarget;
                  followLatestRef.current = shouldFollowLatest(
                    area.scrollHeight,
                    area.scrollTop,
                    area.clientHeight,
                  );
                }}
              >
                <div ref={runContentRef} className="run-content">
                  <ThreadTranscript
                    key={state.selectionGeneration}
                    messages={state.threadContext ?? []}
                    artifactsByRun={
                      moduleVisible(branding, "artifacts") ? state.artifactsByRun : {}
                    }
                    onPreviewArtifact={(artifactId) => void preview(artifactId)}
                    onDownloadArtifact={(artifactId) => void download(artifactId)}
                    {...(runFeedbackApi !== undefined &&
                    (selected.createdByUserId === undefined ||
                      selected.createdByUserId === accountProfile.id)
                      ? { feedbackApi: runFeedbackApi }
                      : {})}
                    threadId={selected.id}
                    markedSequence={markedSequence}
                    displayDetail={displayDetail.value}
                    loadProcessRange={(range) =>
                      loadRunEventRange(
                        (after, limit) =>
                          apiClient.listEvents(selected.id, range.runId, after, limit),
                        range,
                      )
                    }
                    pendingInputs={visiblePendingInputs}
                    loadRunEvents={(runId) =>
                      loadAllRunEvents((after, limit) =>
                        apiClient.listEvents(selected.id, runId, after, limit),
                      )
                    }
                    {...(attachmentPreviewLoader === undefined
                      ? {}
                      : { loadAttachmentUrl: attachmentPreviewLoader })}
                    {...(state.run === undefined
                      ? {}
                      : {
                          currentRun: state.run,
                          currentRunEvents: state.events,
                          recoveringRun,
                          eventsComplete: state.eventsComplete ?? false,
                        })}
                  />
                  {!state.run && currentRecovery?.status === "loading" ? (
                    <RunRecoveryLoading />
                  ) : currentRecovery?.status === "pending" ||
                    currentRecovery?.status === "error" ? null : state.run === undefined &&
                    (state.threadContext?.length ?? 0) === 0 &&
                    visiblePendingInputs.length === 0 ? (
                    <EmptyConversation
                      suggestedQuestions={boundAgent?.suggestedQuestions}
                      onSuggestedQuestion={setInput}
                    />
                  ) : null}
                </div>
              </section>
              {state.run && !stoppedShownInTranscript && (
                <div className="run-progress-dock">
                  <RunTimeline
                    run={state.run}
                    events={state.events}
                    recovering={recoveringRun}
                    offline={!online}
                    awaitingReply={awaitingReply}
                  />
                </div>
              )}
            </>
          )}
          {(draftPersistenceFailed || referenceDraft.persistenceFailed) && (
            <p role="alert">{t("draftStorageError")}</p>
          )}
          <ConversationComposer
            references={
              <DraftFileReferences
                items={referenceDraft.items}
                disabled={actionLoading}
                onRemove={(id) =>
                  referenceDraft.setItems(referenceDraft.items.filter((item) => item.id !== id))
                }
              />
            }
            referenceCount={referenceDraft.items.length}
            input={input}
            files={uploadFiles}
            selectedHistoryFiles={historyFiles}
            onHistoryFilesChange={setHistoryFiles}
            {...(apiClient.listHistoryFiles === undefined || !cloudDriveEnabled
              ? {}
              : {
                  historyFileApi: {
                    listHistoryFiles: apiClient.listHistoryFiles.bind(apiClient),
                    ...(attachmentPreviewLoader === undefined
                      ? {}
                      : { previewHistoryFile: attachmentPreviewLoader }),
                  },
                })}
            disabled={actionLoading || teamScopePending}
            onChange={setInput}
            onFilesChange={(files) => {
              setUpload(undefined);
              setUploadFiles(files);
            }}
            {...(upload === undefined
              ? {}
              : {
                  upload:
                    upload.status === "uploading"
                      ? upload
                      : {
                          status: upload.status,
                          reason:
                            text(apiErrorCopy(upload.reason, "uploadFileError")) ??
                            t("uploadFileError"),
                        },
                })}
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          />
        </section>
        {searchOpen && searchThreads !== undefined && (
          <ThreadSearchDialog
            search={searchThreads}
            loadRecent={loadRecentThreads}
            onOpen={openSearchResult}
            onClose={closeSearch}
          />
        )}
        {filePreview && readPreviewContent && (
          <FilePreviewPanel
            key={`${activeTeamId ?? "personal"}:${filePreview.source.artifactId}:${JSON.stringify(filePreview.selection)}`}
            target={filePreview}
            readContent={readPreviewContent}
            disabled={actionLoading || referenceDraft.items.length >= MAX_FILE_REFERENCES}
            onClose={() => setFilePreview(undefined)}
            onDownload={() =>
              void saveFile(
                () =>
                  apiClient.downloadArtifact(
                    filePreview.source.threadId,
                    filePreview.source.runId,
                    filePreview.source.artifactId,
                  ),
                message("downloadFileError"),
              )
            }
            onReference={(reference) => {
              if (referenceDraft.items.length >= MAX_FILE_REFERENCES) return;
              referenceDraft.setItems([...referenceDraft.items, reference]);
            }}
            reply={
              <details>
                <summary>{t("revisionRequestReferenceCount", referenceDraft.items.length)}</summary>
                <DraftFileReferences
                  items={referenceDraft.items}
                  disabled={actionLoading}
                  onRemove={(id) =>
                    referenceDraft.setItems(referenceDraft.items.filter((item) => item.id !== id))
                  }
                />
                <textarea
                  aria-label={t("previewRevisionInstructions")}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  placeholder={t("previewRevisionPlaceholder")}
                  disabled={actionLoading}
                />
                <button
                  type="button"
                  disabled={actionLoading || (!input.trim() && referenceDraft.items.length === 0)}
                  onClick={() => void send()}
                >
                  {t("sendRevisionRequest")}
                </button>
              </details>
            }
          />
        )}
        {textPreview?.kind === "text" && (
          <dialog className="artifact-text-preview" open aria-label={t("textDeliverablePreview")}>
            <header>
              <strong>{t("deliverablePreview")}</strong>
              <button
                type="button"
                className="icon-button"
                onClick={() => setTextPreview(undefined)}
              >
                {t("close")}
              </button>
            </header>
            <pre>{textPreview.text}</pre>
          </dialog>
        )}
        {skillCenterEnabled && skillCenterOpen && skillCenterApi !== undefined && (
          <SkillCenterDialog
            api={skillCenterApi}
            {...(activeTeam === undefined
              ? {}
              : { scopeName: activeTeam.displayName, readOnly: activeTeam.role === "member" })}
            onClose={() => setSkillCenterOpen(false)}
          />
        )}
        {scheduledTasksEnabled && automationCenterOpen && automationCenterApi !== undefined && (
          <AutomationCenterDialog
            api={automationCenterApi}
            threads={state.threads}
            {...(state.selectedThreadId === undefined
              ? {}
              : { initialThreadId: state.selectedThreadId })}
            onClose={() => setAutomationCenterOpen(false)}
            onOpenThread={(threadId) => {
              setAutomationCenterOpen(false);
              selectThread(threadId);
            }}
          />
        )}
        {personalizationEnabled && personalizationOpen && personalizationApi !== undefined && (
          <PersonalizationDialog
            api={personalizationApi}
            {...(displayPreferencesApi === undefined
              ? {}
              : { displayApi: displayPreferencesApi, onDisplayDetailSaved: displayDetail.apply })}
            hasTeams={teamsEnabled && teams.length > 0}
            onClose={() => setPersonalizationOpen(false)}
          />
        )}
        {cloudDriveEnabled && cloudDriveOpen && personalCloudDriveApi !== undefined && (
          <CloudDriveDialog
            api={personalCloudDriveApi}
            selectedFiles={historyFiles}
            attachmentSlotsFull={
              historyFiles.length + uploadFiles.length >= MAX_ATTACHMENTS_PER_INPUT
            }
            {...(activeTeamId === undefined
              ? {
                  onSelectFile: selectPersonalCloudFile,
                }
              : {})}
            teams={teamsEnabled ? teamCloudDriveSources : []}
            {...(cloudTeamId === undefined ? {} : { selectedTeamId: cloudTeamId })}
            onSwitchTeam={setCloudTeamId}
            onSelectTeamFile={selectTeamCloudFile}
            onClose={() => setCloudDriveOpen(false)}
          />
        )}
        {teamsEnabled && createTeamOpen && teamWorkspaceApi !== undefined && (
          <CreateTeamDialog
            api={teamWorkspaceApi}
            {...(teamCapabilities === undefined ? {} : { capabilities: teamCapabilities })}
            onCreated={(team) => {
              setTeams((current) => [...current.filter((item) => item.id !== team.id), team]);
              setSelectedTeamId(team.id);
              setCloudTeamId(team.id);
              void refreshTeams();
            }}
            onFinish={(team) => {
              setCreateTeamOpen(false);
              switchWorkspace(team.id);
            }}
            onClose={() => setCreateTeamOpen(false)}
          />
        )}
        {teamsEnabled &&
          teamManagementOpen &&
          managedTeam !== undefined &&
          teamWorkspaceApi !== undefined && (
            <TeamManagementDialog
              api={teamWorkspaceApi}
              team={managedTeam}
              currentUserId={accountProfile.id}
              {...(teamCapabilities === undefined ? {} : { capabilities: teamCapabilities })}
              personalizationEnabled={personalizationEnabled}
              onRenamed={(updated) => {
                setTeams((current) =>
                  current.map((team) => (team.id === updated.id ? updated : team)),
                );
              }}
              onLeft={() => {
                setTeamManagementOpen(false);
                setTeams((current) => {
                  const remaining = current.filter((team) => team.id !== managedTeam.id);
                  setSelectedTeamId(remaining[0]?.id);
                  return remaining;
                });
                if (activeTeamId === managedTeam.id) switchWorkspace(undefined);
                void refreshTeams();
              }}
              onDissolved={() => {
                setTeamManagementOpen(false);
                setTeams((current) => {
                  const remaining = current.filter((team) => team.id !== managedTeam.id);
                  setSelectedTeamId(remaining[0]?.id);
                  return remaining;
                });
                if (activeTeamId === managedTeam.id) switchWorkspace(undefined);
                void refreshTeams();
              }}
              onClose={() => setTeamManagementOpen(false)}
            />
          )}
      </main>
    </FilePreviewContext.Provider>
  );
}

export function App({ apiClient = api }: { readonly apiClient?: TeamAwareWorkspaceApi }) {
  const { t } = useWorkspaceCopy();
  const [accountSession, setAccountSession] = useState<AccountSession | undefined>(() =>
    readAccountSession(window.localStorage),
  );
  const accountSessionRef = useRef<AccountSession | undefined>(accountSession);
  accountSessionRef.current = accountSession;
  const [joinRoute, setJoinRoute] = useState(() => isTeamJoinRoute(window.location));
  const joinRouteRef = useRef(joinRoute);
  joinRouteRef.current = joinRoute;
  const [joinNonce, setJoinNonce] = useState(0);
  const [inviteToken, setInviteToken] = useState<string | undefined>(() =>
    isTeamJoinRoute(window.location)
      ? consumeInviteTokenFromWindow(window, { persist: accountSession === undefined })
      : undefined,
  );
  const [sessionEnded, setSessionEnded] = useState(false);
  const [identityRecoveryPending, setIdentityRecoveryPending] = useState(
    accountSession === undefined && apiClient.exchangeIdentitySession !== undefined,
  );
  useEffect(() => {
    const syncRoute = () => {
      const wasJoin = joinRouteRef.current;
      const isJoin = isTeamJoinRoute(window.location);
      joinRouteRef.current = isJoin;
      setJoinRoute(isJoin);
      if (isJoin) {
        const nextToken = consumeInviteTokenFromWindow(window, {
          persist: accountSessionRef.current === undefined,
        });
        // 同文档片段导航会依次触发 popstate 与 hashchange；首个事件消费并清空 hash 后，
        // 紧随其后的配对事件看到空 hash 时不得覆盖刚刚提取到内存中的令牌。
        if (nextToken === undefined && wasJoin) return;
        setInviteToken(nextToken);
        setJoinNonce((value) => value + 1);
      }
    };
    window.addEventListener("popstate", syncRoute);
    window.addEventListener("hashchange", syncRoute);
    return () => {
      window.removeEventListener("popstate", syncRoute);
      window.removeEventListener("hashchange", syncRoute);
    };
  }, []);
  useEffect(() => {
    if (
      sessionEnded ||
      accountSession !== undefined ||
      apiClient.exchangeIdentitySession === undefined
    ) {
      setIdentityRecoveryPending(false);
      return;
    }
    let active = true;
    void apiClient
      .exchangeIdentitySession()
      .then((session) => {
        if (active) {
          persistAccountSession(window.localStorage, session);
          setAccountSession(session);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setIdentityRecoveryPending(false);
      });
    return () => {
      active = false;
    };
  }, [accountSession, apiClient, sessionEnded]);
  useLayoutEffect(() => {
    apiClient.setAccessToken?.(accountSession?.accessToken);
    if (accountSession === undefined) return;
    apiClient.setTenantId?.(undefined);
    const endSession = () => {
      clearAccountSession(window.localStorage);
      clearPendingInviteToken(window.sessionStorage);
      apiClient.setAccessToken?.(undefined);
      apiClient.setTenantId?.(undefined);
      clearTeamWorkspaceLocation();
      setSessionEnded(true);
      setAccountSession(undefined);
    };
    apiClient.setSessionInvalidationHandler?.(endSession);
    const expiresAt = Date.parse(accountSession.expiresAt);
    let timer: number | undefined;
    const checkExpiry = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) endSession();
      else timer = window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    };
    checkExpiry();
    document.addEventListener("visibilitychange", checkExpiry);
    return () => {
      apiClient.setSessionInvalidationHandler?.(undefined);
      document.removeEventListener("visibilitychange", checkExpiry);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [accountSession, apiClient]);

  const authApi = useMemo(
    () => ({
      ...(apiClient.getIdentityConfiguration === undefined
        ? {}
        : { getIdentityConfiguration: apiClient.getIdentityConfiguration.bind(apiClient) }),
      ...(apiClient.signUpWithEmail === undefined
        ? {}
        : { signUpWithEmail: apiClient.signUpWithEmail.bind(apiClient) }),
      ...(apiClient.signInWithEmail === undefined
        ? {}
        : { signInWithEmail: apiClient.signInWithEmail.bind(apiClient) }),
      ...(apiClient.resendEmailVerificationOtp === undefined
        ? {}
        : {
            resendEmailVerificationOtp: apiClient.resendEmailVerificationOtp.bind(apiClient),
          }),
      ...(apiClient.verifyEmailOtp === undefined
        ? {}
        : { verifyEmailOtp: apiClient.verifyEmailOtp.bind(apiClient) }),
      ...(apiClient.beginSocialSignIn === undefined
        ? {}
        : { beginSocialSignIn: apiClient.beginSocialSignIn.bind(apiClient) }),
      ...(apiClient.sendPhoneOtp === undefined
        ? {}
        : { sendPhoneOtp: apiClient.sendPhoneOtp.bind(apiClient) }),
      ...(apiClient.verifyPhoneOtp === undefined
        ? {}
        : { verifyPhoneOtp: apiClient.verifyPhoneOtp.bind(apiClient) }),
      registerAccount: (input: {
        readonly displayName: string;
        readonly email: string;
        readonly password: string;
      }) => {
        if (apiClient.registerAccount === undefined) {
          return Promise.reject(new Error("ACCOUNT_API_UNAVAILABLE"));
        }
        return apiClient.registerAccount(input);
      },
      loginAccount: (input: { readonly email: string; readonly password: string }) => {
        if (apiClient.loginAccount === undefined) {
          return Promise.reject(new Error("ACCOUNT_API_UNAVAILABLE"));
        }
        return apiClient.loginAccount(input);
      },
    }),
    [apiClient],
  );

  const invitePageApi = useMemo<TeamInvitePageApi>(
    () => ({
      ...authApi,
      ...(apiClient.getPublicUserAppFeatures === undefined
        ? {}
        : { getPublicUserAppFeatures: apiClient.getPublicUserAppFeatures.bind(apiClient) }),
      ...(apiClient.previewTeamInvitation === undefined
        ? {}
        : { previewTeamInvitation: apiClient.previewTeamInvitation.bind(apiClient) }),
      ...(apiClient.acceptTeamInvitation === undefined
        ? {}
        : { acceptTeamInvitation: apiClient.acceptTeamInvitation.bind(apiClient) }),
    }),
    [apiClient, authApi],
  );

  const resetSessionForSignOut = (clearInMemoryInvite: boolean) => {
    const logout = apiClient.logoutAccount?.();
    clearAccountSession(window.localStorage);
    clearPendingInviteToken(window.sessionStorage);
    if (accountSession !== undefined) {
      clearAccountDrafts(accountSession.profile.id);
    }
    apiClient.setAccessToken?.(undefined);
    apiClient.setTenantId?.(undefined);
    clearTeamWorkspaceLocation();
    if (clearInMemoryInvite) setInviteToken(undefined);
    setSessionEnded(true);
    setAccountSession(undefined);
    void logout?.catch(() => undefined);
  };

  const handleSignOut = () => {
    resetSessionForSignOut(true);
  };

  const handleSwitchAccountOnJoin = () => {
    // 邀请页点击切换账号时立即清空上一账号的会话、团队 ID 与旧暂存令牌，仅保留当前待确认邀请供新账号登录。
    resetSessionForSignOut(false);
  };

  if (accountSession === undefined && identityRecoveryPending) {
    return (
      <main className="account-access-shell">
        <p className="empty-state large">{t("restoringSignIn")}</p>
      </main>
    );
  }

  if (joinRoute) {
    return (
      <TeamInvitePage
        key={joinNonce}
        api={invitePageApi}
        token={inviteToken}
        accountProfile={accountSession?.profile}
        onAuthenticated={(session) => {
          setSessionEnded(false);
          setAccountSession(session);
        }}
        onSwitchAccount={handleSwitchAccountOnJoin}
        onNavigateWorkspace={(teamId) => {
          updateWorkspaceLocation(undefined, teamId, "replace");
          setInviteToken(undefined);
          setJoinRoute(false);
        }}
      />
    );
  }

  if (accountSession === undefined) {
    return (
      <AccountAccess
        api={authApi}
        onAuthenticated={(session) => {
          setSessionEnded(false);
          setAccountSession(session);
        }}
      />
    );
  }

  return (
    <AuthenticatedWorkspace
      apiClient={apiClient}
      accountProfile={accountSession.profile}
      onSignOut={handleSignOut}
    />
  );
}
