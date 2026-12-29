import {
  CheckOutlined,
  CopyOutlined,
  DownOutlined,
  EllipsisOutlined,
  ExportOutlined,
  EyeOutlined,
  GlobalOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  AgentPinnedModelReferenceDto,
  AgentRevisionContentDto,
  AgentRevisionDto,
  AgentRevisionSection,
  WebToolsConfiguration,
} from "@hoox/protocol";
import { agentRevisionChangedFields } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Card,
  Dropdown,
  Empty,
  Input,
  Modal,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { displayError, operationDetail } from "./admin-error-message.js";
import { subscribeAdminSession } from "./admin-session.js";
import { AgentAccess, AgentReadRecovery, agentWriteLock } from "./agent-access.js";
import { AgentCliControls, type AgentCliMenuAction } from "./agent-cli-controls.js";
import {
  AgentConfigPanel,
  type AgentConfigurationLinks,
  type ConfigPanelKey,
  EMPTY_AGENT_CONTENT,
  sandboxBrowserSummary,
  validateAgentWorkspaceForSave,
} from "./agent-config-panel.js";
import {
  AgentPublishModal,
  canPublishAgentRevision,
  findOnlineRevision,
  useAgentRecentEvaluationBatches,
} from "./agent-evaluations.js";
import {
  type AgentDraftWorkspace,
  agentSessionKey,
  computeBoundedLineDiff,
  createAgentDraftWorkspace,
  DEFAULT_DIFF_VISIBLE_LINES,
  groupConsecutiveDrafts,
  HARNESS_DEFAULT_DISPLAY_LABEL,
  isAgentDraftWorkspaceDirty,
  isNotFoundError,
  isSupersededDraft,
  MAX_DIFF_EXPANDED_LINES,
  type RevisionSummaryItem,
  useAgentSessionIdentity,
  usePurgeAgentSession,
  utf8ByteLength,
} from "./agent-harness.js";
import { AgentNextStep, type AgentOnboardingApi, useAgentModelReady } from "./agent-next-step.js";
import {
  AgentPlaygroundPanel,
  buildPlaygroundMockTools,
  type PlaygroundSendResolution,
} from "./agent-playground-panel.js";
import { AgentRestoreModal } from "./agent-restore-modal.js";
import {
  AgentAvatar,
  type AgentListItemWithSummary,
  formatRelativeAgentTime,
  RevisionSelect,
  readAgentListDescription,
  readPendingDraftSummary,
  VersionBadge,
  versionKindFor,
} from "./agent-ui.js";
import { AgentWorkspaceShellContext } from "./agent-workspace-shell.js";
import { AgentWorkspaceTopbar, type WorkspaceTabKey } from "./agent-workspace-topbar.js";
import { AdminApiError, isWriteDiscarded, type SkillAdminApiContract } from "./api.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import {
  AgentEvaluationTab,
  type EvaluationView,
  isEvaluationSubview,
} from "./evaluation-agent-tab.js";
import {
  defaultEvaluationRedesignApi,
  type EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import { formatPassRate, triggerBlobDownload } from "./evaluation-redesign-session.js";
import {
  buildRevisionLabelMap,
  lookupRevisionLabel,
  RevisionLabel,
  type AgentRevisionSummaryItem,
} from "./evaluation-revision-labels.js";
import { formatTimestamp } from "./format-time.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { CopyIdButton } from "./identifier.js";
import type { PinnedModelCatalogEntry } from "./model-config-helpers.js";
import { startPlaygroundRun } from "./playground-api.js";
import type { RunExplorerApiContract } from "./run-explorer-api.js";
import { resolvePublicApiOrigin } from "./site-route.js";
import { formatAgentCreator, type SkillOptionWithOptionalLabels } from "./skill-version-format.js";
import {
  isBoundToUserAppConflict,
  publicUserAppUrl,
  type UpdateUserAppSettingsInput,
  USER_APP_FALLBACK_AGENT_ID,
  type UserAppSettingsDto,
  userAppHref,
} from "./user-app-api.js";
import { RebindUserAppModal } from "./user-app-modals.js";

type AgentApiExample = { readonly baseUrl: string; readonly title: string };

function buildAgentApiExample(
  { baseUrl, title }: AgentApiExample = {
    baseUrl: resolvePublicApiOrigin(),
    title: "Customer support",
  },
) {
  const payload = JSON.stringify({ title, agentDefinitionId: "YOUR_AGENT_ID" });
  return [
    `curl --fail-with-body -X POST ${baseUrl}/v1/threads`,
    '  -H "Authorization: Bearer $HOOX_API_KEY"',
    '  -H "Content-Type: application/json"',
    '  -H "Idempotency-Key: $HOOX_REQUEST_ID"',
    `  -d '${payload.replaceAll("'", "'\\''")}'`,
  ].join(" \\\n");
}

const agentStatusLabels = (t: AdminTranslate = zh) =>
  ({
    draft: t("draft"),
    published: t("published"),
    disabled: t("disabled"),
    revoked: t("revoked"),
  }) as const;
const listKey = (session: string) => agentSessionKey(session, "definitions");
const historyKey = (session: string, id: string, scope?: string) =>
  scope ? agentSessionKey(session, "history", scope, id) : agentSessionKey(session, "history", id);
const revisionKey = (session: string, scope: string, id: string, revisionId?: string) =>
  revisionId !== undefined
    ? agentSessionKey(session, "revision", scope, id, revisionId)
    : agentSessionKey(session, "revision", scope, id);

export type AgentDetailLinkTab =
  | WorkspaceTabKey
  | "overview"
  | "tools"
  | "versions"
  | "evaluations";

/** 由路由接管的「运行记录」页签：内容跟着网址走，页面只提供本 Agent 的名称与版本。 */
export interface AgentRunsNav {
  readonly back: { readonly label: string; readonly onClick: () => void } | undefined;
  readonly render: (agent: {
    readonly agentName: string;
    readonly revisions: readonly AgentRevisionSummaryItem[];
    readonly onlineRevisionId: string | undefined;
  }) => React.ReactNode;
}

function resolveDetailTab(tab: AgentDetailLinkTab | undefined): WorkspaceTabKey {
  switch (tab) {
    case "runs":
      return "runs";
    case "evaluations":
    case "verify":
      return "verify";
    case "versions":
    case "delivery":
      return "delivery";
    default:
      return "config";
  }
}

export const AgentBreadcrumbTarget = createContext<HTMLElement | null>(null);

function RevisionStatus({
  status,
}: {
  readonly status: keyof ReturnType<typeof agentStatusLabels>;
}) {
  const { t } = useAdminCopy();
  return (
    <Tag
      color={
        status === "published"
          ? "default"
          : status === "revoked"
            ? "error"
            : status === "draft"
              ? "warning"
              : "default"
      }
    >
      {agentStatusLabels(t)[status]}
    </Tag>
  );
}

type AgentOpenOptions = {
  readonly tab?: WorkspaceTabKey | undefined;
  readonly action?: "restore" | undefined;
};

type AgentDefinitionsPageProps = {
  readonly api: AgentDefinitionApiContract;
  readonly destination:
    | { readonly kind: "list" | "create" }
    | {
        readonly kind: "detail";
        readonly id: string;
        readonly initialTab?: AgentDetailLinkTab | undefined;
        readonly initialRevisionId?: string | undefined;
        readonly initialOpenRestore?: boolean | undefined;
        readonly cliPublication?: { id: string; close(): void } | undefined;
      };
  readonly evaluationRedesignApi?: EvaluationRedesignApiContract | undefined;
  /** 由路由接管「评测」页签的位置；缺省时就地记在页面状态里。 */
  readonly evaluationNav?: EvaluationNav | undefined;
  readonly runsNav?: AgentRunsNav | undefined;
  /** 用户切换页签时同步到网址。 */
  readonly onTabChange?: ((tab: WorkspaceTabKey) => void) | undefined;
  readonly skillApi?: SkillAdminApiContract | undefined;
  readonly onboardingApi?: AgentOnboardingApi | undefined;
  readonly loadPlatformDefaults?:
    | (() => Promise<{
        readonly modelSummary: string | undefined;
        readonly memoryEnabled: boolean | undefined;
      }>)
    | undefined;
  readonly loadPinnedModelCatalog?: (() => Promise<readonly PinnedModelCatalogEntry[]>) | undefined;
  readonly loadWebToolsConfiguration?:
    | (() => Promise<WebToolsConfiguration | undefined>)
    | undefined;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly onUpdateUserApp?:
    | ((input: UpdateUserAppSettingsInput) => Promise<UserAppSettingsDto>)
    | undefined;
  readonly onOpenUserAppSettings?: (() => void) | undefined;
  readonly onOpenWebTools?: (() => void) | undefined;
  readonly onOpenSandboxSettings?: (() => void) | undefined;
  readonly configurationLinks?: AgentConfigurationLinks | undefined;
  readonly onOpen: (id?: string, options?: AgentOpenOptions) => void;
  readonly onBack: () => void;
  readonly playgroundRunApi?: RunExplorerApiContract | undefined;
  readonly playgroundStartRun?: typeof startPlaygroundRun | undefined;
  readonly onOpenApiKeys?: (() => void) | undefined;
  readonly apiExample?: AgentApiExample | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenSuiteRecords?: ((suiteId: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId?: string) => void)
    | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
};

export interface EvaluationNav {
  readonly view: EvaluationView;
  readonly onView: (view: EvaluationView, options?: { readonly replace?: boolean }) => void;
  /** 从别处跳进来时顶栏返回到原处。 */
  readonly back?: { readonly label: string; readonly onClick: () => void } | undefined;
  readonly onOpenAgent: (definitionId: string, view: EvaluationView) => void;
}

export function AgentDefinitionsPage(props: AgentDefinitionsPageProps) {
  const evaluationRedesignApi = props.evaluationRedesignApi ?? defaultEvaluationRedesignApi;
  const { session, sessionToken } = useAgentSessionIdentity(props.api, evaluationRedesignApi);
  return (
    <SessionAgentDefinitionsPage
      key={session}
      {...props}
      evaluationRedesignApi={evaluationRedesignApi}
      session={session}
      sessionToken={sessionToken}
    />
  );
}

function SessionAgentDefinitionsPage({
  api,
  destination,
  evaluationRedesignApi,
  skillApi,
  onboardingApi,
  loadPlatformDefaults,
  loadPinnedModelCatalog,
  loadWebToolsConfiguration,
  userAppSettings,
  onUpdateUserApp,
  onOpenUserAppSettings,
  onOpenWebTools,
  onOpenSandboxSettings,
  configurationLinks,
  onOpen,
  onBack,
  playgroundRunApi,
  playgroundStartRun,
  onOpenApiKeys,
  apiExample,
  onOpenSuite,
  onOpenSuiteRecords,
  onOpenRun,
  session,
  sessionToken,
  evaluationNav,
  runsNav,
  onTabChange,
}: AgentDefinitionsPageProps & {
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
}) {
  const { t } = useAdminCopy();
  const { message } = App.useApp();
  const client = useQueryClient();
  const purge = usePurgeAgentSession(session);
  const [access] = useState(() => new AgentAccess(sessionToken));
  const accessState = useSyncExternalStore(access.subscribe, access.getSnapshot);
  const { scope: permissionScope, denied } = accessState;
  const prevScopeRef = useRef<string | undefined>(undefined);
  const [importOpen, setImportOpen] = useState(false);
  const [importResult, setImportResult] = useState<string>();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "active" | keyof ReturnType<typeof agentStatusLabels>
  >("active");
  const [rebindTargetId, setRebindTargetId] = useState<string>();
  const [rebindBusy, setRebindBusy] = useState(false);
  const [rebindError, setRebindError] = useAdminNotice();
  const [rebindNotice, setRebindNotice] = useAdminNotice();
  useLayoutEffect(() => {
    access.start();
    const unsubscribe = subscribeAdminSession(access.checkToken);
    return () => {
      unsubscribe();
      access.stop();
    };
  }, [access]);

  const query = useQuery({
    queryKey: listKey(session),
    queryFn: ({ signal }) => api.listAgentDefinitions(signal),
    enabled: !denied,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
  const permissionQuery = useQuery({
    queryKey: [...listKey(session), "permissions"],
    networkMode: "always",
    queryFn: ({ signal }) =>
      access.verify(signal, async (readSignal) => {
        const permissions = await api.getAgentAccess(readSignal);
        if (!permissions.canRead) throw new AdminApiError(t("noPermissionReadAgents"), 403, false);
        return { ...permissions, canManage: permissions.canWrite };
      }),
    enabled: !denied,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchInterval: access.permissionInterval,
    retry: false,
  });

  useEffect(() => {
    if (
      query.data !== undefined &&
      accessState.canManage !== undefined &&
      query.data.canManage !== accessState.canManage
    ) {
      void query.refetch();
    }
  }, [accessState.canManage, query.data, query.refetch]);

  const refetchList = permissionQuery.refetch;
  const revalidatePermissions = useCallback(async () => {
    const result = await refetchList({ cancelRefetch: false });
    if (
      result.isSuccess &&
      access.isCurrent(permissionScope) &&
      access.getSnapshot().checkingDraft
    ) {
      void refetchList({ cancelRefetch: false });
    }
    return result;
  }, [access, permissionScope, refetchList]);

  useEffect(() => {
    if (denied) return;
    const handleForeground = () => {
      if (document.visibilityState === "hidden" || !access.isCurrent(permissionScope)) return;
      void revalidatePermissions();
    };
    window.addEventListener("focus", handleForeground);
    document.addEventListener("visibilitychange", handleForeground);
    return () => {
      window.removeEventListener("focus", handleForeground);
      document.removeEventListener("visibilitychange", handleForeground);
    };
  }, [access, denied, permissionScope, revalidatePermissions]);

  useLayoutEffect(() => {
    if (denied) purge();
  }, [denied, purge]);

  useLayoutEffect(() => {
    const previousScope = prevScopeRef.current;
    prevScopeRef.current = permissionScope;
    if (
      previousScope !== undefined &&
      previousScope !== permissionScope &&
      previousScope.startsWith("manage:")
    ) {
      setImportOpen(false);
      setImportResult(undefined);
      const scopedKeys = [
        agentSessionKey(session, "history", previousScope),
        agentSessionKey(session, "revision", previousScope),
        agentSessionKey(session, "gate-precheck"),
        agentSessionKey(session, "recent-eval-suites"),
        agentSessionKey(session, "active-eval-suites"),
        agentSessionKey(session, "recent-eval-batches"),
        agentSessionKey(session, "inline-eval-suite"),
        agentSessionKey(session, "inline-eval-preview"),
        agentSessionKey(session, "inline-eval-matrix"),
      ];
      for (const key of scopedKeys) {
        void client.cancelQueries({ queryKey: key });
        client.removeQueries({ queryKey: key });
      }
      const mutations = client.getMutationCache();
      for (const item of mutations.findAll({ mutationKey: agentSessionKey(session) })) {
        mutations.remove(item);
      }
    }
  }, [client, permissionScope, session]);

  const platformDefaultsQuery = useQuery({
    queryKey: agentSessionKey(session, "platform-defaults"),
    queryFn: () => loadPlatformDefaults?.() ?? Promise.resolve(undefined),
    enabled:
      !denied &&
      typeof loadPlatformDefaults === "function" &&
      (destination.kind === "create" || destination.kind === "detail"),
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  const pinnedModelCatalogQuery = useQuery({
    queryKey: agentSessionKey(session, "pinned-model-catalog"),
    queryFn: () => loadPinnedModelCatalog?.() ?? Promise.resolve([]),
    enabled:
      !denied &&
      typeof loadPinnedModelCatalog === "function" &&
      (destination.kind === "create" || destination.kind === "detail"),
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  const webToolsQuery = useQuery({
    queryKey: agentSessionKey(session, "web-tools-configuration"),
    queryFn: () => loadWebToolsConfiguration?.() ?? Promise.resolve(undefined),
    enabled:
      !denied &&
      typeof loadWebToolsConfiguration === "function" &&
      (destination.kind === "create" || destination.kind === "detail"),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const modelReady = useAgentModelReady(
    destination.kind === "list" ? onboardingApi : undefined,
    !denied && accessState.canManage ? query.data : undefined,
  );

  if (denied) {
    return <Alert type="error" showIcon title={t("sessionExpiredSignInRefresh")} />;
  }

  if (
    (query.isError && !query.data) ||
    (permissionQuery.isError && !accessState.canManage && !query.data)
  )
    return (
      <Alert
        type="error"
        showIcon
        title={
          (permissionQuery.error ?? query.error)
            ? displayError(permissionQuery.error ?? query.error, t)
            : t("adminServiceUnavailable")
        }
        action={<Button onClick={() => void refetchList()}>{t("retry")}</Button>}
      />
    );
  if (!query.data || query.data.canManage !== accessState.canManage) {
    return <Spin aria-label={t("loadingAgents")} />;
  }
  const reconnecting = permissionQuery.isError;
  const writeLocked = Boolean(agentWriteLock(accessState, "draft", t));
  const reconnectingBanner = reconnecting ? (
    <Alert
      type="warning"
      showIcon
      title={t("reconnectingReadOnly")}
      action={
        <Button size="small" onClick={() => void revalidatePermissions()}>
          {t("reconnectNow")}
        </Button>
      }
      style={{ marginBottom: 12 }}
    />
  ) : null;
  const {
    items,
    canManage,
    defaultHarnessPrompt,
    builtinToolLimit,
    sandboxBrowserStatus,
    pinnedModelOptions,
    externalToolOptions,
    skillOptions,
  } = query.data;
  const typedItems = items as readonly AgentListItemWithSummary[];
  const pinnedModelCatalog = pinnedModelCatalogQuery.data;
  const webToolsConfiguration = webToolsQuery.data;

  if (destination.kind === "create") {
    return canManage ? (
      <CreateAgent
        api={api}
        session={session}
        access={access}
        permissionScope={permissionScope}
        writeLocked={writeLocked}
        reconnectingBanner={reconnectingBanner}
        verifyCanManageAfterCreate={async () => {
          const result = await refetchList({ cancelRefetch: true });
          return result.isSuccess && result.data.canManage;
        }}
        defaultHarnessPrompt={defaultHarnessPrompt}
        defaultModelSummary={platformDefaultsQuery.data?.modelSummary}
        platformMemoryEnabled={
          platformDefaultsQuery.isSuccess ? platformDefaultsQuery.data?.memoryEnabled : undefined
        }
        builtinToolLimit={builtinToolLimit}
        sandboxBrowserStatus={sandboxBrowserStatus}
        pinnedModelOptions={pinnedModelOptions}
        pinnedModelCatalog={pinnedModelCatalog}
        webToolsConfiguration={webToolsConfiguration}
        onOpenWebTools={onOpenWebTools}
        externalToolOptions={externalToolOptions}
        skillOptions={skillOptions}
        skillApi={skillApi}
        onSkillPublished={() => {
          void query.refetch();
        }}
        onOpenSandboxSettings={onOpenSandboxSettings}
        configurationLinks={configurationLinks}
        playgroundRunApi={playgroundRunApi}
        playgroundStartRun={playgroundStartRun}
        onOpenRun={onOpenRun}
        onOpen={onOpen}
        onBack={onBack}
      />
    ) : (
      <Alert type="warning" showIcon title={t("publishedReadOnlyAccount")} />
    );
  }
  if (destination.kind === "detail") {
    return (
      <AgentHistory
        key={`${session}:${destination.id}:${permissionScope}`}
        api={api}
        session={session}
        access={access}
        permissionScope={permissionScope}
        reconnectingBanner={reconnectingBanner}
        id={destination.id}
        initialTab={destination.initialTab}
        initialRevisionId={destination.initialRevisionId}
        initialOpenRestore={destination.initialOpenRestore}
        cliPublication={destination.cliPublication}
        canManage={canManage}
        defaultHarnessPrompt={defaultHarnessPrompt}
        defaultModelSummary={platformDefaultsQuery.data?.modelSummary}
        platformMemoryEnabled={
          platformDefaultsQuery.isSuccess ? platformDefaultsQuery.data?.memoryEnabled : undefined
        }
        builtinToolLimit={builtinToolLimit}
        sandboxBrowserStatus={sandboxBrowserStatus}
        pinnedModelOptions={pinnedModelOptions}
        pinnedModelCatalog={pinnedModelCatalog}
        webToolsConfiguration={webToolsConfiguration}
        onOpenWebTools={onOpenWebTools}
        externalToolOptions={externalToolOptions}
        skillOptions={skillOptions}
        skillApi={skillApi}
        onSkillPublished={() => {
          void query.refetch();
        }}
        evaluationRedesignApi={evaluationRedesignApi}
        evaluationNav={evaluationNav}
        runsNav={runsNav}
        onTabChange={onTabChange}
        userAppSettings={userAppSettings}
        onUpdateUserApp={onUpdateUserApp}
        onOpenUserAppSettings={onOpenUserAppSettings}
        onOpenSandboxSettings={onOpenSandboxSettings}
        configurationLinks={configurationLinks}
        listItems={items}
        onRevalidatePermissions={revalidatePermissions}
        onBack={onBack}
        playgroundRunApi={playgroundRunApi}
        playgroundStartRun={playgroundStartRun}
        onOpenApiKeys={onOpenApiKeys}
        apiExample={apiExample}
        onOpenSuite={onOpenSuite}
        onOpenSuiteRecords={onOpenSuiteRecords}
        onOpenRun={onOpenRun}
      />
    );
  }

  const effectiveUserApp: UserAppSettingsDto = userAppSettings ?? {
    enabled: true,
    boundAgentDefinitionId: USER_APP_FALLBACK_AGENT_ID,
    generation: 0,
  };
  const boundAgentItem = typedItems.find(
    (item) => item.definition.id === effectiveUserApp.boundAgentDefinitionId,
  );
  const boundAgentName =
    effectiveUserApp.agent?.displayName ??
    boundAgentItem?.revision?.displayName ??
    (effectiveUserApp.boundAgentDefinitionId === USER_APP_FALLBACK_AGENT_ID
      ? t("hooxDefaultAssistant")
      : t("agentNameUnavailable"));
  const boundAgentRevision =
    effectiveUserApp.agent?.currentRevision ?? boundAgentItem?.revision?.revision;
  const rebindTargetItem = typedItems.find((item) => item.definition.id === rebindTargetId);

  const counts = {
    active: typedItems.filter(
      (item) => item.definition.status !== "disabled" && item.definition.status !== "revoked",
    ).length,
    published: typedItems.filter((item) => item.definition.status === "published").length,
    draft: typedItems.filter((item) => item.definition.status === "draft").length,
    disabled: typedItems.filter((item) => item.definition.status === "disabled").length,
    revoked: typedItems.filter((item) => item.definition.status === "revoked").length,
  };
  const keyword = search.trim().toLocaleLowerCase();
  const filteredItems = typedItems
    .filter((item) => {
      const { definition, revision } = item;
      if (
        statusFilter === "active"
          ? definition.status === "disabled" || definition.status === "revoked"
          : definition.status !== statusFilter
      ) {
        return false;
      }
      if (keyword) {
        const creatorName = formatAgentCreator(revision, t);
        const description = readAgentListDescription(item);
        const haystack =
          `${revision?.displayName ?? ""} ${description} ${revision?.versionNotes ?? ""} ${creatorName} ${definition.id}`.toLocaleLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    })
    .sort((left, right) => {
      const leftBound =
        left.definition.id === effectiveUserApp.boundAgentDefinitionId &&
        left.definition.status === "published";
      const rightBound =
        right.definition.id === effectiveUserApp.boundAgentDefinitionId &&
        right.definition.status === "published";
      if (leftBound !== rightBound) return leftBound ? -1 : 1;
      return 0;
    });

  const filterChips = (
    [
      ["active", t("notDisabled")],
      ["published", t("published")],
      ["draft", t("draft")],
      ["disabled", t("disabled")],
      ["revoked", t("revoked")],
    ] as const
  ).filter(([key]) => {
    if (statusFilter === key) return true;
    if (counts[key] === 0) return false;
    if (
      key === "published" &&
      counts.published === counts.active &&
      counts.draft === 0 &&
      counts.revoked === 0
    ) {
      return false;
    }
    return true;
  });

  const showToolbar =
    typedItems.length > 1 || counts.disabled > 0 || counts.revoked > 0 || Boolean(search);

  return (
    <div className="agent-page agent-page-wide agent-list-page">
      {reconnectingBanner}
      <div className="agent-list-head">
        <Typography.Title level={1}>Agent</Typography.Title>
        <div className="agent-list-head-actions">
          {effectiveUserApp.enabled && (
            <a className="admin-btn admin-btn-outline" href={userAppHref()}>
              {t("openUserApp")}
            </a>
          )}
          {onOpenUserAppSettings && (
            <button
              type="button"
              className="admin-btn admin-btn-outline"
              onClick={onOpenUserAppSettings}
            >
              {t("userAppSettings")}
            </button>
          )}
          {canManage && (
            <Dropdown
              trigger={["click"]}
              placement="bottomRight"
              disabled={writeLocked}
              menu={{
                items: [
                  { key: "create", label: t("createBlankAgent"), disabled: modelReady === false },
                  { key: "import", label: t("importYaml") },
                ],
                onClick: ({ key }) => {
                  if (key === "import") setImportOpen(true);
                  else onOpen();
                },
              }}
            >
              <Button
                type={modelReady === false ? "default" : "primary"}
                disabled={writeLocked}
                icon={<PlusOutlined />}
                aria-label={t("newAgent")}
              >
                {t("newAgent")} <DownOutlined />
              </Button>
            </Dropdown>
          )}
        </div>
      </div>

      {canManage && onboardingApi && modelReady !== undefined && (
        <AgentNextStep
          agents={items}
          api={onboardingApi}
          modelReady={modelReady}
          writeLocked={writeLocked}
          onCreate={() => onOpen()}
          onPublish={(id) => onOpen(id, { tab: "delivery" })}
        />
      )}
      {importResult && <Alert type="success" showIcon title={importResult} />}
      {rebindNotice && <Alert type="success" showIcon title={rebindNotice} />}
      {canManage && (
        <AgentConfigurationImport
          api={api}
          access={access}
          permissionScope={permissionScope}
          writeLocked={writeLocked}
          items={items}
          open={importOpen}
          onClose={() => setImportOpen(false)}
          onImported={async (msg) => {
            setImportOpen(false);
            setImportResult(msg);
            await Promise.all([revalidatePermissions(), query.refetch()]);
          }}
        />
      )}

      {typedItems.length === 0 ? (
        modelReady === false ? (
          <p className="admin-card empty-state large">{t("noAgentsBeforeModel")}</p>
        ) : (
          <Empty description={t("noAgentsToShow")} />
        )
      ) : (
        <>
          {showToolbar && (
            <div className="agent-list-tools">
              <Input
                type="search"
                aria-label={t("searchAgents")}
                placeholder={t("searchNameOrDesc")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="agent-list-search-pill"
                allowClear
              />
              <fieldset className="agent-filter-pills" aria-label={t("statusFilter")}>
                {filterChips.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`agent-filter-pill${statusFilter === key ? " is-active" : ""}`}
                    aria-pressed={statusFilter === key}
                    onClick={() => setStatusFilter(key)}
                  >
                    <span>{label}</span>
                    <span className="agent-pill-count">{counts[key]}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          )}

          {filteredItems.length === 0 ? (
            <div className="admin-card agent-table-empty">{t("noMatchingAgents")}</div>
          ) : (
            <div className="agent-card-grid">
              {filteredItems.map((item) => {
                const { definition, revision } = item;
                const name = revision?.displayName || t("agentNameUnavailable");
                const description = readAgentListDescription(item);
                const pendingDraft = readPendingDraftSummary(item);
                const isBuiltin = definition.id === USER_APP_FALLBACK_AGENT_ID;
                const isBound = definition.id === effectiveUserApp.boundAgentDefinitionId;
                const isPublished = definition.status === "published";
                const isRevoked = definition.status === "revoked";
                const isDisabled = definition.status === "disabled";
                const isLiveInUserApp = isBound && effectiveUserApp.enabled && isPublished;
                const isBoundButOff = isBound && !effectiveUserApp.enabled && isPublished;

                const showPendingDraft =
                  canManage &&
                  !isRevoked &&
                  pendingDraft.revision !== null &&
                  pendingDraft.revision !== revision?.revision;

                const menuItems = [
                  ...(isPublished && !isBound && canManage && onUpdateUserApp
                    ? [
                        {
                          key: "bind",
                          label: t("setAsUserApp"),
                          icon: <GlobalOutlined />,
                          disabled: writeLocked,
                        },
                      ]
                    : []),
                  ...(isRevoked && canManage
                    ? [
                        {
                          key: "restore",
                          label: t("restore"),
                          disabled: writeLocked,
                        },
                      ]
                    : []),
                  {
                    key: "copy",
                    label: t("copyAgentId"),
                    icon: <CopyOutlined />,
                  },
                ];

                return (
                  <article
                    key={definition.id}
                    className={`admin-card agent-card${isLiveInUserApp ? " is-bound" : ""}`}
                    aria-label={name}
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest(".agent-card-menu")) {
                        return;
                      }
                      onOpen(definition.id);
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.target === event.currentTarget &&
                        (event.key === "Enter" || event.key === " ")
                      ) {
                        event.preventDefault();
                        onOpen(definition.id);
                      }
                    }}
                  >
                    <div className="agent-card-hd">
                      <AgentAvatar name={name} size="lg" />
                      <div className="agent-card-title-wrap">
                        <h3 title={name}>
                          <button
                            type="button"
                            className="agent-card-title-btn"
                            title={name}
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpen(definition.id);
                            }}
                          >
                            <span>{name}</span>
                          </button>
                        </h3>
                        <div className="agent-card-badges">
                          {isLiveInUserApp && (
                            <span className="agent-inuse-pill">
                              <GlobalOutlined aria-hidden="true" />
                              <span>{t("inUseByUserApp")}</span>
                            </span>
                          )}
                          {isBoundButOff && (
                            <span className="agent-tag">{t("connectedButOff")}</span>
                          )}
                          {isBuiltin && <span className="agent-tag">{t("builtinDefault")}</span>}
                        </div>
                      </div>
                      <div className="agent-card-menu">
                        <Dropdown
                          trigger={["click"]}
                          placement="bottomRight"
                          menu={{
                            items: menuItems,
                            onClick: async ({ key, domEvent }) => {
                              domEvent.stopPropagation();
                              if (key === "bind") {
                                setRebindError(undefined);
                                setRebindTargetId(definition.id);
                              } else if (key === "restore") {
                                onOpen(definition.id, { tab: "delivery", action: "restore" });
                              } else if (key === "copy") {
                                try {
                                  await navigator.clipboard.writeText(definition.id);
                                  void message.success?.(t("agentIdCopied"));
                                } catch {
                                  void message.error?.(t("copyError"));
                                }
                              }
                            },
                          }}
                        >
                          <button
                            type="button"
                            className="agent-icon-btn"
                            aria-label={t("agentRowActions", name)}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <EllipsisOutlined aria-hidden="true" />
                          </button>
                        </Dropdown>
                      </div>
                    </div>

                    {description && (
                      <p className="agent-card-desc" title={description}>
                        {description}
                      </p>
                    )}

                    <div className="agent-card-ft">
                      {isPublished && revision && (
                        <VersionBadge revision={revision.revision} kind="live" />
                      )}
                      {definition.status === "draft" && revision && (
                        <VersionBadge revision={revision.revision} kind="draft" />
                      )}
                      {isDisabled && (
                        <>
                          <span className="agent-tag">{t("disabled")}</span>
                          {revision && <VersionBadge revision={revision.revision} kind="plain" />}
                        </>
                      )}
                      {isRevoked &&
                        (revision ? (
                          <VersionBadge revision={revision.revision} kind="revoked" />
                        ) : (
                          <span className="agent-tag is-warn">{t("revoked")}</span>
                        ))}
                      {showPendingDraft && pendingDraft.revision !== null && (
                        <VersionBadge revision={pendingDraft.revision} kind="draft" />
                      )}
                      <time
                        dateTime={definition.updatedAt}
                        title={formatTimestamp(definition.updatedAt, localeOf(t))}
                      >
                        {formatRelativeAgentTime(definition.updatedAt, t)}
                      </time>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {onUpdateUserApp && (
        <RebindUserAppModal
          open={rebindTargetId !== undefined}
          currentAgentName={boundAgentName}
          currentAgentRevision={boundAgentRevision}
          targetAgentName={rebindTargetItem?.revision?.displayName || t("agentNameUnavailable")}
          targetAgentRevision={rebindTargetItem?.revision?.revision}
          confirmLoading={rebindBusy}
          error={rebindError}
          onCancel={() => {
            if (!rebindBusy) setRebindTargetId(undefined);
          }}
          onConfirm={() => {
            if (!rebindTargetId || rebindBusy) return;
            const targetName =
              rebindTargetItem?.revision?.displayName ??
              rebindTargetItem?.definition.id ??
              rebindTargetId;
            setRebindBusy(true);
            setRebindError(undefined);
            void onUpdateUserApp({
              expectedGeneration: effectiveUserApp.generation,
              requestId: crypto.randomUUID(),
              enabled: effectiveUserApp.enabled,
              boundAgentDefinitionId: rebindTargetId,
            })
              .then(() => {
                setRebindTargetId(undefined);
                setRebindNotice(adminNotice("userAppSwitched", targetName));
              })
              .catch((reason: unknown) => {
                setRebindError(errorNotice(reason, adminNotice("userAppSwitchError")));
              })
              .finally(() => {
                setRebindBusy(false);
              });
          }}
        />
      )}
    </div>
  );
}

function revisionId() {
  return `agent_revision_${crypto.randomUUID()}`;
}

function AgentConfigurationImport({
  api,
  access,
  permissionScope,
  items,
  writeLocked,
  defaultDefinitionId = "",
  open,
  onClose,
  onImported,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly access: AgentAccess;
  readonly permissionScope: string;
  readonly writeLocked: boolean;
  readonly items: readonly {
    readonly definition: AdminAgentDefinitionList["items"][number]["definition"];
    readonly revision?: { readonly displayName: string } | undefined;
  }[];
  readonly defaultDefinitionId?: string | undefined;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onImported: (message: string) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const [yaml, setYaml] = useState("");
  const [definitionId, setDefinitionId] = useState(defaultDefinitionId);
  const [validation, setValidation] = useState<{
    valid: boolean;
    errors?: readonly { path: string; code: string; message: string }[];
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useAdminNotice();
  const inputVersion = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    if (open) setDefinitionId(defaultDefinitionId);
  }, [defaultDefinitionId, open]);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const selected = items.find((item) => item.definition.id === definitionId)?.definition;
  const changeYaml = (value: string) => {
    inputVersion.current += 1;
    setYaml(value);
    setValidation(undefined);
    setError(undefined);
  };
  async function validate() {
    if (access.writeLock(permissionScope, "baseline")) return;
    setBusy(true);
    setError(undefined);
    const version = inputVersion.current;
    try {
      const result = await access.read(permissionScope, () =>
        api.validateAgentConfiguration(yaml, definitionId || undefined, selected?.generation),
      );
      if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
      if (version === inputVersion.current) setValidation(result);
    } catch (reason) {
      if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
      setError(errorNotice(reason, adminNotice("configCheckNotPassed")));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  async function confirmImport() {
    if (!validation?.valid || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await access.write(
        permissionScope,
        "baseline",
        () => api.importAgentConfiguration(yaml, definitionId || undefined, selected?.generation),
        async () => {
          if (!mountedRef.current) return;
          changeYaml("");
          await onImported(definitionId ? t("draftVersionAdded") : t("agentDraftImported"));
        },
      );
    } catch (reason) {
      if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
      setError(errorNotice(reason, adminNotice("importNotCompleted")));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      title={t("importAgentYamlTitle")}
      width={760}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={busy} onClick={onClose}>
          {t("cancel")}
        </Button>,
        <Button
          key="validate"
          loading={busy}
          disabled={writeLocked || !yaml.trim()}
          onClick={() => void validate()}
        >
          {t("validateConfig")}
        </Button>,
        <Button
          key="import"
          type="primary"
          loading={busy}
          disabled={writeLocked || !validation?.valid}
          onClick={() => void confirmImport()}
        >
          {t("importAsDraft")}
        </Button>,
      ]}
    >
      <Space orientation="vertical" style={{ width: "100%" }}>
        <label className="agent-field">
          <span>{t("importTarget")}</span>
          <select
            aria-label={t("importTarget")}
            value={definitionId}
            onChange={(event) => {
              inputVersion.current += 1;
              setDefinitionId(event.target.value);
              setValidation(undefined);
            }}
          >
            <option value="">{t("newAgent")}</option>
            {items.map(({ definition, revision }) => (
              <option key={definition.id} value={definition.id}>
                {t("appendToPrefix")}
                {revision?.displayName ?? (t === zh ? definition.id : t("agentNameUnavailable"))}
                {t === zh ? `（${definition.id}）` : null}
              </option>
            ))}
          </select>
        </label>
        <label className="agent-field">
          <span>{t("uploadYamlFile")}</span>
          <input
            type="file"
            accept=".yaml,.yml,application/yaml,text/yaml"
            onChange={async (event) => {
              const file = event.currentTarget.files?.[0];
              if (file) changeYaml(await file.text());
            }}
          />
        </label>
        <Input.TextArea
          aria-label={t("agentYamlConfig")}
          rows={14}
          value={yaml}
          onChange={(event) => changeYaml(event.target.value)}
          placeholder={t("agentYamlPlaceholder")}
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("importNoCredentials")}
        </Typography.Text>
        {validation?.valid && <Alert type="success" showIcon title={t("configValidCanImport")} />}
        {validation && !validation.valid && (
          <Alert
            type="error"
            showIcon
            title={t("configCheckNotPassed")}
            description={
              <ul>
                {validation.errors?.map((item) => (
                  <li key={`${item.path}-${item.code}-${item.message}`}>
                    <code>{item.path}</code> · {operationDetail(item.message, item.code, t)}
                  </li>
                ))}
              </ul>
            }
          />
        )}
        {error && <Alert type="error" showIcon title={error} />}
      </Space>
    </Modal>
  );
}

function CreateAgent({
  api,
  session,
  access,
  permissionScope,
  writeLocked,
  reconnectingBanner,
  verifyCanManageAfterCreate,
  defaultHarnessPrompt,
  defaultModelSummary,
  platformMemoryEnabled,
  builtinToolLimit,
  sandboxBrowserStatus,
  pinnedModelOptions,
  pinnedModelCatalog,
  webToolsConfiguration,
  onOpenWebTools,
  externalToolOptions,
  skillOptions,
  skillApi,
  onSkillPublished,
  onOpenSandboxSettings,
  configurationLinks,
  playgroundRunApi,
  playgroundStartRun = startPlaygroundRun,
  onOpenRun,
  onOpen,
  onBack,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly session: string;
  readonly access: AgentAccess;
  readonly permissionScope: string;
  readonly writeLocked: boolean;
  readonly reconnectingBanner?: React.ReactNode;
  readonly verifyCanManageAfterCreate: () => Promise<boolean>;
  readonly defaultHarnessPrompt: string;
  readonly defaultModelSummary?: string | undefined;
  readonly platformMemoryEnabled?: boolean | undefined;
  readonly builtinToolLimit: readonly string[];
  readonly sandboxBrowserStatus?: AdminAgentDefinitionList["sandboxBrowserStatus"] | undefined;
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly pinnedModelCatalog?: readonly PinnedModelCatalogEntry[] | undefined;
  readonly webToolsConfiguration?: WebToolsConfiguration | undefined;
  readonly onOpenWebTools?: (() => void) | undefined;
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly skillApi?: SkillAdminApiContract | undefined;
  readonly onSkillPublished?: (() => void) | undefined;
  readonly onOpenSandboxSettings?: (() => void) | undefined;
  readonly configurationLinks?: AgentConfigurationLinks | undefined;
  readonly playgroundRunApi?: RunExplorerApiContract | undefined;
  readonly playgroundStartRun?: typeof startPlaygroundRun | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
  readonly onOpen: (id: string) => void;
  readonly onBack: () => void;
}) {
  const { t } = useAdminCopy();
  const { message } = App.useApp();
  const shell = useContext(AgentWorkspaceShellContext);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      access.setDraftDirty(false);
    };
  }, [access]);

  const [id] = useState(() => `agent_${crypto.randomUUID()}`);
  const [nextRevisionId, setNextRevisionId] = useState(revisionId);
  const [baseWorkspace, setBaseWorkspace] = useState<AgentDraftWorkspace>(() =>
    createAgentDraftWorkspace(EMPTY_AGENT_CONTENT, defaultHarnessPrompt),
  );
  const [workspace, setWorkspace] = useState<AgentDraftWorkspace>(() => baseWorkspace);
  const [createdState, setCreatedState] = useState<{
    readonly definitionId: string;
    readonly revisionId: string;
    readonly revisionNumber: number;
    readonly generation: number;
  }>();
  const [activePanel, setActivePanel] = useState<ConfigPanelKey | null>(null);
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  const [chatExpanded, setChatExpanded] = useState(false);
  const [narrowChatOpen, setNarrowChatOpen] = useState(false);
  const [mocksJson, setMocksJson] = useState("");
  const [pendingLeave, setPendingLeave] = useState<
    { readonly proceed: () => void; readonly cancel?: (() => void) | undefined } | undefined
  >();

  const isDirty = isAgentDraftWorkspaceDirty(workspace, baseWorkspace);
  useEffect(() => {
    access.setDraftDirty(isDirty);
  }, [access, isDirty]);

  const guardLeave = useCallback(
    (proceed: () => void, cancel?: () => void) => {
      if (isDirty) {
        setPendingLeave({ proceed, cancel });
        return true;
      }
      proceed();
      return false;
    },
    [isDirty],
  );

  useEffect(() => {
    shell.registerLeaveGuard?.(isDirty ? guardLeave : null);
    return () => shell.registerLeaveGuard?.(null);
  }, [guardLeave, isDirty, shell]);

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  const validation = useMemo(
    () =>
      validateAgentWorkspaceForSave(
        workspace,
        {
          builtinToolLimit,
          pinnedModelOptions,
          externalToolOptions,
          skillOptions: skillOptions as readonly SkillOptionWithOptionalLabels[],
          availabilityKnown: true,
        },
        t,
      ),
    [builtinToolLimit, externalToolOptions, pinnedModelOptions, skillOptions, t, workspace],
  );

  const mockTools = useMemo(
    () => buildPlaygroundMockTools(workspace.content.tools, externalToolOptions),
    [externalToolOptions, workspace.content.tools],
  );
  const { mocksValid, missingMockCount } = useMemo(() => {
    const trimmed = mocksJson.trim();
    if (mockTools.length === 0 || trimmed === "") {
      return { mocksValid: true, missingMockCount: mockTools.length };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { mocksValid: false, missingMockCount: mockTools.length };
      }
      const missing = mockTools.filter(({ key }) => !Object.hasOwn(parsed, key)).length;
      return { mocksValid: true, missingMockCount: missing };
    } catch {
      return { mocksValid: false, missingMockCount: mockTools.length };
    }
  }, [mockTools, mocksJson]);

  const saveMutation = useMutation({
    mutationKey: agentSessionKey(session, "create-agent", id),
    networkMode: "always",
    gcTime: 0,
    mutationFn: async ({
      submittedWorkspace,
      payload,
      notes,
      navigateAfter,
    }: {
      readonly submittedWorkspace: AgentDraftWorkspace;
      readonly payload: AgentRevisionContentDto;
      readonly notes: string;
      readonly navigateAfter: boolean;
    }): Promise<PlaygroundSendResolution> => {
      const savedBase: AgentDraftWorkspace = { ...submittedWorkspace, versionNotes: "" };
      if (createdState) {
        const saved = await access.write(permissionScope, "draft", () =>
          api.saveAgentRevision(createdState.definitionId, {
            content: payload,
            ...(notes.trim() ? { versionNotes: notes } : {}),
            expectedGeneration: createdState.generation,
            revisionId: nextRevisionId,
          }),
        );
        if (mountedRef.current) {
          // 保存返回只推进基线、版本号和 generation，不整份替换用户请求期间继续修改的输入。
          setBaseWorkspace(savedBase);
          setWorkspace((prev) =>
            prev.versionNotes === submittedWorkspace.versionNotes
              ? { ...prev, versionNotes: "" }
              : prev,
          );
          setNextRevisionId(revisionId());
          setCreatedState((prev) =>
            prev
              ? {
                  ...prev,
                  revisionId: saved.id,
                  revisionNumber: saved.revision,
                  generation: prev.generation + 1,
                }
              : prev,
          );
        }
        return {
          definitionId: createdState.definitionId,
          revisionId: saved.id,
          revisionNumber: saved.revision,
          revisionKind: "draft",
          autoSaved: !navigateAfter,
        };
      }
      const result = await access.write(
        permissionScope,
        "draft",
        () => {
          if (!mountedRef.current) throw new Error(t("leftNewAgentPage"));
          return api.createAgentDefinition({
            id,
            revisionId: nextRevisionId,
            expectedGeneration: 0,
            content: payload,
            ...(notes.trim() ? { versionNotes: notes } : {}),
          });
        },
        async (res) => {
          if (!navigateAfter) return;
          if (
            mountedRef.current &&
            (await verifyCanManageAfterCreate()) &&
            mountedRef.current &&
            access.isConfirmed(permissionScope)
          ) {
            access.setDraftDirty(false);
            shell.registerLeaveGuard?.(null);
            onOpen(res.definition.id);
          }
        },
      );
      if (mountedRef.current && !navigateAfter) {
        // 首次自动保存同样只更新基线、版本号和 generation，保留请求期间继续输入的内容。
        setBaseWorkspace(savedBase);
        setWorkspace((prev) =>
          prev.versionNotes === submittedWorkspace.versionNotes
            ? { ...prev, versionNotes: "" }
            : prev,
        );
        setNextRevisionId(revisionId());
        setCreatedState({
          definitionId: result.definition.id,
          revisionId: result.revision.id,
          revisionNumber: result.revision.revision,
          generation: result.definition.generation,
        });
      }
      return {
        definitionId: result.definition.id,
        revisionId: result.revision.id,
        revisionNumber: result.revision.revision,
        revisionKind: "draft",
        autoSaved: !navigateAfter,
      };
    },
  });

  const handleSave = useCallback(() => {
    if (writeLocked || saveMutation.isPending) return;
    setShowValidationErrors(true);
    if (!validation.payload) {
      if (validation.blockingError) void message.error?.(validation.blockingError);
      return;
    }
    void saveMutation
      .mutateAsync({
        submittedWorkspace: workspace,
        payload: validation.payload,
        notes: workspace.versionNotes,
        navigateAfter: !createdState,
      })
      .then((res) => {
        void message.success?.(t("savedDraftToast", res.revisionNumber));
      })
      .catch((reason: unknown) => {
        if (!isWriteDiscarded(reason)) void message.error?.(displayError(reason, t));
      });
  }, [createdState, message, saveMutation, t, validation, workspace, writeLocked]);

  const handleBeforeSend = useCallback(async (): Promise<PlaygroundSendResolution> => {
    if (createdState && !isDirty) {
      return {
        definitionId: createdState.definitionId,
        revisionId: createdState.revisionId,
        revisionNumber: createdState.revisionNumber,
        revisionKind: "draft",
        autoSaved: false,
      };
    }
    setShowValidationErrors(true);
    if (!validation.payload) {
      throw new Error(validation.blockingError ?? t("draftSaveError"));
    }
    const res = await saveMutation.mutateAsync({
      submittedWorkspace: workspace,
      payload: validation.payload,
      notes: workspace.versionNotes,
      navigateAfter: false,
    });
    void message.success?.(t("autoSavedDraftToast", res.revisionNumber));
    return res;
  }, [createdState, isDirty, message, saveMutation, t, validation, workspace]);

  const guarded = (fn: (() => void) | undefined) => (fn ? () => guardLeave(fn) : undefined);

  return (
    <div className="agent-workspace">
      <AgentWorkspaceTopbar
        agentName={workspace.content.displayName}
        creating={!createdState}
        readOnly={false}
        isDirty={isDirty}
        saving={saveMutation.isPending}
        saveDisabled={
          writeLocked ||
          Boolean(validation.blockingError && validation.missingRequiredFields.length === 0)
        }
        saveDisabledTitle={
          validation.missingRequiredFields.length === 0 ? validation.blockingError : undefined
        }
        hasSavedVersion={Boolean(createdState)}
        activeTab="config"
        narrowChatOpen={narrowChatOpen}
        showPlaygroundToggle={Boolean(playgroundRunApi)}
        versionNotes={workspace.versionNotes}
        onChangeVersionNotes={(notes) => setWorkspace((prev) => ({ ...prev, versionNotes: notes }))}
        onBack={() => guardLeave(onBack)}
        onSelectTab={() => undefined}
        onToggleNarrowChat={setNarrowChatOpen}
        onSave={handleSave}
        publishButton={
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            disabled={!createdState || isDirty}
            onClick={() => {
              if (createdState) onOpen(createdState.definitionId);
            }}
          >
            {createdState ? t("publishVersionN", createdState.revisionNumber) : t("publish")}
          </button>
        }
      />
      {reconnectingBanner && <div className="agent-workspace-banner">{reconnectingBanner}</div>}

      <div
        className={`agent-split${chatExpanded ? " is-chat-expanded" : ""}${narrowChatOpen ? " is-narrow-chat" : ""}`}
      >
        <AgentConfigPanel
          workspace={workspace}
          onChangeWorkspace={setWorkspace}
          readOnly={false}
          showValidationErrors={showValidationErrors}
          defaultHarnessPrompt={defaultHarnessPrompt}
          defaultModelSummary={defaultModelSummary}
          platformMemoryEnabled={platformMemoryEnabled}
          builtinToolLimit={builtinToolLimit}
          sandboxBrowserStatus={sandboxBrowserStatus}
          pinnedModelOptions={pinnedModelOptions}
          pinnedModelCatalog={pinnedModelCatalog}
          webToolsConfiguration={webToolsConfiguration}
          externalToolOptions={externalToolOptions}
          skillOptions={skillOptions}
          skillApi={skillApi}
          onOpenWebTools={guarded(onOpenWebTools)}
          onOpenSandboxSettings={guarded(onOpenSandboxSettings)}
          configurationLinks={{
            memory: guarded(configurationLinks?.memory),
            models: guarded(configurationLinks?.models),
            runtime: guarded(configurationLinks?.runtime),
            externalTools: guarded(configurationLinks?.externalTools),
            skills: guarded(configurationLinks?.skills),
          }}
          onSkillPublished={onSkillPublished}
          activePanel={activePanel}
          onOpenPanel={setActivePanel}
          mocksJson={mocksJson}
          onChangeMocksJson={setMocksJson}
          mockTools={mockTools}
          mocksValid={mocksValid}
        />

        {playgroundRunApi && (
          <AgentPlaygroundPanel
            agentName={workspace.content.displayName}
            welcomeMessage={workspace.content.welcomeMessage ?? ""}
            suggestedQuestions={workspace.questionItems.map((i) => i.text.trim()).filter(Boolean)}
            missingRequiredFields={validation.missingRequiredFields}
            readOnly={false}
            creating={!createdState}
            isDirty={isDirty}
            targetRevisionNumber={createdState?.revisionNumber}
            targetRevisionKind="draft"
            nextDraftRevisionNumber={(createdState?.revisionNumber ?? 0) + 1}
            mockTools={mockTools}
            mocksJson={mocksJson}
            mocksValid={mocksValid}
            missingMockCount={missingMockCount}
            disabled={writeLocked}
            expanded={chatExpanded}
            runApi={playgroundRunApi}
            startRun={(input, key) =>
              access.write(permissionScope, "evaluation", () => playgroundStartRun(input, key))
            }
            onToggleExpand={() => setChatExpanded((v) => !v)}
            onOpenMocks={() => setActivePanel("mocks")}
            onBeforeSend={handleBeforeSend}
            onOpenRun={
              onOpenRun
                ? (tenantId, runId) => guardLeave(() => onOpenRun(tenantId, runId))
                : undefined
            }
          />
        )}
      </div>

      {pendingLeave && (
        <Modal
          open
          title={t("discardLeaveTitle")}
          okText={t("discardAndLeave")}
          cancelText={t("keepEditing")}
          okButtonProps={{ danger: true }}
          onCancel={() => {
            const cancel = pendingLeave.cancel;
            setPendingLeave(undefined);
            cancel?.();
          }}
          onOk={() => {
            const proceed = pendingLeave.proceed;
            setPendingLeave(undefined);
            access.setDraftDirty(false);
            shell.registerLeaveGuard?.(null);
            proceed();
          }}
        >
          <p>{t("discardLeaveBody")}</p>
        </Modal>
      )}
    </div>
  );
}

type RevokeWork = {
  readonly revisionId: string;
  readonly revision: number;
  readonly generation: number;
  readonly current: boolean;
};

function AgentHistory({
  api,
  session,
  access,
  permissionScope,
  reconnectingBanner,
  id,
  initialTab,
  initialRevisionId,
  initialOpenRestore,
  cliPublication,
  canManage,
  defaultHarnessPrompt,
  defaultModelSummary,
  platformMemoryEnabled,
  builtinToolLimit,
  sandboxBrowserStatus,
  pinnedModelOptions,
  pinnedModelCatalog,
  webToolsConfiguration,
  onOpenWebTools,
  externalToolOptions,
  skillOptions,
  skillApi,
  onSkillPublished,
  evaluationRedesignApi,
  userAppSettings,
  onUpdateUserApp,
  onOpenUserAppSettings,
  onOpenSandboxSettings,
  configurationLinks,
  listItems,
  onRevalidatePermissions,
  onBack,
  playgroundRunApi,
  playgroundStartRun = startPlaygroundRun,
  onOpenApiKeys,
  apiExample,
  onOpenSuite,
  onOpenSuiteRecords,
  onOpenRun,
  evaluationNav,
  runsNav,
  onTabChange,
}: {
  readonly evaluationNav?: EvaluationNav | undefined;
  readonly runsNav?: AgentRunsNav | undefined;
  readonly onTabChange?: ((tab: WorkspaceTabKey) => void) | undefined;
  readonly api: AgentDefinitionApiContract;
  readonly session: string;
  readonly access: AgentAccess;
  readonly permissionScope: string;
  readonly reconnectingBanner?: React.ReactNode;
  readonly id: string;
  readonly initialTab?: AgentDetailLinkTab | undefined;
  readonly initialRevisionId?: string | undefined;
  readonly initialOpenRestore?: boolean | undefined;
  readonly cliPublication?: { id: string; close(): void } | undefined;
  readonly canManage: boolean;
  readonly defaultHarnessPrompt: string;
  readonly defaultModelSummary?: string | undefined;
  readonly platformMemoryEnabled?: boolean | undefined;
  readonly builtinToolLimit: readonly string[];
  readonly sandboxBrowserStatus?: AdminAgentDefinitionList["sandboxBrowserStatus"] | undefined;
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly pinnedModelCatalog?: readonly PinnedModelCatalogEntry[] | undefined;
  readonly webToolsConfiguration?: WebToolsConfiguration | undefined;
  readonly onOpenWebTools?: (() => void) | undefined;
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly skillApi?: SkillAdminApiContract | undefined;
  readonly onSkillPublished?: (() => void) | undefined;
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly onUpdateUserApp?:
    | ((input: UpdateUserAppSettingsInput) => Promise<UserAppSettingsDto>)
    | undefined;
  readonly onOpenUserAppSettings?: (() => void) | undefined;
  readonly onOpenSandboxSettings?: (() => void) | undefined;
  readonly configurationLinks?: AgentConfigurationLinks | undefined;
  readonly listItems?: Readonly<AdminAgentDefinitionList["items"]> | undefined;
  readonly onRevalidatePermissions: () => Promise<unknown>;
  readonly onBack: () => void;
  readonly playgroundRunApi?: RunExplorerApiContract | undefined;
  readonly playgroundStartRun?: typeof startPlaygroundRun | undefined;
  readonly onOpenApiKeys?: (() => void) | undefined;
  readonly apiExample?: AgentApiExample | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenSuiteRecords?: ((suiteId: string) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const { message } = App.useApp();
  const shell = useContext(AgentWorkspaceShellContext);
  const client = useQueryClient();
  const accessState = useSyncExternalStore(access.subscribe, access.getSnapshot);
  const { checkingDraft: hideDraftForRevalidation, draftDirty: isDraftDirty } = accessState;
  const writeLocked = Boolean(agentWriteLock(accessState, "draft", t));
  const baselineLockReason = agentWriteLock(accessState, "baseline", t);
  const baselineLocked = Boolean(baselineLockReason);
  const mountedRef = useRef(true);
  const [historyOwner] = useState(() => Symbol());
  const [historyRecovery] = useState(() => new AgentReadRecovery());
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      access.cancelDownloads();
      access.setDraftDirty(false);
      access.setHistoryReadState(historyOwner);
    };
  }, [access, historyOwner]);

  const read = <T,>(request: () => Promise<T>) => access.read(permissionScope, request);
  const readEvaluation = <T,>(request: () => Promise<T>) =>
    access.read(permissionScope, request, undefined, { revokeOnAuthDenied: false });
  const historyQueryKey = historyKey(session, id, permissionScope);
  const history = useQuery({
    queryKey: historyQueryKey,
    queryFn: ({ signal }) =>
      access.read(
        permissionScope,
        () => {
          if (mountedRef.current) access.setHistoryReadState(historyOwner, "pending");
          return historyRecovery.run(signal, (readSignal) =>
            api.listAgentRevisions(id, readSignal),
          );
        },
        () => {
          if (mountedRef.current && !signal.aborted)
            access.setHistoryReadState(historyOwner, "disconnected");
        },
      ),
    enabled: id !== "",
    networkMode: "always",
    refetchInterval: () => historyRecovery.interval(),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  useLayoutEffect(() => {
    const state = client.getQueryState(historyQueryKey);
    if (
      history.isSuccess &&
      state?.status === "success" &&
      state.fetchStatus === "idle" &&
      state.data === history.data
    ) {
      access.setHistoryReadState(historyOwner);
    }
  });

  const [activeTab, setActiveTab] = useState<WorkspaceTabKey>(() => resolveDetailTab(initialTab));
  const [viewingRevisionId, setViewingRevisionId] = useState<string | undefined>(initialRevisionId);
  const [deliverySelectedId, setDeliverySelectedId] = useState<string | undefined>(
    initialRevisionId,
  );
  const [previousLink, setPreviousLink] = useState({ initialTab, initialRevisionId });
  if (
    previousLink.initialTab !== initialTab ||
    previousLink.initialRevisionId !== initialRevisionId
  ) {
    setPreviousLink({ initialTab, initialRevisionId });
    if (previousLink.initialTab !== initialTab) setActiveTab(resolveDetailTab(initialTab));
    // 只换页签时保留正在查看的版本。
    if (previousLink.initialRevisionId !== initialRevisionId) {
      setViewingRevisionId(initialRevisionId);
      setDeliverySelectedId(initialRevisionId);
    }
  }
  const selectTab = (tab: WorkspaceTabKey) => {
    setActiveTab(tab);
    onTabChange?.(tab);
  };

  const [localView, setLocalView] = useState<EvaluationView>({});
  const evaluationView = evaluationNav?.view ?? localView;
  const setEvaluationView = evaluationNav?.onView ?? setLocalView;
  const [comparison, setComparison] = useState<string>();
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [expandedDraftGroups, setExpandedDraftGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [rebindOpen, setRebindOpen] = useState(false);
  const [rebindBusy, setRebindBusy] = useState(false);
  const [rebindError, setRebindError] = useAdminNotice();
  const [activePanel, setActivePanel] = useState<ConfigPanelKey | null>(
    initialTab === "tools" ? "builtin" : null,
  );
  const [chatExpanded, setChatExpanded] = useState(false);
  const [narrowChatOpen, setNarrowChatOpen] = useState(false);
  const [mocksJson, setMocksJson] = useState("");
  const [showValidationErrors, setShowValidationErrors] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [cliActions, setCliActions] = useState<readonly AgentCliMenuAction[]>([]);

  // 可编辑工作区状态（统一合并查看与编辑；基线绑定到某版本内容及其 generation）
  const [draftWorkspace, setDraftWorkspace] = useState<AgentDraftWorkspace>();
  const draftWorkspaceRef = useRef<AgentDraftWorkspace | undefined>(undefined);
  draftWorkspaceRef.current = draftWorkspace;
  const [draftBaseWorkspace, setDraftBaseWorkspace] = useState<AgentDraftWorkspace>();
  const [draftSeedRevisionId, setDraftSeedRevisionId] = useState<string>();
  const [draftSeedGeneration, setDraftSeedGeneration] = useState<number>();
  const [nextSaveRevisionId, setNextSaveRevisionId] = useState(revisionId);
  const [pendingLeave, setPendingLeave] = useState<
    | {
        readonly kind: "leave" | "refresh";
        readonly proceed: () => void;
        readonly cancel?: (() => void) | undefined;
      }
    | undefined
  >();

  const [revokeWork, setRevokeWork] = useState<RevokeWork>();
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const autoOpenedRestoreRef = useRef(false);
  const [reason, setReason] = useState("");
  const [publishTarget, setPublishTarget] = useState<{ revisionId: string; generation: number }>();
  const [publishedSuccess, setPublishedSuccess] = useState<{
    readonly revision?: number | undefined;
    readonly kind?: "published" | "restored" | undefined;
  }>();
  const [copiedWorkbenchLink, setCopiedWorkbenchLink] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);
  const reasonId = useId();
  const [notice, setNotice] = useAdminNotice();
  const [transferError, setTransferError] = useAdminNotice();
  const mutation = useMutation({
    mutationKey: agentSessionKey(session, "mutation", id),
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (write: () => Promise<unknown>) => write(),
  });

  const rawItems = (history.data?.items ?? []) as readonly RevisionSummaryItem[];
  const items = useMemo(
    () => (canManage ? rawItems : rawItems.filter((item) => item.status !== "draft")),
    [canManage, rawItems],
  );
  const definition = history.data?.definition;
  useEffect(() => {
    if (
      !initialOpenRestore ||
      autoOpenedRestoreRef.current ||
      !canManage ||
      definition?.status !== "revoked"
    ) {
      return;
    }
    autoOpenedRestoreRef.current = true;
    setRestoreOpen(true);
  }, [canManage, definition?.status, initialOpenRestore]);

  useEffect(() => {
    if (restoreOpen && definition && definition.status !== "revoked") {
      setRestoreOpen(false);
    }
  }, [definition, restoreOpen]);

  const currentSummary = findOnlineRevision(definition, items);
  const onlineRevisionId = currentSummary?.id;
  const currentPublishedRevision = currentSummary?.revision;
  const latestDraft = canManage
    ? items.find(
        (item) =>
          item.status === "draft" &&
          (currentPublishedRevision === undefined || item.revision > currentPublishedRevision),
      )
    : undefined;
  const supersededDrafts = useMemo(
    () =>
      canManage ? items.filter((item) => isSupersededDraft(item, currentPublishedRevision)) : [],
    [canManage, currentPublishedRevision, items],
  );
  const revisionMap = useMemo(() => buildRevisionLabelMap(items), [items]);
  const isRevoked = definition?.status === "revoked";

  // 缺省编辑对象：有待发布草稿时编辑该草稿；无草稿时以线上版（或最新版）为基线直接可编辑。
  const defaultEditableRevisionId =
    latestDraft?.id ??
    (definition?.currentRevisionId && items.some((item) => item.id === definition.currentRevisionId)
      ? definition.currentRevisionId
      : undefined) ??
    items[0]?.id;

  const validViewingId =
    viewingRevisionId && items.some((item) => item.id === viewingRevisionId)
      ? viewingRevisionId
      : undefined;
  // 显式选择看非默认可编辑版本（如线上版/旧版），或无管理权限，或已撤销时，为只读态。
  const isViewingSpecificVersion =
    validViewingId !== undefined && validViewingId !== defaultEditableRevisionId;
  const isReadOnly = !canManage || isRevoked || isViewingSpecificVersion;

  const configRevisionId = validViewingId ?? defaultEditableRevisionId;
  const deliveryRevisionId =
    (deliverySelectedId && items.some((item) => item.id === deliverySelectedId)
      ? deliverySelectedId
      : undefined) ??
    latestDraft?.id ??
    defaultEditableRevisionId;
  const activeRevisionId = activeTab === "delivery" ? deliveryRevisionId : configRevisionId;

  const readRevision = (revId: string) =>
    access.read(
      permissionScope,
      () => api.readAgentRevision(id, revId),
      (error) => {
        if (
          mountedRef.current &&
          isNotFoundError(error) &&
          items.some((item) => item.id === revId && item.status === "draft") &&
          access.requireDraftReview(permissionScope)
        ) {
          void onRevalidatePermissions();
        }
      },
    );

  const active = useAgentRevision(readRevision, session, permissionScope, id, activeRevisionId);
  const defaultComparison = items.some(
    (item) => item.id === deliveryRevisionId && item.status === "draft",
  )
    ? onlineRevisionId
    : undefined;
  const comparisonId = comparison ?? defaultComparison;
  const safeComparison = items.some((item) => item.id === comparisonId) ? (comparisonId ?? "") : "";
  const compare = useAgentRevision(
    readRevision,
    session,
    permissionScope,
    id,
    activeTab === "delivery" && safeComparison !== deliveryRevisionId
      ? safeComparison || undefined
      : undefined,
  );

  const allowDraftDisplay = canManage && !hideDraftForRevalidation;
  const safeActiveData =
    !isNotFoundError(active.error) &&
    active.data &&
    (allowDraftDisplay || active.data.status !== "draft")
      ? active.data
      : undefined;
  const safeCompareData =
    compare.isSuccess && compare.data && (allowDraftDisplay || compare.data.status !== "draft")
      ? compare.data
      : undefined;

  // 保存后的版本列表读取失败时，列表还停在旧版本；工作区比它新，不能拿旧版本回填。
  const draftAheadOfHistory =
    draftSeedRevisionId !== undefined && !items.some((item) => item.id === draftSeedRevisionId);

  // 同步当前加载的版本到工作区（未编辑脏稿时随当前版本刷新基线与 generation；脏稿期间冻结基线 generation，绝不拿旧内容配新 generation 去存）
  useLayoutEffect(() => {
    if (!safeActiveData || safeActiveData.id !== configRevisionId) return;
    if (draftSeedRevisionId === safeActiveData.id && draftWorkspace !== undefined) {
      if (!isDraftDirty && definition) {
        setDraftSeedGeneration(definition.generation);
      }
      return;
    }
    if (!isReadOnly && (isDraftDirty || draftAheadOfHistory)) return;
    const next = createAgentDraftWorkspace(safeActiveData.content, defaultHarnessPrompt);
    draftWorkspaceRef.current = next;
    setDraftWorkspace(next);
    setDraftBaseWorkspace(next);
    setDraftSeedRevisionId(safeActiveData.id);
    setDraftSeedGeneration(definition?.generation);
    access.setDraftDirty(false);
  }, [
    access,
    configRevisionId,
    defaultHarnessPrompt,
    definition,
    draftAheadOfHistory,
    draftSeedRevisionId,
    draftWorkspace,
    isDraftDirty,
    isReadOnly,
    safeActiveData,
  ]);

  const activeConfigReady = safeActiveData !== undefined && safeActiveData.id === configRevisionId;

  const effectiveWorkspace = useMemo(() => {
    if (isReadOnly) {
      return activeConfigReady
        ? createAgentDraftWorkspace(safeActiveData.content, defaultHarnessPrompt)
        : undefined;
    }
    // 有未保存改动时一直显示自己的那份，他人的新版本由保存时的 generation 冲突拦下。
    return isDraftDirty || draftAheadOfHistory || draftSeedRevisionId === configRevisionId
      ? draftWorkspace
      : undefined;
  }, [
    activeConfigReady,
    configRevisionId,
    defaultHarnessPrompt,
    draftAheadOfHistory,
    draftSeedRevisionId,
    draftWorkspace,
    isDraftDirty,
    isReadOnly,
    safeActiveData,
  ]);

  const configLoading =
    hideDraftForRevalidation ||
    active.isError ||
    effectiveWorkspace === undefined ||
    (!isDraftDirty && !activeConfigReady);

  const changeDraftWorkspace = useCallback(
    (next: AgentDraftWorkspace) => {
      if (isReadOnly || access.getSnapshot().writing || !access.isCurrent(permissionScope)) return;
      draftWorkspaceRef.current = next;
      setDraftWorkspace(next);
      access.setDraftDirty(
        Boolean(draftBaseWorkspace && isAgentDraftWorkspaceDirty(next, draftBaseWorkspace)),
      );
    },
    [access, draftBaseWorkspace, isReadOnly, permissionScope],
  );

  const guardNavigation = useCallback(
    (proceed: () => void, cancel?: () => void) => {
      if (isDraftDirty && !isReadOnly) {
        setPendingLeave({ kind: "leave", proceed, cancel });
        return true;
      }
      proceed();
      return false;
    },
    [isDraftDirty, isReadOnly],
  );

  useEffect(() => {
    shell.registerLeaveGuard?.(isDraftDirty && !isReadOnly ? guardNavigation : null);
    return () => shell.registerLeaveGuard?.(null);
  }, [guardNavigation, isDraftDirty, isReadOnly, shell]);

  useEffect(() => {
    if (!isDraftDirty || isReadOnly) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDraftDirty, isReadOnly]);

  const recentEvalBatches = useAgentRecentEvaluationBatches({
    api: evaluationRedesignApi,
    session,
    definitionId: id,
    read: readEvaluation,
    enabled: canManage && activeTab === "delivery" && latestDraft !== undefined,
  });

  const guardedOpenSuite = onOpenSuite
    ? (suiteId: string) => guardNavigation(() => onOpenSuite(suiteId))
    : undefined;

  const refreshDetail = useCallback(async () => {
    const historyFilter = { queryKey: historyQueryKey };
    await client.cancelQueries(historyFilter);
    await Promise.all([client.invalidateQueries(historyFilter), onRevalidatePermissions()]);
  }, [client, historyQueryKey, onRevalidatePermissions]);

  const reloadLatestVersion = useCallback(
    (onResolved?: () => void) => {
      const applyReload = () => {
        access.setDraftDirty(false);
        draftWorkspaceRef.current = undefined;
        setDraftWorkspace(undefined);
        setDraftBaseWorkspace(undefined);
        setDraftSeedRevisionId(undefined);
        setDraftSeedGeneration(undefined);
        setViewingRevisionId(undefined);
        setShowValidationErrors(false);
        mutation.reset();
        onResolved?.();
        void Promise.all([
          refreshDetail(),
          client.invalidateQueries({ queryKey: revisionKey(session, permissionScope, id) }),
        ]);
      };
      if (isDraftDirty && !isReadOnly) {
        setPendingLeave({ kind: "refresh", proceed: applyReload });
        return;
      }
      applyReload();
    },
    [
      access,
      client,
      id,
      isDraftDirty,
      isReadOnly,
      mutation,
      permissionScope,
      refreshDetail,
      session,
    ],
  );

  const canStartBaselineWrite = () => !access.writeLock(permissionScope, "baseline");

  function publishableHistory(revId: string) {
    const state = client.getQueryState<NonNullable<typeof history.data>>(historyQueryKey);
    if (state?.status !== "success" || !state.data) return undefined;
    const { definition: liveDefinition, items: liveItems } = state.data;
    if (liveDefinition.status === "revoked") return undefined;
    const revision = liveItems.find((item) => item.id === revId);
    const onlineId = findOnlineRevision(liveDefinition, liveItems)?.id;
    return canPublishAgentRevision(revision, onlineId) ? liveDefinition : undefined;
  }

  function requestPublish(revId: string) {
    const liveDefinition = publishableHistory(revId);
    if (!liveDefinition || !canStartBaselineWrite()) return;
    setPublishTarget({ revisionId: revId, generation: liveDefinition.generation });
  }

  function writeBaseline<T>(write: () => Promise<T>) {
    return writeDetail("baseline", write);
  }

  async function writeDetail<T>(kind: "baseline" | "draft", write: () => Promise<T>) {
    const result = await access.write(
      permissionScope,
      kind,
      () => {
        if (!mountedRef.current) throw new Error(t("leftAgentDetails"));
        return write();
      },
      async () => {
        await refreshDetail();
      },
    );
    if (mountedRef.current && access.isCurrent(permissionScope)) {
      void client.invalidateQueries({ queryKey: revisionKey(session, permissionScope, id) });
      void client.invalidateQueries({
        queryKey: agentSessionKey(session, "recent-eval-batches", id),
      });
    }
    return result;
  }

  async function run(
    write: () => Promise<unknown>,
    successMsg: string,
    kind: "baseline" | "draft" = "baseline",
  ) {
    if (access.writeLock(permissionScope, kind)) return;
    setNotice(undefined);
    await mutation.mutateAsync(async () => {
      await writeDetail(kind, write);
      if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
      setRevokeWork(undefined);
      setDeactivateOpen(false);
      setNotice(successMsg);
    });
  }

  const validation = useMemo(() => {
    if (!effectiveWorkspace) {
      return { missingRequiredFields: [], blockingError: undefined, payload: undefined };
    }
    return validateAgentWorkspaceForSave(
      effectiveWorkspace,
      {
        builtinToolLimit,
        pinnedModelOptions,
        externalToolOptions,
        skillOptions: skillOptions as readonly SkillOptionWithOptionalLabels[],
        availabilityKnown: canManage,
      },
      t,
    );
  }, [
    builtinToolLimit,
    canManage,
    effectiveWorkspace,
    externalToolOptions,
    pinnedModelOptions,
    skillOptions,
    t,
  ]);

  const performSaveDraft = useCallback(
    async (auto: boolean): Promise<AgentRevisionDto> => {
      if (!definition || !effectiveWorkspace) {
        throw new Error(t("draftSaveError"));
      }
      setShowValidationErrors(true);
      if (!validation.payload) {
        throw new Error(validation.blockingError ?? t("draftSaveError"));
      }
      const submittedWorkspace = effectiveWorkspace;
      const notes = submittedWorkspace.versionNotes.trim();
      const expectedGeneration =
        draftSeedGeneration ??
        client.getQueryData<AdminAgentRevisionHistory>(historyQueryKey)?.definition.generation ??
        definition.generation;
      const saved = await access.write(
        permissionScope,
        "draft",
        () =>
          api.saveAgentRevision(id, {
            content: validation.payload!,
            ...(notes ? { versionNotes: notes } : {}),
            expectedGeneration,
            revisionId: nextSaveRevisionId,
          }),
        async () => {
          await refreshDetail();
        },
      );
      if (mountedRef.current && access.isCurrent(permissionScope)) {
        // 保存返回只推进基线、版本号和 generation，不整份替换当前输入状态。
        const savedBase: AgentDraftWorkspace = { ...submittedWorkspace, versionNotes: "" };
        const currentWorkspace = draftWorkspaceRef.current;
        const nextWorkspace =
          currentWorkspace && currentWorkspace.versionNotes === submittedWorkspace.versionNotes
            ? { ...currentWorkspace, versionNotes: "" }
            : currentWorkspace;
        setDraftBaseWorkspace(savedBase);
        if (nextWorkspace !== currentWorkspace) {
          draftWorkspaceRef.current = nextWorkspace;
          setDraftWorkspace(nextWorkspace);
        }
        setDraftSeedRevisionId(saved.id);
        setDraftSeedGeneration(expectedGeneration + 1);
        setViewingRevisionId(undefined);
        setDeliverySelectedId(saved.id);
        setNextSaveRevisionId(revisionId());
        access.setDraftDirty(
          nextWorkspace ? isAgentDraftWorkspaceDirty(nextWorkspace, savedBase) : false,
        );
        setShowValidationErrors(false);
        void client.invalidateQueries({ queryKey: revisionKey(session, permissionScope, id) });
        void message.success?.(
          auto ? t("autoSavedDraftToast", saved.revision) : t("savedDraftToast", saved.revision),
        );
      }
      return saved;
    },
    [
      access,
      api,
      client,
      definition,
      draftSeedGeneration,
      effectiveWorkspace,
      historyQueryKey,
      id,
      message,
      nextSaveRevisionId,
      permissionScope,
      refreshDetail,
      session,
      t,
      validation,
    ],
  );

  const handleTopbarSave = useCallback(() => {
    if (isReadOnly || writeLocked || mutation.isPending) return;
    void mutation
      .mutateAsync(() => performSaveDraft(false))
      .catch((reason: unknown) => {
        if (!isWriteDiscarded(reason)) void message.error?.(displayError(reason, t));
      });
  }, [isReadOnly, message, mutation, performSaveDraft, t, writeLocked]);

  const configRevisionInfo = items.find((item) => item.id === configRevisionId);

  const handlePlaygroundBeforeSend = useCallback(async (): Promise<PlaygroundSendResolution> => {
    if (configLoading) throw new Error(t("versionNotRunnable"));
    if (isReadOnly || !isDraftDirty) {
      if (!configRevisionInfo) throw new Error(t("versionNotRunnable"));
      return {
        definitionId: id,
        revisionId: configRevisionInfo.id,
        revisionNumber: configRevisionInfo.revision,
        revisionKind: versionKindFor(configRevisionInfo, onlineRevisionId),
        autoSaved: false,
      };
    }
    const saved = await performSaveDraft(true);
    return {
      definitionId: id,
      revisionId: saved.id,
      revisionNumber: saved.revision,
      revisionKind: "draft",
      autoSaved: true,
    };
  }, [
    configLoading,
    configRevisionInfo,
    id,
    isDraftDirty,
    isReadOnly,
    onlineRevisionId,
    performSaveDraft,
    t,
  ]);

  function exportYaml(targetRevisionId: string) {
    if (!mountedRef.current) return;
    void access
      .download(
        permissionScope,
        (signal) => api.exportAgentConfiguration(id, targetRevisionId, signal),
        (yaml) => {
          triggerBlobDownload(
            new Blob([yaml], { type: "application/yaml" }),
            `${id}-${targetRevisionId}.yaml`,
          );
          setTransferError(undefined);
        },
      )
      .catch((caught: unknown) => {
        setTransferError(errorNotice(caught, adminNotice("exportConfigError")));
      });
  }

  const mockTools = useMemo(
    () =>
      effectiveWorkspace
        ? buildPlaygroundMockTools(effectiveWorkspace.content.tools, externalToolOptions)
        : [],
    [effectiveWorkspace, externalToolOptions],
  );
  const { mocksValid, missingMockCount } = useMemo(() => {
    const trimmed = mocksJson.trim();
    if (mockTools.length === 0 || trimmed === "") {
      return { mocksValid: true, missingMockCount: mockTools.length };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { mocksValid: false, missingMockCount: mockTools.length };
      }
      const missing = mockTools.filter(({ key }) => !Object.hasOwn(parsed, key)).length;
      return { mocksValid: true, missingMockCount: missing };
    } catch {
      return { mocksValid: false, missingMockCount: mockTools.length };
    }
  }, [mockTools, mocksJson]);

  if (history.isError && !history.data)
    return (
      <div className="agent-page agent-page-wide" style={{ padding: 24 }}>
        <div>
          <Button onClick={onBack}>{t("backToList")}</Button>
        </div>
        <Alert
          type="error"
          showIcon
          title={displayError(history.error, t)}
          action={<Button onClick={() => void history.refetch()}>{t("retry")}</Button>}
        />
      </div>
    );
  if (!history.data || !definition) {
    return (
      <div className="agent-workspace-loading">
        <Spin aria-label={t("loadingVersionHistory")} />
      </div>
    );
  }
  const historyReconnecting = history.isError;

  const displayedName =
    effectiveWorkspace?.content.displayName.trim() ||
    currentSummary?.displayName ||
    items[0]?.displayName ||
    t("agentNameUnavailable");
  const revokedCurrentItem =
    isRevoked && definition.currentRevisionId
      ? items.find((item) => item.id === definition.currentRevisionId)
      : undefined;
  const openRestoreModal = () => {
    mutation.reset();
    setPublishedSuccess(undefined);
    setNotice(undefined);
    setRestoreOpen(true);
  };
  const busy = mutation.isPending;
  const nextRevisionNumber = (items[0]?.revision ?? 0) + 1;
  const groupedHistory = groupConsecutiveDrafts(items, currentPublishedRevision);
  const deliverySettings = userAppSettings?.degraded ? undefined : userAppSettings;
  const boundAgentId = deliverySettings?.boundAgentDefinitionId;
  const isBoundToUserApp = definition.id === boundAgentId;
  const isLiveInUserApp =
    isBoundToUserApp && deliverySettings?.enabled === true && definition.status === "published";
  const isBoundButClosed =
    isBoundToUserApp && deliverySettings?.enabled === false && definition.status === "published";
  const currentBoundListItem = listItems?.find((item) => item.definition.id === boundAgentId);
  const currentBoundAgentName =
    deliverySettings?.agent?.displayName ??
    currentBoundListItem?.revision?.displayName ??
    (boundAgentId === USER_APP_FALLBACK_AGENT_ID
      ? t("hooxDefaultAssistant")
      : t("agentNameUnavailable"));
  const currentBoundAgentRevision =
    deliverySettings?.agent?.currentRevision ?? currentBoundListItem?.revision?.revision;
  const copyAppLink = async () => {
    try {
      await navigator.clipboard.writeText(publicUserAppUrl());
      setCopiedWorkbenchLink(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedWorkbenchLink(false), 2200);
    } catch {
      setTransferError(adminNotice("copyError"));
    }
  };

  const latestDraftBatch = latestDraft
    ? recentEvalBatches.batches.find((batch) => batch.target.revisionId === latestDraft.id)
    : undefined;
  const latestDraftInfo = latestDraft
    ? lookupRevisionLabel(revisionMap, id, latestDraft.id)
    : undefined;

  function action(write: () => Promise<unknown>, successMsg: string) {
    void run(write, successMsg).catch(() => undefined);
  }

  const guardedSettings = (open: (() => void) | undefined) =>
    open ? () => guardNavigation(open) : undefined;
  const guardedConfigurationLinks = {
    memory: guardedSettings(configurationLinks?.memory),
    models: guardedSettings(configurationLinks?.models),
    runtime: guardedSettings(configurationLinks?.runtime),
    externalTools: guardedSettings(configurationLinks?.externalTools),
    skills: guardedSettings(configurationLinks?.skills),
  };

  const selectVersionFromMenu = (targetRevisionId: string) => {
    guardNavigation(() => {
      access.setDraftDirty(false);
      setViewingRevisionId(
        targetRevisionId === defaultEditableRevisionId ? undefined : targetRevisionId,
      );
      setDeliverySelectedId(targetRevisionId);
      setDraftSeedRevisionId(undefined);
      setDraftSeedGeneration(undefined);
      selectTab("config");
    });
  };

  const editFromViewedVersion = () => {
    if (!canManage || isRevoked || !safeActiveData) return;
    const seeded = createAgentDraftWorkspace(safeActiveData.content, defaultHarnessPrompt);
    setViewingRevisionId(undefined);
    draftWorkspaceRef.current = seeded;
    setDraftWorkspace(seeded);
    // 基线仍指向当前默认草稿（或空基线），若从旧版克隆编辑，只要与当前默认不同即视作可保存改动
    const differentFromDefault = safeActiveData.id !== defaultEditableRevisionId;
    setDraftBaseWorkspace(
      differentFromDefault ? { ...seeded, versionNotes: "__from_older__" } : seeded,
    );
    setDraftSeedRevisionId(defaultEditableRevisionId);
    setDraftSeedGeneration(definition?.generation);
    access.setDraftDirty(differentFromDefault);
    selectTab("config");
  };

  const viewingRevisionSummary = isViewingSpecificVersion
    ? items.find((item) => item.id === validViewingId)
    : undefined;

  const publishButton = canManage ? (
    isRevoked ? (
      <button
        type="button"
        className="admin-btn admin-btn-primary"
        disabled={baselineLocked}
        title={baselineLockReason}
        onClick={openRestoreModal}
      >
        {t("restoreAgent")}
      </button>
    ) : viewingRevisionSummary ? (
      canPublishAgentRevision(viewingRevisionSummary, onlineRevisionId) ? (
        <button
          type="button"
          className="admin-btn admin-btn-outline"
          disabled={baselineLocked}
          title={baselineLockReason}
          onClick={() => requestPublish(viewingRevisionSummary.id)}
        >
          {t("publishThisVersion")}
        </button>
      ) : null
    ) : (
      <button
        type="button"
        className="admin-btn admin-btn-primary"
        disabled={baselineLocked || !latestDraft}
        title={baselineLockReason}
        onClick={() => {
          if (latestDraft) requestPublish(latestDraft.id);
        }}
      >
        {latestDraft ? t("publishVersionN", latestDraft.revision) : t("publish")}
      </button>
    )
  ) : null;

  const readOnlyBanner = isReadOnly ? (
    <div className="agent-ro-banner">
      <EyeOutlined aria-hidden="true" />
      <span>
        {isRevoked
          ? t("viewingRevokedReadOnly")
          : !canManage
            ? t("viewingReadOnly")
            : viewingRevisionSummary?.id === onlineRevisionId
              ? t("viewingLiveReadOnly")
              : t("viewingOldReadOnly")}
      </span>
      {configRevisionInfo && (
        <VersionBadge
          revision={configRevisionInfo.revision}
          kind={versionKindFor(configRevisionInfo, onlineRevisionId)}
        />
      )}
      {canManage && !isRevoked && (
        <button
          type="button"
          className="admin-btn admin-btn-outline admin-btn-sm agent-ro-edit-btn"
          disabled={writeLocked}
          onClick={editFromViewedVersion}
        >
          {t("editAsNewDraft")}
        </button>
      )}
    </div>
  ) : null;

  return (
    <div className="agent-workspace">
      <AgentWorkspaceTopbar
        agentName={displayedName}
        readOnly={isReadOnly}
        isRevoked={isRevoked}
        isDirty={isDraftDirty && !isReadOnly}
        saving={busy}
        saveDisabled={
          writeLocked ||
          Boolean(validation.blockingError && validation.missingRequiredFields.length === 0)
        }
        saveDisabledTitle={
          validation.missingRequiredFields.length === 0 ? validation.blockingError : undefined
        }
        hasSavedVersion={items.length > 0}
        items={items}
        onlineRevision={currentSummary}
        latestDraft={isRevoked ? undefined : latestDraft}
        viewingRevision={viewingRevisionSummary}
        activeTab={activeTab}
        narrowChatOpen={narrowChatOpen}
        showPlaygroundToggle={canManage && Boolean(playgroundRunApi)}
        versionNotes={effectiveWorkspace?.versionNotes ?? ""}
        onChangeVersionNotes={(notes) => {
          if (!effectiveWorkspace) return;
          changeDraftWorkspace({ ...effectiveWorkspace, versionNotes: notes });
        }}
        onBack={() => guardNavigation(onBack)}
        backOverride={
          activeTab === "runs"
            ? runsNav?.back
            : activeTab !== "verify"
              ? undefined
              : (evaluationNav?.back ??
                (isEvaluationSubview(evaluationView)
                  ? {
                      label: t("evrBackToHistory"),
                      onClick: () => setEvaluationView(evaluationView.list ?? {}),
                    }
                  : undefined))
        }
        onSelectTab={selectTab}
        onToggleNarrowChat={setNarrowChatOpen}
        onSelectVersion={selectVersionFromMenu}
        onOpenAllVersions={() => selectTab("delivery")}
        onSave={handleTopbarSave}
        publishButton={publishButton}
        onCopyId={() => {
          void navigator.clipboard
            .writeText(id)
            .then(() => message.success?.(t("agentIdCopied")))
            .catch(() => message.error?.(t("copyError")));
        }}
        cliActions={cliActions}
        onExportYaml={canManage && safeActiveData ? () => exportYaml(safeActiveData.id) : undefined}
        onImportYaml={canManage && !isRevoked ? () => setImportOpen(true) : undefined}
        onDisableAgent={
          canManage && definition.status === "published"
            ? () => {
                mutation.reset();
                setDeactivateOpen(true);
              }
            : undefined
        }
        extraMoreDisabled={baselineLocked || accessState.status !== "confirmed"}
      />

      {canManage && (api.readAgentCliOwnership || cliPublication) && (
        <AgentCliControls
          api={api}
          id={id}
          generation={definition.generation}
          sessionScope={permissionScope}
          publication={cliPublication}
          writeLocked={baselineLocked}
          liveInUserApp={
            deliverySettings ? isBoundToUserApp && deliverySettings.enabled : undefined
          }
          hideButtons
          onActionsChange={setCliActions}
          onChanged={refreshDetail}
        />
      )}

      {(reconnectingBanner ||
        historyReconnecting ||
        isRevoked ||
        publishedSuccess ||
        notice ||
        transferError ||
        (mutation.isError && !isWriteDiscarded(mutation.error) && !revokeWork)) && (
        <div className="agent-workspace-banners">
          {reconnectingBanner}
          {historyReconnecting && (
            <Alert
              type="warning"
              showIcon
              title={t("reconnectingHistoryStale")}
              action={
                <Button size="small" onClick={() => void history.refetch()}>
                  {t("reconnectNow")}
                </Button>
              }
            />
          )}
          {isRevoked && (
            <Alert
              type="error"
              showIcon
              title={t("agentRevokedNotice")}
              description={t(
                "agentRevokedRestoreHint",
                revokedCurrentItem
                  ? t("versionN", revokedCurrentItem.revision)
                  : t("previousPublishedRevision"),
              )}
            />
          )}
          {publishedSuccess && (
            <section
              className="agent-publish-success-bar"
              role="status"
              aria-label={
                publishedSuccess.kind === "restored"
                  ? t("restoreSuccessAria")
                  : t("publishSuccessAria")
              }
            >
              <div className="agent-publish-success-copy">
                <strong>
                  {publishedSuccess.kind === "restored"
                    ? t(
                        "agentRestoredLive",
                        publishedSuccess.revision
                          ? t("versionN", publishedSuccess.revision)
                          : t("selectedRevision"),
                      )
                    : t(
                        "versionPublishedLive",
                        publishedSuccess.revision
                          ? t("versionN", publishedSuccess.revision)
                          : t("version"),
                      )}
                </strong>
                {publishedSuccess.kind !== "restored" && supersededDrafts.length > 0 && (
                  <span>{t("supersededDraftsCollapsed", supersededDrafts.length)}</span>
                )}
              </div>
            </section>
          )}
          {notice && <Alert type="success" showIcon title={notice} />}
          {transferError && <Alert type="error" showIcon title={transferError} />}
          {mutation.isError && !isWriteDiscarded(mutation.error) && !revokeWork && (
            <Alert
              type="error"
              showIcon
              title={displayError(mutation.error, t)}
              action={<Button onClick={() => reloadLatestVersion()}>{t("refreshVersions")}</Button>}
            />
          )}
        </div>
      )}

      {/* 切页签时保持配置与试跑面板常驻挂载，不清空已开始的试跑对话。 */}
      <div
        className={`agent-split${chatExpanded ? " is-chat-expanded" : ""}${narrowChatOpen ? " is-narrow-chat" : ""}${!canManage || !playgroundRunApi ? " is-single-col" : ""}`}
        role="tabpanel"
        aria-label={t("configuration")}
        hidden={activeTab !== "config"}
      >
        {hideDraftForRevalidation ? (
          <div className="agent-split-cfg">
            <div className="agent-workspace-loading">
              <Spin aria-label={t("reviewingDraftAccess")} />
            </div>
          </div>
        ) : active.isError ? (
          <div className="agent-split-cfg">
            <div className="agent-workspace-banners">
              <Alert type="error" showIcon title={displayError(active.error, t)} />
            </div>
          </div>
        ) : effectiveWorkspace && (isDraftDirty || activeConfigReady) ? (
          <AgentConfigPanel
            workspace={effectiveWorkspace}
            onChangeWorkspace={changeDraftWorkspace}
            readOnly={isReadOnly}
            readOnlyBanner={readOnlyBanner}
            showValidationErrors={showValidationErrors}
            defaultHarnessPrompt={defaultHarnessPrompt}
            defaultModelSummary={defaultModelSummary}
            platformMemoryEnabled={platformMemoryEnabled}
            builtinToolLimit={builtinToolLimit}
            sandboxBrowserStatus={sandboxBrowserStatus}
            pinnedModelOptions={pinnedModelOptions}
            pinnedModelCatalog={pinnedModelCatalog}
            webToolsConfiguration={webToolsConfiguration}
            externalToolOptions={externalToolOptions}
            skillOptions={skillOptions}
            skillApi={skillApi}
            availabilityKnown={canManage}
            onOpenWebTools={guardedSettings(onOpenWebTools)}
            onOpenSandboxSettings={guardedSettings(onOpenSandboxSettings)}
            configurationLinks={guardedConfigurationLinks}
            onSkillPublished={onSkillPublished}
            activePanel={activeTab === "config" ? activePanel : null}
            onOpenPanel={setActivePanel}
            mocksJson={mocksJson}
            onChangeMocksJson={setMocksJson}
            mockTools={mockTools}
            mocksValid={mocksValid}
            initialBrowserEnabled={safeActiveData?.content.browserEnabled}
          />
        ) : (
          <div className="agent-split-cfg">
            <div className="agent-workspace-loading">
              <Spin aria-label={t("loading")} />
            </div>
          </div>
        )}

        {canManage && playgroundRunApi && (
          <AgentPlaygroundPanel
            key={id}
            agentName={effectiveWorkspace?.content.displayName ?? displayedName}
            welcomeMessage={effectiveWorkspace?.content.welcomeMessage ?? ""}
            suggestedQuestions={
              effectiveWorkspace
                ? effectiveWorkspace.questionItems.map((item) => item.text.trim()).filter(Boolean)
                : []
            }
            missingRequiredFields={validation.missingRequiredFields}
            readOnly={isReadOnly}
            creating={false}
            isDirty={isDraftDirty && !isReadOnly}
            targetRevisionNumber={configRevisionInfo?.revision}
            targetRevisionKind={
              configRevisionInfo ? versionKindFor(configRevisionInfo, onlineRevisionId) : "draft"
            }
            nextDraftRevisionNumber={nextRevisionNumber}
            mockTools={mockTools}
            mocksJson={mocksJson}
            mocksValid={mocksValid}
            missingMockCount={missingMockCount}
            disabled={
              writeLocked ||
              historyReconnecting ||
              configLoading ||
              !configRevisionInfo ||
              configRevisionInfo.status === "revoked"
            }
            expanded={chatExpanded}
            runApi={playgroundRunApi}
            startRun={(input, key) =>
              access.write(permissionScope, "evaluation", () => playgroundStartRun(input, key))
            }
            onToggleExpand={() => setChatExpanded((v) => !v)}
            onOpenMocks={() => setActivePanel("mocks")}
            onBeforeSend={handlePlaygroundBeforeSend}
            onRefreshConflict={(onResolved) => reloadLatestVersion(onResolved)}
            onOpenRun={onOpenRun}
          />
        )}
      </div>

      {activeTab === "verify" && (
        <div className="agent-tab-scroll" role="tabpanel" aria-label={t("tabEval")}>
          <div className="agent-tab-page">
            {canManage ? (
              <AgentEvaluationTab
                key={`${session}:${id}`}
                api={evaluationRedesignApi}
                agents={api}
                definitionId={id}
                agentName={displayedName}
                revisions={items}
                onlineRevisionId={onlineRevisionId}
                viewingRevisionId={configRevisionId}
                view={evaluationView}
                onView={setEvaluationView}
                onOpenSuite={(suiteId) => guardedOpenSuite?.(suiteId)}
                onOpenSuiteRecords={(suiteId) => onOpenSuiteRecords?.(suiteId)}
                onOpenAgent={(next, view) => evaluationNav?.onOpenAgent(next, view)}
                onPublish={isRevoked ? undefined : requestPublish}
                onOpenRun={onOpenRun}
              />
            ) : (
              <Alert type="info" showIcon title={t("agentVerificationAdminsOnly")} />
            )}
          </div>
        </div>
      )}

      {activeTab === "runs" && runsNav && (
        <div className="agent-tab-scroll" role="tabpanel" aria-label={t("runsTab")}>
          <div className="agent-tab-page">
            {runsNav.render({ agentName: displayedName, revisions: items, onlineRevisionId })}
          </div>
        </div>
      )}

      {activeTab === "delivery" && (
        <div className="agent-tab-scroll" role="tabpanel" aria-label={t("agentPublishDelivery")}>
          <div className="agent-tab-page">
            {latestDraft && !isRevoked && (
              <section className="agent-draft-banner" aria-label={t("pendingDraftAria")}>
                <div className="agent-draft-banner-copy">
                  <div className="agent-draft-banner-title">
                    <span>{t("pendingDraftLabel")}</span>
                    <VersionBadge revision={latestDraft.revision} kind="draft" />
                    {latestDraftInfo?.versionNotes && (
                      <span className="agent-muted-text">{latestDraftInfo.versionNotes}</span>
                    )}
                  </div>
                  <div className="agent-draft-banner-sub">
                    {t(
                      "createdOn",
                      formatAgentCreator(latestDraft, t),
                      formatTimestamp(latestDraft.createdAt, localeOf(t)),
                    )}
                    {latestDraft.changedSections && latestDraft.changedSections.length > 0
                      ? t(
                          "changedSections",
                          latestDraft.changedSections
                            .map((sec) => sectionLabels(t)[sec])
                            .join(localeOf(t) === "en" ? ", " : "、"),
                        )
                      : ""}
                    {canManage && latestDraftBatch
                      ? latestDraftBatch.passRate === null
                        ? ` · ${t("evaluationNoVerdicts", latestDraftBatch.suiteName)}`
                        : t(
                            "recentEvaluation",
                            latestDraftBatch.suiteName,
                            latestDraftBatch.passedCases,
                            latestDraftBatch.passedCases + latestDraftBatch.failedCases,
                            formatPassRate(latestDraftBatch.passRate),
                          )
                      : ""}
                  </div>
                </div>
                <Space wrap size={8}>
                  <Button
                    size="small"
                    onClick={() => {
                      setDeliverySelectedId(latestDraft.id);
                      setComparison(onlineRevisionId ?? "");
                      document
                        .getElementById("agent-revision-comparison")
                        ?.scrollIntoView?.({ block: "start" });
                    }}
                  >
                    {t("viewDiff")}
                  </Button>
                  {canManage && (
                    <Button size="small" onClick={() => selectTab("verify")}>
                      {t("runEvaluation")}
                    </Button>
                  )}
                </Space>
              </section>
            )}

            <Card title={t("agentDelivery")}>
              <div className="agent-delivery-channels">
                <div
                  className={`user-app-delivery-row${
                    isLiveInUserApp ? " is-active" : isBoundButClosed ? " is-warning" : ""
                  }`}
                >
                  <div className="user-app-delivery-head">
                    <strong>{t("agentDeliverUserApp")}</strong>
                    {definition.status === "published" && !deliverySettings ? (
                      <Tag>{t("statusUnknown")}</Tag>
                    ) : isLiveInUserApp ? (
                      <Tag color="success">{t("inUse")}</Tag>
                    ) : isBoundButClosed ? (
                      <Tag color="warning">{t("connectedOff")}</Tag>
                    ) : definition.status === "published" ? (
                      <Tag>{t("notConnected")}</Tag>
                    ) : isRevoked ? (
                      <Tag color="error">{t("revokedRestoreToConnect")}</Tag>
                    ) : (
                      <Tag>
                        {definition.status === "disabled"
                          ? t("disabledCannotConnect")
                          : t("connectAfterPublish")}
                      </Tag>
                    )}
                  </div>
                  {definition.status === "published" && (
                    <div className="agent-delivery-address">
                      <div className="user-app-delivery-head">
                        <span>{t("agentUserAppAddress")}</span>
                        {deliverySettings && !deliverySettings.enabled && !isBoundButClosed && (
                          <Tag>{t("disabled")}</Tag>
                        )}
                      </div>
                      <code>{publicUserAppUrl()}</code>
                      <Space wrap size={6}>
                        <Button
                          size="small"
                          icon={copiedWorkbenchLink ? <CheckOutlined /> : <CopyOutlined />}
                          onClick={() => void copyAppLink()}
                        >
                          {copiedWorkbenchLink ? t("linkCopied") : t("copyAppLink")}
                        </Button>
                        {deliverySettings?.enabled && (
                          <Button
                            size="small"
                            href={userAppHref()}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {t("openUserAppTrailing")}
                            <ExportOutlined />
                          </Button>
                        )}
                      </Space>
                    </div>
                  )}
                  {isLiveInUserApp ? null : isBoundButClosed ? (
                    <>
                      {onOpenUserAppSettings && (
                        <Button
                          size="small"
                          type="primary"
                          onClick={() => guardNavigation(onOpenUserAppSettings)}
                        >
                          {t("goTurnOnUserApp")}
                        </Button>
                      )}
                    </>
                  ) : definition.status === "published" ? (
                    <>
                      {deliverySettings && (
                        <p>
                          {t("userAppCurrentlyUsingPrefix")}
                          <strong>{currentBoundAgentName}</strong>
                          {currentBoundAgentRevision !== undefined &&
                            t("versionParen", currentBoundAgentRevision)}
                          {t("userAppCurrentlyUsingSuffix")}
                        </p>
                      )}
                      {canManage && deliverySettings && onUpdateUserApp && (
                        <div>
                          <Button
                            size="small"
                            disabled={baselineLocked}
                            onClick={() => {
                              setRebindError(undefined);
                              setRebindOpen(true);
                            }}
                          >
                            {t("setAsUserAppAgent")}
                          </Button>
                        </div>
                      )}
                    </>
                  ) : isRevoked ? (
                    <p>{t("revokedCannotConnect")}</p>
                  ) : (
                    <p>{t("onlyPublishedCanConnect")}</p>
                  )}
                  {definition.status === "published" &&
                    onOpenUserAppSettings &&
                    !isBoundButClosed && (
                      <div>
                        <Button
                          size="small"
                          type="link"
                          onClick={() => guardNavigation(onOpenUserAppSettings)}
                        >
                          {t("viewUserAppSettings")}
                        </Button>
                      </div>
                    )}
                </div>

                <div className="user-app-delivery-row">
                  <div className="user-app-delivery-head">
                    <strong>{t("agentDeliverApi")}</strong>
                    <Tag color={isRevoked ? "error" : "default"}>
                      {definition.status === "published"
                        ? t("published")
                        : isRevoked
                          ? t("revokedNotCallableDot")
                          : t("pendingPublish")}
                    </Tag>
                  </div>
                  {definition.status === "published" ? (
                    <>
                      <p>{t("agentApiSetup")}</p>
                      <Space wrap size={8}>
                        <CopyIdButton value={id} label={t("copyAgentId")} showLabel />
                        {onOpenApiKeys && (
                          <Button size="small" onClick={() => guardNavigation(onOpenApiKeys)}>
                            {t("agentManageApiKeys")}
                          </Button>
                        )}
                      </Space>
                      <pre className="agent-delivery-example">
                        {buildAgentApiExample(apiExample)}
                      </pre>
                      <a
                        href="https://github.com/hooxing/hoox/blob/main/docs/reference/public-api.md"
                        target="_blank"
                        rel="noreferrer"
                      >
                        {t("agentPublicApiGuide")}
                      </a>
                    </>
                  ) : isRevoked ? (
                    <p>{t("revokedNoApiCalls")}</p>
                  ) : (
                    <p>{t("callableAfterPublish")}</p>
                  )}
                </div>
              </div>
            </Card>

            <div className="agent-versions-workspace">
              <Card title={t("versionHistory")}>
                {isDraftDirty && !isReadOnly && (
                  <Alert
                    type="info"
                    showIcon
                    title={t("unsavedDraftBlocksAction")}
                    style={{ marginBottom: 12 }}
                  />
                )}
                <ul className="agent-rev-timeline">
                  {groupedHistory.map((entry) => {
                    if (entry.kind === "superseded-group" || entry.kind === "draft-group") {
                      const isSuperseded = entry.kind === "superseded-group";
                      const isExpanded =
                        expandedDraftGroups.has(entry.key) ||
                        entry.items.some((item) => item.id === deliveryRevisionId);
                      const first = entry.items[0];
                      const last = entry.items[entry.items.length - 1];
                      return (
                        <li
                          key={`fold-${entry.key}`}
                          className={`agent-rev-fold-wrapper${isSuperseded ? " agent-rev-superseded-wrapper" : ""}`}
                        >
                          <button
                            type="button"
                            className={`agent-draft-fold-row${isSuperseded ? " is-superseded" : ""}`}
                            aria-expanded={isExpanded}
                            onClick={() =>
                              setExpandedDraftGroups((previous) => {
                                const next = new Set(previous);
                                if (next.has(entry.key)) next.delete(entry.key);
                                else next.add(entry.key);
                                return next;
                              })
                            }
                          >
                            <span>
                              {t(
                                isSuperseded
                                  ? "collapsedSupersededDrafts"
                                  : "collapsedIntermediateDrafts",
                                entry.items.length,
                                t(
                                  "draftVersionRange",
                                  String(first?.revision ?? ""),
                                  entry.items.length > 1 ? t("versionRangeTo", last?.revision) : "",
                                ),
                              )}
                            </span>
                            <span>{isExpanded ? t("putItAway") : t("expandArrow")}</span>
                          </button>
                          {isExpanded && (
                            <ul className="agent-rev-timeline agent-rev-nested">
                              {entry.items.map((item) => (
                                <RevisionHistoryRow
                                  key={item.id}
                                  item={item}
                                  isCurrent={item.id === onlineRevisionId}
                                  isRevokedCurrent={
                                    isRevoked && item.id === definition.currentRevisionId
                                  }
                                  isSuperseded={isSuperseded}
                                  isSelected={deliveryRevisionId === item.id}
                                  canManage={canManage}
                                  definitionRevoked={isRevoked}
                                  busy={busy}
                                  editLocked={writeLocked}
                                  baselineLocked={baselineLocked}
                                  baselineLockReason={baselineLockReason}
                                  nested
                                  onSelect={() => setDeliverySelectedId(item.id)}
                                  onViewConfig={() => selectVersionFromMenu(item.id)}
                                  onPublish={() => requestPublish(item.id)}
                                  onRevoke={() => {
                                    mutation.reset();
                                    setReason("");
                                    setRevokeWork({
                                      revisionId: item.id,
                                      revision: item.revision,
                                      generation: definition.generation,
                                      current: item.id === definition.currentRevisionId,
                                    });
                                  }}
                                />
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    }

                    const item = entry.item;
                    return (
                      <RevisionHistoryRow
                        key={item.id}
                        item={item}
                        isCurrent={item.id === onlineRevisionId}
                        isRevokedCurrent={isRevoked && item.id === definition.currentRevisionId}
                        isSelected={deliveryRevisionId === item.id}
                        canManage={canManage}
                        definitionRevoked={isRevoked}
                        busy={busy}
                        editLocked={writeLocked}
                        baselineLocked={baselineLocked}
                        baselineLockReason={baselineLockReason}
                        onSelect={() => setDeliverySelectedId(item.id)}
                        onViewConfig={() => selectVersionFromMenu(item.id)}
                        onPublish={() => requestPublish(item.id)}
                        onRevoke={() => {
                          mutation.reset();
                          setReason("");
                          setRevokeWork({
                            revisionId: item.id,
                            revision: item.revision,
                            generation: definition.generation,
                            current: item.id === definition.currentRevisionId,
                          });
                        }}
                      />
                    );
                  })}
                </ul>
              </Card>

              <Card
                id="agent-revision-comparison"
                title={
                  safeActiveData
                    ? t("versionDetailsAndCompare", safeActiveData.revision)
                    : t("versionDetails")
                }
              >
                <div className="agent-diff-toolbar">
                  <div className="agent-diff-pickers">
                    <div className="agent-field agent-inline-picker">
                      <span>{t("currentlyViewing")}</span>
                      <RevisionSelect
                        ariaLabel={t("currentlyViewingVersion")}
                        items={items}
                        definitionId={id}
                        revisionMap={revisionMap}
                        onlineRevisionId={onlineRevisionId}
                        pendingDraftId={latestDraft?.id}
                        value={deliveryRevisionId ?? ""}
                        onChange={(revId) => setDeliverySelectedId(revId)}
                      />
                    </div>
                    {items.length > 1 && (
                      <div className="agent-field agent-inline-picker">
                        <span>{t("compareVersion")}</span>
                        <RevisionSelect
                          ariaLabel={t("compareVersion")}
                          items={items}
                          definitionId={id}
                          revisionMap={revisionMap}
                          onlineRevisionId={onlineRevisionId}
                          pendingDraftId={latestDraft?.id}
                          excludeIds={[deliveryRevisionId]}
                          emptyLabel={t("noComparison")}
                          value={safeComparison === deliveryRevisionId ? "" : safeComparison}
                          onChange={setComparison}
                        />
                      </div>
                    )}
                  </div>
                  <Space wrap size={8}>
                    {safeComparison && safeComparison !== deliveryRevisionId && (
                      <>
                        <label className="agent-only-changed-toggle">
                          <input
                            type="checkbox"
                            checked={onlyChanged}
                            onChange={(event) => setOnlyChanged(event.target.checked)}
                          />
                          <span>{t("diffFieldsOnly")}</span>
                        </label>
                        <Button
                          size="small"
                          onClick={() => {
                            if (!deliveryRevisionId || !safeComparison) return;
                            const prevActive = deliveryRevisionId;
                            setDeliverySelectedId(safeComparison);
                            setComparison(prevActive);
                          }}
                        >
                          {t("swap")}
                        </Button>
                      </>
                    )}
                    {canManage && safeActiveData && (
                      <Button
                        size="small"
                        disabled={accessState.status !== "confirmed"}
                        onClick={() => exportYaml(safeActiveData.id)}
                      >
                        {t("exportVersionYaml")}
                      </Button>
                    )}
                  </Space>
                </div>

                {hideDraftForRevalidation ? (
                  <Spin aria-label={t("reviewingDraftAccess")} />
                ) : active.isError ? (
                  <Alert type="error" showIcon title={displayError(active.error, t)} />
                ) : safeActiveData ? (
                  <div className="agent-diff-body">
                    <section className="agent-notes-banner" aria-label={t("versionNoteFullText")}>
                      <div className="agent-notes-banner-head">
                        <strong>{t("versionNote")}</strong>
                        <Space size={8} wrap>
                          <RevisionLabel
                            revisionId={safeActiveData.id}
                            info={lookupRevisionLabel(revisionMap, id, safeActiveData.id)}
                            fallbackStatus={safeActiveData.status}
                          />
                          <CopyIdButton
                            value={safeActiveData.digest}
                            label={t("copyAgentRevisionDigest")}
                            showLabel
                          />
                        </Space>
                      </div>
                      <pre className="agent-notes-pre">
                        {safeActiveData.versionNotes?.trim()
                          ? safeActiveData.versionNotes
                          : t("noVersionNote")}
                      </pre>
                    </section>
                    <RevisionContent
                      revision={safeActiveData}
                      comparison={safeCompareData}
                      onlyChanged={onlyChanged}
                    />
                  </div>
                ) : (
                  <Spin />
                )}
                {compare.isError && (
                  <Alert type="error" showIcon title={displayError(compare.error, t)} />
                )}
                {compare.isFetching && <Spin aria-label={t("loadingComparisonVersion")} />}
              </Card>
            </div>
          </div>
        </div>
      )}

      {canManage && importOpen && (
        <AgentConfigurationImport
          api={api}
          access={access}
          permissionScope={permissionScope}
          writeLocked={writeLocked}
          items={
            listItems
              ? listItems.some((item) => item.definition.id === definition.id)
                ? listItems.map((item) =>
                    item.definition.id === definition.id ? { ...item, definition } : item,
                  )
                : [{ definition, revision: currentSummary ?? items[0] }, ...listItems]
              : [{ definition, revision: currentSummary ?? items[0] }]
          }
          defaultDefinitionId={id}
          open={importOpen}
          onClose={() => setImportOpen(false)}
          onImported={async (msg) => {
            setImportOpen(false);
            setNotice(msg);
            await refreshDetail();
          }}
        />
      )}

      {pendingLeave && (
        <Modal
          open
          title={
            pendingLeave.kind === "refresh" ? t("discardRefreshTitle") : t("discardLeaveTitle")
          }
          okText={pendingLeave.kind === "refresh" ? t("discardAndRefresh") : t("discardAndLeave")}
          cancelText={t("keepEditing")}
          okButtonProps={{ danger: true }}
          onCancel={() => {
            const cancel = pendingLeave.cancel;
            setPendingLeave(undefined);
            cancel?.();
          }}
          onOk={() => {
            const { kind, proceed } = pendingLeave;
            setPendingLeave(undefined);
            access.setDraftDirty(false);
            shell.registerLeaveGuard?.(null);
            if (kind === "leave" && draftBaseWorkspace) {
              draftWorkspaceRef.current = draftBaseWorkspace;
              setDraftWorkspace(draftBaseWorkspace);
            }
            proceed();
          }}
        >
          <p>{pendingLeave.kind === "refresh" ? t("discardRefreshBody") : t("discardLeaveBody")}</p>
        </Modal>
      )}

      {canManage && deactivateOpen && (
        <Modal
          open
          title={t("confirmDisableAgent", displayedName)}
          okText={t("confirmDisable")}
          cancelText={t("cancel")}
          okButtonProps={{ danger: true, disabled: baselineLocked, title: baselineLockReason }}
          confirmLoading={busy}
          onCancel={() => {
            if (!busy) {
              setDeactivateOpen(false);
              mutation.reset();
            }
          }}
          onOk={() =>
            action(
              () =>
                api.deactivateAgentDefinition(id, {
                  expectedGeneration: definition.generation,
                }),
              t("disabledRunsContinue"),
            )
          }
        >
          <div className="user-app-modal-body">
            {isLiveInUserApp && (
              <Alert
                type="warning"
                showIcon
                title={t("agentUsedByUserApp")}
                description={t("changeUserAppFirst")}
                action={
                  onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setDeactivateOpen(false);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      {t("goToUserAppSettings")}
                    </Button>
                  ) : undefined
                }
              />
            )}
            <p>{t("disableConsequence")}</p>
            {mutation.error && !isWriteDiscarded(mutation.error) && (
              <Alert
                type="error"
                showIcon
                title={displayError(mutation.error, t)}
                action={
                  isBoundToUserAppConflict(mutation.error) && onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setDeactivateOpen(false);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      {t("goToUserAppSettings")}
                    </Button>
                  ) : undefined
                }
              />
            )}
          </div>
        </Modal>
      )}

      {canManage && revokeWork && (
        <Modal
          open
          title={t("confirmRevokeVersion", revokeWork.revision)}
          okText={t("confirmRevoke")}
          cancelText={t("cancel")}
          confirmLoading={busy}
          okButtonProps={{
            danger: true,
            disabled: baselineLocked || !reason.trim() || utf8ByteLength(reason.trim()) > 500,
            title: baselineLockReason,
          }}
          onCancel={() => {
            if (!busy) {
              setRevokeWork(undefined);
              mutation.reset();
            }
          }}
          onOk={() =>
            action(
              () =>
                api.revokeAgentRevision(id, revokeWork.revisionId, {
                  expectedGeneration: revokeWork.generation,
                  reason: reason.trim(),
                }),
              t("versionRevoked"),
            )
          }
        >
          <div className="user-app-modal-body">
            {revokeWork.current && isLiveInUserApp && (
              <Alert
                type="warning"
                showIcon
                title={t("agentUsedByUserApp")}
                description={t("revokeLiveFirstReconnect")}
                action={
                  onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setRevokeWork(undefined);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      {t("goToUserAppSettings")}
                    </Button>
                  ) : undefined
                }
              />
            )}
            <p>{t("revokeIrreversible")}</p>
            {revokeWork.current && <p>{t("revokeCurrentWarning")}</p>}
            <label className="agent-field" htmlFor={reasonId}>
              <span>{t("revokeReason")}</span>
              <Input.TextArea
                id={reasonId}
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <div className="agent-muted-text agent-mono" style={{ marginTop: 4 }}>
              {t("revokeReasonBytes", utf8ByteLength(reason.trim()))}
            </div>
            {mutation.error && !isWriteDiscarded(mutation.error) && (
              <Alert
                type="error"
                showIcon
                title={displayError(mutation.error, t)}
                action={
                  isBoundToUserAppConflict(mutation.error) && onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setRevokeWork(undefined);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      {t("goToUserAppSettings")}
                    </Button>
                  ) : undefined
                }
              />
            )}
          </div>
        </Modal>
      )}

      {canManage && deliverySettings && onUpdateUserApp && (
        <RebindUserAppModal
          open={rebindOpen}
          currentAgentName={currentBoundAgentName}
          currentAgentRevision={currentBoundAgentRevision}
          targetAgentName={displayedName}
          targetAgentRevision={currentPublishedRevision ?? items[0]?.revision}
          confirmLoading={rebindBusy}
          error={rebindError}
          onCancel={() => {
            if (!rebindBusy) setRebindOpen(false);
          }}
          onConfirm={() => {
            if (rebindBusy || !canStartBaselineWrite()) return;
            setRebindBusy(true);
            setRebindError(undefined);
            void access
              .write(permissionScope, "baseline", () =>
                onUpdateUserApp({
                  expectedGeneration: deliverySettings.generation,
                  requestId: crypto.randomUUID(),
                  enabled: deliverySettings.enabled,
                  boundAgentDefinitionId: id,
                }),
              )
              .then(() => {
                setRebindOpen(false);
                setNotice(adminNotice("userAppSwitched", displayedName));
              })
              .catch((caught: unknown) => {
                setRebindError(errorNotice(caught, adminNotice("userAppSwitchError")));
              })
              .finally(() => {
                setRebindBusy(false);
              });
          }}
        />
      )}

      {canManage && publishTarget && (
        <AgentPublishModal
          key={`${session}:${publishTarget.revisionId}`}
          open
          api={evaluationRedesignApi}
          session={session}
          definitionId={id}
          agentName={displayedName}
          currentPublishedRevision={currentPublishedRevision}
          revisionId={publishTarget.revisionId}
          revisions={items}
          expectedGeneration={publishTarget.generation}
          read={readEvaluation}
          write={(request) =>
            writeBaseline(() => {
              if (!publishableHistory(publishTarget.revisionId))
                throw new Error(t("versionNotPublishable"));
              return request();
            })
          }
          canStartWrite={() =>
            canStartBaselineWrite() && Boolean(publishableHistory(publishTarget.revisionId))
          }
          writeLocked={baselineLocked || !publishableHistory(publishTarget.revisionId)}
          writeLockReason={baselineLockReason}
          onClose={() => setPublishTarget(undefined)}
          onOpenEvaluation={(suiteId, run) => {
            setEvaluationView({ suiteId, run });
            setActiveTab("verify");
          }}
          onGoToEvaluations={() => {
            setEvaluationView({ launch: true });
            setActiveTab("verify");
          }}
          browserBlockedSummary={
            sandboxBrowserStatus?.status === "missing_template" ||
            sandboxBrowserStatus?.status === "unverified"
              ? sandboxBrowserSummary(sandboxBrowserStatus, t)
              : undefined
          }
          targetBrowserEnabled={(() => {
            const loaded = [safeActiveData, safeCompareData].find(
              (candidate) => candidate?.id === publishTarget.revisionId,
            );
            return loaded === undefined ? undefined : loaded.content.browserEnabled === true;
          })()}
          loadTargetBrowserEnabled={async () => {
            const target = await read(() => api.readAgentRevision(id, publishTarget.revisionId));
            return target.content.browserEnabled === true;
          }}
          onOpenSandboxSettings={onOpenSandboxSettings}
          onPublished={() => {
            if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
            const publishedItem = items.find((item) => item.id === publishTarget.revisionId);
            setPublishTarget(undefined);
            setViewingRevisionId(undefined);
            setDeliverySelectedId(publishTarget.revisionId);
            setComparison(undefined);
            selectTab("delivery");
            setNotice(undefined);
            setPublishedSuccess({
              revision: publishedItem?.revision,
              kind: "published",
            });
          }}
        />
      )}

      {canManage && restoreOpen && (
        <AgentRestoreModal
          open
          session={session}
          definitionId={id}
          agentName={displayedName}
          currentRevisionId={definition.currentRevisionId}
          expectedGeneration={definition.generation}
          revisions={items}
          writeLocked={baselineLocked}
          writeLockReason={baselineLockReason}
          canStartWrite={canStartBaselineWrite}
          onRestore={(revId, expectedGeneration) =>
            writeBaseline(() =>
              api.restoreAgentDefinition(id, {
                revisionId: revId,
                expectedGeneration,
              }),
            )
          }
          onRefresh={refreshDetail}
          onClose={() => setRestoreOpen(false)}
          onRestored={(restoredRevision) => {
            setRestoreOpen(false);
            setNotice(undefined);
            setPublishedSuccess({
              revision: restoredRevision.revision,
              kind: "restored",
            });
            setViewingRevisionId(undefined);
            setDeliverySelectedId(restoredRevision.id);
            selectTab("delivery");
          }}
        />
      )}
    </div>
  );
}

function RevisionHistoryRow({
  item,
  isCurrent,
  isRevokedCurrent = false,
  isSuperseded = false,
  isSelected,
  canManage,
  definitionRevoked,
  busy,
  editLocked,
  baselineLocked = false,
  baselineLockReason,
  nested = false,
  onSelect,
  onViewConfig,
  onPublish,
  onRevoke,
}: {
  readonly item: RevisionSummaryItem;
  readonly isCurrent: boolean;
  readonly isRevokedCurrent?: boolean | undefined;
  readonly isSuperseded?: boolean | undefined;
  readonly isSelected: boolean;
  readonly canManage: boolean;
  readonly definitionRevoked: boolean;
  readonly busy: boolean;
  readonly editLocked: boolean;
  readonly baselineLocked?: boolean | undefined;
  readonly baselineLockReason?: string | undefined;
  readonly nested?: boolean | undefined;
  readonly onSelect: () => void;
  readonly onViewConfig: () => void;
  readonly onPublish: () => void;
  readonly onRevoke: () => void;
}) {
  const { t } = useAdminCopy();
  return (
    <li
      className={`agent-rev-item${isSelected ? " is-selected" : ""}${nested ? " is-nested" : ""}${isSuperseded ? " is-superseded" : ""}`}
    >
      <div className="agent-rev-item-top">
        <VersionBadge
          revision={item.revision}
          kind={
            isCurrent
              ? "live"
              : item.status === "draft"
                ? "draft"
                : item.status === "revoked"
                  ? "revoked"
                  : "plain"
          }
        />
        <Space size={4} wrap>
          {isSuperseded && <Tag>{t("superseded")}</Tag>}
          {isRevokedCurrent && <Tag>{t("currentVersionBeforeRevoke")}</Tag>}
          {!isSuperseded && !isCurrent && item.status !== "draft" && item.status !== "revoked" && (
            <RevisionStatus status={item.status} />
          )}
        </Space>
      </div>
      <div className="agent-rev-item-meta">
        <span>{formatTimestamp(item.createdAt, localeOf(t))}</span>
        <span>·</span>
        <span>{formatAgentCreator(item, t)}</span>
      </div>
      <div className="agent-rev-item-notes">{notesSummary(item.versionNotes, t)}</div>
      {item.publicationDecision && (
        <div className="agent-rev-item-notes">
          {t(
            item.publicationDecision.outcome === "not_published"
              ? "agentDeclineReasonNote"
              : "agentPublicationReasonNote",
            item.publicationDecision.reason,
          )}
        </div>
      )}
      <div className="agent-rev-item-sections">
        {item.changedSections === undefined
          ? item.revision === 1
            ? t("initialVersionPlain")
            : t("noPreviousVersionToCompare")
          : item.changedSections.length === 0
            ? t("noConfigChanges")
            : t(
                "changesLabel",
                item.changedSections
                  .map((section) => sectionLabels(t)[section])
                  .join(localeOf(t) === "en" ? ", " : "、"),
              )}
      </div>
      <Space wrap size={6} className="agent-rev-item-actions">
        <Button size="small" type="link" aria-pressed={isSelected} onClick={onSelect}>
          {t("viewDiff")}
        </Button>
        <Button size="small" disabled={busy || editLocked} onClick={onViewConfig}>
          {t("viewAction")}
        </Button>
        {canManage &&
          canPublishAgentRevision(item, isCurrent ? item.id : undefined) &&
          (definitionRevoked ? (
            <Tooltip title={t("agentRevokedRestoreToLive")}>
              <Button size="small" disabled title={t("agentRevokedRestoreToLive")}>
                {t("publishThisVersion")}
              </Button>
            </Tooltip>
          ) : (
            <Button
              size="small"
              type={item.status === "draft" && !isSuperseded ? "primary" : "default"}
              disabled={busy || baselineLocked}
              title={baselineLocked ? baselineLockReason : undefined}
              onClick={onPublish}
            >
              {t("publishThisVersion")}
            </Button>
          ))}
        {canManage && item.status === "published" && (
          <Button
            size="small"
            danger
            type="text"
            disabled={busy || baselineLocked}
            title={baselineLocked ? baselineLockReason : undefined}
            onClick={onRevoke}
          >
            {t("revoke")}
          </Button>
        )}
      </Space>
    </li>
  );
}

function useAgentRevision(
  read: (revId: string) => Promise<AgentRevisionDto>,
  session: string,
  permissionScope: string,
  id: string,
  revId: string | undefined,
) {
  return useQuery({
    queryKey: revisionKey(session, permissionScope, id, revId),
    queryFn: () => read(revId ?? ""),
    enabled: revId !== undefined,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
}

const contentLabels = (t: AdminTranslate = zh): Record<keyof AgentRevisionContentDto, string> => ({
  displayName: t("displayName"),
  description: t("description"),
  avatarRef: t("avatarReference"),
  welcomeMessage: t("welcomeMessage"),
  suggestedQuestions: t("suggestedQuestions"),
  operatorInstructions: t("agentInstructions"),
  harnessPrompt: t("harnessPrompt"),
  model: t("model"),
  tools: t("tools"),
  skillVersions: t("bundledSkills"),
  includeTenantSkills: t("mergeWorkspaceSkills"),
  sandboxTemplateId: t("sandboxTemplate"),
  sandboxIdleAction: t("sandboxIdleBehavior"),
  browserEnabled: t("sandboxBrowser"),
  memory: t("longTermMemory"),
});

const sectionLabels = (t: AdminTranslate = zh): Record<AgentRevisionSection, string> => ({
  instructions: t("instructions"),
  model: t("model"),
  tools: t("tools"),
  skills: "Skill",
  sandbox: "Sandbox",
  memory: t("memory"),
  display: t("displayInfo"),
});

function notesSummary(value: string | undefined, t: AdminTranslate = zh): string {
  const notes = value?.trim().replace(/\s+/gu, " ") || t("noVersionNote");
  const characters = Array.from(notes);
  return characters.length > 100 ? `${characters.slice(0, 100).join("")}…` : notes;
}

function contentText(
  field: keyof AgentRevisionContentDto,
  value: AgentRevisionContentDto[keyof AgentRevisionContentDto],
  t: AdminTranslate = zh,
): string {
  if (field === "harnessPrompt" && value === undefined) {
    return HARNESS_DEFAULT_DISPLAY_LABEL(t);
  }
  if (value === undefined || value === "") return t("notSet");
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? t("enable") : t("notEnabledOption");
  return JSON.stringify(value, null, 2);
}

function BoundedFieldDiff({
  label,
  baseRevision,
  targetRevision,
  baseText,
  targetText,
}: {
  readonly label: string;
  readonly baseRevision: number;
  readonly targetRevision: number;
  readonly baseText: string;
  readonly targetText: string;
}) {
  const { t } = useAdminCopy();
  const [expanded, setExpanded] = useState(false);
  const [viewMode, setViewMode] = useState<"diff" | "target" | "base">("diff");

  const diff = useMemo(
    () =>
      computeBoundedLineDiff(
        baseText,
        targetText,
        expanded ? MAX_DIFF_EXPANDED_LINES : DEFAULT_DIFF_VISIBLE_LINES,
      ),
    [baseText, targetText, expanded],
  );

  if (viewMode !== "diff") {
    const displayedRevision = viewMode === "target" ? targetRevision : baseRevision;
    const displayedText = viewMode === "target" ? targetText : baseText;
    return (
      <section
        className="agent-diff-fulltext-pane"
        aria-label={t("versionFullTextWithPrefix", label, displayedRevision)}
      >
        <Space wrap size={8}>
          <Button
            size="small"
            type={viewMode === "target" ? "primary" : "default"}
            onClick={() => setViewMode("target")}
          >
            {t("versionFullText", targetRevision)}
          </Button>
          <Button
            size="small"
            type={viewMode === "base" ? "primary" : "default"}
            onClick={() => setViewMode("base")}
          >
            {t("versionFullText", baseRevision)}
          </Button>
          <Button size="small" onClick={() => setViewMode("diff")}>
            {t("backToDiffView")}
          </Button>
        </Space>
        <pre>{displayedText}</pre>
      </section>
    );
  }

  return (
    <div>
      <section className="agent-code-diff" aria-label={t("diffWithPrefix", label)}>
        {diff.rows.map((row) =>
          row.kind === "fold" ? (
            <div key={row.key} className="agent-diff-fold-row">
              {t("collapsedUnchangedLines", row.omittedLines)}
            </div>
          ) : (
            <div key={row.key} className={`agent-diff-line is-${row.kind}`}>
              <span className="agent-diff-ln">{row.lineNumber}</span>
              <span className="agent-diff-sig">
                {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
              </span>
              <span className="agent-diff-text">{row.text || " "}</span>
            </div>
          ),
        )}
      </section>
      {(diff.truncatedLines > 0 || expanded || diff.foldedContextLines > 0) && (
        <div className="agent-diff-truncation-bar">
          <span>
            {diff.truncatedLines > 0
              ? t("diffTruncated", diff.rows.length, diff.truncatedLines, diff.totalDiffLines)
              : t("diffAllShown", diff.rows.length, diff.foldedContextLines)}
          </span>
          <Space wrap size={6}>
            {diff.truncatedLines > 0 && !expanded && (
              <Button size="small" onClick={() => setExpanded(true)}>
                {t("showMoreDiff")}
              </Button>
            )}
            {expanded && (
              <Button size="small" onClick={() => setExpanded(false)}>
                {t("hideDiff")}
              </Button>
            )}
            <Button size="small" onClick={() => setViewMode("target")}>
              {t("viewSingleVersion")}
            </Button>
          </Space>
        </div>
      )}
    </div>
  );
}

function RevisionContent({
  revision,
  comparison,
  onlyChanged = true,
}: {
  readonly revision: AgentRevisionDto;
  readonly comparison: AgentRevisionDto | undefined;
  readonly onlyChanged?: boolean | undefined;
}) {
  const { t } = useAdminCopy();
  const allDisplayableFields = (
    Object.keys(contentLabels(t)) as (keyof AgentRevisionContentDto)[]
  ).filter(
    (field) =>
      field === "harnessPrompt" ||
      revision.content[field] !== undefined ||
      comparison?.content[field] !== undefined,
  );
  const changedFields = comparison
    ? agentRevisionChangedFields(revision.content, comparison.content)
    : [];
  const fields = comparison
    ? onlyChanged
      ? changedFields
      : allDisplayableFields
    : allDisplayableFields;

  if (comparison && changedFields.length === 0 && onlyChanged) {
    return <Empty description={t("noDifferenceBetweenVersions")} />;
  }
  return (
    <div className="agent-revision-content">
      {comparison && (
        <div className="agent-diff-summary-bar">
          <Typography.Text type="secondary">
            {onlyChanged
              ? t("onlyDiffFieldsFromVersion", comparison.revision, changedFields.length)
              : t(
                  "comparingVersions",
                  revision.revision,
                  comparison.revision,
                  changedFields.length,
                )}
          </Typography.Text>
        </div>
      )}
      {fields.map((field) => {
        const isChanged = !comparison || changedFields.includes(field);
        const currentVal = revision.content[field];
        const baseVal = comparison?.content[field];
        const showLineDiff =
          comparison !== undefined &&
          isChanged &&
          (field === "operatorInstructions" || field === "harnessPrompt") &&
          typeof currentVal === "string" &&
          typeof baseVal === "string";

        return (
          <section className="agent-diff-block" key={field}>
            <div className="agent-diff-block-head">
              <strong>{contentLabels(t)[field]}</strong>
              {comparison && (
                <Tag color={isChanged ? "warning" : "default"}>
                  {isChanged ? t("different") : t("unchanged")}
                </Tag>
              )}
            </div>
            {showLineDiff ? (
              <BoundedFieldDiff
                key={`${field}-${revision.id}-${comparison.id}`}
                label={contentLabels(t)[field]}
                baseRevision={comparison.revision}
                targetRevision={revision.revision}
                baseText={baseVal}
                targetText={currentVal}
              />
            ) : (
              <div className={comparison ? "agent-comparison" : "agent-content-field-body"}>
                <div>
                  {comparison && (
                    <span className="agent-compare-version-label">
                      {t("versionN", revision.revision)}
                    </span>
                  )}
                  <pre>{contentText(field, currentVal, t)}</pre>
                </div>
                {comparison && (
                  <div>
                    <span className="agent-compare-version-label">
                      {t("versionN", comparison.revision)}
                    </span>
                    <pre>{contentText(field, baseVal, t)}</pre>
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
