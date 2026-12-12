import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { Identifier } from "./identifier.js";
import { displayError, operationDetail } from "./admin-error-message.js";
import { localeOf, type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { createPortal } from "react-dom";
import { CheckOutlined, CopyOutlined, ExportOutlined } from "@ant-design/icons";
import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  AgentMetricsQueryDto,
  AgentMetricsRowDto,
  AgentPinnedModelReferenceDto,
  AgentRevisionContentDto,
  AgentRevisionDto,
  AgentRevisionSection,
  WebToolsConfiguration,
} from "@hoox/protocol";
import { AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES, agentRevisionChangedFields } from "@hoox/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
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
  useContext,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { subscribeAdminSession } from "./admin-session.js";
import { AgentAccess, AgentReadRecovery, agentWriteLock } from "./agent-access.js";
import {
  AgentDefinitionEditor,
  type AgentConfigurationLinks,
  AgentWorkbenchPreview,
  sandboxBrowserSummary,
} from "./agent-definition-editor.js";
import type { PinnedModelCatalogEntry } from "./model-config-helpers.js";
import {
  AgentInlineEvaluationPanel,
  AgentPublishModal,
  canPublishAgentRevision,
  findOnlineRevision,
  useAgentRecentEvaluationBatches,
} from "./agent-evaluations.js";
import { AgentRestoreModal } from "./agent-restore-modal.js";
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
  useAgentSessionIdentity,
  usePurgeAgentSession,
  utf8ByteLength,
} from "./agent-harness.js";
import { AdminApiError, type SkillAdminApiContract } from "./api.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import {
  defaultEvaluationRedesignApi,
  type EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  formatLatencyMs,
  formatPassRate,
  triggerBlobDownload,
} from "./evaluation-redesign-session.js";
import {
  buildRevisionLabelMap,
  formatRevisionLabel,
  lookupRevisionLabel,
  RevisionLabel,
} from "./evaluation-revision-labels.js";
import { formatTimestamp } from "./format-time.js";
import { formatAgentCreator } from "./skill-version-format.js";
import {
  isBoundToUserAppConflict,
  publicUserAppUrl,
  type UpdateUserAppSettingsInput,
  USER_APP_FALLBACK_AGENT_ID,
  type UserAppSettingsDto,
  userAppHref,
} from "./user-app-api.js";
import { RebindUserAppModal } from "./user-app-modals.js";
import {
  isWebToolName,
  isWebToolPlatformEffective,
  WEB_TOOL_CATALOG,
} from "./web-tools-helpers.js";

export const agentStatusLabels = (t: AdminTranslate = zh) =>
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

export type AgentDetailTab = "overview" | "config" | "tools" | "versions" | "evaluations";

export function useAgentDefinitions(api: AgentDefinitionApiContract, session?: string) {
  const { session: fallbackSession } = useAgentSessionIdentity(api);
  const effectiveSession = session ?? fallbackSession;
  return useQuery({
    queryKey: listKey(effectiveSession),
    queryFn: () => api.listAgentDefinitions(),
    gcTime: 0,
    staleTime: 0,
  });
}

