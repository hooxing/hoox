import type {
  AdminAgentDefinitionList,
  AdminAgentRevisionHistory,
  AdminPublishAgentRevisionWithGatesResult,
  AdminSetAgentAvailability,
  AgentDefinitionDto,
  AgentMetricsQueryDto,
  AgentMetricsRowDto,
  AgentPinnedModelReferenceDto,
  AgentRevisionContentDto,
  AgentRevisionDto,
  AgentRevisionSection,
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
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { readAdminAccessToken } from "./admin-session.js";
import {
  AgentDefinitionEditor,
  AgentWorkbenchPreview,
  AvailabilityFields,
  allTenants,
  availabilityText,
  parseAvailability,
} from "./agent-definition-editor.js";
import {
  AgentEvaluationGatesPanel,
  AgentPublishGateModal,
  AgentRecentBatchesCard,
} from "./agent-evaluation-gates.js";
import {
  type AgentDraftWorkspace,
  agentPermissionReauthorize,
  agentSessionKey,
  computeBoundedLineDiff,
  createAgentDraftWorkspace,
  DEFAULT_DIFF_VISIBLE_LINES,
  formatAgentTimestamp,
  groupConsecutiveDrafts,
  HARNESS_DEFAULT_DISPLAY_LABEL,
  isAgentDraftWorkspaceDirty,
  isNotFoundError,
  MAX_DIFF_EXPANDED_LINES,
  useAgentSessionIdentity,
  usePurgeAgentSession,
  utf8ByteLength,
} from "./agent-harness.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import {
  defaultEvaluationRedesignApi,
  type EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  formatBpsAsPercent,
  formatLatencyMs,
  formatPassRate,
  gateStateInfo,
  isAuthDenied,
  triggerBlobDownload,
  useProtectedDownloadGuard,
} from "./evaluation-redesign-session.js";
import {
  buildRevisionLabelMap,
  formatRevisionLabel,
  lookupRevisionLabel,
  RevisionLabel,
} from "./evaluation-revision-labels.js";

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

export type AgentDetailTab = "overview" | "config" | "tools" | "versions" | "gates";

async function guardSessionResponse<T>(
  expectedToken: string | undefined,
  isStale: () => boolean,
  request: () => Promise<T>,
): Promise<T> {
  const data = await request();
  if (expectedToken !== readAdminAccessToken() || isStale()) {
    throw new Error("会话或权限已变更，已丢弃过期响应。");
  }
  return data;
}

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

