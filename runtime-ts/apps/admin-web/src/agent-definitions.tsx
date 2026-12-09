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
import { AgentDefinitionEditor, AgentWorkbenchPreview } from "./agent-definition-editor.js";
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
} from "./user-app-api.js";
import { RebindUserAppModal } from "./user-app-modals.js";
import {
  isWebToolName,
  isWebToolPlatformEffective,
  WEB_TOOL_CATALOG,
} from "./web-tools-helpers.js";

export const agentStatusLabels = {
  draft: "草稿",
  published: "已发布",
  disabled: "已停用",
  revoked: "已撤销",
} as const;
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

function RevisionStatus({ status }: { readonly status: keyof typeof agentStatusLabels }) {
  return (
    <Tag
      color={
        status === "published"
          ? "success"
          : status === "revoked"
            ? "error"
            : status === "draft"
              ? "warning"
              : "default"
      }
    >
      {agentStatusLabels[status]}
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
  readonly loadDefaultModelSummary?: (() => Promise<string | undefined>) | undefined;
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
  loadDefaultModelSummary,
  loadPinnedModelCatalog,
  loadWebToolsConfiguration,
  userAppSettings,
  onUpdateUserApp,
  onOpenUserAppSettings,
  onOpenWebTools,
  onOpenSandboxSettings,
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
  const client = useQueryClient();
  const purge = usePurgeAgentSession(session);
  const [access] = useState(() => new AgentAccess(sessionToken));
  const accessState = useSyncExternalStore(access.subscribe, access.getSnapshot);
  const { scope: permissionScope, denied } = accessState;
  const prevScopeRef = useRef<string | undefined>(undefined);
  const [importOpen, setImportOpen] = useState(false);
  const [importResult, setImportResult] = useState<string>();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | keyof typeof agentStatusLabels>("all");
  const [rebindTargetId, setRebindTargetId] = useState<string>();
  const [rebindBusy, setRebindBusy] = useState(false);
  const [rebindError, setRebindError] = useState<string>();
  const [rebindNotice, setRebindNotice] = useState<string>();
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
        if (!permissions.canRead) throw new AdminApiError("当前账号无权读取 Agent。", 403, false);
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

  const defaultModelQuery = useQuery({
    queryKey: agentSessionKey(session, "default-model-summary"),
    queryFn: () => loadDefaultModelSummary?.() ?? Promise.resolve(undefined),
    enabled:
      !denied &&
      typeof loadDefaultModelSummary === "function" &&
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
    return <Alert type="error" showIcon title="会话已失效或权限已变更，请重新登录后刷新。" />;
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
        title={(permissionQuery.error ?? query.error)?.message ?? "后台服务暂时不可用。"}
        action={<Button onClick={() => void refetchList()}>重试</Button>}
      />
    );
  if (!query.data || query.data.canManage !== accessState.canManage) {
    return <Spin aria-label="正在读取 Agent 列表" />;
  }
  const reconnecting = permissionQuery.isError;
  const writeLocked = Boolean(agentWriteLock(accessState, "draft"));
  const reconnectingBanner = reconnecting ? (
    <Alert
      type="warning"
      showIcon
      title="正在重新连接，权限复核暂时失败，已保留当前草稿并暂时禁止写入与导出。"
      action={
        <Button size="small" onClick={() => void revalidatePermissions()}>
          立即重连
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
          defaultModelSummary={defaultModelQuery.data}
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
          onOpen={onOpen}
          onBack={onBack}
        />
      </>
    ) : (
      <Alert type="warning" showIcon title="当前账号只有已发布版本的读取权限。" />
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
          defaultModelSummary={defaultModelQuery.data}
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
      ? "Hoox 默认助手"
      : effectiveUserApp.boundAgentDefinitionId);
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
      const creatorName = formatAgentCreator(revision);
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
          <Typography.Title level={1}>Agent 列表</Typography.Title>
          <Typography.Text type="secondary">
            管理平台内所有 Agent 的发布状态、当前版本与用户端绑定关系。
          </Typography.Text>
        </div>
        {canManage && (
          <Space>
            <Button disabled={writeLocked} onClick={() => setImportOpen(true)}>
              导入 YAML
            </Button>
            <Button type="primary" disabled={writeLocked} onClick={() => onOpen()}>
              新建 Agent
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
        <Empty description="没有可查看的 Agent" />
      ) : (
        <section className="agent-list-panel admin-card">
          <div className="agent-list-toolbar">
            <div className="agent-list-toolbar-left">
              <Input
                type="search"
                aria-label="搜索 Agent"
                placeholder="按名称、版本说明或 ID 搜索…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="agent-list-search"
                allowClear
              />
              <fieldset className="agent-filter-pills" aria-label="状态筛选">
                {(
                  [
                    ["all", "全部"],
                    ["published", "已发布"],
                    ["draft", "草稿"],
                    ["disabled", "已停用"],
                    ["revoked", "已撤销"],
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
                <col style={{ width: "28%" }} />
                <col style={{ width: "9%" }} />
                <col style={{ width: "18%" }} />
                <col style={{ width: "17%" }} />
                <col style={{ width: "13%" }} />
                <col style={{ width: 210 }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>状态</th>
                  <th>当前版本</th>
                  <th>用户端使用</th>
                  <th>最近更新</th>
                  <th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="agent-table-empty">
                      没有符合条件的 Agent。
                    </td>
                  </tr>
                ) : (
                  filteredItems.map(({ definition, revision }) => {
                    const name = revision?.displayName ?? definition.id;
                    const isBuiltin = definition.id === USER_APP_FALLBACK_AGENT_ID;
                    const isBound = definition.id === effectiveUserApp.boundAgentDefinitionId;
                    const isPublished = definition.status === "published";
                    const isRevoked = definition.status === "revoked";
                    const isLiveInUserApp = isBound && effectiveUserApp.enabled && isPublished;
                    const versionLabel = revision
                      ? formatRevisionLabel({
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
                        })
                      : "尚无版本";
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
                                {isBuiltin && <Tag>默认内置</Tag>}
                                {isLiveInUserApp && (
                                  <Tag color="success">
                                    <span className="user-app-live-dot" /> 用户端使用中
                                  </Tag>
                                )}
                                {isBound && !effectiveUserApp.enabled && isPublished && (
                                  <Tag color="warning">已绑定·用户端关闭</Tag>
                                )}
                              </div>
                              <div className="agent-list-id-row">
                                <Tooltip
                                  title={
                                    copiedListAgentId === definition.id
                                      ? "已复制 Agent ID"
                                      : "点击复制 Agent ID"
                                  }
                                >
                                  <button
                                    type="button"
                                    className={`agent-id-copy-chip${copiedListAgentId === definition.id ? " is-copied" : ""}`}
                                    aria-label={`复制 Agent ID ${definition.id}`}
                                    onClick={() => copyListAgentId(definition.id)}
                                  >
                                    <code className="agent-id-copy-text">{definition.id}</code>
                                    <span className="agent-id-copy-state" aria-hidden="true">
                                      {copiedListAgentId === definition.id ? (
                                        <>
                                          <CheckOutlined /> 已复制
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
                            {versionLabel}
                          </span>
                          <div
                            className="agent-list-note"
                            title={revision?.versionNotes ?? undefined}
                          >
                            {notesSummary(revision?.versionNotes)}
                          </div>
                        </td>
                        <td>
                          {isLiveInUserApp ? (
                            <div className="user-app-usage-cell">
                              <strong className="user-app-usage-active">当前用户端 Agent</strong>
                              <span className="agent-muted-text agent-sub-meta">入口：/app</span>
                            </div>
                          ) : isBound && isPublished ? (
                            <span className="user-app-usage-closed">已绑定（当前已关闭）</span>
                          ) : isPublished ? (
                            <div className="user-app-usage-cell">
                              <span>未绑定</span>
                              <span className="agent-muted-text agent-sub-meta">
                                可通过 API Key 调用
                              </span>
                            </div>
                          ) : isRevoked ? (
                            <div className="user-app-usage-cell">
                              <span className="agent-muted-text">已撤销，不可调用</span>
                              <span className="agent-muted-text agent-sub-meta">恢复后可绑定</span>
                            </div>
                          ) : (
                            <span className="agent-muted-text">发布后可绑定</span>
                          )}
                        </td>
                        <td>
                          <div>{formatTimestamp(definition.updatedAt)}</div>
                          {revision && (
                            <div className="agent-muted-text agent-sub-meta">
                              {formatAgentCreator(revision)}
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <Space size={4}>
                            {isLiveInUserApp ? (
                              <Button size="small" href="/app">
                                打开用户端 <ExportOutlined />
                              </Button>
                            ) : isPublished && !isBound && canManage && onUpdateUserApp ? (
                              <Button
                                size="small"
                                disabled={writeLocked}
                                onClick={() => {
                                  setRebindError(undefined);
                                  setRebindTargetId(definition.id);
                                }}
                              >
                                设为用户端
                              </Button>
                            ) : (
                              isRevoked &&
                              canManage && (
                                <Button
                                  size="small"
                                  disabled={writeLocked}
                                  onClick={() =>
                                    onOpen(definition.id, { tab: "versions", action: "restore" })
                                  }
                                >
                                  恢复
                                </Button>
                              )
                            )}
                            <Button size="small" onClick={() => onOpen(definition.id)}>
                              查看详情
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
      <div
        className={`user-app-binding-banner ${effectiveUserApp.enabled ? "is-enabled" : "is-disabled"}`}
      >
        <div className="user-app-binding-banner-copy">
          <strong>
            {effectiveUserApp.enabled
              ? `自带用户端（/app）当前使用：${boundAgentName}${boundAgentRevision !== undefined ? `（第 ${boundAgentRevision} 版）` : ""}`
              : `自带用户端已关闭（访问 /app 返回 404），原绑定：${boundAgentName}`}
          </strong>
          <span>所有已发布 Agent 均可通过 API Key 调用。</span>
        </div>
        <Space wrap size={8}>
          {effectiveUserApp.enabled && (
            <Button size="small" href="/app">
              打开用户端 <ExportOutlined />
            </Button>
          )}
          {onOpenUserAppSettings && (
            <Button size="small" onClick={onOpenUserAppSettings}>
              用户端设置 →
            </Button>
          )}
        </Space>
      </div>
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
                setRebindNotice(`用户端已切换绑定为「${targetName}」。`);
              })
              .catch((reason: unknown) => {
                setRebindError(
                  reason instanceof Error ? reason.message : "切换用户端绑定失败，请重试。",
                );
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
  const [yaml, setYaml] = useState("");
  const [definitionId, setDefinitionId] = useState("");
  const [validation, setValidation] = useState<{
    valid: boolean;
    errors?: readonly { path: string; code: string; message: string }[];
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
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
      setError(reason instanceof Error ? reason.message : "配置校验失败");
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
          await onImported(
            definitionId ? "已追加新的草稿版本，未发布。" : "已导入新的 Agent 草稿，未发布。",
          );
        },
      );
    } catch (reason) {
      if (!mountedRef.current || !access.isCurrent(permissionScope)) return;
      setError(reason instanceof Error ? reason.message : "导入失败");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      title="导入 Agent YAML 配置"
      width={760}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={busy} onClick={onClose}>
          取消
        </Button>,
        <Button
          key="validate"
          loading={busy}
          disabled={writeLocked || !yaml.trim()}
          onClick={() => void validate()}
        >
          校验配置
        </Button>,
        <Button
          key="import"
          type="primary"
          loading={busy}
          disabled={writeLocked || !validation?.valid}
          onClick={() => void confirmImport()}
        >
          确认导入为草稿
        </Button>,
      ]}
    >
      <Space orientation="vertical" style={{ width: "100%" }}>
        <label className="agent-field">
          <span>导入目标</span>
          <select
            aria-label="导入目标"
            value={definitionId}
            onChange={(event) => {
              inputVersion.current += 1;
              setDefinitionId(event.target.value);
              setValidation(undefined);
            }}
          >
            <option value="">新建 Agent</option>
            {items.map(({ definition, revision }) => (
              <option key={definition.id} value={definition.id}>
                追加到 {revision?.displayName ?? definition.id}（{definition.id}）
              </option>
            ))}
          </select>
        </label>
        <label className="agent-field">
          <span>上传 YAML 文件</span>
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
          aria-label="Agent YAML 配置"
          rows={14}
          value={yaml}
          onChange={(event) => changeYaml(event.target.value)}
          placeholder="粘贴 schemaVersion: 1 的 Agent YAML 配置"
        />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          不包含模型与外部工具凭据；导入仅创建或追加草稿版本，不会自动发布。
        </Typography.Text>
        {validation?.valid && <Alert type="success" showIcon title="配置有效，可以导入。" />}
        {validation && !validation.valid && (
          <Alert
            type="error"
            showIcon
            title="配置校验失败"
            description={
              <ul>
                {validation.errors?.map((item) => (
                  <li key={`${item.path}-${item.code}-${item.message}`}>
                    <code>{item.path}</code> · {item.message}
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
  readonly onOpen: (id: string) => void;
  readonly onBack: () => void;
}) {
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
          if (!mountedRef.current) throw new Error("已离开新建 Agent 页面。");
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
          <Typography.Title level={2}>新建 Agent</Typography.Title>
          <Typography.Text type="secondary">
            支持在创建页一次配完展示信息、Agent 指令、模型、内置/外部工具与自带 Skill（含现场上传新
            Skill），保存后即生成第 1 版草稿。
          </Typography.Text>
        </div>
        <Button onClick={onBack}>返回列表</Button>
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

function summarizeModel(model: AgentRevisionContentDto["model"]): {
  readonly primary: string;
  readonly secondary: string;
} {
  if (model.mode === "platform_default") {
    return { primary: "跟随平台默认", secondary: "随「模型服务」当前默认模型切换" };
  }
  return {
    primary: model.modelId,
    secondary: `固定 · ${model.providerKey}`,
  };
}

function summarizeTools(
  tools: AgentRevisionContentDto["tools"],
  webToolsConfiguration?: WebToolsConfiguration,
): {
  readonly total: number | undefined;
  readonly headline: string;
  readonly detail: string;
} {
  if (tools.mode === "platform_default") {
    return {
      total: undefined,
      headline: "跟随平台运行设置",
      detail:
        webToolsConfiguration === undefined
          ? "沿用平台默认内置工具与调用模式"
          : webToolsConfiguration.enabled
            ? webToolsConfiguration.searchProvider === null
              ? "沿用平台默认工具（含读取网页，未选搜索供应商）与调用模式"
              : "沿用平台默认工具（含平台网页工具）与调用模式"
            : "沿用平台默认内置工具（平台网页工具未启用）",
    };
  }
  const effectiveBuiltinCount = tools.builtinTools.filter((name) =>
    isWebToolPlatformEffective(name, webToolsConfiguration),
  ).length;
  const preselectedInactive = tools.builtinTools.length - effectiveBuiltinCount;
  const total = effectiveBuiltinCount + tools.externalTools.length + tools.clientTools.length;
  const selectedWebItems = WEB_TOOL_CATALOG.filter((item) =>
    tools.builtinTools.some((name) => isWebToolName(name) && name === item.name),
  );
  const modeLabel =
    tools.toolCallingMode === "ptc" ? "程序化工具调用（ptc）" : "原生工具调用（native）";
  const webParts: string[] = [];
  if (selectedWebItems.length > 0) {
    if (webToolsConfiguration?.enabled === false) {
      webParts.push(`已预选${selectedWebItems.map((item) => item.label).join("、")}（平台未启用）`);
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
      if (activeLabels.length > 0) webParts.push(`含${activeLabels.join("、")}`);
      if (pendingLabels.length > 0) {
        webParts.push(`已预选${pendingLabels.join("、")}（平台未选搜索供应商）`);
      }
    } else {
      webParts.push(`含${selectedWebItems.map((item) => item.label).join("、")}`);
    }
  }
  const webSuffix = webParts.length === 0 ? "" : ` · ${webParts.join(" · ")}`;
  return {
    total,
    headline:
      preselectedInactive > 0
        ? `显式配置（${effectiveBuiltinCount} 内置 + ${tools.externalTools.length} 外部 + ${tools.clientTools.length} 客户端，另预选 ${preselectedInactive} 项未生效）`
        : `显式配置（${effectiveBuiltinCount} 内置 + ${tools.externalTools.length} 外部 + ${tools.clientTools.length} 客户端）`,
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
  readonly listItems?: Readonly<AdminAgentDefinitionList["items"]> | undefined;
  readonly onRevalidatePermissions: () => Promise<unknown>;
  readonly onBack: () => void;
  readonly onOpenPlayground?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string, options?: AgentOpenSuiteOptions) => void) | undefined;
  readonly onOpenEvaluations?: ((definitionId: string, revisionId?: string) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const client = useQueryClient();
  const accessState = useSyncExternalStore(access.subscribe, access.getSnapshot);
  const { checkingDraft: hideDraftForRevalidation, draftDirty: isDraftDirty } = accessState;
  const writeLocked = Boolean(agentWriteLock(accessState, "draft"));
  const baselineLockReason = agentWriteLock(accessState, "baseline");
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
  const [rebindError, setRebindError] = useState<string>();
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
  const [notice, setNotice] = useState<string>();
  const [transferError, setTransferError] = useState<string>();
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
        if (!mountedRef.current) throw new Error("已离开 Agent 详情。");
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
      "已保存新草稿，当前发布版本未变更。",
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
        setTransferError(caught instanceof Error ? caught.message : "导出配置失败");
      });
  }

  if (history.isError && !history.data)
    return (
      <div className="agent-page agent-page-wide">
        <div>
          <Button onClick={onBack}>返回列表</Button>
        </div>
        <Alert
          type="error"
          showIcon
          title={history.error.message}
          action={<Button onClick={() => void history.refetch()}>重试</Button>}
        />
      </div>
    );
  if (!history.data || !definition) return <Spin aria-label="正在读取版本历史" />;
  const historyReconnecting = history.isError;

  const displayedName = currentSummary?.displayName ?? items[0]?.displayName ?? id;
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
      ? "Hoox 默认助手"
      : effectiveUserApp.boundAgentDefinitionId);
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

  const overviewToolsSummary = resolvedOverviewRevision
    ? summarizeTools(resolvedOverviewRevision.content.tools, webToolsConfiguration)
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
    { key: "overview", label: "概览" },
    { key: "config", label: "配置" },
    {
      key: "tools",
      label: "工具与 Skill",
      ...(overviewCapCount !== undefined && overviewCapCount > 0
        ? { pill: { text: String(overviewCapCount) } }
        : {}),
    },
    {
      key: "versions",
      label: "版本与发布",
      ...(latestDraft && !isRevoked
        ? { pill: { text: `草稿 v${latestDraft.revision}`, tone: "warn" } }
        : currentPublishedRevision !== undefined
          ? { pill: { text: `第 ${currentPublishedRevision} 版线上` } }
          : items.length > 0
            ? { pill: { text: String(items.length) } }
            : {}),
    },
    ...(canManage
      ? [
          {
            key: "evaluations" as const,
            label: "评测",
            ...(recentEvalBatches.batches.length > 0
              ? { pill: { text: `${recentEvalBatches.batches.length} 批次` } }
              : {}),
          },
        ]
      : []),
  ];

  const renderContextBar = (tab: "config" | "tools") => (
    <div className={`agent-context-bar${isEditing ? " is-editing" : ""}`}>
      <div className="agent-context-left">
        <label className="agent-inline-select">
          <span>查看版本</span>
          <select
            aria-label="选择查看版本"
            value={activeRevisionId ?? ""}
            disabled={isEditing}
            onChange={(event) => setSelected(event.target.value)}
          >
            {items.map((item) => {
              const info = lookupRevisionLabel(revisionMap, id, item.id);
              return (
                <option key={item.id} value={item.id}>
                  {formatRevisionLabel({ info, fallbackStatus: item.status })}
                </option>
              );
            })}
          </select>
        </label>
        <Tag color={isEditing ? "processing" : "default"}>
          {isEditing ? `编辑中 · 将保存为第 ${nextRevisionNumber} 版草稿` : "只读审阅"}
        </Tag>
        {isDraftDirty && <Tag color="warning">有未保存改动</Tag>}
      </div>
      {canManage && definition.status !== "revoked" && (
        <Space>
          {isEditing ? (
            <Button size="small" onClick={requestCancelEditDraft} disabled={busy}>
              退出编辑
            </Button>
          ) : (
            <Button
              size="small"
              type="primary"
              disabled={writeLocked || !activeRevisionId}
              onClick={() => {
                if (activeRevisionId) requestStartEditDraft(activeRevisionId, tab);
              }}
            >
              编辑为新草稿
            </Button>
          )}
        </Space>
      )}
    </div>
  );

  return (
    <div className="agent-page agent-page-wide">
      <div className="agent-breadcrumb-row">
        <Button size="small" onClick={() => guardNavigation(onBack)}>
          返回列表
        </Button>
        <span className="agent-muted-text">/</span>
        <strong>{displayedName}</strong>
      </div>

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
                  <span className="user-app-live-dot" /> 用户端使用中
                </Tag>
              )}
              {isBoundButClosed && <Tag color="warning">用户端已绑定 · 当前已关闭</Tag>}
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
              <Tooltip
                title={
                  <span style={{ whiteSpace: "pre-line" }}>
                    {`Agent ID：${id}\n当前线上版本：${currentPublishedRevision ? `第 ${currentPublishedRevision} 版` : "暂无"}`}
                  </span>
                }
              >
                <code className="agent-id-hint">{id}</code>
              </Tooltip>
              <span>·</span>
              <span>更新于 {formatTimestamp(definition.updatedAt)}</span>
            </div>
          </div>
        </div>

        <Space wrap className="agent-head-actions">
          {!isEditing && isLiveInUserApp && (
            <Button href="/app">
              打开用户端 <ExportOutlined />
            </Button>
          )}
          {!isEditing && isBoundButClosed && onOpenUserAppSettings && (
            <Button onClick={() => guardNavigation(onOpenUserAppSettings)}>去开启用户端</Button>
          )}
          {canManage && (
            <>
              {onOpenPlayground && (
                <Button onClick={() => guardNavigation(onOpenPlayground)}>Playground 试跑</Button>
              )}
              {!isRevoked && !isEditing && (
                <Button
                  disabled={writeLocked || !activeRevisionId}
                  onClick={() => {
                    if (activeRevisionId) requestStartEditDraft(activeRevisionId);
                  }}
                >
                  编辑为新草稿
                </Button>
              )}
              {isRevoked && !isEditing && (
                <Button
                  type="primary"
                  disabled={baselineLocked}
                  title={baselineLockReason}
                  onClick={openRestoreModal}
                >
                  恢复 Agent
                </Button>
              )}
              {latestDraft && !isRevoked && !isEditing && (
                <Button
                  type="primary"
                  disabled={baselineLocked}
                  onClick={() => requestPublish(latestDraft.id)}
                >
                  发布第 {latestDraft.revision} 版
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
                  <summary aria-label="更多 Agent 操作">···</summary>
                  <div
                    className="agent-more-panel"
                    onClick={(event) => {
                      const details = event.currentTarget.closest("details");
                      if (
                        details &&
                        (event.target as HTMLElement).closest("button:not(:disabled)")
                      ) {
                        details.open = false;
                        details.querySelector("summary")?.focus();
                      }
                    }}
                  >
                    {onOpenEvaluations && (
                      <Button
                        onClick={() =>
                          guardNavigation(() =>
                            onOpenEvaluations(id, latestDraft?.id ?? activeRevisionId),
                          )
                        }
                      >
                        前往评测中心 ↗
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
                          设为用户端 Agent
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
                        停用 Agent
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
      <div className="admin-tabs agent-detail-tabs" role="tablist" aria-label="Agent 详情分区">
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
          title="正在重新连接，版本历史刷新暂时失败，已保留当前草稿。"
          action={
            <Button size="small" onClick={() => void history.refetch()}>
              立即重连
            </Button>
          }
        />
      )}
      {isRevoked && (
        <Alert
          type="error"
          showIcon
          title="该 Agent 已撤销，当前不接受新对话，也无法通过普通发布上线。"
          description={`${revokedCurrentItem ? `第 ${revokedCurrentItem.revision} 版` : "原线上版本"}已永久撤销且不可解除。如需重新上线，请执行「恢复 Agent」并选择其他未撤销版本；恢复后该版本将立即上线。`}
          action={
            canManage && !isEditing ? (
              <Button
                size="small"
                type="primary"
                disabled={baselineLocked}
                title={baselineLockReason}
                onClick={openRestoreModal}
              >
                恢复 Agent
              </Button>
            ) : undefined
          }
        />
      )}
      {publishedSuccess && (
        <section
          className="agent-publish-success-bar"
          role="status"
          aria-label={publishedSuccess.kind === "restored" ? "恢复成功提示" : "发布成功提示"}
        >
          <div className="agent-publish-success-copy">
            <strong>
              {publishedSuccess.kind === "restored"
                ? `Agent 已恢复上线，当前使用${publishedSuccess.revision ? `第 ${publishedSuccess.revision} 版` : "所选版本"}`
                : `${publishedSuccess.revision ? `第 ${publishedSuccess.revision} 版` : "版本"}已发布上线`}
            </strong>
            <span>
              {publishedSuccess.kind === "restored"
                ? "现在所有有效 API Key 均可调用本 Agent；审计已记为「已恢复」。如需提供自带网页给终端用户，可将其设为用户端 Agent。"
                : isLiveInUserApp
                  ? "本 Agent 正被自带用户端使用，/app 已自动切换为最新已发布版本，无需重新绑定。"
                  : "现在所有有效 API Key 均可调用本 Agent；如需直接提供自带网页给终端用户，可将其设为用户端 Agent。"}
              {publishedSuccess.kind !== "restored" && supersededDrafts.length > 0
                ? `早期未发布的 ${supersededDrafts.length} 个草稿已自动收起并标为「已被取代」。`
                : ""}
            </span>
          </div>
          <Space wrap size={8}>
            {isLiveInUserApp ? (
              <>
                <Button size="small" href="/app">
                  打开用户端 <ExportOutlined />
                </Button>
                <Button
                  size="small"
                  icon={copiedWorkbenchLink ? <CheckOutlined /> : <CopyOutlined />}
                  onClick={copyAppLink}
                >
                  {copiedWorkbenchLink ? "已复制 /app 链接" : "复制 /app 链接"}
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
                  设为用户端 Agent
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
          title={mutation.error.message}
          action={
            <Button
              onClick={() => {
                mutation.reset();
                void history.refetch();
              }}
            >
              刷新版本
            </Button>
          }
        />
      )}

      {/* Tab 1: 概览 */}
      {activeTab === "overview" && (
        <div className="agent-tab-panel">
          {latestDraft && !isRevoked && (
            <section className="agent-draft-banner" aria-label="待发布草稿提示">
              <div className="agent-draft-banner-copy">
                <div className="agent-draft-banner-title">
                  <span>待发布草稿：</span>
                  <RevisionLabel
                    revisionId={latestDraft.id}
                    info={latestDraftInfo}
                    fallbackStatus="draft"
                    showCopy={false}
                  />
                </div>
                <div className="agent-draft-banner-sub">
                  {formatAgentCreator(latestDraft)} 创建于 {formatTimestamp(latestDraft.createdAt)}
                  {latestDraft.changedSections && latestDraft.changedSections.length > 0
                    ? ` · 改动分区：${latestDraft.changedSections.map((sec) => sectionLabels[sec]).join("、")}`
                    : ""}
                  {canManage && latestDraftBatch
                    ? ` · 最近评测：${latestDraftBatch.suiteName} 通过 ${latestDraftBatch.passedCases}/${latestDraftBatch.totalCases}（${formatPassRate(latestDraftBatch.passRate)}）`
                    : canManage
                      ? " · 推荐先跑一次评测再发布（可跳过，不阻挡发布）"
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
                  查看差异
                </Button>
                {canManage && (
                  <Button size="small" onClick={() => setActiveTab("evaluations")}>
                    去评测
                  </Button>
                )}
              </Space>
            </section>
          )}

          {/* 3 张真实指标卡 */}
          <section className="agent-kpi-grid" aria-label="关键运行概览">
            <div className="agent-kpi-card">
              <div className="agent-kpi-label">近 7 日正式运行</div>
              <div className={metricsSummary ? "agent-kpi-val is-number" : "agent-kpi-val"}>
                {metricsQuery.isLoading
                  ? "读取中…"
                  : metricsSummary
                    ? `${metricsSummary.totalRuns.toLocaleString()} 次`
                    : "暂无运行数据"}
              </div>
              <div className="agent-kpi-meta">
                {metricsSummary
                  ? `成功率 ${metricsSummary.successRate !== null ? formatPassRate(metricsSummary.successRate) : "—"} · P50 延迟 ${formatLatencyMs(metricsSummary.medianP50)}`
                  : "仅统计正式对话（normal）来源"}
              </div>
            </div>

            <div className="agent-kpi-card">
              {canManage ? (
                <>
                  <div className="agent-kpi-label">
                    {latestDraft
                      ? `最近评测参考（第 ${latestDraft.revision} 版草稿）`
                      : "最近评测参考"}
                  </div>
                  <div
                    className={`agent-kpi-val${latestDraftBatch || latestEvalBatch ? " is-number" : ""}${
                      latestDraftBatch && latestDraftBatch.passRate < 1 ? " is-warn" : ""
                    }`}
                  >
                    {recentEvalBatches.loading
                      ? "读取中…"
                      : latestDraftBatch
                        ? `${formatPassRate(latestDraftBatch.passRate)} (${latestDraftBatch.passedCases}/${latestDraftBatch.totalCases})`
                        : latestEvalBatch
                          ? `${formatPassRate(latestEvalBatch.passRate)} (${latestEvalBatch.passedCases}/${latestEvalBatch.totalCases})`
                          : "尚未评测"}
                  </div>
                  <div className="agent-kpi-meta">
                    {latestDraftBatch
                      ? `${latestDraftBatch.suiteName} · 评测仅作参考不阻挡 · `
                      : latestEvalBatch
                        ? `${latestEvalBatch.suiteName} · 评测仅作参考不阻挡 · `
                        : "推荐先选评测集验证，不阻挡发布 · "}
                    <button
                      type="button"
                      className="agent-inline-link"
                      onClick={() => setActiveTab("evaluations")}
                    >
                      前往评测 →
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="agent-kpi-label">状态</div>
                  <div className="agent-kpi-val">{agentStatusLabels[definition.status]}</div>
                  <div className="agent-kpi-meta">
                    {isLiveInUserApp
                      ? "用户端使用中（/app）"
                      : isBoundButClosed
                        ? "已绑定用户端（已关闭）"
                        : definition.status === "published"
                          ? "全部 API Key 可调用"
                          : "未对外发布"}
                  </div>
                </>
              )}
            </div>

            <div className="agent-kpi-card">
              <div className="agent-kpi-label">
                {isPublishedOverview ? "线上已装配能力" : "当前草稿能力"}
                {resolvedOverviewRevision ? `（第 ${resolvedOverviewRevision.revision} 版）` : ""}
              </div>
              <div className="agent-kpi-val">
                {resolvedOverviewRevision
                  ? overviewToolsSummary?.total !== undefined
                    ? `${overviewToolsSummary.total} 工具 · ${resolvedOverviewRevision.content.skillVersions.length} Skill`
                    : `平台默认工具 · ${resolvedOverviewRevision.content.skillVersions.length} Skill`
                  : "读取中…"}
              </div>
              <div className="agent-kpi-meta">
                {resolvedOverviewRevision
                  ? `${overviewToolsSummary?.detail ?? ""} · ${resolvedOverviewRevision.content.includeTenantSkills ? "叠加租户 Skill" : "不叠加租户 Skill"}${resolvedOverviewRevision.content.browserEnabled ? " · 沙箱浏览器已启用" : ""}`
                  : "正在加载当前版本快照"}
              </div>
            </div>
          </section>

          <div className="agent-overview-grid">
            <div className="agent-col-stack">
              <Card
                title={
                  resolvedOverviewRevision
                    ? `${isPublishedOverview ? "线上配置摘要" : "草稿配置摘要"}（第 ${resolvedOverviewRevision.revision} 版）`
                    : isPublishedOverview
                      ? "线上配置摘要"
                      : "草稿配置摘要"
                }
                extra={
                  <Button size="small" onClick={() => setActiveTab("config")}>
                    查看完整配置
                  </Button>
                }
              >
                {resolvedOverviewRevision ? (
                  <div className="agent-fields">
                    <dl className="agent-kv-grid">
                      <div className="agent-kv-item">
                        <dt>模型绑定</dt>
                        <dd>
                          {summarizeModel(resolvedOverviewRevision.content.model).primary}
                          <span className="agent-kv-sub">
                            {resolvedOverviewRevision.content.model.mode === "platform_default" &&
                            defaultModelSummary
                              ? `当前生效：${defaultModelSummary}`
                              : summarizeModel(resolvedOverviewRevision.content.model).secondary}
                          </span>
                        </dd>
                      </div>
                      <div className="agent-kv-item">
                        <dt>工具装配</dt>
                        <dd>
                          {overviewToolsSummary?.headline}
                          <span className="agent-kv-sub">{overviewToolsSummary?.detail}</span>
                        </dd>
                      </div>
                      <div className="agent-kv-item">
                        <dt>执行与长期记忆</dt>
                        <dd>
                          {resolvedOverviewRevision.content.sandboxIdleAction === "kill"
                            ? "空闲销毁"
                            : "空闲暂停"}{" "}
                          ·{" "}
                          {resolvedOverviewRevision.content.memory.mode === "platform_default"
                            ? "记忆跟随平台"
                            : resolvedOverviewRevision.content.memory.longTermEnabled
                              ? "长期记忆启用"
                              : "长期记忆关闭"}{" "}
                          ·{" "}
                          {resolvedOverviewRevision.content.browserEnabled
                            ? "沙箱浏览器已启用"
                            : "沙箱浏览器关闭"}
                          <span className="agent-kv-sub">
                            {resolvedOverviewRevision.content.browserEnabled
                              ? "自动挂载内置 browser Skill（需 ≥ 2 GiB 浏览器版沙箱）"
                              : resolvedOverviewRevision.content.harnessPrompt !== undefined
                                ? "已自定义基础运行规则（Harness Prompt）"
                                : "基础运行规则使用平台默认"}
                          </span>
                        </dd>
                      </div>
                    </dl>

                    <div className="agent-prompt-snippet">
                      <div className="agent-prompt-snippet-head">
                        <span>
                          Agent 指令节选（第 {resolvedOverviewRevision.revision} 版 ·{" "}
                          {utf8ByteLength(
                            resolvedOverviewRevision.content.operatorInstructions,
                          ).toLocaleString()}{" "}
                          / {AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString()} 字节）
                        </span>
                        <button
                          type="button"
                          className="agent-inline-link"
                          onClick={() => setActiveTab("config")}
                        >
                          查看全文 →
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
                title="近期版本动态"
                extra={
                  <Button size="small" onClick={() => setActiveTab("versions")}>
                    全部版本 →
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
                              {item.id === onlineRevisionId && <Tag color="success">当前线上</Tag>}
                            </div>
                            <div className="agent-mini-rev-meta">
                              {formatTimestamp(item.createdAt)} · {formatAgentCreator(item)}
                              {item.changedSections && item.changedSections.length > 0
                                ? ` · 改动：${item.changedSections.map((sec) => sectionLabels[sec]).join("、")}`
                                : item.revision === 1
                                  ? " · 初始版本"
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
                            详情
                          </Button>
                        </li>
                      );
                    })}
                  {supersededDrafts.length > 0 && (
                    <li className="agent-mini-rev-row">
                      <div className="agent-mini-rev-meta">
                        已自动收起 {supersededDrafts.length} 个已被取代的早期草稿
                      </div>
                      <Button size="small" type="link" onClick={() => setActiveTab("versions")}>
                        展开查看
                      </Button>
                    </li>
                  )}
                </ul>
              </Card>
            </div>

            <div className="agent-col-stack">
              <Card title="交付状态">
                <div className="user-app-delivery-stack">
                  <div
                    className={`user-app-delivery-row${
                      isLiveInUserApp ? " is-active" : isBoundButClosed ? " is-warning" : ""
                    }`}
                  >
                    <div className="user-app-delivery-head">
                      <strong>
                        {isLiveInUserApp && <span className="user-app-live-dot" />}
                        自带用户端（/app）
                      </strong>
                      {isLiveInUserApp ? (
                        <Tag color="success">使用中</Tag>
                      ) : isBoundButClosed ? (
                        <Tag color="warning">已绑定 · 已关闭</Tag>
                      ) : definition.status === "published" ? (
                        <Tag>未绑定</Tag>
                      ) : isRevoked ? (
                        <Tag color="error">已撤销 · 恢复后可绑定</Tag>
                      ) : (
                        <Tag>发布后可绑定</Tag>
                      )}
                    </div>
                    {isLiveInUserApp ? (
                      <>
                        <p>
                          终端用户访问 <code>/app</code> 时将直接使用本
                          Agent，并自动跟随最新已发布版本
                          {currentPublishedRevision
                            ? `（当前第 ${currentPublishedRevision} 版）`
                            : ""}
                          。
                        </p>
                        <Space wrap size={6}>
                          <Button size="small" href="/app">
                            打开用户端 <ExportOutlined />
                          </Button>
                          <Button
                            size="small"
                            icon={copiedWorkbenchLink ? <CheckOutlined /> : <CopyOutlined />}
                            onClick={copyAppLink}
                          >
                            {copiedWorkbenchLink ? "已复制链接" : "复制 /app 链接"}
                          </Button>
                          {onOpenUserAppSettings && (
                            <Button
                              size="small"
                              type="link"
                              onClick={() => guardNavigation(onOpenUserAppSettings)}
                            >
                              用户端设置 →
                            </Button>
                          )}
                        </Space>
                      </>
                    ) : isBoundButClosed ? (
                      <>
                        <p>
                          本 Agent 已绑定为用户端 Agent，但自带用户端开关当前处于关闭状态（访问{" "}
                          <code>/app</code> 与 <code>/</code> 返回 404）。
                        </p>
                        {onOpenUserAppSettings && (
                          <Button
                            size="small"
                            type="primary"
                            onClick={() => guardNavigation(onOpenUserAppSettings)}
                          >
                            前往开启用户端 →
                          </Button>
                        )}
                      </>
                    ) : definition.status === "published" ? (
                      <>
                        <p>
                          当前自带用户端正使用「<strong>{currentBoundAgentName}</strong>
                          」。如要由本 Agent 对外服务，可直接切换绑定。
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
                              设为用户端 Agent
                            </Button>
                          )}
                          {onOpenUserAppSettings && (
                            <Button
                              size="small"
                              type="link"
                              onClick={() => guardNavigation(onOpenUserAppSettings)}
                            >
                              查看用户端设置
                            </Button>
                          )}
                        </Space>
                      </>
                    ) : isRevoked ? (
                      <p>
                        该 Agent 已撤销，无法绑定用户端。请先执行「恢复
                        Agent」重新上线后再前往用户端设置绑定。
                      </p>
                    ) : (
                      <p>自带用户端只能绑定已发布的 Agent。请先完成配置并发布首个版本。</p>
                    )}
                  </div>

                  <div className="user-app-delivery-row">
                    <div className="user-app-delivery-head">
                      <strong>公开 API（/v1/threads）</strong>
                      <Tag
                        color={
                          definition.status === "published"
                            ? "blue"
                            : isRevoked
                              ? "error"
                              : "default"
                        }
                      >
                        {definition.status === "published"
                          ? "全部 API Key 可调用"
                          : isRevoked
                            ? "已撤销 · 不可调用"
                            : "待发布"}
                      </Tag>
                    </div>
                    {definition.status === "published" ? (
                      <>
                        <p>
                          调用方在创建会话时传入 <code>agentDefinitionId: &quot;{id}&quot;</code>{" "}
                          即可调用，不再受租户可用范围限制。
                        </p>
                        <div>
                          <Button
                            size="small"
                            icon={copiedAgentId ? <CheckOutlined /> : <CopyOutlined />}
                            onClick={copyAgentId}
                          >
                            {copiedAgentId ? "已复制 Agent ID" : "复制 Agent ID"}
                          </Button>
                        </div>
                      </>
                    ) : isRevoked ? (
                      <p>
                        该 Agent 已撤销，当前不接受新的 API 调用。执行「恢复
                        Agent」上线后即可恢复调用。
                      </p>
                    ) : (
                      <p>发布后即可被平台内所有有效 API Key 调用。</p>
                    )}
                  </div>
                </div>
              </Card>

              <Card
                title="用户端欢迎页预览"
                extra={
                  isLiveInUserApp ? (
                    <Button size="small" type="link" href="/app">
                      打开用户端 <ExportOutlined />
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

      {/* Tab 2: 配置 */}
      {activeTab === "config" && (
        <div className="agent-tab-panel">
          {renderContextBar("config")}
          {active.isError ? (
            <Alert type="error" showIcon title={active.error.message} />
          ) : safeActiveData ? (
            <AgentDefinitionEditor
              key={
                isEditing
                  ? `edit-config-${draftSession?.newRevisionId}`
                  : `view-config-${safeActiveData.id}`
              }
              mode="config"
              readOnly={!isEditing}
              initial={safeActiveData.content}
              defaultHarnessPrompt={defaultHarnessPrompt}
              defaultModelSummary={defaultModelSummary}
              builtinToolLimit={builtinToolLimit}
              sandboxBrowserStatus={sandboxBrowserStatus}
              pinnedModelOptions={pinnedModelOptions}
              pinnedModelCatalog={pinnedModelCatalog}
              externalToolOptions={externalToolOptions}
              skillOptions={skillOptions}
              nextRevisionNumber={nextRevisionNumber}
              controlledWorkspace={isEditing ? draftWorkspace : undefined}
              onControlledWorkspaceChange={isEditing ? changeDraftWorkspace : undefined}
              onNavigateTools={() => setActiveTab("tools")}
              onOpenSandboxSettings={onOpenSandboxSettings}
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

      {/* Tab 3: 工具与 Skill */}
      {activeTab === "tools" && (
        <div className="agent-tab-panel">
          {renderContextBar("tools")}
          {active.isError ? (
            <Alert type="error" showIcon title={active.error.message} />
          ) : safeActiveData ? (
            <AgentDefinitionEditor
              key={
                isEditing
                  ? `edit-tools-${draftSession?.newRevisionId}`
                  : `view-tools-${safeActiveData.id}`
              }
              mode="tools"
              readOnly={!isEditing}
              initial={safeActiveData.content}
              defaultHarnessPrompt={defaultHarnessPrompt}
              defaultModelSummary={defaultModelSummary}
              builtinToolLimit={builtinToolLimit}
              sandboxBrowserStatus={sandboxBrowserStatus}
              pinnedModelOptions={pinnedModelOptions}
              pinnedModelCatalog={pinnedModelCatalog}
              webToolsConfiguration={webToolsConfiguration}
              onOpenWebTools={onOpenWebTools ? () => guardNavigation(onOpenWebTools) : undefined}
              externalToolOptions={externalToolOptions}
              skillOptions={skillOptions}
              skillApi={skillApi}
              onSkillPublished={onSkillPublished}
              nextRevisionNumber={nextRevisionNumber}
              controlledWorkspace={isEditing ? draftWorkspace : undefined}
              onControlledWorkspaceChange={isEditing ? changeDraftWorkspace : undefined}
              onOpenSandboxSettings={onOpenSandboxSettings}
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
            title="版本历史"
            extra={<span className="agent-muted-text">悬浮版本标签查看原始 ID</span>}
          >
            {isDraftDirty && (
              <Alert
                type="info"
                showIcon
                title="当前有未保存的草稿改动，请先保存或放弃草稿后再执行撤销或发布操作。"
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
                          已收起 {entry.items.length} 个已被取代的早期草稿（第 {first?.revision} 版
                          {entry.items.length > 1 ? ` – 第 ${last?.revision} 版` : ""}）
                        </span>
                        <span>{isExpanded ? "收起 ▴" : "展开 ▾"}</span>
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
                          已折叠 {entry.items.length} 个中间草稿（第 {first?.revision} 版
                          {entry.items.length > 1 ? ` – 第 ${last?.revision} 版` : ""}）
                        </span>
                        <span>{isExpanded ? "收起 ▴" : "展开 ▾"}</span>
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

          <Card title={safeActiveData ? `版本 ${safeActiveData.revision} 详情与对比` : "版本详情"}>
            <div className="agent-diff-toolbar">
              <div className="agent-diff-pickers">
                <label className="agent-field agent-inline-picker">
                  <span>当前查看</span>
                  <select
                    aria-label="当前查看版本"
                    value={activeRevisionId ?? ""}
                    onChange={(event) => setSelected(event.target.value)}
                  >
                    {items.map((item) => {
                      const info = lookupRevisionLabel(revisionMap, id, item.id);
                      return (
                        <option key={item.id} value={item.id}>
                          {formatRevisionLabel({ info, fallbackStatus: item.status })}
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
                      <span>仅看有差异字段</span>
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
                      对调
                    </Button>
                  </>
                )}
                {canManage && safeActiveData && (
                  <Button
                    size="small"
                    disabled={accessState.status !== "confirmed"}
                    onClick={() => exportYaml(safeActiveData.id)}
                  >
                    导出此版本 YAML
                  </Button>
                )}
              </Space>
            </div>

            {hideDraftForRevalidation ? (
              <Spin aria-label="正在复核草稿访问权限" />
            ) : active.isError ? (
              <Alert type="error" showIcon title={active.error.message} />
            ) : safeActiveData ? (
              <div className="agent-diff-body">
                <section className="agent-notes-banner" aria-label="版本说明全文">
                  <div className="agent-notes-banner-head">
                    <strong>版本说明</strong>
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
                      : "未填写版本说明"}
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
            {compare.isError && <Alert type="error" showIcon title={compare.error.message} />}
            {compare.isFetching && <Spin aria-label="正在读取对比版本" />}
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
          title="放弃当前未保存的草稿改动？"
          okText="放弃改动并继续"
          cancelText="继续编辑"
          okButtonProps={{
            danger: true,
            disabled: pendingDiscardAction.kind === "switch" && writeLocked,
          }}
          onCancel={() => setPendingDiscardAction(undefined)}
          onOk={confirmDiscardAction}
        >
          <p>
            当前正在编辑的新草稿仍有未保存改动。继续此操作将丢弃尚未保存的表单修改；如需保留，请点击「继续编辑」并先保存草稿。
          </p>
        </Modal>
      )}

      {/* 停用确认弹窗 */}
      {canManage && deactivateOpen && (
        <Modal
          open
          title={`确认停用「${displayedName}」？`}
          okText="确认停用"
          cancelText="取消"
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
              "已停用。正在执行的 Run 不受停用影响。",
            )
          }
        >
          <div className="user-app-modal-body">
            {isLiveInUserApp && (
              <Alert
                type="warning"
                showIcon
                title="该 Agent 正被自带用户端使用"
                description="请先在「用户端设置」更换绑定或关闭用户端后再停用。"
                action={
                  onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setDeactivateOpen(false);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      前往用户端设置
                    </Button>
                  ) : undefined
                }
              />
            )}
            <p>
              停用后，公开 API 将无法再以此 Agent 发起新 Run。正在执行的 Run
              不受停用影响；如需立即终止在途 Run，请前往「版本与发布」执行紧急撤销。
            </p>
            {mutation.error && (
              <Alert
                type="error"
                showIcon
                title={mutation.error.message}
                action={
                  isBoundToUserAppConflict(mutation.error) && onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setDeactivateOpen(false);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      前往用户端设置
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
          title={`确认撤销版本 ${revokeWork.revision}？`}
          okText="确认撤销"
          cancelText="取消"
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
              "版本已撤销。",
            )
          }
        >
          <div className="user-app-modal-body">
            {revokeWork.current && isLiveInUserApp && (
              <Alert
                type="warning"
                showIcon
                title="该 Agent 正被自带用户端使用"
                description="撤销当前线上版本前，请先在「用户端设置」改绑其他 Agent 或关闭用户端。"
                action={
                  onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setRevokeWork(undefined);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      前往用户端设置
                    </Button>
                  ) : undefined
                }
              />
            )}
            <p>撤销不可恢复。使用此版本的在途 Run 将在下一个安全点失败关闭，不会自动切换版本。</p>
            {revokeWork.current && <p>这是当前版本，撤销后该 Agent 将不再接受新 Run。</p>}
            <label className="agent-field" htmlFor={reasonId}>
              <span>撤销原因（最多 500 字节）</span>
              <Input.TextArea
                id={reasonId}
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <div className="agent-muted-text agent-mono" style={{ marginTop: 4 }}>
              {utf8ByteLength(reason.trim())} / 500 字节
            </div>
            {mutation.error && (
              <Alert
                type="error"
                showIcon
                title={mutation.error.message}
                action={
                  isBoundToUserAppConflict(mutation.error) && onOpenUserAppSettings ? (
                    <Button
                      size="small"
                      onClick={() => {
                        setRevokeWork(undefined);
                        guardNavigation(onOpenUserAppSettings);
                      }}
                    >
                      前往用户端设置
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
                setNotice(`用户端已切换绑定为「${displayedName}」。`);
              })
              .catch((caught: unknown) => {
                setRebindError(
                  caught instanceof Error ? caught.message : "切换用户端绑定失败，请重试。",
                );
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
                throw new Error("此版本当前不可发布。");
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
              ? sandboxBrowserStatus.summary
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
  return (
    <li
      className={`agent-rev-item${isSelected ? " is-selected" : ""}${nested ? " is-nested" : ""}${isSuperseded ? " is-superseded" : ""}`}
    >
      <div className="agent-rev-item-top">
        <RevisionLabel revisionId={item.id} info={info} fallbackStatus={item.status} />
        <Space size={4} wrap>
          {isSuperseded ? <Tag>已被取代</Tag> : <RevisionStatus status={item.status} />}
          {isRevokedCurrent && <Tag>撤销前当前版本</Tag>}
          {isCurrent && <Tag color="success">当前线上</Tag>}
        </Space>
      </div>
      <div className="agent-rev-item-meta">
        <span>{formatTimestamp(item.createdAt)}</span>
        <span>·</span>
        <span>{formatAgentCreator(item)}</span>
      </div>
      <div className="agent-rev-item-notes">{notesSummary(item.versionNotes)}</div>
      <div className="agent-rev-item-sections">
        {item.changedSections === undefined
          ? item.revision === 1
            ? "初始版本"
            : "无可比较的上一版本"
          : item.changedSections.length === 0
            ? "没有配置变更"
            : `改动：${item.changedSections.map((section) => sectionLabels[section]).join("、")}`}
      </div>
      <Space wrap size={6} className="agent-rev-item-actions">
        <Button size="small" type="link" aria-pressed={isSelected} onClick={onSelect}>
          查看版本 {item.revision}
        </Button>
        {canManage && !definitionRevoked && (
          <Button size="small" disabled={busy || editLocked} onClick={onEdit}>
            编辑为新草稿
          </Button>
        )}
        {canManage &&
          canPublishAgentRevision(item, isCurrent ? item.id : undefined) &&
          (definitionRevoked ? (
            <Tooltip title="Agent 已撤销，请使用「恢复 Agent」重新上线">
              <Button size="small" disabled title="Agent 已撤销，请使用「恢复 Agent」重新上线">
                发布此版本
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
              发布此版本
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
            撤销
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
  return (
    <label className="agent-field agent-inline-picker">
      <span>对比版本</span>
      <select
        value={comparison === activeId ? "" : comparison}
        onChange={(event) => onCompare(event.target.value)}
      >
        <option value="">不比较</option>
        {items
          .filter((item) => item.id !== activeId)
          .map((item) => {
            const info = lookupRevisionLabel(revisionMap, definitionId, item.id);
            return (
              <option key={item.id} value={item.id}>
                {formatRevisionLabel({ info, fallbackStatus: item.status })}
              </option>
            );
          })}
      </select>
    </label>
  );
}

const contentLabels: Record<keyof AgentRevisionContentDto, string> = {
  displayName: "显示名称",
  description: "简介",
  avatarRef: "头像引用",
  welcomeMessage: "欢迎语",
  suggestedQuestions: "建议问题",
  operatorInstructions: "Agent 指令",
  harnessPrompt: "基础运行规则（Harness Prompt）",
  model: "模型",
  tools: "工具",
  skillVersions: "自带 Skill",
  includeTenantSkills: "叠加租户 Skill",
  sandboxTemplateId: "沙箱模板",
  sandboxIdleAction: "沙箱空闲策略",
  browserEnabled: "沙箱浏览器",
  memory: "长期记忆",
};

const sectionLabels: Record<AgentRevisionSection, string> = {
  instructions: "指令",
  model: "模型",
  tools: "工具",
  skills: "Skill",
  sandbox: "Sandbox",
  memory: "记忆",
  display: "展示信息",
};

function notesSummary(value: string | undefined): string {
  const notes = value?.trim().replace(/\s+/gu, " ") || "未填写版本说明";
  const characters = Array.from(notes);
  return characters.length > 100 ? `${characters.slice(0, 100).join("")}…` : notes;
}

function contentText(
  field: keyof AgentRevisionContentDto,
  value: AgentRevisionContentDto[keyof AgentRevisionContentDto],
): string {
  if (field === "harnessPrompt" && value === undefined) {
    return HARNESS_DEFAULT_DISPLAY_LABEL;
  }
  if (value === undefined || value === "") return "未设置";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "启用" : "不启用";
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
        aria-label={`${label}第 ${displayedRevision} 版全文`}
      >
        <Space wrap size={8}>
          <Button
            size="small"
            type={viewMode === "target" ? "primary" : "default"}
            onClick={() => setViewMode("target")}
          >
            第 {targetRevision} 版全文
          </Button>
          <Button
            size="small"
            type={viewMode === "base" ? "primary" : "default"}
            onClick={() => setViewMode("base")}
          >
            第 {baseRevision} 版全文
          </Button>
          <Button size="small" onClick={() => setViewMode("diff")}>
            返回差异视图
          </Button>
        </Space>
        <pre>{displayedText}</pre>
      </section>
    );
  }

  return (
    <div>
      <section className="agent-code-diff" aria-label={`${label}差异`}>
        {diff.rows.map((row) =>
          row.kind === "fold" ? (
            <div key={row.key} className="agent-diff-fold-row">
              … 已折叠 {row.omittedLines} 行未变更上下文 …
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
              ? `已显示前 ${diff.rows.length} 行，省略 ${diff.truncatedLines} 行差异（总计 ${diff.totalDiffLines} 行）`
              : `已显示全部有效差异（共 ${diff.rows.length} 行，折叠 ${diff.foldedContextLines} 行未变更上下文）`}
          </span>
          <Space wrap size={6}>
            {diff.truncatedLines > 0 && !expanded && (
              <Button size="small" onClick={() => setExpanded(true)}>
                展开更多差异
              </Button>
            )}
            {expanded && (
              <Button size="small" onClick={() => setExpanded(false)}>
                收起差异
              </Button>
            )}
            <Button size="small" onClick={() => setViewMode("target")}>
              查看单版全文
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
  const allDisplayableFields = (
    Object.keys(contentLabels) as (keyof AgentRevisionContentDto)[]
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
    return <Empty description="两个版本的配置没有差异" />;
  }
  return (
    <div className="agent-revision-content">
      {comparison && (
        <div className="agent-diff-summary-bar">
          <Typography.Text type="secondary">
            {onlyChanged
              ? `仅显示与第 ${comparison.revision} 版不同的字段（共 ${changedFields.length} 项变更）。`
              : `对比第 ${revision.revision} 版与第 ${comparison.revision} 版（共 ${changedFields.length} 项变更）。`}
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
              <strong>{contentLabels[field]}</strong>
              {comparison && (
                <Tag color={isChanged ? "warning" : "default"}>
                  {isChanged ? "有差异" : "未变更"}
                </Tag>
              )}
            </div>
            {showLineDiff ? (
              <BoundedFieldDiff
                key={`${field}-${revision.id}-${comparison.id}`}
                label={contentLabels[field]}
                baseRevision={comparison.revision}
                targetRevision={revision.revision}
                baseText={baseVal}
                targetText={currentVal}
              />
            ) : (
              <div className={comparison ? "agent-comparison" : "agent-content-field-body"}>
                <div>
                  {comparison && (
                    <span className="agent-compare-version-label">第 {revision.revision} 版</span>
                  )}
                  <pre>{contentText(field, currentVal)}</pre>
                </div>
                {comparison && (
                  <div>
                    <span className="agent-compare-version-label">第 {comparison.revision} 版</span>
                    <pre>{contentText(field, baseVal)}</pre>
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