export function useAgentHistory(api: AgentDefinitionApiContract, id: string, session?: string) {
  const { session: fallbackSession } = useAgentSessionIdentity(api);
  const effectiveSession = session ?? fallbackSession;
  return useQuery({
    queryKey: historyKey(effectiveSession, id),
    queryFn: () => api.listAgentRevisions(id),
    enabled: id !== "",
    gcTime: 0,
    staleTime: 0,
  });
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

type AgentOpenSuiteOptions = {
  readonly tab?: "runs" | "cases";
  readonly definitionId?: string;
  readonly revisionId?: string;
  readonly batchIds?: readonly string[];
};

type AgentOpenOptions = {
  readonly tab?: AgentDetailTab | undefined;
  readonly action?: "restore" | undefined;
};

type AgentDefinitionsPageProps = {
  readonly api: AgentDefinitionApiContract;
  readonly destination:
    | { readonly kind: "list" | "create" }
    | {
        readonly kind: "detail";
        readonly id: string;
        readonly initialTab?: AgentDetailTab | undefined;
        readonly initialRevisionId?: string | undefined;
        readonly initialOpenRestore?: boolean | undefined;
      };
  readonly evaluationRedesignApi?: EvaluationRedesignApiContract | undefined;
  readonly skillApi?: SkillAdminApiContract | undefined;
  readonly loadAgentMetrics?:
    | ((query: AgentMetricsQueryDto) => Promise<readonly AgentMetricsRowDto[]>)
    | undefined;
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
  readonly onOpenPlayground?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string, options?: AgentOpenSuiteOptions) => void) | undefined;
  readonly onOpenEvaluations?: ((definitionId: string, revisionId?: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId?: string) => void)
    | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
};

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
  loadAgentMetrics,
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
  onOpenPlayground,
  onOpenSuite,
  onOpenEvaluations,
  onOpenRun,
  session,
  sessionToken,
}: AgentDefinitionsPageProps & {
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
}) {
  const { t } = useAdminCopy();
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
    "all" | keyof ReturnType<typeof agentStatusLabels>
  >("all");
  const [rebindTargetId, setRebindTargetId] = useState<string>();
  const [rebindBusy, setRebindBusy] = useState(false);
  const [rebindError, setRebindError] = useAdminNotice();
  const [rebindNotice, setRebindNotice] = useAdminNotice();
  const [copiedListAgentId, setCopiedListAgentId] = useState<string>();
  const listCopyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(listCopyTimerRef.current), []);

  const copyListAgentId = (agentId: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(agentId).catch(() => undefined);
    }
    setCopiedListAgentId(agentId);
    window.clearTimeout(listCopyTimerRef.current);
    listCopyTimerRef.current = window.setTimeout(() => {
      setCopiedListAgentId((current) => (current === agentId ? undefined : current));
    }, 2000);
  };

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
      // 权限变化后只刷新一次列表以切换到服务端允许的投影；常态复核不拉取 Agent 列表。
      void query.refetch();
    }
  }, [accessState.canManage, query.data, query.refetch]);

  const refetchList = permissionQuery.refetch;
  const revalidatePermissions = useCallback(async () => {
    const result = await refetchList({ cancelRefetch: false });
    // 404 可能合并进已取样、但尚未提交查询结果的复核；旧成功不能吞掉新证据。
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
      // 同一会话降权为只读时，立即取消并清除旧管理世代下的全部历史、草稿正文、对比与门槛缓存，防止草稿正文残留。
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
        agentSessionKey(session, "overview-metrics"),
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

  if (denied) {
    return <Alert type="error" showIcon title={t("sessionExpiredSignInRefresh")} />;
  }

  // 区分首次加载失败与周期复核的临时失败（超时/网络/5xx）：
  // 首次无数据时展示整页错误；已有数据时保留页面与草稿，只提示正在重新连接并暂禁写入与导出。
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
  const pinnedModelCatalog = pinnedModelCatalogQuery.data;
  const webToolsConfiguration = webToolsQuery.data;

  if (destination.kind === "create") {
    return canManage ? (
      <>
        {reconnectingBanner}
        <CreateAgent
          api={api}
          session={session}
          access={access}
          permissionScope={permissionScope}
          writeLocked={writeLocked}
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
            void refetchList({ cancelRefetch: false });
          }}
          onOpenSandboxSettings={onOpenSandboxSettings}
          configurationLinks={configurationLinks}
          onOpen={onOpen}
          onBack={onBack}
        />
      </>
    ) : (
      <Alert type="warning" showIcon title={t("publishedReadOnlyAccount")} />
    );
  }
  if (destination.kind === "detail") {
    return (
      <>
        {reconnectingBanner}
        <AgentHistory
          key={`${session}:${destination.id}:${permissionScope}`}
          api={api}
          session={session}
          access={access}
          permissionScope={permissionScope}
          id={destination.id}
          initialTab={destination.initialTab}
          initialRevisionId={destination.initialRevisionId}
          initialOpenRestore={destination.initialOpenRestore}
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
            void refetchList({ cancelRefetch: false });
          }}
          evaluationRedesignApi={evaluationRedesignApi}
          loadAgentMetrics={loadAgentMetrics}
          userAppSettings={userAppSettings}
          onUpdateUserApp={onUpdateUserApp}
          onOpenUserAppSettings={onOpenUserAppSettings}
          onOpenSandboxSettings={onOpenSandboxSettings}
          configurationLinks={configurationLinks}
          listItems={items}
          onRevalidatePermissions={revalidatePermissions}
          onBack={onBack}
          onOpenPlayground={onOpenPlayground}
          onOpenSuite={onOpenSuite}
          onOpenEvaluations={onOpenEvaluations}
          onOpenRun={onOpenRun}
        />
      </>
    );
  }

  const effectiveUserApp: UserAppSettingsDto = userAppSettings ?? {
    enabled: true,
    boundAgentDefinitionId: USER_APP_FALLBACK_AGENT_ID,
    generation: 0,
  };
  const boundAgentItem = items.find(
    (item) => item.definition.id === effectiveUserApp.boundAgentDefinitionId,
  );
  const boundAgentName =
    effectiveUserApp.agent?.displayName ??
    boundAgentItem?.revision?.displayName ??
    (effectiveUserApp.boundAgentDefinitionId === USER_APP_FALLBACK_AGENT_ID
      ? t("hooxDefaultAssistant")
      : t === zh
        ? effectiveUserApp.boundAgentDefinitionId
        : t("agentNameUnavailable"));
  const boundAgentRevision =
    effectiveUserApp.agent?.currentRevision ?? boundAgentItem?.revision?.revision;
  const rebindTargetItem = items.find((item) => item.definition.id === rebindTargetId);

  const counts = {
    all: items.length,
    published: items.filter((item) => item.definition.status === "published").length,
    draft: items.filter((item) => item.definition.status === "draft").length,
    disabled: items.filter((item) => item.definition.status === "disabled").length,
    revoked: items.filter((item) => item.definition.status === "revoked").length,
  };
  const keyword = search.trim().toLocaleLowerCase();
  const filteredItems = items.filter(({ definition, revision }) => {
    if (statusFilter !== "all" && definition.status !== statusFilter) return false;
    if (keyword) {
      const creatorName = formatAgentCreator(revision, t);
      const haystack =
        `${revision?.displayName ?? ""} ${revision?.versionNotes ?? ""} ${creatorName} ${definition.id}`.toLocaleLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  return (
    <div className="agent-page agent-page-wide">
      {reconnectingBanner}
      <div className="agent-page-heading">
        <div>
          <Typography.Title level={1}>{t("agents")}</Typography.Title>
          <Typography.Text type="secondary">
            {t("agentsSummary", items.length, counts.published, " ")}
            {effectiveUserApp.enabled
              ? t("userAppCurrentlyConnected")
              : t("userAppOffPreviouslyConnected")}{" "}
            {boundAgentName}
            {boundAgentRevision !== undefined && t("versionParen", boundAgentRevision)}
            {effectiveUserApp.enabled && (
              <a className="agent-summary-link" href={userAppHref()}>
                {t("openUserApp")}
              </a>
            )}
            {onOpenUserAppSettings && (
              <button
                type="button"
                className="agent-inline-link agent-summary-link"
                onClick={onOpenUserAppSettings}
              >
                {t("userAppSettings")}
              </button>
            )}
          </Typography.Text>
        </div>
        {canManage && (
          <Space>
            <Button disabled={writeLocked} onClick={() => setImportOpen(true)}>
              {t("importYaml")}
            </Button>
            <Button type="primary" disabled={writeLocked} onClick={() => onOpen()}>
              {t("newAgent")}
            </Button>
          </Space>
        )}
      </div>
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
          onImported={async (message) => {
            setImportOpen(false);
            setImportResult(message);
            await revalidatePermissions();
          }}
        />
      )}
      {items.length === 0 ? (
        <Empty description={t("noAgentsToShow")} />
      ) : (
        <section className="agent-list-panel admin-card">
          <div className="agent-list-toolbar">
            <div className="agent-list-toolbar-left">
              <Input
                type="search"
                aria-label={t("searchAgents")}
                placeholder={t("searchAgentsPlaceholder")}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="agent-list-search"
                allowClear
              />
              <fieldset className="agent-filter-pills" aria-label={t("statusFilter")}>
                {(
                  [
                    ["all", t("all")],
                    ["published", t("published")],
                    ["draft", t("draft")],
                    ["disabled", t("disabled")],
                    ["revoked", t("revoked")],
                  ] as const
                ).map(([key, label]) => (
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
          </div>
          <div className="agent-table-wrap">
            <table className="agent-table admin-table">
              <colgroup>
                <col style={{ width: "18%" }} />
                <col style={{ width: "8%" }} />
                <col style={{ width: "25%" }} />
                <col style={{ width: "15%" }} />
                <col style={{ width: "15%" }} />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>{t("status")}</th>
                  <th>{t("currentVersionAndNote")}</th>
                  <th>{t("userAppColumn")}</th>
                  <th>{t("lastUpdated")}</th>
                  <th style={{ textAlign: "right" }}>{t("actions")}</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="agent-table-empty">
                      {t("noMatchingAgents")}
                    </td>
                  </tr>
                ) : (
                  filteredItems.map(({ definition, revision }) => {
                    const name =
                      revision?.displayName ??
                      (t === zh ? definition.id : t("agentNameUnavailable"));
                    const isBuiltin = definition.id === USER_APP_FALLBACK_AGENT_ID;
                    const isBound = definition.id === effectiveUserApp.boundAgentDefinitionId;
                    const isPublished = definition.status === "published";
                    const isRevoked = definition.status === "revoked";
                    const isLiveInUserApp = isBound && effectiveUserApp.enabled && isPublished;
                    const versionLabel = revision
                      ? formatRevisionLabel(
                          {
                            info: {
                              revisionId: revision.id,
                              definitionId: definition.id,
                              sequenceNumber: revision.revision,
                              status: revision.status,
                              ...(revision.versionNotes === undefined
                                ? {}
                                : { versionNotes: revision.versionNotes }),
                              displayName: revision.displayName,
                            },
                          },
                          t,
                        )
                      : t("noVersionsYet");
                    return (
                      <tr
                        key={definition.id}
                        className={isLiveInUserApp ? "is-active-row" : undefined}
                      >
                        <td>
                          <div className="agent-list-cell">
                            <div className="agent-list-identity">
                              <div className="agent-list-name-row">
                                <Tooltip title={`ID: ${definition.id}`}>
                                  <button
                                    type="button"
                                    className="agent-name-link"
                                    onClick={() => onOpen(definition.id)}
                                  >
                                    {name}
                                  </button>
                                </Tooltip>
                                {isBuiltin && <Tag>{t("builtinDefault")}</Tag>}
                              </div>
                              <div className="agent-list-id-row">
                                <Tooltip
                                  title={
                                    copiedListAgentId === definition.id
                                      ? t("agentIdCopied")
                                      : t("clickToCopyAgentId")
                                  }
                                >
                                  <button
                                    type="button"
                                    className={`agent-id-copy-chip${copiedListAgentId === definition.id ? " is-copied" : ""}`}
                                    aria-label={t("copyAgentIdN", definition.id)}
                                    onClick={() => copyListAgentId(definition.id)}
                                  >
                                    <code className="agent-id-copy-text">{definition.id}</code>
                                    <span className="agent-id-copy-state" aria-hidden="true">
                                      {copiedListAgentId === definition.id ? (
                                        <>
                                          <CheckOutlined />
                                          {t("copiedSuffix")}
                                        </>
                                      ) : (
                                        <CopyOutlined />
                                      )}
                                    </span>
                                  </button>
                                </Tooltip>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td>
                          <RevisionStatus status={definition.status} />
                        </td>
                        <td>
                          <span className="agent-ver-cell" title={versionLabel}>
                            {revision ? t("versionN", revision.revision) : versionLabel}
                          </span>
                          <div
                            className="agent-list-note"
                            title={revision?.versionNotes ?? undefined}
                          >
                            {notesSummary(revision?.versionNotes, t)}
                          </div>
                        </td>
                        <td>
                          {isLiveInUserApp ? (
                            <div className="user-app-usage-cell">
                              <span className="admin-pill admin-pill-lime">
                                {t("inUseByUserApp")}
                              </span>
                              <span className="agent-muted-text agent-sub-meta">
                                {t("entryApp")}
                              </span>
                            </div>
                          ) : isBound && isPublished ? (
                            <span className="user-app-usage-closed">{t("connectedButOff")}</span>
                          ) : isPublished ? (
                            <div className="user-app-usage-cell">
                              <span>{t("notConnected")}</span>
                              <span className="agent-muted-text agent-sub-meta">
                                {t("callableWithApiKey")}
                              </span>
                            </div>
                          ) : isRevoked ? (
                            <div className="user-app-usage-cell">
                              <span className="agent-muted-text">{t("revokedNotCallable")}</span>
                              <span className="agent-muted-text agent-sub-meta">
                                {t("connectAfterRestore")}
                              </span>
                            </div>
                          ) : (
                            <span className="agent-muted-text">
                              {definition.status === "disabled"
                                ? t("disabledCannotConnect")
                                : t("connectAfterPublish")}
                            </span>
                          )}
                        </td>
                        <td>
                          <span
                            className="agent-update-meta"
                            title={formatTimestamp(definition.updatedAt, localeOf(t))}
                          >
                            {new Date(definition.updatedAt).toLocaleDateString(localeOf(t))}{" "}
                            {revision && `· ${formatAgentCreator(revision, t)}`}
                          </span>
                        </td>
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <Space size={4}>
                            {isPublished && !isBound && canManage && onUpdateUserApp ? (
                              <Button
                                size="small"
                                type="link"
                                disabled={writeLocked}
                                onClick={() => {
                                  setRebindError(undefined);
                                  setRebindTargetId(definition.id);
                                }}
                              >
                                {t("setAsUserApp")}
                              </Button>
                            ) : (
                              isRevoked &&
                              canManage && (
                                <Button
                                  size="small"
                                  type="link"
                                  disabled={writeLocked}
                                  onClick={() =>
                                    onOpen(definition.id, { tab: "versions", action: "restore" })
                                  }
                                >
                                  {t("restore")}
                                </Button>
                              )
                            )}
                            <Button size="small" onClick={() => onOpen(definition.id)}>
                              {t("viewDetails")}
                            </Button>
                          </Space>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {onUpdateUserApp && (
        <RebindUserAppModal
          open={rebindTargetId !== undefined}
          currentAgentName={boundAgentName}
          currentAgentRevision={boundAgentRevision}
          targetAgentName={
            rebindTargetItem?.revision?.displayName ??
            rebindTargetItem?.definition.id ??
            rebindTargetId ??
            ""
          }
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
  open,
  onClose,
  onImported,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly access: AgentAccess;
  readonly permissionScope: string;
  readonly writeLocked: boolean;
  readonly items: AdminAgentDefinitionList["items"];
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onImported: (message: string) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const [yaml, setYaml] = useState("");
  const [definitionId, setDefinitionId] = useState("");
  const [validation, setValidation] = useState<{
    valid: boolean;
    errors?: readonly { path: string; code: string; message: string }[];
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useAdminNotice();
  // 输入变化后递增；只接收仍对应当前输入的校验结果，避免迟到的结果为未校验内容启用导入。
  const inputVersion = useRef(0);
  const mountedRef = useRef(true);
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
  onOpen,
  onBack,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly session: string;
  readonly access: AgentAccess;
  readonly permissionScope: string;
  readonly writeLocked: boolean;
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
  readonly onOpen: (id: string) => void;
  readonly onBack: () => void;
}) {
  const { t } = useAdminCopy();
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [id] = useState(() => `agent_${crypto.randomUUID()}`);
  const [firstRevision] = useState(revisionId);
  const create = useMutation({
    mutationKey: agentSessionKey(session, "create-agent", id),
    networkMode: "always",
    gcTime: 0,
    mutationFn: (input: Parameters<typeof api.createAgentDefinition>[0]) =>
      access.write(
        permissionScope,
        "baseline",
        () => {
          if (!mountedRef.current) throw new Error(t("leftNewAgentPage"));
          return api.createAgentDefinition(input);
        },
        async (result) => {
          // 只能依据本次复核的实际结果导航，不能使用上一次 React 提交的权限。
          if (
            mountedRef.current &&
            (await verifyCanManageAfterCreate()) &&
            mountedRef.current &&
            access.isConfirmed(permissionScope)
          ) {
            onOpen(result.definition.id);
          }
        },
      ),
  });
  return (
    <div className="agent-page agent-page-wide">
      <div className="agent-page-heading">
        <div>
          <Typography.Title level={2}>{t("newAgent")}</Typography.Title>
          <Typography.Text type="secondary">{t("newAgentPageHint")}</Typography.Text>
        </div>
        <Button onClick={onBack}>{t("backToList")}</Button>
      </div>
      <AgentDefinitionEditor
        mode="create"
        defaultHarnessPrompt={defaultHarnessPrompt}
        defaultModelSummary={defaultModelSummary}
        builtinToolLimit={builtinToolLimit}
        sandboxBrowserStatus={sandboxBrowserStatus}
        pinnedModelOptions={pinnedModelOptions}
        pinnedModelCatalog={pinnedModelCatalog}
        webToolsConfiguration={webToolsConfiguration}
        onOpenWebTools={onOpenWebTools}
        externalToolOptions={externalToolOptions}
        skillOptions={skillOptions}
        skillApi={skillApi}
        onSkillPublished={onSkillPublished}
        onOpenSandboxSettings={onOpenSandboxSettings}
        configurationLinks={configurationLinks}
        platformMemoryEnabled={platformMemoryEnabled}
        saving={create.isPending}
        writeDisabled={writeLocked}
        onCancel={onBack}
        onSave={async (content, versionNotes) => {
          if (access.writeLock(permissionScope, "baseline")) return;
          await create.mutateAsync({
            id,
            revisionId: firstRevision,
            expectedGeneration: 0,
            content,
            ...(versionNotes === undefined ? {} : { versionNotes }),
          });
        }}
      />
    </div>
  );
}

type DraftEditSession = {
  readonly revisionId: string;
  readonly generation: number;
  readonly newRevisionId: string;
};

type RevokeWork = {
  readonly revisionId: string;
  readonly revision: number;
  readonly generation: number;
  readonly current: boolean;
};

function summarizeMetrics(rows: readonly AgentMetricsRowDto[]) {
  if (rows.length === 0) return undefined;
  let totalRuns = 0;
  let totalSucceeded = 0;
  const p50Values: number[] = [];
  for (const row of rows) {
    totalRuns += row.runCount;
    totalSucceeded += row.succeededCount;
    if (row.latencyP50Ms !== null) p50Values.push(row.latencyP50Ms);
  }
  const successRate = totalRuns > 0 ? totalSucceeded / totalRuns : null;
  p50Values.sort((a, b) => a - b);
  const medianP50 =
    p50Values.length > 0 ? (p50Values[Math.floor(p50Values.length / 2)] ?? null) : null;
  return { totalRuns, successRate, medianP50 };
}

function summarizeModel(
  model: AgentRevisionContentDto["model"],
  t: AdminTranslate = zh,
): {
  readonly primary: string;
  readonly secondary: string;
} {
  if (model.mode === "platform_default") {
    return { primary: t("platformDefault"), secondary: t("modelFollowsServiceDefault") };
  }
  return {
    primary: model.modelId,
    secondary: t("pinnedModel", model.providerKey),
  };
}

function summarizeTools(
  tools: AgentRevisionContentDto["tools"],
  webToolsConfiguration?: WebToolsConfiguration,
  t: AdminTranslate = zh,
): {
  readonly total: number | undefined;
  readonly headline: string;
  readonly detail: string;
} {
  if (tools.mode === "platform_default") {
    return {
      total: undefined,
      headline: t("followRunSettings"),
      detail:
        webToolsConfiguration === undefined
          ? t("platformDefaultBuiltinTools")
          : webToolsConfiguration.enabled
            ? webToolsConfiguration.searchProvider === null
              ? t("platformDefaultToolsFetchOnly")
              : t("platformDefaultToolsWithWeb")
            : t("platformDefaultBuiltinNoWeb"),
    };
  }
  const effectiveBuiltinCount = tools.builtinTools.filter((name) =>
    isWebToolPlatformEffective(name, webToolsConfiguration),
  ).length;
  const preselectedInactive = tools.builtinTools.length - effectiveBuiltinCount;
  const total = effectiveBuiltinCount + tools.externalTools.length + tools.clientTools.length;
  const selectedWebItems = WEB_TOOL_CATALOG(t).filter((item) =>
    tools.builtinTools.some((name) => isWebToolName(name) && name === item.name),
  );
  const modeLabel =
    tools.toolCallingMode === "ptc" ? t("programmaticToolCallingPtc") : t("nativeToolCalling");
  const webParts: string[] = [];
  if (selectedWebItems.length > 0) {
    if (webToolsConfiguration?.enabled === false) {
      webParts.push(
        t(
          "preselectedNotEnabled",
          selectedWebItems.map((item) => item.label).join(localeOf(t) === "en" ? ", " : "、"),
        ),
      );
    } else if (
      webToolsConfiguration?.enabled === true &&
      webToolsConfiguration.searchProvider === null
    ) {
      const activeLabels = selectedWebItems
        .filter((item) => item.name !== "web_search")
        .map((item) => item.label);
      const pendingLabels = selectedWebItems
        .filter((item) => item.name === "web_search")
        .map((item) => item.label);
      if (activeLabels.length > 0)
        webParts.push(t("includes", activeLabels.join(localeOf(t) === "en" ? ", " : "、")));
      if (pendingLabels.length > 0) {
        webParts.push(
          t("preselectedNoSearchProvider", pendingLabels.join(localeOf(t) === "en" ? ", " : "、")),
        );
      }
    } else {
      webParts.push(
        t(
          "includes",
          selectedWebItems.map((item) => item.label).join(localeOf(t) === "en" ? ", " : "、"),
        ),
      );
    }
  }
  const webSuffix = webParts.length === 0 ? "" : ` · ${webParts.join(" · ")}`;
  return {
    total,
    headline:
      preselectedInactive > 0
        ? t(
            "explicitConfigWithInactive",
            effectiveBuiltinCount,
            tools.externalTools.length,
            tools.clientTools.length,
            preselectedInactive,
          )
        : t(
            "explicitConfig",
            effectiveBuiltinCount,
            tools.externalTools.length,
            tools.clientTools.length,
          ),
    detail: `${modeLabel}${webSuffix}`,
  };
}

type PendingDiscardAction =
  | { readonly kind: "cancel" }
  | { readonly kind: "navigate"; readonly run: () => void }
  | {
      readonly kind: "switch";
      readonly revisionId: string;
      readonly preferredTab?: "config" | "tools";
    };

function AgentHistory({
  api,
  session,
  access,
  permissionScope,
  id,
  initialTab,
  initialRevisionId,
  initialOpenRestore,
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
  loadAgentMetrics,
  userAppSettings,
  onUpdateUserApp,
  onOpenUserAppSettings,
  onOpenSandboxSettings,
  configurationLinks,
  listItems,
  onRevalidatePermissions,
  onBack,
  onOpenPlayground,
  onOpenSuite,
  onOpenEvaluations,
  onOpenRun,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly session: string;
  readonly access: AgentAccess;
  readonly permissionScope: string;
  readonly id: string;
  readonly initialTab?: AgentDetailTab | undefined;
  readonly initialRevisionId?: string | undefined;
  readonly initialOpenRestore?: boolean | undefined;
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
  readonly loadAgentMetrics?:
    | ((query: AgentMetricsQueryDto) => Promise<readonly AgentMetricsRowDto[]>)
    | undefined;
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
  readonly onOpenPlayground?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string, options?: AgentOpenSuiteOptions) => void) | undefined;
  readonly onOpenEvaluations?: ((definitionId: string, revisionId?: string) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const breadcrumbTarget = useContext(AgentBreadcrumbTarget);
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
    // 先让查询提交新 generation，再解除断开状态；不能用缓存中的旧基线重开编辑。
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

  const [activeTab, setActiveTab] = useState<AgentDetailTab>(() => {
    if (initialTab === "evaluations" && !canManage) return "overview";
    return initialTab ?? "overview";
  });
  const [selected, setSelected] = useState<string | undefined>(initialRevisionId);
  const [comparison, setComparison] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [expandedDraftGroups, setExpandedDraftGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [rebindOpen, setRebindOpen] = useState(false);
  const [rebindBusy, setRebindBusy] = useState(false);
  const [rebindError, setRebindError] = useAdminNotice();
  const [copiedAgentId, setCopiedAgentId] = useState(false);
  const [draftSession, setDraftSession] = useState<DraftEditSession>();
  const [draftWorkspace, setDraftWorkspace] = useState<AgentDraftWorkspace>();
  const [draftBaseWorkspace, setDraftBaseWorkspace] = useState<AgentDraftWorkspace>();
  const [pendingDiscardAction, setPendingDiscardAction] = useState<PendingDiscardAction>();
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

  const rawItems = history.data?.items ?? [];
  // 只读角色纵深防御：即使历史列表含未过滤草稿条目，也绝不选中或展示草稿正文。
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
  // 只有版本号严格晚于当前线上已发布版本的草稿才视为「待发布草稿」，避免发布新版后残留旧草稿触发催发横幅。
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

  const safeSelected =
    selected && items.some((item) => item.id === selected) ? selected : undefined;
  const activeRevisionId =
    (canManage && (activeTab === "config" || activeTab === "tools")
      ? draftSession?.revisionId
      : undefined) ??
    safeSelected ??
    (definition?.currentRevisionId && items.some((item) => item.id === definition.currentRevisionId)
      ? definition.currentRevisionId
      : undefined) ??
    items[0]?.id;
  const readRevision = (revisionId: string) =>
    access.read(
      permissionScope,
      () => api.readAgentRevision(id, revisionId),
      (error) => {
        // 同一在途读取由查询去重；每次新 404 都推进复核序号，并在查询结算前作废下载。
        if (
          mountedRef.current &&
          isNotFoundError(error) &&
          items.some((item) => item.id === revisionId && item.status === "draft") &&
          access.requireDraftReview(permissionScope)
        ) {
          void onRevalidatePermissions();
        }
      },
    );

  const active = useAgentRevision(readRevision, session, permissionScope, id, activeRevisionId);
  const overviewRevisionId =
    (definition?.currentRevisionId && items.some((item) => item.id === definition.currentRevisionId)
      ? definition.currentRevisionId
      : undefined) ?? items[0]?.id;
  const overviewRevision = useAgentRevision(
    readRevision,
    session,
    permissionScope,
    id,
    overviewRevisionId === activeRevisionId ? undefined : overviewRevisionId,
  );
  const safeComparison =
    comparison && items.some((item) => item.id === comparison) ? comparison : "";
  const compare = useAgentRevision(
    readRevision,
    session,
    permissionScope,
    id,
    activeTab === "versions" && safeComparison !== activeRevisionId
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
  const overview = overviewRevisionId === activeRevisionId ? active : overviewRevision;
  const resolvedOverviewRevision =
    !isNotFoundError(overview.error) &&
    overview.data &&
    (allowDraftDisplay || overview.data.status !== "draft")
      ? overview.data
      : undefined;
  const safeCompareData =
    compare.isSuccess && compare.data && (allowDraftDisplay || compare.data.status !== "draft")
      ? compare.data
      : undefined;

  // 仅管理员读取当前 Agent 的近期评测参考；只读角色（viewer）绝不请求评测接口。
  const recentEvalBatches = useAgentRecentEvaluationBatches({
    api: evaluationRedesignApi,
    session,
    definitionId: id,
    read: readEvaluation,
    enabled: canManage,
  });

  const metricsWindow = useMemo(() => {
    const to = new Date();
    const from = new Date(to.valueOf() - 7 * 86_400_000);
    return { from: from.toISOString(), to: to.toISOString() };
  }, []);

  const metricsQuery = useQuery({
    queryKey: agentSessionKey(session, "overview-metrics", id, metricsWindow.from),
    queryFn: () =>
      read(
        () =>
          loadAgentMetrics?.({
            from: metricsWindow.from,
            to: metricsWindow.to,
            agentDefinitionId: id,
            origin: "normal",
          }) ?? Promise.resolve([]),
      ),
    enabled: typeof loadAgentMetrics === "function" && activeTab === "overview",
    staleTime: 30_000,
    gcTime: 0,
    retry: false,
  });

  // 编辑器挂载前固定基线，避免首个输入事件漏记脏稿。
  useLayoutEffect(() => {
    if (!draftSession || !safeActiveData || safeActiveData.id !== draftSession.revisionId) return;
    if (draftWorkspace !== undefined) return;
    const initialWorkspace = createAgentDraftWorkspace(
      safeActiveData.content,
      defaultHarnessPrompt,
    );
    setDraftWorkspace(initialWorkspace);
    setDraftBaseWorkspace(initialWorkspace);
  }, [draftSession, safeActiveData, draftWorkspace, defaultHarnessPrompt]);

  const isEditing = Boolean(draftSession && canManage);
  function changeDraftWorkspace(next: AgentDraftWorkspace) {
    if (access.getSnapshot().writing || !access.isCurrent(permissionScope)) return;
    setDraftWorkspace(next);
    access.setDraftDirty(
      Boolean(draftBaseWorkspace && isAgentDraftWorkspaceDirty(next, draftBaseWorkspace)),
    );
  }

  function applyStartEditDraft(targetRevisionId: string, preferredTab?: "config" | "tools") {
    if (
      !definition ||
      definition.status === "revoked" ||
      access.writeLock(permissionScope, "draft")
    )
      return;
    access.setDraftDirty(false);
    setSelected(targetRevisionId);
    if (safeActiveData && safeActiveData.id === targetRevisionId) {
      const initialWorkspace = createAgentDraftWorkspace(
        safeActiveData.content,
        defaultHarnessPrompt,
      );
      setDraftWorkspace(initialWorkspace);
      setDraftBaseWorkspace(initialWorkspace);
    } else {
      setDraftWorkspace(undefined);
      setDraftBaseWorkspace(undefined);
    }
    setDraftSession({
      revisionId: targetRevisionId,
      generation:
        client.getQueryData<AdminAgentRevisionHistory>(historyKey(session, id, permissionScope))
          ?.definition.generation ?? definition.generation,
      newRevisionId: revisionId(),
    });
    if (preferredTab) {
      setActiveTab(preferredTab);
    } else if (activeTab !== "config" && activeTab !== "tools") {
      setActiveTab("config");
    }
  }

  function cancelEditDraft() {
    access.setDraftDirty(false);
    setDraftSession(undefined);
    setDraftWorkspace(undefined);
    setDraftBaseWorkspace(undefined);
  }

  function requestStartEditDraft(targetRevisionId: string, preferredTab?: "config" | "tools") {
    if (
      !definition ||
      definition.status === "revoked" ||
      access.writeLock(permissionScope, "draft")
    )
      return;
    if (isEditing && draftSession?.revisionId === targetRevisionId) {
      setActiveTab(preferredTab ?? "config");
      return;
    }
    if (isDraftDirty) {
      setPendingDiscardAction({
        kind: "switch",
        revisionId: targetRevisionId,
        ...(preferredTab ? { preferredTab } : {}),
      });
      return;
    }
    applyStartEditDraft(targetRevisionId, preferredTab);
  }

  function requestCancelEditDraft() {
    if (isDraftDirty) {
      setPendingDiscardAction({ kind: "cancel" });
      return;
    }
    cancelEditDraft();
  }

  function guardNavigation(navigate: () => void) {
    if (isDraftDirty) {
      setPendingDiscardAction({ kind: "navigate", run: navigate });
      return;
    }
    navigate();
  }

  const guardedOpenSuite = onOpenSuite
    ? (suiteId: string, options?: AgentOpenSuiteOptions) =>
        guardNavigation(() => onOpenSuite(suiteId, options))
    : undefined;
  const guardedOpenEvaluations = onOpenEvaluations
    ? (definitionId: string, revisionId?: string) =>
        guardNavigation(() => onOpenEvaluations(definitionId, revisionId))
    : undefined;
  const guardedOpenRun = onOpenRun
    ? (tenantId: string, runId: string) => guardNavigation(() => onOpenRun(tenantId, runId))
    : undefined;

  function confirmDiscardAction() {
    const pending = pendingDiscardAction;
    setPendingDiscardAction(undefined);
    if (!pending) return;
    if (pending.kind === "cancel") {
      cancelEditDraft();
      return;
    }
    if (pending.kind === "navigate") {
      cancelEditDraft();
      pending.run();
      return;
    }
    applyStartEditDraft(pending.revisionId, pending.preferredTab);
  }

  async function refreshDetail() {
    const historyFilter = { queryKey: historyQueryKey };
    // 写入前发出的历史请求不能作为下一次编辑的 generation 基线。
    await client.cancelQueries(historyFilter);
    await Promise.all([client.invalidateQueries(historyFilter), onRevalidatePermissions()]);
  }

  const canStartBaselineWrite = () => !access.writeLock(permissionScope, "baseline");

  function publishableHistory(revisionId: string) {
    const state = client.getQueryState<NonNullable<typeof history.data>>(historyQueryKey);
    if (state?.status !== "success" || !state.data) return undefined;
    const { definition: liveDefinition, items: liveItems } = state.data;
    if (liveDefinition.status === "revoked") return undefined;
    const revision = liveItems.find((item) => item.id === revisionId);
    const onlineId = findOnlineRevision(liveDefinition, liveItems)?.id;
    return canPublishAgentRevision(revision, onlineId) ? liveDefinition : undefined;
  }

  function requestPublish(revisionId: string) {
    const liveDefinition = publishableHistory(revisionId);
    if (!liveDefinition || !canStartBaselineWrite()) return;
    setPublishTarget({ revisionId, generation: liveDefinition.generation });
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
        if (mountedRef.current) cancelEditDraft();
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
    message: string,
    kind: "baseline" | "draft" = "baseline",
  ) {
    if (access.writeLock(permissionScope, kind)) return;
    setNotice(undefined);
    await mutation.mutateAsync(async () => {
      await writeDetail(kind, write);
      if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
      setRevokeWork(undefined);
      setDeactivateOpen(false);
      setNotice(message);
    });
  }

  function saveDraft(content: AgentRevisionContentDto, versionNotes?: string) {
    if (!draftSession) return Promise.resolve();
    return run(
      async () => {
        const result = await api.saveAgentRevision(id, {
          content,
          ...(versionNotes === undefined ? {} : { versionNotes }),
          expectedGeneration: draftSession.generation,
          revisionId: draftSession.newRevisionId,
        });
        if (mountedRef.current && access.isCurrent(permissionScope)) setSelected(result.id);
      },
      t("newDraftSaved"),
      "draft",
    );
  }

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

  if (history.isError && !history.data)
    return (
      <div className="agent-page agent-page-wide">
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
  if (!history.data || !definition) return <Spin aria-label={t("loadingVersionHistory")} />;
  const historyReconnecting = history.isError;

  const displayedName =
    currentSummary?.displayName ??
    items[0]?.displayName ??
    (t === zh ? id : t("agentNameUnavailable"));
  const isRevoked = definition.status === "revoked";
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
  const effectiveUserApp: UserAppSettingsDto = userAppSettings ?? {
    enabled: true,
    boundAgentDefinitionId: USER_APP_FALLBACK_AGENT_ID,
    generation: 0,
  };
  const isBoundToUserApp = definition.id === effectiveUserApp.boundAgentDefinitionId;
  const isLiveInUserApp =
    isBoundToUserApp && effectiveUserApp.enabled && definition.status === "published";
  const isBoundButClosed =
    isBoundToUserApp && !effectiveUserApp.enabled && definition.status === "published";
  const currentBoundListItem = listItems?.find(
    (item) => item.definition.id === effectiveUserApp.boundAgentDefinitionId,
  );
  const currentBoundAgentName =
    effectiveUserApp.agent?.displayName ??
    currentBoundListItem?.revision?.displayName ??
    (effectiveUserApp.boundAgentDefinitionId === USER_APP_FALLBACK_AGENT_ID
      ? t("hooxDefaultAssistant")
      : t === zh
        ? effectiveUserApp.boundAgentDefinitionId
        : t("agentNameUnavailable"));
  const currentBoundAgentRevision =
    effectiveUserApp.agent?.currentRevision ?? currentBoundListItem?.revision?.revision;
  const isPublishedOverview =
    onlineRevisionId !== undefined &&
    resolvedOverviewRevision?.id === onlineRevisionId &&
    resolvedOverviewRevision.status === "published";
  const copyAppLink = () => {
    const shareUrl = publicUserAppUrl();
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareUrl).catch(() => undefined);
    }
    setCopiedWorkbenchLink(true);
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedWorkbenchLink(false), 2200);
  };
  const copyAgentId = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(id).catch(() => undefined);
    }
    setCopiedAgentId(true);
    window.setTimeout(() => setCopiedAgentId(false), 2200);
  };

  const latestEvalBatch = recentEvalBatches.batches[0];
  const latestDraftBatch = latestDraft
    ? recentEvalBatches.batches.find((batch) => batch.target.revisionId === latestDraft.id)
    : undefined;

  const evaluationSummary = latestDraftBatch ?? latestEvalBatch;
  const overviewToolsSummary = resolvedOverviewRevision
    ? summarizeTools(resolvedOverviewRevision.content.tools, webToolsConfiguration, t)
    : undefined;
  const overviewCapCount =
    resolvedOverviewRevision && overviewToolsSummary?.total !== undefined
      ? overviewToolsSummary.total + resolvedOverviewRevision.content.skillVersions.length
      : resolvedOverviewRevision?.content.skillVersions.length;
  const metricsSummary = summarizeMetrics(metricsQuery.data ?? []);

  const currentInfo = definition.currentRevisionId
    ? lookupRevisionLabel(revisionMap, id, definition.currentRevisionId)
    : undefined;
  const latestDraftInfo = latestDraft
    ? lookupRevisionLabel(revisionMap, id, latestDraft.id)
    : undefined;

  function action(write: () => Promise<unknown>, message: string) {
    void run(write, message).catch(() => undefined);
  }

  const tabs: readonly {
    readonly key: AgentDetailTab;
    readonly label: string;
    readonly pill?: { readonly text: string; readonly tone?: "default" | "warn" | "fail" };
  }[] = [
    { key: "overview", label: t("overview") },
    { key: "config", label: t("configuration") },
    {
      key: "tools",
      label: t("toolsAndSkills"),
      ...(overviewCapCount !== undefined && overviewCapCount > 0
        ? { pill: { text: String(overviewCapCount) } }
        : {}),
    },
    {
      key: "versions",
      label: t("versionsAndPublishing"),
      ...(latestDraft && !isRevoked
        ? { pill: { text: t("draftVersion", latestDraft.revision), tone: "warn" } }
        : currentPublishedRevision !== undefined
          ? { pill: { text: t("versionLive", currentPublishedRevision) } }
          : items.length > 0
            ? { pill: { text: String(items.length) } }
            : {}),
    },
    ...(canManage
      ? [
          {
            key: "evaluations" as const,
            label: t("evaluations"),
            ...(recentEvalBatches.batches.length > 0
              ? { pill: { text: t("batchCount", recentEvalBatches.batches.length) } }
              : {}),
          },
        ]
      : []),
  ];

  const revisionInfo = items.find((item) => item.id === activeRevisionId);
  const guardedSettings = (open: (() => void) | undefined) =>
    open ? () => guardNavigation(open) : undefined;
  const guardedConfigurationLinks = {
    memory: guardedSettings(configurationLinks?.memory),
    models: guardedSettings(configurationLinks?.models),
    runtime: guardedSettings(configurationLinks?.runtime),
    externalTools: guardedSettings(configurationLinks?.externalTools),
    skills: guardedSettings(configurationLinks?.skills),
  };
  const renderContextBar = () =>
    isEditing ? (
      <Alert
        type="info"
        showIcon
        title={t("editingAgentDraftFrom", nextRevisionNumber, revisionInfo?.revision ?? "")}
      />
    ) : (
      <div className="agent-context-bar">
        <div className="agent-context-left">
          <label className="agent-inline-select">
            <span>{t("viewVersion")}</span>
            <select
              aria-label={t("selectVersionToView")}
              value={activeRevisionId ?? ""}
              onChange={(event) => setSelected(event.target.value)}
            >
              {items.map((item) => {
                const info = lookupRevisionLabel(revisionMap, id, item.id);
                return (
                  <option key={item.id} value={item.id}>
                    {formatRevisionLabel({ info, fallbackStatus: item.status }, t)}
                  </option>
                );
              })}
            </select>
          </label>
          {revisionInfo && (
            <span className="agent-version-context">
              {formatTimestamp(revisionInfo.createdAt, localeOf(t))} ·{" "}
              {formatAgentCreator(revisionInfo, t)}
              {revisionInfo.versionNotes?.trim() && (
                <> · {t("versionNoteLabel", revisionInfo.versionNotes)}</>
              )}
            </span>
          )}
        </div>
        <Tag>{t("agentReadOnly")}</Tag>
      </div>
    );

  return (
    <div className="agent-page agent-page-wide">
      {breadcrumbTarget &&
        createPortal(
          <>
            <button type="button" onClick={() => guardNavigation(onBack)}>
              {t("agents")}
            </button>
            <span aria-hidden="true">/</span>
            <strong title={displayedName}>{displayedName}</strong>
          </>,
          breadcrumbTarget,
        )}
      {/* 统一 Agent 详情页头 */}
      <div className="agent-detail-head">
        <div className="agent-detail-identity">
          <div className="agent-detail-title-block">
            <div className="agent-detail-title-row">
              <Typography.Title level={1} style={{ margin: 0 }}>
                {displayedName}
              </Typography.Title>
              <RevisionStatus status={definition.status} />
              {isLiveInUserApp && (
                <Tag color="success">
                  <span className="user-app-live-dot" />
                  {t("inUseByUserAppLeading")}
                </Tag>
              )}
              {isBoundButClosed && <Tag color="warning">{t("connectedUserAppOff")}</Tag>}
            </div>
            <div className="agent-detail-sub">
              {resolvedOverviewRevision?.content.description && (
                <>
                  <span>{resolvedOverviewRevision.content.description}</span>
                  <span>·</span>
                </>
              )}
              {currentSummary && definition.currentRevisionId && (
                <RevisionLabel
                  revisionId={definition.currentRevisionId}
                  info={currentInfo}
                  fallbackStatus={currentSummary.status}
                  showCopy={false}
                />
              )}
              {t === zh ? (
                <Tooltip
                  title={
                    <span style={{ whiteSpace: "pre-line" }}>
                      {t(
                        "agentIdAndLiveVersion",
                        id,
                        currentPublishedRevision
                          ? t("versionN", currentPublishedRevision)
                          : t("noneYet"),
                      )}
                    </span>
                  }
                >
                  <code className="agent-id-hint">{id}</code>
                </Tooltip>
              ) : (
                <Identifier value={id} />
              )}
              <span>·</span>
              <span>{t("updatedAt", formatTimestamp(definition.updatedAt, localeOf(t)))}</span>
            </div>
          </div>
        </div>

        <Space wrap className="agent-head-actions">
          {!isEditing && isLiveInUserApp && (
            <Button href={userAppHref()}>
              {t("openUserAppTrailing")}
              <ExportOutlined />
            </Button>
          )}
          {!isEditing && isBoundButClosed && onOpenUserAppSettings && (
            <Button onClick={() => guardNavigation(onOpenUserAppSettings)}>
              {t("turnOnUserAppLink")}
            </Button>
          )}
          {canManage && (
            <>
              {onOpenPlayground && (
                <Button onClick={() => guardNavigation(onOpenPlayground)}>
                  {t("tryInPlayground")}
                </Button>
              )}
              {!isRevoked && !isEditing && (
                <Button
                  disabled={writeLocked || !activeRevisionId}
                  onClick={() => {
                    if (activeRevisionId) requestStartEditDraft(activeRevisionId);
                  }}
                >
                  {t("editAsNewDraft")}
                </Button>
              )}
              {isRevoked && !isEditing && (
                <Button
                  type="primary"
                  disabled={baselineLocked}
                  title={baselineLockReason}
                  onClick={openRestoreModal}
                >
                  {t("restoreAgent")}
                </Button>
              )}
              {latestDraft && !isRevoked && !isEditing && (
                <Button
                  type="primary"
                  disabled={baselineLocked}
                  onClick={() => requestPublish(latestDraft.id)}
                >
                  {t("publishVersionN", latestDraft.revision)}
                </Button>
              )}
              {(onOpenEvaluations || (definition.status === "published" && !isEditing)) && (
                <details
                  className="agent-more-actions"
                  onBlur={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget))
                      event.currentTarget.open = false;
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector("summary")?.focus();
                  }}
                >
                  <summary aria-label={t("moreAgentActions")}>···</summary>
                  <div className="agent-more-panel">
                    {onOpenEvaluations && (
                      <Button
                        onClick={() =>
                          guardNavigation(() =>
                            onOpenEvaluations(id, latestDraft?.id ?? activeRevisionId),
                          )
                        }
                      >
                        {t("goToEvaluations")}
                      </Button>
                    )}
                    {!isEditing &&
                      definition.status === "published" &&
                      !isBoundToUserApp &&
                      onUpdateUserApp && (
                        <Button
                          disabled={baselineLocked}
                          onClick={() => {
                            setRebindError(undefined);
                            setRebindOpen(true);
                          }}
                        >
                          {t("setAsUserAppAgent")}
                        </Button>
                      )}
                    {definition.status === "published" && !isEditing && (
                      <Button
                        disabled={baselineLocked}
                        onClick={() => {
                          mutation.reset();
                          setDeactivateOpen(true);
                        }}
                      >
                        {t("disableAgent")}
                      </Button>
                    )}
                  </div>
                </details>
              )}
            </>
          )}
        </Space>
      </div>

      {/* 统一 5 标签栏 */}
      <div
        className="admin-tabs agent-detail-tabs"
        role="tablist"
        aria-label={t("agentDetailSections")}
      >
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            tabIndex={activeTab === tab.key ? 0 : -1}
            onKeyDown={(event) => {
              const index = tabs.indexOf(tab);
              const nextIndex = {
                ArrowRight: (index + 1) % tabs.length,
                ArrowLeft: (index + tabs.length - 1) % tabs.length,
                Home: 0,
                End: tabs.length - 1,
              }[event.key];
              if (nextIndex === undefined) return;
              const next = tabs[nextIndex];
              if (!next) return;
              event.preventDefault();
              event.currentTarget.parentElement
                ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                [nextIndex]?.focus();
              setActiveTab(next.key);
            }}
            className={`admin-tab${activeTab === tab.key ? " is-active" : ""}`}
            onClick={() => setActiveTab(tab.key)}
          >
            <span>{tab.label}</span>
            {tab.pill && (
              <span className={`agent-tab-pill${tab.pill.tone ? ` is-${tab.pill.tone}` : ""}`}>
                {tab.pill.text}
              </span>
            )}
          </button>
        ))}
      </div>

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
          action={
            canManage && !isEditing ? (
              <Button
                size="small"
                type="primary"
                disabled={baselineLocked}
                title={baselineLockReason}
                onClick={openRestoreModal}
              >
                {t("restoreAgent")}
              </Button>
            ) : undefined
          }
        />
      )}
      {publishedSuccess && (
        <section
          className="agent-publish-success-bar"
          role="status"
          aria-label={
            publishedSuccess.kind === "restored" ? t("restoreSuccessAria") : t("publishSuccessAria")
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
            <span>
              {publishedSuccess.kind === "restored"
                ? t("restoredApiHint")
                : isLiveInUserApp
                  ? t("userAppAutoFollows")
                  : t("publishedApiHint")}
              {publishedSuccess.kind !== "restored" && supersededDrafts.length > 0
                ? t("supersededDraftsCollapsed", supersededDrafts.length)
                : ""}
            </span>
          </div>
          <Space wrap size={8}>
            {isLiveInUserApp ? (
              <>
                <Button size="small" href={userAppHref()}>
                  {t("openUserAppTrailing")}
                  <ExportOutlined />
                </Button>
                <Button
                  size="small"
                  icon={copiedWorkbenchLink ? <CheckOutlined /> : <CopyOutlined />}
                  onClick={copyAppLink}
                >
                  {copiedWorkbenchLink ? t("appLinkCopied") : t("copyAppLink")}
                </Button>
              </>
            ) : (
              canManage &&
              onUpdateUserApp && (
                <Button
                  size="small"
                  type="primary"
                  disabled={baselineLocked}
                  onClick={() => {
                    setRebindError(undefined);
                    setRebindOpen(true);
                  }}
                >
                  {t("setAsUserAppAgent")}
                </Button>
              )
            )}
          </Space>
        </section>
      )}
      {notice && <Alert type="success" showIcon title={notice} />}
      {transferError && <Alert type="error" showIcon title={transferError} />}
      {mutation.isError && !revokeWork && !isEditing && (
        <Alert
          type="error"
          showIcon
          title={displayError(mutation.error, t)}
          action={
            <Button
              onClick={() => {
                mutation.reset();
                void history.refetch();
              }}
            >
              {t("refreshVersions")}
            </Button>
          }
        />
      )}

      {/* Tab 1: 概览 */}
      {activeTab === "overview" && (
        <div className="agent-tab-panel">
          {latestDraft && !isRevoked && (
            <section className="agent-draft-banner" aria-label={t("pendingDraftAria")}>
              <div className="agent-draft-banner-copy">
                <div className="agent-draft-banner-title">
                  <span>{t("pendingDraftLabel")}</span>
                  <RevisionLabel
                    revisionId={latestDraft.id}
                    info={latestDraftInfo}
                    fallbackStatus="draft"
                    showCopy={false}
                  />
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
                    ? t(
                        "recentEvaluation",
                        latestDraftBatch.suiteName,
                        latestDraftBatch.passedCases,
                        latestDraftBatch.totalCases,
                        formatPassRate(latestDraftBatch.passRate),
                      )
                    : canManage
                      ? t("evaluateBeforePublish")
                      : ""}
                </div>
              </div>
              <Space wrap size={8}>
                <Button
                  size="small"
                  onClick={() => {
                    setSelected(latestDraft.id);
                    setComparison(
                      definition.currentRevisionId &&
                        definition.currentRevisionId !== latestDraft.id
                        ? definition.currentRevisionId
                        : "",
                    );
                    setActiveTab("versions");
                  }}
                >
                  {t("viewDiff")}
                </Button>
                {canManage && (
                  <Button size="small" onClick={() => setActiveTab("evaluations")}>
                    {t("runEvaluation")}
                  </Button>
                )}
              </Space>
            </section>
          )}

          {/* 3 张真实指标卡 */}
          <section className="agent-kpi-grid" aria-label={t("keyRunsOverview")}>
            <div className="agent-kpi-card">
              <div className="agent-kpi-label">{t("productionRuns7d")}</div>
              <div className={metricsSummary ? "agent-kpi-val is-number" : "agent-kpi-val"}>
                {metricsQuery.isLoading ? (
                  t("loadingEllipsis")
                ) : metricsSummary ? (
                  <>
                    {metricsSummary.totalRuns.toLocaleString(localeOf(t))}{" "}
                    <small>{t("runsUnit")}</small>
                  </>
                ) : (
                  t("noRunData")
                )}
              </div>
              <div className="agent-kpi-meta">
                {metricsSummary
                  ? t(
                      "successRateLatency",
                      metricsSummary.successRate !== null
                        ? formatPassRate(metricsSummary.successRate)
                        : "—",
                      formatLatencyMs(metricsSummary.medianP50),
                    )
                  : t("liveConversationsOnly")}
              </div>
            </div>

            <div className="agent-kpi-card">
              {canManage ? (
                <>
                  <div className="agent-kpi-label">
                    {latestDraft
                      ? t("latestEvaluationDraft", latestDraft.revision)
                      : t("latestEvaluation")}
                  </div>
                  <div className={evaluationSummary ? "agent-kpi-val is-number" : "agent-kpi-val"}>
                    {recentEvalBatches.loading
                      ? t("loadingEllipsis")
                      : evaluationSummary
                        ? formatPassRate(evaluationSummary.passRate)
                        : t("notEvaluatedYet")}
                  </div>
                  <div className="agent-kpi-meta">
                    {evaluationSummary
                      ? t(
                          "evaluationPassedSummary",
                          evaluationSummary.passedCases,
                          evaluationSummary.totalCases,
                          evaluationSummary.suiteName,
                        )
                      : t("evaluateFirstHint")}
                    <button
                      type="button"
                      className="agent-inline-link"
                      onClick={() => setActiveTab("evaluations")}
                    >
                      {t("goToEvaluationArrow")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="agent-kpi-label">{t("status")}</div>
                  <div className="agent-kpi-val">{agentStatusLabels(t)[definition.status]}</div>
                  <div className="agent-kpi-meta">
                    {isLiveInUserApp
                      ? t("inUseByUserAppPath")
                      : isBoundButClosed
                        ? t("connectedUserAppOffShort")
                        : definition.status === "published"
                          ? t("allApiKeysCanCall")
                          : t("notPubliclyPublished")}
                  </div>
                </>
              )}
            </div>

            <div className="agent-kpi-card">
              <div className="agent-kpi-label">
                {isPublishedOverview ? t("liveCapabilities") : t("draftCapabilities")}
                {resolvedOverviewRevision
                  ? t("versionParen", resolvedOverviewRevision.revision)
                  : ""}
              </div>
              <div
                className={
                  overviewToolsSummary?.total !== undefined
                    ? "agent-kpi-val is-number"
                    : "agent-kpi-val"
                }
              >
                {resolvedOverviewRevision ? (
                  overviewToolsSummary?.total !== undefined ? (
                    <>
                      {overviewToolsSummary.total} <small>{t("toolsPrefix")}</small>
                      {resolvedOverviewRevision.content.skillVersions.length} <small>Skill</small>
                    </>
                  ) : (
                    <>
                      {t(
                        "platformDefaultToolsSummary",
                        resolvedOverviewRevision.content.skillVersions.length,
                        " ",
                      )}
                      {t === zh && <small>Skill</small>}
                    </>
                  )
                ) : (
                  t("loadingEllipsis")
                )}
              </div>
              <div className="agent-kpi-meta">
                {resolvedOverviewRevision
                  ? resolvedOverviewRevision.content.tools.mode === "platform_default"
                    ? t("usePlatformDefaultTools")
                    : t(
                        "configuredToolsSummary",
                        resolvedOverviewRevision.content.tools.toolCallingMode === "ptc"
                          ? t("programmaticCalling")
                          : t("nativeCalling"),
                      )
                  : t("loadingVersionSnapshot")}
              </div>
            </div>
          </section>

          <div className="agent-overview-grid">
            <div className="agent-col-stack">
              <Card
                title={
                  resolvedOverviewRevision
                    ? t(
                        "nameWithVersion",
                        isPublishedOverview ? t("liveConfigSummary") : t("draftConfigSummary"),
                        resolvedOverviewRevision.revision,
                      )
                    : isPublishedOverview
                      ? t("liveConfigSummary")
                      : t("draftConfigSummary")
                }
                extra={
                  <Button size="small" onClick={() => setActiveTab("config")}>
                    {t("viewFullConfig")}
                  </Button>
                }
              >
                {resolvedOverviewRevision ? (
                  <div className="agent-fields">
                    <dl className="agent-kv-grid">
                      <div className="agent-kv-item">
                        <dt>{t("modelBinding")}</dt>
                        <dd>
                          {summarizeModel(resolvedOverviewRevision.content.model, t).primary}
                          <span className="agent-kv-sub">
                            {resolvedOverviewRevision.content.model.mode === "platform_default" &&
                            defaultModelSummary
                              ? t("currentlyInEffect", defaultModelSummary)
                              : summarizeModel(resolvedOverviewRevision.content.model, t).secondary}
                          </span>
                        </dd>
                      </div>
                      <div className="agent-kv-item">
                        <dt>{t("toolAssembly")}</dt>
                        <dd>
                          {overviewToolsSummary?.headline}
                          <span className="agent-kv-sub">{overviewToolsSummary?.detail}</span>
                        </dd>
                      </div>
                      <div className="agent-kv-item">
                        <dt>{t("executionAndLongTermMemory")}</dt>
                        <dd>
                          {resolvedOverviewRevision.content.sandboxIdleAction === "kill"
                            ? t("idleDestroyLabel")
                            : t("idlePauseLabel")}{" "}
                          ·{" "}
                          {resolvedOverviewRevision.content.memory.mode === "platform_default"
                            ? t("memoryFollowsPlatform")
                            : resolvedOverviewRevision.content.memory.longTermEnabled
                              ? t("longTermMemoryOn")
                              : t("longTermMemoryOff")}{" "}
                          ·{" "}
                          {resolvedOverviewRevision.content.browserEnabled
                            ? t("sandboxBrowserOn")
                            : t("sandboxBrowserOff")}
                          <span className="agent-kv-sub">
                            {resolvedOverviewRevision.content.browserEnabled
                              ? t("browserSkillMounted")
                              : resolvedOverviewRevision.content.harnessPrompt !== undefined
                                ? t("harnessCustomized")
                                : t("harnessPlatformDefaultLabel")}
                          </span>
                        </dd>
                      </div>
                    </dl>

                    <div className="agent-prompt-snippet">
                      <div className="agent-prompt-snippet-head">
                        <span>
                          {t(
                            "instructionsExcerpt",
                            resolvedOverviewRevision.revision,
                            " ",
                            utf8ByteLength(
                              resolvedOverviewRevision.content.operatorInstructions,
                            ).toLocaleString(localeOf(t)),
                            " ",
                            AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString(localeOf(t)),
                          )}
                        </span>
                        <button
                          type="button"
                          className="agent-inline-link"
                          onClick={() => setActiveTab("config")}
                        >
                          {t("viewFullText")}
                        </button>
                      </div>
                      <div className="agent-prompt-snippet-body">
                        {resolvedOverviewRevision.content.operatorInstructions}
                      </div>
                    </div>
                  </div>
                ) : (
                  <Spin />
                )}
              </Card>

              <Card
                title={t("recentVersionActivity")}
                extra={
                  <Button size="small" onClick={() => setActiveTab("versions")}>
                    {t("allVersionsArrow")}
                  </Button>
                }
              >
                <ul className="agent-mini-rev-list">
                  {items
                    .filter((item) => !isSupersededDraft(item, currentPublishedRevision))
                    .slice(0, 5)
                    .map((item) => {
                      const info = lookupRevisionLabel(revisionMap, id, item.id);
                      return (
                        <li key={item.id} className="agent-mini-rev-row">
                          <div className="agent-mini-rev-copy">
                            <div className="agent-mini-rev-title">
                              <RevisionLabel
                                revisionId={item.id}
                                info={info}
                                fallbackStatus={item.status}
                              />
                              {item.id === onlineRevisionId && (
                                <Tag color="success">{t("currentlyLive")}</Tag>
                              )}
                            </div>
                            <div className="agent-mini-rev-meta">
                              {formatTimestamp(item.createdAt, localeOf(t))} ·{" "}
                              {formatAgentCreator(item, t)}
                              {item.changedSections && item.changedSections.length > 0
                                ? t(
                                    "changesPrefix",
                                    item.changedSections
                                      .map((sec) => sectionLabels(t)[sec])
                                      .join(localeOf(t) === "en" ? ", " : "、"),
                                  )
                                : item.revision === 1
                                  ? t("initialVersion")
                                  : ""}
                            </div>
                          </div>
                          <Button
                            size="small"
                            onClick={() => {
                              setSelected(item.id);
                              setActiveTab("versions");
                            }}
                          >
                            {t("details")}
                          </Button>
                        </li>
                      );
                    })}
                  {supersededDrafts.length > 0 && (
                    <li className="agent-mini-rev-row">
                      <div className="agent-mini-rev-meta">
                        {t("supersededDraftsHidden", supersededDrafts.length)}
                      </div>
                      <Button size="small" type="link" onClick={() => setActiveTab("versions")}>
                        {t("expandToView")}
                      </Button>
                    </li>
                  )}
                </ul>
              </Card>
            </div>

            <div className="agent-col-stack">
              <Card title={t("deliveryStatus")}>
                <div className="user-app-delivery-stack">
                  <div
                    className={`user-app-delivery-row${
                      isLiveInUserApp ? " is-active" : isBoundButClosed ? " is-warning" : ""
                    }`}
                  >
                    <div className="user-app-delivery-head">
                      <strong>
                        {isLiveInUserApp && <span className="user-app-live-dot" />}
                        {t("builtinUserAppPath")}
                      </strong>
                      {isLiveInUserApp ? (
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
                    {isLiveInUserApp ? (
                      <>
                        <p>
                          {t("endUserAccessPrefix")}
                          <code>/app</code>
                          {t("endUserAccessSuffix")}
                          {currentPublishedRevision
                            ? t("currentVersionParen", currentPublishedRevision)
                            : ""}
                          {t === zh ? "。" : "."}
                        </p>
                        <Space wrap size={6}>
                          <Button size="small" href={userAppHref()}>
                            {t("openUserAppTrailing")}
                            <ExportOutlined />
                          </Button>
                          <Button
                            size="small"
                            icon={copiedWorkbenchLink ? <CheckOutlined /> : <CopyOutlined />}
                            onClick={copyAppLink}
                          >
                            {copiedWorkbenchLink ? t("linkCopied") : t("copyAppLink")}
                          </Button>
                          {onOpenUserAppSettings && (
                            <Button
                              size="small"
                              type="link"
                              onClick={() => guardNavigation(onOpenUserAppSettings)}
                            >
                              {t("userAppSettingsArrow")}
                            </Button>
                          )}
                        </Space>
                      </>
                    ) : isBoundButClosed ? (
                      <>
                        <p>
                          {t("connectedButAppOff", " ")}
                          <code>/app</code>
                          {t("andJoiner")}
                          <code>/</code>
                          {t("return404")}
                        </p>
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
                        <p>
                          {t("userAppCurrentlyUsingPrefix")}
                          <strong>{currentBoundAgentName}</strong>
                          {t("userAppCurrentlyUsingSuffix")}
                        </p>
                        <Space wrap size={6}>
                          {canManage && onUpdateUserApp && (
                            <Button
                              size="small"
                              type="primary"
                              disabled={baselineLocked}
                              onClick={() => {
                                setRebindError(undefined);
                                setRebindOpen(true);
                              }}
                            >
                              {t("setAsUserAppAgent")}
                            </Button>
                          )}
                          {onOpenUserAppSettings && (
                            <Button
                              size="small"
                              type="link"
                              onClick={() => guardNavigation(onOpenUserAppSettings)}
                            >
                              {t("viewUserAppSettings")}
                            </Button>
                          )}
                        </Space>
                      </>
                    ) : isRevoked ? (
                      <p>{t("revokedCannotConnect")}</p>
                    ) : (
                      <p>{t("onlyPublishedCanConnect")}</p>
                    )}
                  </div>

                  <div className="user-app-delivery-row">
                    <div className="user-app-delivery-head">
                      <strong>{t("publicApiThreads")}</strong>
                      <Tag color={isRevoked ? "error" : "default"}>
                        {definition.status === "published"
                          ? t("allApiKeysCanCall")
                          : isRevoked
                            ? t("revokedNotCallableDot")
                            : t("pendingPublish")}
                      </Tag>
                    </div>
                    {definition.status === "published" ? (
                      <>
                        <p>
                          {t("callerPassesPrefix")}
                          <code>agentDefinitionId: &quot;{id}&quot;</code>
                          {t("callerPassesSuffix", " ")}
                        </p>
                        <div>
                          <Button
                            size="small"
                            icon={copiedAgentId ? <CheckOutlined /> : <CopyOutlined />}
                            onClick={copyAgentId}
                          >
                            {copiedAgentId ? t("agentIdCopied") : t("copyAgentId")}
                          </Button>
                        </div>
                      </>
                    ) : isRevoked ? (
                      <p>{t("revokedNoApiCalls")}</p>
                    ) : (
                      <p>{t("callableAfterPublish")}</p>
                    )}
                  </div>
                </div>
              </Card>

              <Card
                title={t("userAppWelcomePreview")}
                extra={
                  isLiveInUserApp ? (
                    <Button size="small" type="link" href={userAppHref()}>
                      {t("openUserAppTrailing")}
                      <ExportOutlined />
                    </Button>
                  ) : undefined
                }
              >
                {resolvedOverviewRevision ? (
                  <AgentWorkbenchPreview
                    displayName={resolvedOverviewRevision.content.displayName}
                    description={resolvedOverviewRevision.content.description}
                    welcomeMessage={resolvedOverviewRevision.content.welcomeMessage}
                    suggestedQuestions={resolvedOverviewRevision.content.suggestedQuestions}
                  />
                ) : (
                  <Spin />
                )}
              </Card>
            </div>
          </div>
        </div>
      )}

      {(activeTab === "config" || activeTab === "tools") && (
        <div className="agent-tab-panel">
          {renderContextBar()}
          {active.isError ? (
            <Alert type="error" showIcon title={displayError(active.error, t)} />
          ) : safeActiveData ? (
            <AgentDefinitionEditor
              key={`${activeTab}-${draftSession?.newRevisionId ?? safeActiveData.id}`}
              mode={activeTab}
              readOnly={!isEditing}
              availabilityKnown={canManage}
              initial={safeActiveData.content}
              defaultHarnessPrompt={defaultHarnessPrompt}
              defaultModelSummary={defaultModelSummary}
              platformMemoryEnabled={platformMemoryEnabled}
              builtinToolLimit={builtinToolLimit}
              sandboxBrowserStatus={sandboxBrowserStatus}
              pinnedModelOptions={pinnedModelOptions}
              pinnedModelCatalog={pinnedModelCatalog}
              webToolsConfiguration={webToolsConfiguration}
              onOpenWebTools={guardedSettings(onOpenWebTools)}
              externalToolOptions={externalToolOptions}
              skillOptions={skillOptions}
              skillApi={skillApi}
              onSkillPublished={onSkillPublished}
              nextRevisionNumber={nextRevisionNumber}
              controlledWorkspace={isEditing ? draftWorkspace : undefined}
              onControlledWorkspaceChange={isEditing ? changeDraftWorkspace : undefined}
              onNavigateTools={() => setActiveTab("tools")}
              onOpenSandboxSettings={guardedSettings(onOpenSandboxSettings)}
              configurationLinks={guardedConfigurationLinks}
              versionsSummary={
                <Card
                  title={t("versionHistory")}
                  extra={
                    <Button size="small" type="link" onClick={() => setActiveTab("versions")}>
                      {t("allVersionsArrow")}
                    </Button>
                  }
                >
                  <ul className="agent-mini-rev-list">
                    {items
                      .filter((item) => !isSupersededDraft(item, currentPublishedRevision))
                      .slice(0, 3)
                      .map((item) => (
                        <li key={item.id} className="agent-mini-rev-row">
                          <RevisionLabel
                            revisionId={item.id}
                            info={lookupRevisionLabel(revisionMap, id, item.id)}
                            fallbackStatus={item.status}
                          />
                          <span className="agent-muted-text">
                            {formatTimestamp(item.createdAt, localeOf(t))}
                          </span>
                        </li>
                      ))}
                  </ul>
                </Card>
              }
              saving={busy}
              writeDisabled={writeLocked}
              onCancel={requestCancelEditDraft}
              onSave={saveDraft}
            />
          ) : (
            <Spin />
          )}
        </div>
      )}

      {/* Tab 4: 版本与发布 */}
      {activeTab === "versions" && (
        <div className="agent-versions-workspace">
          <Card
            title={t("versionHistory")}
            extra={<span className="agent-muted-text">{t("hoverVersionForRawId")}</span>}
          >
            {isDraftDirty && (
              <Alert
                type="info"
                showIcon
                title={t("unsavedDraftBlocksAction")}
                style={{ marginBottom: 12 }}
              />
            )}
            <ul className="agent-rev-timeline">
              {groupedHistory.map((entry) => {
                if (entry.kind === "superseded-group") {
                  const isExpanded =
                    expandedDraftGroups.has(entry.key) ||
                    entry.items.some((item) => item.id === activeRevisionId);
                  const first = entry.items[0];
                  const last = entry.items[entry.items.length - 1];
                  return (
                    <li
                      key={`fold-${entry.key}`}
                      className="agent-rev-fold-wrapper agent-rev-superseded-wrapper"
                    >
                      <button
                        type="button"
                        className="agent-draft-fold-row is-superseded"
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
                            "collapsedSupersededDrafts",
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
                              info={lookupRevisionLabel(revisionMap, id, item.id)}
                              isCurrent={item.id === onlineRevisionId}
                              isRevokedCurrent={
                                isRevoked && item.id === definition.currentRevisionId
                              }
                              isSuperseded
                              isSelected={activeRevisionId === item.id}
                              canManage={canManage}
                              definitionRevoked={isRevoked}
                              busy={busy}
                              editLocked={writeLocked}
                              baselineLocked={baselineLocked}
                              baselineLockReason={baselineLockReason}
                              nested
                              onSelect={() => setSelected(item.id)}
                              onEdit={() => requestStartEditDraft(item.id, "config")}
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
                if (entry.kind === "draft-group") {
                  const isExpanded =
                    expandedDraftGroups.has(entry.key) ||
                    entry.items.some((item) => item.id === activeRevisionId);
                  const first = entry.items[0];
                  const last = entry.items[entry.items.length - 1];
                  return (
                    <li key={`fold-${entry.key}`} className="agent-rev-fold-wrapper">
                      <button
                        type="button"
                        className="agent-draft-fold-row"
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
                            "collapsedIntermediateDrafts",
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
                              info={lookupRevisionLabel(revisionMap, id, item.id)}
                              isCurrent={item.id === onlineRevisionId}
                              isRevokedCurrent={
                                isRevoked && item.id === definition.currentRevisionId
                              }
                              isSelected={activeRevisionId === item.id}
                              canManage={canManage}
                              definitionRevoked={isRevoked}
                              busy={busy}
                              editLocked={writeLocked}
                              baselineLocked={baselineLocked}
                              baselineLockReason={baselineLockReason}
                              nested
                              onSelect={() => setSelected(item.id)}
                              onEdit={() => requestStartEditDraft(item.id, "config")}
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
                    info={lookupRevisionLabel(revisionMap, id, item.id)}
                    isCurrent={item.id === onlineRevisionId}
                    isRevokedCurrent={isRevoked && item.id === definition.currentRevisionId}
                    isSelected={activeRevisionId === item.id}
                    canManage={canManage}
                    definitionRevoked={isRevoked}
                    busy={busy}
                    editLocked={writeLocked}
                    baselineLocked={baselineLocked}
                    baselineLockReason={baselineLockReason}
                    onSelect={() => setSelected(item.id)}
                    onEdit={() => requestStartEditDraft(item.id, "config")}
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
            title={
              safeActiveData
                ? t("versionDetailsAndCompare", safeActiveData.revision)
                : t("versionDetails")
            }
          >
            <div className="agent-diff-toolbar">
              <div className="agent-diff-pickers">
                <label className="agent-field agent-inline-picker">
                  <span>{t("currentlyViewing")}</span>
                  <select
                    aria-label={t("currentlyViewingVersion")}
                    value={activeRevisionId ?? ""}
                    onChange={(event) => setSelected(event.target.value)}
                  >
                    {items.map((item) => {
                      const info = lookupRevisionLabel(revisionMap, id, item.id);
                      return (
                        <option key={item.id} value={item.id}>
                          {formatRevisionLabel({ info, fallbackStatus: item.status }, t)}
                        </option>
                      );
                    })}
                  </select>
                </label>
                {items.length > 1 && (
                  <CompareSelect
                    items={items}
                    activeId={activeRevisionId}
                    comparison={safeComparison}
                    revisionMap={revisionMap}
                    definitionId={id}
                    onCompare={setComparison}
                  />
                )}
              </div>
              <Space wrap size={8}>
                {safeComparison && safeComparison !== activeRevisionId && (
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
                        if (!activeRevisionId || !safeComparison) return;
                        const prevActive = activeRevisionId;
                        setSelected(safeComparison);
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
                      <span className="agent-mono agent-muted-text" title={safeActiveData.digest}>
                        sha256:{safeActiveData.digest.slice(0, 12)}…
                      </span>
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
      )}

      {/* Tab 5: 评测（就地选集、发起、看结果并发布） */}
      {activeTab === "evaluations" && canManage && (
        <div className="agent-tab-panel">
          <AgentInlineEvaluationPanel
            key={`${session}:${id}`}
            api={evaluationRedesignApi}
            session={session}
            definitionId={id}
            agentName={displayedName}
            currentRevisionId={onlineRevisionId}
            latestDraft={isRevoked ? undefined : latestDraft}
            revisions={items}
            definitionRevoked={isRevoked}
            read={readEvaluation}
            write={(request) => access.write(permissionScope, "evaluation", request)}
            writeLocked={writeLocked}
            isScopeCurrent={() => access.isCurrent(permissionScope)}
            baselineLocked={baselineLocked}
            baselineLockReason={baselineLockReason}
            onRequestPublish={requestPublish}
            onOpenSuite={guardedOpenSuite}
            onOpenEvaluations={guardedOpenEvaluations}
            onOpenRun={guardedOpenRun}
          />
        </div>
      )}

      {/* 未保存草稿切换/退出确认弹窗 */}
      {pendingDiscardAction && (
        <Modal
          open
          title={t("discardUnsavedDraftTitle")}
          okText={t("discardAndContinue")}
          cancelText={t("keepEditing")}
          okButtonProps={{
            danger: true,
            disabled: pendingDiscardAction.kind === "switch" && writeLocked,
          }}
          onCancel={() => setPendingDiscardAction(undefined)}
          onOk={confirmDiscardAction}
        >
          <p>{t("discardUnsavedDraftBody")}</p>
        </Modal>
      )}

      {/* 停用确认弹窗 */}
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
            {mutation.error && (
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

      {/* 紧急撤销确认弹窗 */}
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
            {mutation.error && (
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

      {canManage && onUpdateUserApp && (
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
            if (rebindBusy) return;
            setRebindBusy(true);
            setRebindError(undefined);
            void onUpdateUserApp({
              expectedGeneration: effectiveUserApp.generation,
              requestId: crypto.randomUUID(),
              enabled: effectiveUserApp.enabled,
              boundAgentDefinitionId: id,
            })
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

      {/* 轻量发布确认弹窗（展示最近评测作参考，不阻挡） */}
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
          onOpenSuite={
            guardedOpenSuite
              ? (suiteId) =>
                  guardedOpenSuite(suiteId, {
                    definitionId: id,
                    revisionId: publishTarget.revisionId,
                  })
              : undefined
          }
          onGoToEvaluations={() => setActiveTab("evaluations")}
          browserBlockedSummary={
            sandboxBrowserStatus?.status === "missing_template" ||
            sandboxBrowserStatus?.status === "unverified"
              ? sandboxBrowserSummary(sandboxBrowserStatus, t)
              : undefined
          }
          targetBrowserEnabled={(() => {
            const loaded = [safeActiveData, resolvedOverviewRevision, safeCompareData].find(
              (candidate) => candidate?.id === publishTarget.revisionId,
            );
            return loaded === undefined ? undefined : loaded.content.browserEnabled === true;
          })()}
          loadTargetBrowserEnabled={async () => {
            const target = await api.readAgentRevision(id, publishTarget.revisionId);
            return target.content.browserEnabled === true;
          }}
          onOpenSandboxSettings={onOpenSandboxSettings}
          onPublished={() => {
            if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
            const publishedItem = items.find((item) => item.id === publishTarget.revisionId);
            setPublishTarget(undefined);
            setNotice(undefined);
            setPublishedSuccess({
              revision: publishedItem?.revision,
              kind: "published",
            });
          }}
        />
      )}

      {/* 已撤销 Agent 独立恢复确认弹窗 */}
      {canManage && restoreOpen && isRevoked && (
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
          onRestore={(targetRevisionId, expectedGeneration) =>
            writeBaseline(() =>
              api.restoreAgentDefinition(id, {
                revisionId: targetRevisionId,
                expectedGeneration,
              }),
            )
          }
          onRefresh={() => history.refetch()}
          onClose={() => setRestoreOpen(false)}
          onRestored={(restoredRevision) => {
            if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
            setRestoreOpen(false);
            setNotice(undefined);
            setSelected(restoredRevision.id);
            setPublishedSuccess({
              revision: restoredRevision.revision,
              kind: "restored",
            });
          }}
        />
      )}
    </div>
  );
}

function RevisionHistoryRow({
  item,
  info,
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
  onEdit,
  onPublish,
  onRevoke,
}: {
  readonly item: AdminAgentRevisionHistory["items"][number];
  readonly info: ReturnType<typeof lookupRevisionLabel>;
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
  readonly onEdit: () => void;
  readonly onPublish: () => void;
  readonly onRevoke: () => void;
}) {
  const { t } = useAdminCopy();
  return (
    <li
      className={`agent-rev-item${isSelected ? " is-selected" : ""}${nested ? " is-nested" : ""}${isSuperseded ? " is-superseded" : ""}`}
    >
      <div className="agent-rev-item-top">
        <RevisionLabel revisionId={item.id} info={info} fallbackStatus={item.status} />
        <Space size={4} wrap>
          {isSuperseded ? <Tag>{t("superseded")}</Tag> : <RevisionStatus status={item.status} />}
          {isRevokedCurrent && <Tag>{t("currentVersionBeforeRevoke")}</Tag>}
          {isCurrent && <Tag color="success">{t("currentlyLive")}</Tag>}
        </Space>
      </div>
      <div className="agent-rev-item-meta">
        <span>{formatTimestamp(item.createdAt, localeOf(t))}</span>
        <span>·</span>
        <span>{formatAgentCreator(item, t)}</span>
      </div>
      <div className="agent-rev-item-notes">{notesSummary(item.versionNotes, t)}</div>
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
          {t("viewVersionN", item.revision)}
        </Button>
        {canManage && !definitionRevoked && (
          <Button size="small" disabled={busy || editLocked} onClick={onEdit}>
            {t("editAsNewDraft")}
          </Button>
        )}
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
  read: (revisionId: string) => Promise<AgentRevisionDto>,
  session: string,
  permissionScope: string,
  id: string,
  revisionId: string | undefined,
) {
  return useQuery({
    queryKey: revisionKey(session, permissionScope, id, revisionId),
    queryFn: () => read(revisionId ?? ""),
    enabled: revisionId !== undefined,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
}

function CompareSelect({
  items,
  activeId,
  comparison,
  revisionMap,
  definitionId,
  onCompare,
}: {
  readonly items: AdminAgentRevisionHistory["items"];
  readonly activeId: string | undefined;
  readonly comparison: string;
  readonly revisionMap: ReturnType<typeof buildRevisionLabelMap>;
  readonly definitionId: string;
  readonly onCompare: (id: string) => void;
}) {
  const { t } = useAdminCopy();
  return (
    <label className="agent-field agent-inline-picker">
      <span>{t("compareVersion")}</span>
      <select
        value={comparison === activeId ? "" : comparison}
        onChange={(event) => onCompare(event.target.value)}
      >
        <option value="">{t("noComparison")}</option>
        {items
          .filter((item) => item.id !== activeId)
          .map((item) => {
            const info = lookupRevisionLabel(revisionMap, definitionId, item.id);
            return (
              <option key={item.id} value={item.id}>
                {formatRevisionLabel({ info, fallbackStatus: item.status }, t)}
              </option>
            );
          })}
      </select>
    </label>
  );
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