type AgentDefinitionsPageProps = {
  readonly api: AgentDefinitionApiContract;
  readonly destination:
    | { readonly kind: "list" | "create" }
    | { readonly kind: "detail"; readonly id: string };
  readonly evaluationRedesignApi?: EvaluationRedesignApiContract | undefined;
  readonly loadAgentMetrics?:
    | ((query: AgentMetricsQueryDto) => Promise<readonly AgentMetricsRowDto[]>)
    | undefined;
  readonly onOpen: (id?: string) => void;
  readonly onBack: () => void;
  readonly onOpenPlayground?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenEvaluations?: ((definitionId: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId?: string) => void)
    | undefined;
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
  loadAgentMetrics,
  onOpen,
  onBack,
  onOpenPlayground,
  onOpenSuite,
  onOpenEvaluations,
  onOpenLaunch,
  session,
  sessionToken,
}: AgentDefinitionsPageProps & {
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
}) {
  const client = useQueryClient();
  const purge = usePurgeAgentSession(session);
  const [accessRevoked, setAccessRevoked] = useState(false);
  const accessRevokedRef = useRef(false);
  const destinationKindRef = useRef(destination.kind);
  destinationKindRef.current = destination.kind;
  const permissionStateRef = useRef<{
    canManage: boolean | undefined;
    epoch: number;
  }>({ canManage: undefined, epoch: 0 });
  const prevScopeRef = useRef<string | undefined>(undefined);
  const [importOpen, setImportOpen] = useState(false);
  const [importResult, setImportResult] = useState<string>();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | keyof typeof agentStatusLabels>("all");
  const [scopeFilter, setScopeFilter] = useState<"all" | "all_tenants" | "selected_tenants">("all");

  const handleAuthRevoked = useCallback(() => {
    accessRevokedRef.current = true;
    setAccessRevoked(true);
    setImportOpen(false);
    purge();
  }, [purge]);

  // 参照评测页权限复核策略：在无独立轻量权限接口时使用 15s 周期复核 + 失败退避，
  // 并合并 focus 与 visibilitychange 到单一前台重验入口，避免重复回源。
  const query = useQuery({
    ...agentPermissionReauthorize,
    queryKey: listKey(session),
    queryFn: () =>
      guardSessionResponse(
        sessionToken,
        () => accessRevokedRef.current,
        () => api.listAgentDefinitions(),
      ),
    enabled: !accessRevoked,
  });

  const refetchList = query.refetch;
  const revalidatePermissions = useCallback(async () => {
    if (accessRevokedRef.current) return;
    await refetchList({ cancelRefetch: false });
  }, [refetchList]);

  useEffect(() => {
    if (accessRevoked) return;
    const handleForeground = () => {
      if (document.visibilityState === "hidden" || accessRevokedRef.current) return;
      void refetchList({ cancelRefetch: false });
    };
    window.addEventListener("focus", handleForeground);
    document.addEventListener("visibilitychange", handleForeground);
    return () => {
      window.removeEventListener("focus", handleForeground);
      document.removeEventListener("visibilitychange", handleForeground);
    };
  }, [accessRevoked, refetchList]);

  // 变更完成后以本次权限复核的实际返回值做门禁，不依赖延迟提交的 React ref，也不吞掉 401/403。
  const verifyCanManageAfterCreate = useCallback(async (): Promise<boolean> => {
    if (
      accessRevokedRef.current ||
      sessionToken !== readAdminAccessToken() ||
      destinationKindRef.current !== "create"
    ) {
      return false;
    }
    const result = await refetchList({ cancelRefetch: false, throwOnError: false });
    if (
      accessRevokedRef.current ||
      sessionToken !== readAdminAccessToken() ||
      destinationKindRef.current !== "create"
    ) {
      return false;
    }
    if (result.error !== null && result.error !== undefined) {
      if (isAuthDenied(result.error)) {
        handleAuthRevoked();
      }
      return false;
    }
    return result.status === "success" && result.data?.canManage === true;
  }, [handleAuthRevoked, refetchList, sessionToken]);

  const listAuthDenied = isAuthDenied(query.error);
  useLayoutEffect(() => {
    if (listAuthDenied) handleAuthRevoked();
  }, [handleAuthRevoked, listAuthDenied]);

  const currentCanManage = query.data?.canManage;
  if (
    currentCanManage !== undefined &&
    permissionStateRef.current.canManage !== undefined &&
    permissionStateRef.current.canManage !== currentCanManage
  ) {
    permissionStateRef.current = {
      canManage: currentCanManage,
      epoch: permissionStateRef.current.epoch + 1,
    };
  } else if (currentCanManage !== undefined && permissionStateRef.current.canManage === undefined) {
    permissionStateRef.current = {
      canManage: currentCanManage,
      epoch: permissionStateRef.current.epoch,
    };
  }
  const permissionScope =
    currentCanManage === undefined
      ? undefined
      : `${currentCanManage ? "manage" : "view"}:${permissionStateRef.current.epoch}`;

  useLayoutEffect(() => {
    const previousScope = prevScopeRef.current;
    prevScopeRef.current = permissionScope;
    if (
      previousScope !== undefined &&
      permissionScope !== undefined &&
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
        agentSessionKey(session, "gates"),
        agentSessionKey(session, "gate-suites"),
        agentSessionKey(session, "publish-gate-precheck"),
        agentSessionKey(session, "publish-gate-suites"),
        agentSessionKey(session, "recent-eval-suites"),
        agentSessionKey(session, "recent-eval-batches"),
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

  if (accessRevoked || listAuthDenied) {
    return <Alert type="error" showIcon title="会话已失效或权限已变更，请重新登录后刷新。" />;
  }

  // 区分首次加载失败与周期复核的临时失败（超时/网络/5xx）：
  // 首次无数据时展示整页错误；已有数据时保留页面与草稿，只提示正在重新连接并暂禁写入与导出。
  if (query.isError && !query.data)
    return (
      <Alert
        type="error"
        showIcon
        title={query.error.message}
        action={<Button onClick={() => void refetchList()}>重试</Button>}
      />
    );
  if (!query.data || !permissionScope) return <Spin aria-label="正在读取 Agent 列表" />;
  const reconnecting = query.isError && !listAuthDenied;
  const permissionRevalidating = query.isFetching || reconnecting;
  const reconnectingBanner = reconnecting ? (
    <Alert
      type="warning"
      showIcon
      title="正在重新连接，权限复核暂时失败，已保留当前草稿并暂时禁止写入与导出。"
      action={
        <Button size="small" onClick={() => void refetchList({ cancelRefetch: false })}>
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
    pinnedModelOptions,
    externalToolOptions,
    skillOptions,
  } = query.data;

  if (destination.kind === "create") {
    return canManage ? (
      <>
        {reconnectingBanner}
        <CreateAgent
          api={api}
          session={session}
          sessionToken={sessionToken}
          writeLocked={reconnecting}
          verifyCanManageAfterCreate={verifyCanManageAfterCreate}
          defaultHarnessPrompt={defaultHarnessPrompt}
          builtinToolLimit={builtinToolLimit}
          pinnedModelOptions={pinnedModelOptions}
          externalToolOptions={externalToolOptions}
          skillOptions={skillOptions}
          onAuthRevoked={handleAuthRevoked}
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
          sessionToken={sessionToken}
          permissionScope={permissionScope}
          id={destination.id}
          canManage={canManage}
          writeLocked={reconnecting}
          permissionRevalidating={permissionRevalidating}
          defaultHarnessPrompt={defaultHarnessPrompt}
          builtinToolLimit={builtinToolLimit}
          pinnedModelOptions={pinnedModelOptions}
          externalToolOptions={externalToolOptions}
          skillOptions={skillOptions}
          evaluationRedesignApi={evaluationRedesignApi}
          loadAgentMetrics={loadAgentMetrics}
          onAuthRevoked={handleAuthRevoked}
          onRevalidatePermissions={revalidatePermissions}
          onBack={onBack}
          onOpenPlayground={onOpenPlayground}
          onOpenSuite={onOpenSuite}
          onOpenEvaluations={onOpenEvaluations}
          onOpenLaunch={onOpenLaunch}
        />
      </>
    );
  }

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
    if (scopeFilter !== "all" && definition.availability.mode !== scopeFilter) return false;
    if (keyword) {
      const haystack =
        `${revision?.displayName ?? ""} ${revision?.versionNotes ?? ""} ${revision?.createdBy ?? ""} ${definition.id}`.toLocaleLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  return (
    <div className="agent-page agent-page-wide">
      {reconnectingBanner}
      <div className="agent-page-heading">
        <div>
          <Typography.Title level={2}>Agent 列表</Typography.Title>
          <Typography.Text type="secondary">
            管理平台内所有 Agent 定义的发布状态、当前版本与 Tenant 开放范围。
          </Typography.Text>
        </div>
        {canManage && (
          <Space>
            <Button disabled={reconnecting} onClick={() => setImportOpen(true)}>
              导入 YAML
            </Button>
            <Button type="primary" disabled={reconnecting} onClick={() => onOpen()}>
              新建 Agent
            </Button>
          </Space>
        )}
      </div>
      {importResult && <Alert type="success" showIcon title={importResult} />}
      {canManage && (
        <AgentConfigurationImport
          api={api}
          sessionToken={sessionToken}
          items={items}
          open={importOpen}
          onAuthRevoked={handleAuthRevoked}
          onClose={() => setImportOpen(false)}
          onImported={(message) => {
            setImportOpen(false);
            setImportResult(message);
            void query.refetch();
          }}
        />
      )}
      {items.length === 0 ? (
        <Empty description="没有可查看的 Agent 定义" />
      ) : (
        <section className="agent-list-panel">
          <div className="agent-list-toolbar">
            <div className="agent-list-toolbar-left">
              <Input
                type="search"
                aria-label="搜索 Agent"
                placeholder="按名称、版本说明或 ID 搜索…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                style={{ width: 250 }}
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
            <label className="agent-scope-filter">
              <span className="sr-only">按可用范围筛选</span>
              <select
                aria-label="按可用范围筛选"
                value={scopeFilter}
                onChange={(event) =>
                  setScopeFilter(event.target.value as "all" | "all_tenants" | "selected_tenants")
                }
              >
                <option value="all">全部可用范围</option>
                <option value="all_tenants">全部 Tenant</option>
                <option value="selected_tenants">指定 Tenant</option>
              </select>
            </label>
          </div>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th style={{ width: "28%" }}>Agent</th>
                  <th style={{ width: "11%" }}>状态</th>
                  <th style={{ width: "29%" }}>当前版本</th>
                  <th style={{ width: "13%" }}>可用范围</th>
                  <th style={{ width: "11%" }}>最近更新</th>
                  <th style={{ width: "8%", textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="agent-table-empty">
                      没有符合条件的 Agent 定义。
                    </td>
                  </tr>
                ) : (
                  filteredItems.map(({ definition, revision }) => {
                    const name = revision?.displayName ?? definition.id;
                    const isBuiltin = definition.id === "agent_default";
                    const avatarText = Array.from(name)[0] ?? "A";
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
                      <tr key={definition.id}>
                        <td>
                          <div className="agent-list-cell">
                            <div
                              className={`agent-avatar-box${isBuiltin ? " is-builtin" : ""}`}
                              aria-hidden="true"
                            >
                              {avatarText}
                            </div>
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
                              </div>
                              <div
                                className="agent-list-note"
                                title={revision?.versionNotes ?? undefined}
                              >
                                {notesSummary(revision?.versionNotes)}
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
                        </td>
                        <td>{availabilityText(definition.availability)}</td>
                        <td>
                          <div>{formatAgentTimestamp(definition.updatedAt)}</div>
                          {revision && (
                            <div className="agent-muted-text agent-sub-meta">
                              {revision.createdBy}
                            </div>
                          )}
                        </td>
                        <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                          <Button size="small" onClick={() => onOpen(definition.id)}>
                            查看详情
                          </Button>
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
    </div>
  );
}

function revisionId() {
  return `agent_revision_${crypto.randomUUID()}`;
}

function AgentConfigurationImport({
  api,
  sessionToken,
  items,
  open,
  onAuthRevoked,
  onClose,
  onImported,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly sessionToken: string | undefined;
  readonly items: AdminAgentDefinitionList["items"];
  readonly open: boolean;
  readonly onAuthRevoked: () => void;
  readonly onClose: () => void;
  readonly onImported: (message: string) => void;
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
    setBusy(true);
    setError(undefined);
    const version = inputVersion.current;
    try {
      const result = await api.validateAgentConfiguration(
        yaml,
        definitionId || undefined,
        selected?.generation,
      );
      if (!mountedRef.current || sessionToken !== readAdminAccessToken()) return;
      if (version === inputVersion.current) setValidation(result);
    } catch (reason) {
      if (!mountedRef.current || sessionToken !== readAdminAccessToken()) return;
      if (isAuthDenied(reason)) {
        onAuthRevoked();
        return;
      }
      setError(reason instanceof Error ? reason.message : "配置校验失败");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  async function confirmImport() {
    setBusy(true);
    setError(undefined);
    try {
      await api.importAgentConfiguration(yaml, definitionId || undefined, selected?.generation);
      if (!mountedRef.current || sessionToken !== readAdminAccessToken()) return;
      onImported(
        definitionId ? "已追加新的草稿 Revision，未发布。" : "已导入新的 Agent 草稿，未发布。",
      );
      changeYaml("");
    } catch (reason) {
      if (!mountedRef.current || sessionToken !== readAdminAccessToken()) return;
      if (isAuthDenied(reason)) {
        onAuthRevoked();
        return;
      }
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
          disabled={!yaml.trim()}
          onClick={() => void validate()}
        >
          校验配置
        </Button>,
        <Button
          key="import"
          type="primary"
          loading={busy}
          disabled={!validation?.valid}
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
            <option value="">新建 Agent Definition</option>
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
  sessionToken,
  writeLocked,
  verifyCanManageAfterCreate,
  defaultHarnessPrompt,
  builtinToolLimit,
  pinnedModelOptions,
  externalToolOptions,
  skillOptions,
  onAuthRevoked,
  onOpen,
  onBack,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly writeLocked: boolean;
  readonly verifyCanManageAfterCreate: () => Promise<boolean>;
  readonly defaultHarnessPrompt: string;
  readonly builtinToolLimit: readonly string[];
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly onAuthRevoked: () => void;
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
    gcTime: 0,
    mutationFn: (input: Parameters<typeof api.createAgentDefinition>[0]) =>
      api.createAgentDefinition(input),
    onError: (caught) => {
      if (mountedRef.current && sessionToken === readAdminAccessToken() && isAuthDenied(caught)) {
        onAuthRevoked();
      }
    },
  });
  return (
    <div className="agent-page agent-page-wide">
      <div className="agent-page-heading">
        <div>
          <Typography.Title level={2}>新建 Agent 草稿</Typography.Title>
          <Typography.Text type="secondary">
            填写核心信息保存为第 1 版草稿；工具白名单与自带 Skill 可在创建后进入详情页配置。
          </Typography.Text>
        </div>
        <Button onClick={onBack}>返回列表</Button>
      </div>
      <AgentDefinitionEditor
        mode="create"
        defaultHarnessPrompt={defaultHarnessPrompt}
        builtinToolLimit={builtinToolLimit}
        pinnedModelOptions={pinnedModelOptions}
        externalToolOptions={externalToolOptions}
        skillOptions={skillOptions}
        saving={create.isPending}
        writeDisabled={writeLocked}
        onCancel={onBack}
        onSave={async (content, availability = allTenants, versionNotes) => {
          const result = await create.mutateAsync({
            id,
            revisionId: firstRevision,
            expectedGeneration: 0,
            content,
            ...(versionNotes === undefined ? {} : { versionNotes }),
            availability,
          });
          // 会话切换、降权或离开新建页后迟到的创建结果必须丢弃；用本次权限复核实际结果判断是否可导航。
          if (!mountedRef.current || sessionToken !== readAdminAccessToken()) return;
          const stillCanManage = await verifyCanManageAfterCreate();
          if (!stillCanManage || !mountedRef.current || sessionToken !== readAdminAccessToken()) {
            return;
          }
          onOpen(result.definition.id);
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
    secondary: `固定 · ${model.providerKey} · 版本 ${model.providerRevision}`,
  };
}

function summarizeTools(tools: AgentRevisionContentDto["tools"]): {
  readonly total: number | undefined;
  readonly headline: string;
  readonly detail: string;
} {
  if (tools.mode === "platform_default") {
    return {
      total: undefined,
      headline: "跟随平台运行设置",
      detail: "沿用平台默认内置工具与调用模式",
    };
  }
  const total = tools.builtinTools.length + tools.externalTools.length + tools.clientTools.length;
  return {
    total,
    headline: `显式配置（${tools.builtinTools.length} 内置 + ${tools.externalTools.length} 外部 + ${tools.clientTools.length} 客户端）`,
    detail: tools.toolCallingMode === "ptc" ? "程序化工具调用（ptc）" : "原生工具调用（native）",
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
  sessionToken,
  permissionScope,
  id,
  canManage,
  writeLocked,
  permissionRevalidating,
  defaultHarnessPrompt,
  builtinToolLimit,
  pinnedModelOptions,
  externalToolOptions,
  skillOptions,
  evaluationRedesignApi,
  loadAgentMetrics,
  onAuthRevoked,
  onRevalidatePermissions,
  onBack,
  onOpenPlayground,
  onOpenSuite,
  onOpenEvaluations,
  onOpenLaunch,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly session: string;
  readonly sessionToken: string | undefined;
  readonly permissionScope: string;
  readonly id: string;
  readonly canManage: boolean;
  readonly writeLocked: boolean;
  readonly permissionRevalidating: boolean;
  readonly defaultHarnessPrompt: string;
  readonly builtinToolLimit: readonly string[];
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly loadAgentMetrics?:
    | ((query: AgentMetricsQueryDto) => Promise<readonly AgentMetricsRowDto[]>)
    | undefined;
  readonly onAuthRevoked: () => void;
  readonly onRevalidatePermissions: () => Promise<void>;
  readonly onBack: () => void;
  readonly onOpenPlayground?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenEvaluations?: ((definitionId: string) => void) | undefined;
  readonly onOpenLaunch?:
    | ((suiteId: string, definitionId: string, revisionId?: string) => void)
    | undefined;
}) {
  const client = useQueryClient();
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isStale = useCallback(() => !mountedRef.current, []);

  const history = useQuery({
    queryKey: historyKey(session, id, permissionScope),
    queryFn: () => guardSessionResponse(sessionToken, isStale, () => api.listAgentRevisions(id)),
    enabled: id !== "",
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });

  const [activeTab, setActiveTab] = useState<AgentDetailTab>("overview");
  const [selected, setSelected] = useState<string>();
  const [comparison, setComparison] = useState("");
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [expandedDraftGroups, setExpandedDraftGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [editingScope, setEditingScope] = useState(false);
  const [draftSession, setDraftSession] = useState<DraftEditSession>();
  const [draftWorkspace, setDraftWorkspace] = useState<AgentDraftWorkspace>();
  const [draftBaseWorkspace, setDraftBaseWorkspace] = useState<AgentDraftWorkspace>();
  const [pendingDiscardAction, setPendingDiscardAction] = useState<PendingDiscardAction>();
  const [draftRevalidating, setDraftRevalidating] = useState(false);
  const revalidatedDraft404KeysRef = useRef<Set<string>>(new Set());
  const [revokeWork, setRevokeWork] = useState<RevokeWork>();
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [publishTarget, setPublishTarget] = useState<{ revisionId: string; generation: number }>();
  const [publishWarnings, setPublishWarnings] = useState<
    AdminPublishAgentRevisionWithGatesResult["evaluationGateWarnings"]
  >([]);
  const reasonId = useId();
  const [notice, setNotice] = useState<string>();
  const [transferError, setTransferError] = useState<string>();
  const mutation = useMutation({
    mutationKey: agentSessionKey(session, "mutation", id),
    gcTime: 0,
    mutationFn: async (write: () => Promise<unknown>) => write(),
    onError: (caught) => {
      if (mountedRef.current && sessionToken === readAdminAccessToken() && isAuthDenied(caught)) {
        onAuthRevoked();
      }
    },
  });

  const rawItems = history.data?.items ?? [];
  // 只读角色纵深防御：即使历史列表含未过滤草稿条目，也绝不选中或展示草稿正文。
  const items = useMemo(
    () => (canManage ? rawItems : rawItems.filter((item) => item.status !== "draft")),
    [canManage, rawItems],
  );
  const definition = history.data?.definition;
  const currentSummary = items.find((item) => item.id === definition?.currentRevisionId);
  const latestDraft = canManage ? items.find((item) => item.status === "draft") : undefined;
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
  const active = useAgentRevision(
    api,
    session,
    sessionToken,
    permissionScope,
    id,
    activeRevisionId,
    isStale,
  );
  const overviewRevisionId =
    (definition?.currentRevisionId && items.some((item) => item.id === definition.currentRevisionId)
      ? definition.currentRevisionId
      : undefined) ?? items[0]?.id;
  const overviewRevision = useAgentRevision(
    api,
    session,
    sessionToken,
    permissionScope,
    id,
    overviewRevisionId === activeRevisionId ? undefined : overviewRevisionId,
    isStale,
  );
  const safeComparison =
    comparison && items.some((item) => item.id === comparison) ? comparison : "";
  const compare = useAgentRevision(
    api,
    session,
    sessionToken,
    permissionScope,
    id,
    activeTab === "versions" && safeComparison !== activeRevisionId
      ? safeComparison || undefined
      : undefined,
    isStale,
  );

  // 已知草稿读取返回 404 时可能是服务端已降权为 viewer（草稿对 viewer 返回 404）；
  // 立即隐藏当前页面中的草稿正文、中止在途导出并主动复核角色，同时不把普通资源 404 一律当作登出。
  const isKnownDraft = (revId: string | undefined) =>
    Boolean(revId && items.some((item) => item.id === revId && item.status === "draft"));
  const draft404TargetId =
    isNotFoundError(active.error) && isKnownDraft(activeRevisionId)
      ? activeRevisionId
      : isNotFoundError(overviewRevision.error) && isKnownDraft(overviewRevisionId)
        ? overviewRevisionId
        : isNotFoundError(compare.error) && isKnownDraft(safeComparison)
          ? safeComparison
          : undefined;
  const draft404RevalidationKey =
    draft404TargetId !== undefined ? `${permissionScope}:${draft404TargetId}` : undefined;
  const pendingDraft404Revalidation = Boolean(
    draft404RevalidationKey && !revalidatedDraft404KeysRef.current.has(draft404RevalidationKey),
  );
  const hideDraftForRevalidation = draftRevalidating || pendingDraft404Revalidation;

  // 进入待复核状态（草稿 404、权限复核在途或重连中）时同步中止全部在途 YAML 导出并禁止新导出，
  // 仅在确认仍有管理权限后才重新开放。
  const exportScope =
    canManage && !writeLocked && !permissionRevalidating && !hideDraftForRevalidation
      ? `${session}:${permissionScope}`
      : undefined;
  const downloadGuard = useProtectedDownloadGuard(exportScope, sessionToken, onAuthRevoked);

  useLayoutEffect(() => {
    if (
      !draft404RevalidationKey ||
      revalidatedDraft404KeysRef.current.has(draft404RevalidationKey)
    ) {
      return;
    }
    revalidatedDraft404KeysRef.current.add(draft404RevalidationKey);
    downloadGuard.abortAll();
    setDraftRevalidating(true);
    const key = revisionKey(session, permissionScope, id);
    void client.cancelQueries({ queryKey: key });
    client.removeQueries({ queryKey: key });
    void onRevalidatePermissions().finally(() => {
      if (mountedRef.current) setDraftRevalidating(false);
    });
  }, [
    client,
    downloadGuard,
    draft404RevalidationKey,
    id,
    onRevalidatePermissions,
    permissionScope,
    session,
  ]);

  const allowDraftDisplay = canManage && !hideDraftForRevalidation;
  const safeActiveData =
    active.data && (allowDraftDisplay || active.data.status !== "draft") ? active.data : undefined;
  const rawOverviewRevision =
    overviewRevisionId === activeRevisionId ? active.data : overviewRevision.data;
  const resolvedOverviewRevision =
    rawOverviewRevision && (allowDraftDisplay || rawOverviewRevision.status !== "draft")
      ? rawOverviewRevision
      : undefined;
  const safeCompareData =
    compare.isSuccess && compare.data && (allowDraftDisplay || compare.data.status !== "draft")
      ? compare.data
      : undefined;

  // 仅管理员读取发布门槛预检，保持只读角色（viewer）绝不请求门槛接口的安全边界。
  const draftPrecheckQuery = useQuery({
    queryKey: agentSessionKey(session, "gate-precheck", id, latestDraft?.id),
    queryFn: () =>
      guardSessionResponse(sessionToken, isStale, () =>
        evaluationRedesignApi.precheckGates(id, latestDraft?.id ?? ""),
      ),
    enabled: canManage && Boolean(latestDraft?.id),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  const metricsWindow = useMemo(() => {
    const to = new Date();
    const from = new Date(to.valueOf() - 7 * 86_400_000);
    return { from: from.toISOString(), to: to.toISOString() };
  }, []);

  const metricsQuery = useQuery({
    queryKey: agentSessionKey(session, "overview-metrics", id, metricsWindow.from),
    queryFn: () =>
      guardSessionResponse(
        sessionToken,
        isStale,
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

  const authDenied =
    isAuthDenied(history.error) ||
    isAuthDenied(active.error) ||
    isAuthDenied(overviewRevision.error) ||
    isAuthDenied(compare.error) ||
    isAuthDenied(draftPrecheckQuery.error) ||
    isAuthDenied(metricsQuery.error);

  useLayoutEffect(() => {
    if (authDenied) {
      downloadGuard.abortAll();
      onAuthRevoked();
    }
  }, [authDenied, downloadGuard, onAuthRevoked]);

  // 启动编辑会话时以当前已加载的 Revision 正文初始化统一共享草稿工作区。
  useEffect(() => {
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
  const isDraftDirty = Boolean(
    isEditing &&
      draftWorkspace &&
      draftBaseWorkspace &&
      isAgentDraftWorkspaceDirty(draftWorkspace, draftBaseWorkspace),
  );

  function applyStartEditDraft(targetRevisionId: string, preferredTab?: "config" | "tools") {
    if (!definition || !canManage || definition.status === "revoked") return;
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
      generation: definition.generation,
      newRevisionId: revisionId(),
    });
    if (preferredTab) {
      setActiveTab(preferredTab);
    } else if (activeTab !== "config" && activeTab !== "tools") {
      setActiveTab("config");
    }
  }

  function cancelEditDraft() {
    setDraftSession(undefined);
    setDraftWorkspace(undefined);
    setDraftBaseWorkspace(undefined);
  }

  function requestStartEditDraft(targetRevisionId: string, preferredTab?: "config" | "tools") {
    if (!definition || !canManage || definition.status === "revoked") return;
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
    ? (suiteId: string) => guardNavigation(() => onOpenSuite(suiteId))
    : undefined;
  const guardedOpenEvaluations = onOpenEvaluations
    ? (definitionId: string) => guardNavigation(() => onOpenEvaluations(definitionId))
    : undefined;
  const guardedOpenLaunch = onOpenLaunch
    ? (suiteId: string, definitionId: string, revisionId?: string) =>
        guardNavigation(() => onOpenLaunch(suiteId, definitionId, revisionId))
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

  async function run(
    write: () => Promise<unknown>,
    message: string,
    options?: { readonly clearDraft?: boolean },
  ) {
    setNotice(undefined);
    await mutation.mutateAsync(async () => {
      await write();
      if (!mountedRef.current || sessionToken !== readAdminAccessToken()) return;
      setEditingScope(false);
      setRevokeWork(undefined);
      setDeactivateOpen(false);
      // 仅草稿保存成功时退出编辑态；保存可用范围、撤销其他版本等无关操作保留未保存草稿与原始 generation。
      if (options?.clearDraft) {
        cancelEditDraft();
      }
      await Promise.all([
        client.invalidateQueries({ queryKey: historyKey(session, id, permissionScope) }),
        client.invalidateQueries({ queryKey: listKey(session) }),
        client.invalidateQueries({ queryKey: revisionKey(session, permissionScope, id) }),
        client.invalidateQueries({ queryKey: agentSessionKey(session, "gate-precheck", id) }),
      ]);
    });
    if (mountedRef.current && sessionToken === readAdminAccessToken()) {
      setNotice(message);
    }
  }

  function exportYaml(targetRevisionId: string) {
    if (!exportScope) return;
    void downloadGuard
      .runDownload(
        exportScope,
        () => api.exportAgentConfiguration(id, targetRevisionId),
        (yaml) => {
          triggerBlobDownload(
            new Blob([yaml], { type: "application/yaml" }),
            `${id}-${targetRevisionId}.yaml`,
          );
          setTransferError(undefined);
        },
      )
      .catch((caught: unknown) => {
        if (!isAuthDenied(caught)) {
          setTransferError(caught instanceof Error ? caught.message : "导出配置失败");
        }
      });
  }

  if (authDenied) {
    return <Alert type="error" showIcon title="会话已失效或权限已变更，请重新登录后刷新。" />;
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
  const historyReconnecting = history.isError && !authDenied;

  const displayedName = currentSummary?.displayName ?? items[0]?.displayName ?? id;
  const avatarText = Array.from(displayedName)[0] ?? "A";
  const busy = mutation.isPending;
  const nextRevisionNumber = (items[0]?.revision ?? 0) + 1;
  const groupedHistory = groupConsecutiveDrafts(items);

  const precheckRules = draftPrecheckQuery.data?.rules ?? [];
  const blockingCount = precheckRules.filter(
    (rule) => rule.mode === "block" && rule.state !== "met",
  ).length;
  const warningCount = precheckRules.filter(
    (rule) => rule.mode === "warn" && rule.state !== "met",
  ).length;

  const overviewToolsSummary = resolvedOverviewRevision
    ? summarizeTools(resolvedOverviewRevision.content.tools)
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
      ...(latestDraft ? { pill: { text: `草稿 v${latestDraft.revision}`, tone: "warn" } } : {}),
    },
    ...(canManage
      ? [
          {
            key: "gates" as const,
            label: "评测与门槛",
            ...(blockingCount > 0
              ? { pill: { text: `${blockingCount} 阻断`, tone: "fail" as const } }
              : warningCount > 0
                ? { pill: { text: `${warningCount} 告警`, tone: "warn" as const } }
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
              disabled={busy || !activeRevisionId}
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
          <div className="agent-avatar-lg" aria-hidden="true">
            {avatarText}
          </div>
          <div className="agent-detail-title-block">
            <div className="agent-detail-title-row">
              <Typography.Title level={2} style={{ margin: 0 }}>
                {displayedName}
              </Typography.Title>
              <RevisionStatus status={definition.status} />
              {currentSummary && definition.currentRevisionId && (
                <RevisionLabel
                  revisionId={definition.currentRevisionId}
                  info={currentInfo}
                  fallbackStatus={currentSummary.status}
                  showCopy={false}
                />
              )}
            </div>
            <div className="agent-detail-sub">
              {resolvedOverviewRevision?.content.description && (
                <>
                  <span>{resolvedOverviewRevision.content.description}</span>
                  <span>·</span>
                </>
              )}
              <Tooltip
                title={
                  <span style={{ whiteSpace: "pre-line" }}>
                    {`Agent ID：${id}\n当前版本：${definition.currentRevisionId ?? "暂无"}\n配置变更次数：第 ${definition.generation} 次`}
                  </span>
                }
              >
                <span className="agent-id-hint">
                  标识与变更记录（第 {definition.generation} 次配置变更）
                </span>
              </Tooltip>
            </div>
          </div>
        </div>

        {canManage && (
          <Space wrap className="agent-head-actions">
            {onOpenPlayground && (
              <Button onClick={() => guardNavigation(onOpenPlayground)}>Playground 试跑</Button>
            )}
            {onOpenEvaluations && (
              <Button onClick={() => guardNavigation(() => onOpenEvaluations(id))}>
                查看评测记录
              </Button>
            )}
            {definition.status !== "revoked" && !isEditing && (
              <Button
                disabled={busy || !activeRevisionId}
                onClick={() => {
                  if (activeRevisionId) requestStartEditDraft(activeRevisionId);
                }}
              >
                编辑为新草稿
              </Button>
            )}
            {latestDraft && definition.status !== "revoked" && !isEditing && (
              <Button
                type="primary"
                disabled={busy || writeLocked}
                onClick={() =>
                  setPublishTarget({
                    revisionId: latestDraft.id,
                    generation: definition.generation,
                  })
                }
              >
                发布
              </Button>
            )}
            {definition.status === "published" && !isEditing && (
              <Button disabled={busy || writeLocked} onClick={() => setDeactivateOpen(true)}>
                停用 Agent
              </Button>
            )}
          </Space>
        )}
      </div>

      {/* 统一 5 标签栏 */}
      <div className="agent-tabs" role="tablist" aria-label="Agent 详情分区">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            className={`agent-tab${activeTab === tab.key ? " is-active" : ""}`}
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
      {notice && <Alert type="success" showIcon title={notice} />}
      {publishWarnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          closable
          onClose={() => setPublishWarnings([])}
          title={`本次发布存在 ${publishWarnings.length} 条仅告警评测门槛未满足`}
          description={
            <ul className="eval-issue-list">
              {publishWarnings.map((warning) => (
                <li key={warning.suiteId}>
                  <code className="eval-mono">{warning.suiteId}</code>（要求 v{warning.suiteVersion}
                  ，门槛 ≥ {formatBpsAsPercent(warning.minimumPassRateBps)}）·{" "}
                  {gateStateInfo[warning.state].label}
                  {warning.passRate !== undefined
                    ? `（实测 ${formatPassRate(warning.passRate)}）`
                    : ""}
                </li>
              ))}
            </ul>
          }
        />
      )}
      {transferError && <Alert type="error" showIcon title={transferError} />}
      {mutation.isError && !editingScope && !revokeWork && !isEditing && (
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
          {latestDraft && (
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
                  {latestDraft.createdBy} 创建于 {formatAgentTimestamp(latestDraft.createdAt)}
                  {latestDraft.changedSections && latestDraft.changedSections.length > 0
                    ? ` · 改动分区：${latestDraft.changedSections.map((sec) => sectionLabels[sec]).join("、")}`
                    : ""}
                  {canManage && draftPrecheckQuery.data
                    ? blockingCount > 0 || warningCount > 0
                      ? ` · 门槛预检：${blockingCount > 0 ? `${blockingCount} 项阻断` : ""}${blockingCount > 0 && warningCount > 0 ? "，" : ""}${warningCount > 0 ? `${warningCount} 项仅告警` : ""}`
                      : precheckRules.length > 0
                        ? " · 门槛预检：全部规则已达标"
                        : ""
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
                  <Button size="small" onClick={() => setActiveTab("gates")}>
                    查看门槛
                  </Button>
                )}
              </Space>
            </section>
          )}

          {/* 3 张真实指标卡 */}
          <section className="agent-kpi-grid" aria-label="关键运行概览">
            <div className="agent-kpi-card">
              <div className="agent-kpi-label">近 7 日正式运行</div>
              <div className="agent-kpi-val">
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
                      ? `发布门槛预检（第 ${latestDraft.revision} 版草稿）`
                      : "发布门槛预检"}
                  </div>
                  <div
                    className={`agent-kpi-val${blockingCount > 0 ? " is-danger" : warningCount > 0 ? " is-warn" : ""}`}
                  >
                    {!latestDraft
                      ? "暂无待发布草稿"
                      : draftPrecheckQuery.isLoading
                        ? "预检中…"
                        : precheckRules.length === 0
                          ? "未配置门槛"
                          : blockingCount > 0 || warningCount > 0
                            ? `${blockingCount} 阻断 · ${warningCount} 仅告警`
                            : "全部达标"}
                  </div>
                  <div className="agent-kpi-meta">
                    {latestDraft && draftPrecheckQuery.data
                      ? `共 ${precheckRules.length} 条独立评测集规则 · `
                      : "按独立评测集配置发布阻断与告警 · "}
                    <button
                      type="button"
                      className="agent-inline-link"
                      onClick={() => setActiveTab("gates")}
                    >
                      查看门槛 →
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="agent-kpi-label">定义状态</div>
                  <div className="agent-kpi-val">{agentStatusLabels[definition.status]}</div>
                  <div className="agent-kpi-meta">第 {definition.generation} 次配置变更</div>
                </>
              )}
            </div>

            <div className="agent-kpi-card">
              <div className="agent-kpi-label">
                线上已装配能力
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
                  ? `${overviewToolsSummary?.detail ?? ""} · ${resolvedOverviewRevision.content.includeTenantSkills ? "叠加 Tenant Skill" : "不叠加 Tenant Skill"}`
                  : "正在加载当前版本快照"}
              </div>
            </div>
          </section>

          <div className="agent-overview-grid">
            <div className="agent-col-stack">
              <Card
                title={
                  resolvedOverviewRevision
                    ? `线上配置摘要（第 ${resolvedOverviewRevision.revision} 版）`
                    : "线上配置摘要"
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
                            {summarizeModel(resolvedOverviewRevision.content.model).secondary}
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
                              : "长期记忆关闭"}
                          <span className="agent-kv-sub">
                            {resolvedOverviewRevision.content.harnessPrompt !== undefined
                              ? "已自定义 Harness Prompt"
                              : "Harness 使用平台默认"}
                          </span>
                        </dd>
                      </div>
                    </dl>

                    <div className="agent-prompt-snippet">
                      <div className="agent-prompt-snippet-head">
                        <span>
                          Operator 指令节选（第 {resolvedOverviewRevision.revision} 版 ·{" "}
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
                  {items.slice(0, 5).map((item) => {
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
                            {item.id === definition.currentRevisionId && (
                              <Tag color="success">当前线上</Tag>
                            )}
                          </div>
                          <div className="agent-mini-rev-meta">
                            {formatAgentTimestamp(item.createdAt)} · {item.createdBy}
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
                </ul>
              </Card>
            </div>

            <div className="agent-col-stack">
              <Card
                title="可用范围"
                extra={
                  canManage &&
                  !editingScope && (
                    <Tooltip
                      title={
                        isDraftDirty
                          ? "请先保存或放弃草稿"
                          : writeLocked
                            ? "正在重新连接，暂时禁止写入"
                            : undefined
                      }
                    >
                      <Button
                        size="small"
                        disabled={busy || writeLocked || isDraftDirty}
                        onClick={() => setEditingScope(true)}
                      >
                        设置可用范围
                      </Button>
                    </Tooltip>
                  )
                }
              >
                {editingScope && canManage ? (
                  <AvailabilityEditor
                    definition={definition}
                    saving={busy || writeLocked || isDraftDirty}
                    onCancel={() => setEditingScope(false)}
                    onSave={(availability) =>
                      run(
                        () =>
                          api.setAgentAvailability(id, {
                            availability,
                            expectedGeneration: definition.generation,
                          }),
                        "可用范围已更新。",
                      )
                    }
                  />
                ) : (
                  <div className="agent-fields">
                    <strong>{availabilityText(definition.availability)}</strong>
                    {isDraftDirty && (
                      <Typography.Text type="warning" style={{ fontSize: 12 }}>
                        请先保存或放弃草稿，再修改可用范围。
                      </Typography.Text>
                    )}
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {definition.availability.mode === "all_tenants"
                        ? "当前对平台内全部个人与团队 Tenant 开放。修改后立即影响新建对话可见性。"
                        : "仅下列 Tenant 可在工作台或公开 API 中选择此 Agent："}
                    </Typography.Text>
                    {definition.availability.mode === "selected_tenants" && (
                      <ul className="agent-tenant-chips">
                        {definition.availability.tenantIds.map((tenantId) => (
                          <li key={tenantId}>
                            <code>{tenantId}</code>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </Card>

              <Card title="终端工作台预览">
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
              builtinToolLimit={builtinToolLimit}
              pinnedModelOptions={pinnedModelOptions}
              externalToolOptions={externalToolOptions}
              skillOptions={skillOptions}
              nextRevisionNumber={nextRevisionNumber}
              controlledWorkspace={isEditing ? draftWorkspace : undefined}
              onControlledWorkspaceChange={isEditing ? setDraftWorkspace : undefined}
              onNavigateTools={() => setActiveTab("tools")}
              saving={busy}
              writeDisabled={writeLocked}
              onCancel={requestCancelEditDraft}
              onSave={(content, _availability, versionNotes) =>
                run(
                  async () => {
                    if (!draftSession) return;
                    const result = await api.saveAgentRevision(id, {
                      content,
                      ...(versionNotes === undefined ? {} : { versionNotes }),
                      expectedGeneration: draftSession.generation,
                      revisionId: draftSession.newRevisionId,
                    });
                    setSelected(result.id);
                  },
                  "已保存新草稿，当前发布版本未变更。",
                  { clearDraft: true },
                )
              }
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
              builtinToolLimit={builtinToolLimit}
              pinnedModelOptions={pinnedModelOptions}
              externalToolOptions={externalToolOptions}
              skillOptions={skillOptions}
              nextRevisionNumber={nextRevisionNumber}
              controlledWorkspace={isEditing ? draftWorkspace : undefined}
              onControlledWorkspaceChange={isEditing ? setDraftWorkspace : undefined}
              saving={busy}
              writeDisabled={writeLocked}
              onCancel={requestCancelEditDraft}
              onSave={(content, _availability, versionNotes) =>
                run(
                  async () => {
                    if (!draftSession) return;
                    const result = await api.saveAgentRevision(id, {
                      content,
                      ...(versionNotes === undefined ? {} : { versionNotes }),
                      expectedGeneration: draftSession.generation,
                      revisionId: draftSession.newRevisionId,
                    });
                    setSelected(result.id);
                  },
                  "已保存新草稿，当前发布版本未变更。",
                  { clearDraft: true },
                )
              }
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
                              isCurrent={item.id === definition.currentRevisionId}
                              isSelected={activeRevisionId === item.id}
                              canManage={canManage}
                              definitionRevoked={definition.status === "revoked"}
                              busy={busy}
                              baselineLocked={isDraftDirty || writeLocked}
                              baselineLockReason={
                                isDraftDirty ? "请先保存或放弃草稿" : "正在重新连接，暂时禁止写入"
                              }
                              nested
                              onSelect={() => setSelected(item.id)}
                              onEdit={() => requestStartEditDraft(item.id, "config")}
                              onPublish={() =>
                                setPublishTarget({
                                  revisionId: item.id,
                                  generation: definition.generation,
                                })
                              }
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
                    isCurrent={item.id === definition.currentRevisionId}
                    isSelected={activeRevisionId === item.id}
                    canManage={canManage}
                    definitionRevoked={definition.status === "revoked"}
                    busy={busy}
                    baselineLocked={isDraftDirty || writeLocked}
                    baselineLockReason={
                      isDraftDirty ? "请先保存或放弃草稿" : "正在重新连接，暂时禁止写入"
                    }
                    onSelect={() => setSelected(item.id)}
                    onEdit={() => requestStartEditDraft(item.id, "config")}
                    onPublish={() =>
                      setPublishTarget({
                        revisionId: item.id,
                        generation: definition.generation,
                      })
                    }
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
                    disabled={!exportScope || busy}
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

      {/* Tab 5: 评测与门槛 */}
      {activeTab === "gates" && canManage && (
        <div className="agent-tab-panel">
          <AgentEvaluationGatesPanel
            key={`${session}:${id}`}
            api={evaluationRedesignApi}
            session={session}
            definitionId={id}
            draftRevisionId={latestDraft?.id}
            revisions={items}
            onAuthRevoked={onAuthRevoked}
            onOpenSuite={guardedOpenSuite}
            onOpenLaunch={guardedOpenLaunch}
          />
          <AgentRecentBatchesCard
            api={evaluationRedesignApi}
            session={session}
            definitionId={id}
            revisions={items}
            onAuthRevoked={onAuthRevoked}
            onOpenSuite={guardedOpenSuite}
            onOpenEvaluations={guardedOpenEvaluations}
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
          okButtonProps={{ danger: true }}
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
          okButtonProps={{ danger: true }}
          confirmLoading={busy}
          onCancel={() => {
            if (!busy) setDeactivateOpen(false);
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
          <p>
            停用后，终端工作台与公开 API 将不再展示此 Agent，也无法发起新 Run。正在执行的 Run
            不受停用影响；如需立即终止在途 Run，请前往「版本与发布」执行紧急撤销。
          </p>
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
            disabled: !reason.trim() || utf8ByteLength(reason.trim()) > 500,
          }}
          onCancel={() => {
            if (!busy) setRevokeWork(undefined);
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
          {mutation.error && <Alert type="error" showIcon title={mutation.error.message} />}
        </Modal>
      )}

      {/* 发布门槛核验弹窗 */}
      {canManage && publishTarget && (
        <AgentPublishGateModal
          key={`${session}:${publishTarget.revisionId}`}
          open
          api={evaluationRedesignApi}
          session={session}
          definitionId={id}
          revisionId={publishTarget.revisionId}
          revisions={items}
          expectedGeneration={publishTarget.generation}
          onAuthRevoked={onAuthRevoked}
          onClose={() => setPublishTarget(undefined)}
          onOpenSuite={guardedOpenSuite}
          onOpenLaunch={guardedOpenLaunch}
          onPublished={async (result) => {
            if (!mountedRef.current || sessionToken !== readAdminAccessToken()) return;
            setPublishTarget(undefined);
            setPublishWarnings(result.evaluationGateWarnings);
            setNotice(
              result.evaluationGateWarnings.length > 0
                ? "版本已发布（存在仅告警评测门槛未满足，详情见下方告警）。"
                : "版本已发布。",
            );
            await Promise.all([
              client.invalidateQueries({ queryKey: historyKey(session, id, permissionScope) }),
              client.invalidateQueries({ queryKey: listKey(session) }),
              client.invalidateQueries({ queryKey: revisionKey(session, permissionScope, id) }),
              client.invalidateQueries({ queryKey: agentSessionKey(session, "gate-precheck", id) }),
            ]);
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
  isSelected,
  canManage,
  definitionRevoked,
  busy,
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
  readonly isSelected: boolean;
  readonly canManage: boolean;
  readonly definitionRevoked: boolean;
  readonly busy: boolean;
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
      className={`agent-rev-item${isSelected ? " is-selected" : ""}${nested ? " is-nested" : ""}`}
    >
      <div className="agent-rev-item-top">
        <RevisionLabel revisionId={item.id} info={info} fallbackStatus={item.status} />
        <Space size={4} wrap>
          <RevisionStatus status={item.status} />
          {isCurrent && <Tag color="success">当前线上</Tag>}
        </Space>
      </div>
      <div className="agent-rev-item-meta">
        <span>{formatAgentTimestamp(item.createdAt)}</span>
        <span>·</span>
        <span>{item.createdBy}</span>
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
          <Button size="small" disabled={busy} onClick={onEdit}>
            编辑为新草稿
          </Button>
        )}
        {canManage && item.status === "draft" && !definitionRevoked && (
          <Button
            size="small"
            type="primary"
            disabled={busy || baselineLocked}
            title={baselineLocked ? baselineLockReason : undefined}
            onClick={onPublish}
          >
            发布
          </Button>
        )}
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

function AvailabilityEditor({
  definition,
  saving,
  onSave,
  onCancel,
}: {
  readonly definition: AgentDefinitionDto;
  readonly saving: boolean;
  readonly onSave: (value: AdminSetAgentAvailability["availability"]) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [mode, setMode] = useState<string>(definition.availability.mode);
  const [text, setText] = useState(
    definition.availability.mode === "selected_tenants"
      ? definition.availability.tenantIds.join("\n")
      : "",
  );
  const [error, setError] = useState<string>();
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError(undefined);
    try {
      await onSave(parseAvailability(mode, text));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法更新可用范围，请重试。");
    }
  }
  return (
    <form className="agent-form" onSubmit={(event) => void submit(event)}>
      <AvailabilityFields mode={mode} text={text} onMode={setMode} onText={setText} />
      {error && <Alert type="error" showIcon title={error} />}
      <Space>
        <Button type="primary" htmlType="submit" loading={saving}>
          保存可用范围
        </Button>
        <Button onClick={onCancel} disabled={saving}>
          取消
        </Button>
      </Space>
    </form>
  );
}

function useAgentRevision(
  api: AgentDefinitionApiContract,
  session: string,
  sessionToken: string | undefined,
  permissionScope: string,
  id: string,
  revisionId: string | undefined,
  isStale: () => boolean,
) {
  return useQuery({
    queryKey: revisionKey(session, permissionScope, id, revisionId),
    queryFn: () =>
      guardSessionResponse(sessionToken, isStale, () =>
        api.readAgentRevision(id, revisionId ?? ""),
      ),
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
  operatorInstructions: "Operator 指令",
  harnessPrompt: "Harness 基础系统 Prompt",
  model: "模型",
  tools: "工具",
  skillVersions: "自带 Skill",
  includeTenantSkills: "叠加 Tenant Skill",
  sandboxTemplateId: "Sandbox 模板",
  sandboxIdleAction: "Sandbox 空闲策略",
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
