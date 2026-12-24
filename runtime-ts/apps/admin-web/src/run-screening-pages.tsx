import type {
  RunScreeningBatch,
  RunScreeningCategory,
  RunScreeningDetail,
  RunScreeningGroup,
  RunScreeningResultPage,
  RunScreeningSettings,
} from "@hoox/protocol";
import { Alert, Button, Empty, Input, Segmented, Select, Space, Spin } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import {
  type IntegrationApi,
  type IntegrationTenantDto,
  integrationApi,
} from "./integration-api.js";
import type { RunExplorerApiContract } from "./run-explorer-api.js";
import { RunScreeningAddToSuiteModal } from "./run-screening-add-to-suite-modal.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import {
  formatScreeningConfidence,
  formatScreeningCostUsd,
  formatScreeningTokens,
  isIssueCategory,
  RUN_SCREENING_CATEGORIES,
  screeningCategoryLabel,
  screeningCategoryTone,
  screeningReasonTextLocalized,
  screeningSourceLabel,
  screeningStatusText,
  screeningSubLabel,
} from "./run-screening-catalog.js";
import { RunScreeningEvidenceDrawer } from "./run-screening-evidence-drawer.js";
import { RunScreeningLaunchDrawer } from "./run-screening-launch-drawer.js";
import {
  RunScreeningSettingsDrawer,
  type ScreeningAgentOption,
} from "./run-screening-settings-drawer.js";
import { RunScreeningTrendsPanel } from "./run-screening-trends.js";
import { workspaceOptions, workspacePopupClassNames } from "./workspace-label.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

function batchSelectionLabel(
  selection: RunScreeningBatch["scope"]["selection"],
  t: AdminTranslate,
): string {
  switch (selection) {
    case "recent":
      return t("screeningSelectionRecent");
    case "random":
      return t("screeningSelectionRandom");
    case "all":
      return t("screeningSelectionAll");
    default:
      return t("screeningSelectionSuspect");
  }
}

function batchStatusLabel(status: RunScreeningBatch["status"], t: AdminTranslate): string {
  switch (status) {
    case "queued":
      return t("screeningBatchStatusQueued");
    case "running":
      return t("screeningBatchStatusRunning");
    case "cancelled":
      return t("screeningBatchStatusCancelled");
    default:
      return t("screeningBatchStatusCompleted");
  }
}

function formatDateRange(from: string, to: string, locale: string): string {
  const start = new Date(from);
  const end = new Date(to);
  if (Number.isNaN(start.valueOf()) || Number.isNaN(end.valueOf())) return "—";
  const fmt: Intl.DateTimeFormatOptions = {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  };
  return `${start.toLocaleString(locale, fmt)} – ${end.toLocaleString(locale, fmt)}`;
}

type ScreeningSummary = RunScreeningBatch | RunScreeningGroup;

function describeBatchAgents(
  batch: ScreeningSummary,
  agentNameById: ReadonlyMap<string, string>,
  t: AdminTranslate,
): string {
  const ids = batch.scope.agentDefinitionIds;
  if (!ids || ids.length === 0) return t("screeningAllAgentsScope");
  const names = ids.map((id) => agentNameById.get(id) ?? t("agentNameUnavailable"));
  return names.length <= 2
    ? names.join("、")
    : `${names.slice(0, 2).join("、")} +${names.length - 2}`;
}

function workspaceNames(tenants: readonly IntegrationTenantDto[], t: AdminTranslate) {
  return new Map(workspaceOptions(tenants, t).map((item) => [item.value, item.label]));
}

function describeSpaces(
  tenantIds: readonly string[],
  names: ReadonlyMap<string, string>,
  t: AdminTranslate,
): string {
  const labels = tenantIds.map((id) => names.get(id) ?? t("unknownWorkspace"));
  if (labels.length === 1) return t("screeningBatchWorkspace", labels[0] as string);
  const shown = labels.slice(0, 2).join(t === zh ? "、" : ", ");
  return t(
    "screeningSpacesSummary",
    labels.length,
    labels.length > 2 ? `${shown} +${labels.length - 2}` : shown,
  );
}

function ScreeningBatchTable({
  rows,
  agentNameById,
  onOpen,
  onCancel,
}: {
  readonly rows: readonly { readonly batch: ScreeningSummary; readonly spaces: string }[];
  readonly agentNameById: ReadonlyMap<string, string>;
  readonly onOpen: (batch: ScreeningSummary) => void;
  readonly onCancel: (batch: ScreeningSummary) => void;
}) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);
  return (
    <div className="eval-redesign-table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th>{t("screeningColScope")}</th>
            <th>{t("screeningColMode")}</th>
            <th>{t("screeningColProgress")}</th>
            <th>{t("screeningColIssues")}</th>
            <th>{t("screeningColTokens")}</th>
            <th>{t("screeningColStatus")}</th>
            <th>{t("screeningColActions")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ batch, spaces }) => {
            const issueRate =
              batch.processed > 0 ? `${((batch.issues / batch.processed) * 100).toFixed(1)}%` : "—";
            return (
              <tr key={batch.id}>
                <td className="screening-scope-cell">
                  <div className="screening-cell-title">
                    {describeBatchAgents(batch, agentNameById, t)}
                  </div>
                  <div className="screening-cell-meta">
                    <span className="screening-cell-spaces">{spaces}</span>
                    <span>
                      {formatDateRange(batch.scope.createdFrom, batch.scope.createdTo, locale)}
                    </span>
                  </div>
                </td>
                <td>{batchSelectionLabel(batch.scope.selection, t)}</td>
                <td className="eval-mono">
                  {batch.processed} / {batch.total}
                </td>
                <td>
                  <strong className={batch.issues > 0 ? "run-failure-note" : undefined}>
                    {batch.issues}
                  </strong>{" "}
                  <span className="eval-redesign-muted-line">({issueRate})</span>
                </td>
                <td className="eval-mono">{formatScreeningTokens(batch.inputTokens, t)}</td>
                <td>
                  <span
                    className={`screening-pill ${
                      batch.status === "running" || batch.status === "queued"
                        ? "is-lime"
                        : "is-muted"
                    }`}
                  >
                    {batchStatusLabel(batch.status, t)}
                  </span>
                </td>
                <td>
                  <Space size={8}>
                    <Button size="small" onClick={() => onOpen(batch)}>
                      {t("screeningViewDetail")}
                    </Button>
                    {(batch.status === "queued" || batch.status === "running") && (
                      <Button size="small" danger onClick={() => onCancel(batch)}>
                        {t("screeningCancelBatch")}
                      </Button>
                    )}
                  </Space>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export interface RunScreeningListPageProps {
  readonly screeningApi: RunScreeningApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants">;
  readonly onOpenBatch: (tenantId: string, batchId: string) => void;
  readonly onOpenGroup: (groupId: string) => void;
}

export function RunScreeningListPage({
  screeningApi,
  agentApi,
  tenantApi = integrationApi,
  onOpenBatch,
  onOpenGroup,
}: RunScreeningListPageProps) {
  const { t } = useAdminCopy();

  const [tenants, setTenants] = useState<readonly IntegrationTenantDto[]>([]);
  const [tenantId, setTenantId] = useState<string>();
  const [agentOptions, setAgentOptions] = useState<readonly ScreeningAgentOption[]>([]);
  const [settings, setSettings] = useState<RunScreeningSettings>();
  const [groups, setGroups] = useState<readonly RunScreeningGroup[]>([]);
  const [groupCursor, setGroupCursor] = useState<string>();
  const [batches, setBatches] = useState<readonly RunScreeningBatch[]>([]);
  const [tenantsLoading, setTenantsLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [spaceLoading, setSpaceLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const [launchOpen, setLaunchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeView, setActiveView] = useState<"batches" | "trends">("batches");

  useEffect(() => {
    let active = true;
    void Promise.all([
      tenantApi.listTenants().catch(() => [] as readonly IntegrationTenantDto[]),
      agentApi.listAgentDefinitions().catch(() => ({ items: [] })),
    ])
      .then(([tenantItems, defs]) => {
        if (!active) return;
        setTenants(tenantItems);
        const preferred =
          tenantItems.find((item) => item.isDefault)?.tenantId ?? tenantItems[0]?.tenantId;
        setTenantId((current) => current ?? preferred);
        setAgentOptions(
          defs.items.map(({ definition, revision }) => ({
            id: definition.id,
            name: revision?.displayName?.trim() || t("agentNameUnavailable"),
          })),
        );
      })
      .finally(() => {
        if (active) setTenantsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [agentApi, t, tenantApi]);

  const agentNameById = useMemo(
    () => new Map(agentOptions.map((item) => [item.id, item.name])),
    [agentOptions],
  );
  const spaceOptions = useMemo(() => workspaceOptions(tenants, t), [tenants, t]);
  const spaceNames = useMemo(() => workspaceNames(tenants, t), [tenants, t]);

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [loadedSettings, page] = await Promise.all([
        screeningApi.getSettings(),
        screeningApi.listGroups({ limit: 20 }),
      ]);
      setSettings(loadedSettings);
      setGroups(page.items);
      setGroupCursor(page.nextCursor);
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setLoading(false);
    }
  }, [screeningApi, t]);

  const loadSpace = useCallback(
    async (target: string) => {
      setSpaceLoading(true);
      try {
        setBatches((await screeningApi.listBatches(target, { limit: 50 })).items);
      } catch (caught) {
        setError(adminErrorMessage(caught, t));
      } finally {
        setSpaceLoading(false);
      }
    },
    [screeningApi, t],
  );

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  useEffect(() => {
    setBatches([]);
    if (tenantId) void loadSpace(tenantId);
  }, [loadSpace, tenantId]);

  // 组内批次只在上面的跨空间列表里显示一次。
  const groupedBatchIds = useMemo(
    () => new Set(groups.flatMap((group) => group.spaces.map((space) => space.batchId))),
    [groups],
  );
  const singleBatches = batches.filter((batch) => !groupedBatchIds.has(batch.id));

  const hasActive = [...groups, ...batches].some(
    (batch) => batch.status === "queued" || batch.status === "running",
  );
  const groupCount = groups.length;
  useEffect(() => {
    if (!hasActive) return;
    const timer = window.setInterval(() => {
      void screeningApi
        .listGroups({ limit: Math.min(100, Math.max(20, groupCount)) })
        .then((page) => {
          setGroups(page.items);
          setGroupCursor(page.nextCursor);
        })
        .catch(() => undefined);
      if (tenantId)
        void screeningApi
          .listBatches(tenantId, { limit: 50 })
          .then((page) => setBatches(page.items))
          .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [groupCount, hasActive, screeningApi, tenantId]);

  async function handleLoadMoreGroups() {
    if (!groupCursor) return;
    try {
      const page = await screeningApi.listGroups({ cursor: groupCursor, limit: 20 });
      setGroups((current) => [...current, ...page.items]);
      setGroupCursor(page.nextCursor);
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    }
  }

  async function handleCancelGroup(groupId: string) {
    try {
      const updated = await screeningApi.cancelGroup(groupId);
      setGroups((current) => current.map((item) => (item.id === groupId ? updated : item)));
      setNotice(t("screeningBatchCancelled"));
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    }
  }

  async function handleCancelBatch(batch: { readonly id: string }) {
    if (!tenantId) return;
    try {
      const updated = await screeningApi.cancelBatch(tenantId, batch.id);
      setBatches((current) => current.map((item) => (item.id === batch.id ? updated : item)));
      setNotice(t("screeningBatchCancelled"));
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    }
  }

  const spacePicker = spaceOptions.length > 0 && (
    <Space size={8} wrap className="screening-space-picker">
      <span className="screening-form-label">{t("screeningWorkspaceLabel")}</span>
      <Select
        aria-label={t("screeningWorkspaceLabel")}
        className="screening-workspace-select"
        classNames={workspacePopupClassNames}
        showSearch={{ optionFilterProp: "label" }}
        value={tenantId}
        virtual={false}
        options={spaceOptions}
        onChange={(next) => setTenantId(next)}
      />
    </Space>
  );

  return (
    <div className="admin-page agent-page-wide workspace-page screening-page">
      <WorkspacePageHead
        title={t("screeningTitle")}
        description={t("screeningSubtitle")}
        actions={
          <Space wrap>
            <Button onClick={() => setSettingsOpen(true)}>{t("screeningSettingsBtn")}</Button>
            <Button type="primary" onClick={() => setLaunchOpen(true)}>
              {t("screeningLaunchBtn")}
            </Button>
          </Space>
        }
      />

      {notice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setNotice(undefined)}
          title={notice}
        />
      )}
      {error && <Alert type="error" showIcon title={error} />}

      <section className="screening-status-strip">
        <div className="screening-status-left">
          {settings && (
            <div className="screening-status-pills">
              <span
                className={`screening-pill ${settings.credentialConfigured ? "is-lime" : "is-muted"}`}
              >
                {settings.credentialConfigured
                  ? t("screeningApiKeyConfigured")
                  : t("screeningApiKeyMissing")}
              </span>
              <span
                className={`screening-pill ${settings.automatic.enabled ? "is-pine" : "is-muted"}`}
              >
                {settings.automatic.enabled ? t("screeningAutoOn") : t("screeningAutoOff")}
                {settings.automatic.enabled
                  ? ` · ${
                      settings.automatic.agentDefinitionIds.length > 0
                        ? t(
                            "screeningAutoAgentsCount",
                            settings.automatic.agentDefinitionIds.length,
                          )
                        : t("screeningAutoAllAgents")
                    }`
                  : ""}
              </span>
              {settings.automatic.enabled && settings.automatic.allSpaces === false && (
                <span className="screening-pill is-muted">{t("screeningAutoLegacyPill")}</span>
              )}
            </div>
          )}
        </div>
        {activeView === "batches" && (
          <Button
            size="small"
            loading={loading || spaceLoading}
            onClick={() => {
              void loadGroups();
              if (tenantId) void loadSpace(tenantId);
            }}
          >
            {t("refresh")}
          </Button>
        )}
      </section>

      <div>
        <Segmented<"batches" | "trends">
          aria-label={t("screeningTitle")}
          value={activeView}
          onChange={setActiveView}
          options={[
            { value: "batches", label: t("screeningBatchesHeading") },
            { value: "trends", label: t("screeningTrendTab") },
          ]}
        />
      </div>
      {activeView === "trends" && tenantId && (
        <>
          {spacePicker}
          <RunScreeningTrendsPanel
            key={tenantId}
            tenantId={tenantId}
            api={screeningApi}
            agentOptions={agentOptions}
          />
        </>
      )}
      <section className="eval-redesign-panel" hidden={activeView !== "batches"}>
        {tenantsLoading || (loading && groups.length === 0) ? (
          <div className="eval-redesign-state">
            <Spin aria-label={t("loadingEllipsis2")} />
          </div>
        ) : groups.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description={t("screeningNoBatches")} />
          </div>
        ) : (
          <ScreeningBatchTable
            rows={groups.map((group) => ({
              batch: group,
              spaces: describeSpaces(
                group.spaces.map((space) => space.tenantId),
                spaceNames,
                t,
              ),
            }))}
            agentNameById={agentNameById}
            onOpen={(group) => onOpenGroup(group.id)}
            onCancel={(group) => void handleCancelGroup(group.id)}
          />
        )}
        {groupCursor && (
          <div className="eval-redesign-footer">
            <Button onClick={() => void handleLoadMoreGroups()}>{t("loadMore")}</Button>
          </div>
        )}
      </section>

      {!tenantsLoading && tenantId && (
        <section className="eval-redesign-panel" hidden={activeView !== "batches"}>
          <div className="eval-redesign-toolbar screening-single-toolbar">
            <div>
              <strong>{t("screeningSingleSpaceHeading")}</strong>
              <p className="screening-form-hint">{t("screeningSingleSpaceHint")}</p>
            </div>
            {spacePicker}
          </div>
          {spaceLoading && singleBatches.length === 0 ? (
            <div className="eval-redesign-state">
              <Spin aria-label={t("loadingEllipsis2")} />
            </div>
          ) : singleBatches.length === 0 ? (
            <div className="eval-redesign-state">
              <Empty description={t("screeningNoSingleBatches")} />
            </div>
          ) : (
            <ScreeningBatchTable
              rows={singleBatches.map((batch) => ({
                batch,
                spaces: describeSpaces([batch.tenantId], spaceNames, t),
              }))}
              agentNameById={agentNameById}
              onOpen={(batch) => onOpenBatch(tenantId, batch.id)}
              onCancel={(batch) => void handleCancelBatch(batch)}
            />
          )}
        </section>
      )}

      <RunScreeningLaunchDrawer
        open={launchOpen}
        workspaces={spaceOptions}
        api={screeningApi}
        agentOptions={agentOptions}
        onClose={() => setLaunchOpen(false)}
        onOpenSettings={() => {
          setLaunchOpen(false);
          setSettingsOpen(true);
        }}
        onLaunched={(group) => {
          setGroups((current) => [group, ...current.filter((item) => item.id !== group.id)]);
          setNotice(t("screeningLaunchedNotice"));
          onOpenGroup(group.id);
        }}
      />

      <RunScreeningSettingsDrawer
        open={settingsOpen}
        api={screeningApi}
        agentOptions={agentOptions}
        onClose={() => setSettingsOpen(false)}
        onSaved={(updated) => {
          setSettings(updated);
          setNotice(t("screeningSettingsSaved"));
        }}
      />
    </div>
  );
}

type DetailTarget =
  | { readonly tenantId: string; readonly batchId: string; readonly groupId?: never }
  | { readonly groupId: string; readonly tenantId?: never; readonly batchId?: never };

export type RunScreeningDetailPageProps = DetailTarget & {
  readonly screeningApi: RunScreeningApiContract;
  readonly runApi: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants">;
  readonly onBack: () => void;
  readonly onOpenRun: (tenantId: string, runId: string) => void;
  readonly onOpenAgent: (definitionId: string) => void;
  readonly onOpenSuites: () => void;
  readonly onOpenSandboxes?: () => void;
  readonly onOpenSkills?: () => void;
  readonly onOpenGroup?: (groupId: string) => void;
};

/** 单空间批次与跨空间批次组共用结果页，每条结果都带所属空间。 */
type BatchResultItem = RunScreeningResultPage["items"][number] & { readonly tenantId: string };

export function RunScreeningDetailPage({
  tenantId,
  batchId,
  groupId,
  screeningApi,
  runApi,
  agentApi,
  evaluationApi,
  tenantApi = integrationApi,
  onBack,
  onOpenRun,
  onOpenAgent,
  onOpenSuites,
  onOpenSandboxes,
  onOpenSkills,
  onOpenGroup,
}: RunScreeningDetailPageProps) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);

  const [batch, setBatch] = useState<ScreeningSummary>();
  const [results, setResults] = useState<readonly BatchResultItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [agentOptions, setAgentOptions] = useState<readonly ScreeningAgentOption[]>([]);
  const [tenants, setTenants] = useState<readonly IntegrationTenantDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const [selectedCategory, setSelectedCategory] = useState<
    RunScreeningCategory | "all" | "has_issue"
  >("all");
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState<number>();
  const [suiteModalTarget, setSuiteModalTarget] = useState<{
    readonly tenantId: string;
    readonly runId: string;
    readonly defaultCaseName?: string;
  }>();
  const [launchOpen, setLaunchOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([
      agentApi.listAgentDefinitions().catch(() => ({ items: [] })),
      tenantApi.listTenants().catch(() => [] as readonly IntegrationTenantDto[]),
    ]).then(([defs, tenantItems]) => {
      if (!active) return;
      setAgentOptions(
        defs.items.map(({ definition, revision }) => ({
          id: definition.id,
          name: revision?.displayName?.trim() || t("agentNameUnavailable"),
        })),
      );
      setTenants(tenantItems);
    });
    return () => {
      active = false;
    };
  }, [agentApi, t, tenantApi]);

  const spaceNames = useMemo(() => workspaceNames(tenants, t), [tenants, t]);
  const spaceOptions = useMemo(() => workspaceOptions(tenants, t), [tenants, t]);

  const fetchSummary = useCallback(
    (): Promise<ScreeningSummary> =>
      groupId !== undefined
        ? screeningApi.getGroup(groupId)
        : screeningApi.getBatch(tenantId as string, batchId as string),
    [batchId, groupId, screeningApi, tenantId],
  );
  const fetchResults = useCallback(
    async (cursor?: string) => {
      const query = { limit: 100, ...(cursor ? { cursor } : {}) };
      if (groupId !== undefined) return screeningApi.listGroupResults(groupId, query);
      const page = await screeningApi.listResults(tenantId as string, batchId as string, query);
      return {
        ...page,
        items: page.items.map((item) => ({ ...item, tenantId: tenantId as string })),
      };
    },
    [batchId, groupId, screeningApi, tenantId],
  );

  const agentNameById = useMemo(
    () => new Map(agentOptions.map((item) => [item.id, item.name])),
    [agentOptions],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [loadedBatch, loadedResults] = await Promise.all([fetchSummary(), fetchResults()]);
      setBatch(loadedBatch);
      setResults(loadedResults.items);
      setNextCursor(loadedResults.nextCursor);
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setLoading(false);
    }
  }, [fetchResults, fetchSummary, t]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const isRunning = batch?.status === "queued" || batch?.status === "running";
  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void Promise.all([fetchSummary(), fetchResults()])
        .then(([nextBatch, nextResults]) => {
          setBatch(nextBatch);
          setResults(nextResults.items);
          setNextCursor(nextResults.nextCursor);
        })
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [fetchResults, fetchSummary, isRunning]);

  const categoryEntries = useMemo(() => {
    const counts = new Map<RunScreeningCategory, number>();
    if (batch?.categoryCounts && Object.keys(batch.categoryCounts).length > 0) {
      for (const cat of RUN_SCREENING_CATEGORIES) {
        const value = batch.categoryCounts[cat];
        if (value && value > 0) counts.set(cat, value);
      }
    } else {
      for (const item of results) {
        const cat = item.screening.category;
        if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort(([leftCat, leftCnt], [rightCat, rightCnt]) => {
      const leftIssue = isIssueCategory(leftCat) ? 1 : 0;
      const rightIssue = isIssueCategory(rightCat) ? 1 : 0;
      if (leftIssue !== rightIssue) return rightIssue - leftIssue;
      return rightCnt - leftCnt;
    });
  }, [batch?.categoryCounts, results]);

  const totalCategorized = useMemo(
    () => categoryEntries.reduce((sum, [, cnt]) => sum + cnt, 0),
    [categoryEntries],
  );

  const topIssueCategory = useMemo(
    () => categoryEntries.find(([cat]) => isIssueCategory(cat)),
    [categoryEntries],
  );

  const filteredResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    return results.filter((item) => {
      const cat = item.screening.category;
      if (selectedCategory === "has_issue" && !isIssueCategory(cat)) return false;
      if (
        selectedCategory !== "all" &&
        selectedCategory !== "has_issue" &&
        cat !== selectedCategory
      ) {
        return false;
      }
      if (q) {
        const hay = [
          item.run?.userInput,
          item.run?.threadTitle,
          item.run?.agentDisplayName,
          item.run?.userDisplayName,
          spaceNames.get(item.tenantId),
          screeningReasonTextLocalized(item.screening, t),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [results, search, selectedCategory, spaceNames, t]);

  async function handleLoadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await fetchResults(nextCursor);
      setResults((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleCancel() {
    try {
      const updated =
        groupId !== undefined
          ? await screeningApi.cancelGroup(groupId)
          : await screeningApi.cancelBatch(tenantId as string, batchId as string);
      setBatch(updated);
      setNotice(t("screeningBatchCancelled"));
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    }
  }

  function handleReviewed(tenant: string, reviewedRunId: string, updated: RunScreeningDetail) {
    setResults((current) =>
      current.map((item) =>
        item.tenantId === tenant && item.runId === reviewedRunId
          ? { ...item, screening: updated }
          : item,
      ),
    );
    void fetchSummary()
      .then((refreshed) => setBatch(refreshed))
      .catch(() => undefined);
  }

  const rerunAgentId = batch?.scope.agentDefinitionIds?.[0];
  const rerunTenantId = batch?.scope.tenantId;
  const rerunPrefill = useMemo(
    () => ({
      ...(rerunTenantId ? { tenantId: rerunTenantId } : {}),
      ...(rerunAgentId ? { agentDefinitionId: rerunAgentId } : {}),
    }),
    [rerunAgentId, rerunTenantId],
  );

  const activeItem = activeIndex !== undefined ? filteredResults[activeIndex] : undefined;
  const issueRate =
    batch && batch.processed > 0 ? `${((batch.issues / batch.processed) * 100).toFixed(1)}%` : "0%";
  const estCostUsd = batch ? (batch.inputTokens * 0.1) / 1_000_000 : 0;
  const maxIssueCount = Math.max(
    1,
    ...categoryEntries.filter(([cat]) => isIssueCategory(cat)).map(([, cnt]) => cnt),
  );
  const maxNonIssueCount = Math.max(
    1,
    ...categoryEntries.filter(([cat]) => !isIssueCategory(cat)).map(([, cnt]) => cnt),
  );

  return (
    <div className="admin-page agent-page-wide workspace-page screening-page">
      <WorkspacePageHead
        title={
          batch
            ? `${describeBatchAgents(batch, agentNameById, t)} · ${t("screeningDetailHeading")}`
            : t("screeningDetailHeading")
        }
        parent={{ label: t("screeningBackToBatches"), onBack }}
        description={
          batch ? (
            <>
              <span>
                {describeSpaces(
                  "spaces" in batch
                    ? batch.spaces.map((space) => space.tenantId)
                    : [batch.tenantId],
                  spaceNames,
                  t,
                )}
              </span>
              {" · "}
              <span>{formatDateRange(batch.scope.createdFrom, batch.scope.createdTo, locale)}</span>
              {" · "}
              <span>{batchSelectionLabel(batch.scope.selection, t)}</span>
              {" · "}
              <span>{batchStatusLabel(batch.status, t)}</span>
            </>
          ) : undefined
        }
        actions={
          <Space wrap>
            {isRunning && (
              <Button danger onClick={() => void handleCancel()}>
                {t("screeningCancelBatch")}
              </Button>
            )}
            <Button onClick={() => void loadAll()} loading={loading}>
              {t("refresh")}
            </Button>
            <Button type="primary" onClick={() => setLaunchOpen(true)}>
              {t("screeningRerun")}
            </Button>
          </Space>
        }
      />

      {notice && (
        <Alert
          type="success"
          showIcon
          closable
          onClose={() => setNotice(undefined)}
          title={notice}
        />
      )}
      {error && <Alert type="error" showIcon title={error} />}

      {loading && !batch ? (
        <div className="eval-redesign-state">
          <Spin />
        </div>
      ) : batch ? (
        <>
          <section className="screening-kpi-grid">
            <div className="screening-kpi-card">
              <span className="screening-kpi-label">{t("screeningKpiProcessed")}</span>
              <div className="screening-kpi-value-row">
                <span className="screening-kpi-value">{batch.processed}</span>
                <span className="screening-kpi-unit">/ {batch.total}</span>
              </div>
              <span className="screening-kpi-foot">{batchStatusLabel(batch.status, t)}</span>
            </div>

            <div className="screening-kpi-card">
              <span className="screening-kpi-label">{t("screeningKpiIssues")}</span>
              <div className="screening-kpi-value-row">
                <span className={`screening-kpi-value${batch.issues > 0 ? " is-alert" : ""}`}>
                  {batch.issues}
                </span>
                <span className={`screening-kpi-unit${batch.issues > 0 ? " is-alert" : ""}`}>
                  {issueRate}
                </span>
              </div>
              <span className="screening-kpi-foot">{t("screeningFilterHasIssue")}</span>
            </div>

            <div className="screening-kpi-card">
              <span className="screening-kpi-label">{t("screeningKpiTopCategory")}</span>
              <div className="screening-kpi-value-row">
                <span className="screening-kpi-value is-category">
                  {topIssueCategory
                    ? screeningCategoryLabel(topIssueCategory[0], t)
                    : t("screeningCatNoIssue")}
                </span>
              </div>
              <span className="screening-kpi-foot">
                {topIssueCategory && totalCategorized > 0
                  ? `${topIssueCategory[1]} (${((topIssueCategory[1] / totalCategorized) * 100).toFixed(1)}%)`
                  : "—"}
              </span>
            </div>

            <div className="screening-kpi-card">
              <span className="screening-kpi-label">{t("screeningKpiTokensCost")}</span>
              <div className="screening-kpi-value-row">
                <span className="screening-kpi-value">
                  {formatScreeningTokens(batch.inputTokens, t)}
                </span>
                <span className="screening-kpi-unit">{formatScreeningCostUsd(estCostUsd)}</span>
              </div>
              <span className="screening-kpi-foot">{t("screeningKpiCostNote")}</span>
            </div>
          </section>

          <section className="eval-redesign-panel">
            <div className="eval-redesign-toolbar">
              <div>
                <strong>{t("screeningBreakdownTitle")}</strong>{" "}
                <span className="eval-redesign-muted-line">{t("screeningBreakdownHint")}</span>
              </div>
              {selectedCategory !== "all" && (
                <Button size="small" onClick={() => setSelectedCategory("all")}>
                  {t("screeningShowAllCategories")}
                </Button>
              )}
            </div>
            <div className="screening-dist-body">
              {categoryEntries.length === 0 ? (
                <p className="screening-form-hint">{t("screeningNoCategoryData")}</p>
              ) : (
                <>
                  <div className="screening-stacked-bar" aria-hidden="true">
                    {categoryEntries.map(([cat, cnt]) => {
                      const pct = totalCategorized > 0 ? (cnt / totalCategorized) * 100 : 0;
                      const segTone =
                        cat === "no_issue" || cat === "insufficient_evidence"
                          ? "is-muted"
                          : cat === "external" || cat === "sandbox"
                            ? "is-alert"
                            : "";
                      return (
                        <div
                          key={cat}
                          className={`screening-stacked-seg ${segTone}`}
                          style={{ width: `${Math.max(pct, 1.5)}%` }}
                        />
                      );
                    })}
                  </div>
                  <div className="screening-cat-grid">
                    {categoryEntries.map(([cat, cnt]) => {
                      const pct = totalCategorized > 0 ? (cnt / totalCategorized) * 100 : 0;
                      const isSelected = selectedCategory === cat;
                      const fillTone =
                        cat === "no_issue" || cat === "insufficient_evidence"
                          ? "is-muted"
                          : cat === "external" || cat === "sandbox"
                            ? "is-alert"
                            : "";
                      return (
                        <button
                          key={cat}
                          type="button"
                          className={`screening-cat-card${isSelected ? " is-selected" : ""}`}
                          onClick={() =>
                            setSelectedCategory((current) => (current === cat ? "all" : cat))
                          }
                        >
                          <div className="screening-cat-card-left">
                            <span className="screening-cat-card-name">
                              {screeningCategoryLabel(cat, t)}
                            </span>
                            <div className="screening-cat-bar-track">
                              <div
                                className={`screening-cat-bar-fill ${fillTone}`}
                                style={{
                                  width: `${Math.round(
                                    (cnt /
                                      (isIssueCategory(cat) ? maxIssueCount : maxNonIssueCount)) *
                                      100,
                                  )}%`,
                                }}
                              />
                            </div>
                          </div>
                          <div className="screening-cat-card-right">
                            <strong>{cnt}</strong>
                            <small>{pct.toFixed(1)}%</small>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </section>

          {batch.reusedFinishedAt && (
            <Alert
              type="info"
              title={t(
                "screeningReusedResults",
                batch.reusedRuns ?? 0,
                new Date(batch.reusedFinishedAt).toLocaleString(locale, { hour12: false }),
              )}
            />
          )}
          {batch.historicalResults === false && (
            <Alert type="info" title={t("screeningHistoricalUnavailable")} />
          )}
          <section className="eval-redesign-panel">
            <div className="eval-redesign-toolbar">
              <Space wrap>
                <strong>{t("screeningResultsTitle")}</strong>
                <Input
                  allowClear
                  style={{ width: 240 }}
                  placeholder={t("screeningSearchPlaceholder")}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                <Select
                  virtual={false}
                  style={{ width: 190 }}
                  value={selectedCategory}
                  onChange={(val) => setSelectedCategory(val)}
                  options={[
                    { value: "all", label: t("screeningAllCategories") },
                    { value: "has_issue", label: t("screeningFilterHasIssue") },
                    ...RUN_SCREENING_CATEGORIES.map((cat) => ({
                      value: cat,
                      label: screeningCategoryLabel(cat, t),
                    })),
                  ]}
                />
              </Space>
            </div>

            {filteredResults.length === 0 ? (
              <div className="eval-redesign-state">
                <Empty description={t("screeningResultsEmpty")} />
              </div>
            ) : (
              <div className="eval-redesign-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>{t("screeningColRunContext")}</th>
                      <th>{t("screeningColClassification")}</th>
                      <th>{t("screeningColResultActions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredResults.map((item, idx) => {
                      const cat = item.screening.category;
                      const tone = screeningCategoryTone(cat);
                      const conf = formatScreeningConfidence(item.screening);
                      const src = screeningSourceLabel(item.screening.source, t);
                      const promptText =
                        item.run?.userInput || item.run?.threadTitle || t("screeningUnnamedRun");
                      const agentName =
                        item.run?.agentDisplayName ??
                        (item.run?.agentDefinitionId
                          ? agentNameById.get(item.run.agentDefinitionId)
                          : undefined);
                      const userName = item.run?.userDisplayName ?? item.run?.userEmail;
                      const createdText = item.run?.createdAt
                        ? new Date(item.run.createdAt).toLocaleString(locale, { hour12: false })
                        : undefined;
                      return (
                        <tr key={`${item.tenantId}/${item.runId}`}>
                          <td>
                            <div className="screening-cell-title">{promptText}</div>
                            <div className="screening-cell-meta">
                              <span className="screening-cell-spaces">
                                {spaceNames.get(item.tenantId) ?? t("unknownWorkspace")}
                              </span>
                              {agentName && <span>{agentName}</span>}
                              {userName && <span>{userName}</span>}
                              {createdText && <span>{createdText}</span>}
                            </div>
                          </td>
                          <td>
                            <div className="screening-diag-head">
                              <span className={`screening-pill is-${tone}`}>
                                {cat
                                  ? screeningCategoryLabel(cat, t)
                                  : screeningStatusText(item.screening.status, t)}
                              </span>
                              {item.screening.label && (
                                <span className="screening-sub-tag">
                                  {screeningSubLabel(item.screening.label, t)}
                                </span>
                              )}
                              {conf && (
                                <span className="screening-conf">
                                  {t("screeningCategoryConfidence", conf)}
                                </span>
                              )}
                              {src && <span className="screening-pill is-muted">{src}</span>}
                            </div>
                            <p className="screening-reason">
                              {screeningReasonTextLocalized(item.screening, t)}
                            </p>
                            {item.screening.evidence && (
                              <button
                                type="button"
                                className="screening-evidence-pin"
                                onClick={() => setActiveIndex(idx)}
                              >
                                <span className="screening-evidence-dot" />
                                <span>
                                  {t(
                                    "screeningEvidenceEventLabel",
                                    item.screening.evidence.sequence,
                                  )}
                                </span>
                              </button>
                            )}
                          </td>
                          <td>
                            <Space wrap size={8}>
                              <Button size="small" onClick={() => setActiveIndex(idx)}>
                                {t("screeningInspectEvidence")}
                              </Button>
                              <Button
                                size="small"
                                onClick={() =>
                                  setSuiteModalTarget({
                                    tenantId: item.tenantId,
                                    runId: item.runId,
                                    defaultCaseName: promptText.slice(0, 48),
                                  })
                                }
                              >
                                {t("screeningAddToSuite")}
                              </Button>
                            </Space>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {nextCursor && (
              <div className="eval-redesign-footer">
                <Button loading={loadingMore} onClick={() => void handleLoadMore()}>
                  {t("loadMore")}
                </Button>
              </div>
            )}
          </section>
        </>
      ) : null}

      <RunScreeningEvidenceDrawer
        open={activeItem !== undefined}
        tenantId={activeItem?.tenantId}
        runId={activeItem?.runId}
        initialScreening={activeItem?.screening}
        snapshot={activeItem?.snapshot}
        runApi={runApi}
        screeningApi={screeningApi}
        agentNameById={agentNameById}
        hasPrev={activeIndex !== undefined && activeIndex > 0}
        hasNext={activeIndex !== undefined && activeIndex < filteredResults.length - 1}
        onPrev={() => setActiveIndex((i) => (i !== undefined && i > 0 ? i - 1 : i))}
        onNext={() =>
          setActiveIndex((i) => (i !== undefined && i < filteredResults.length - 1 ? i + 1 : i))
        }
        onClose={() => setActiveIndex(undefined)}
        onOpenFullRun={onOpenRun}
        onOpenAgent={onOpenAgent}
        onOpenSandboxes={onOpenSandboxes}
        onOpenSkills={onOpenSkills}
        onAddToSuite={(tid, rid, name) =>
          setSuiteModalTarget({
            tenantId: tid,
            runId: rid,
            ...(name ? { defaultCaseName: name } : {}),
          })
        }
        onReviewed={handleReviewed}
      />

      <RunScreeningAddToSuiteModal
        open={suiteModalTarget !== undefined}
        tenantId={suiteModalTarget?.tenantId}
        runId={suiteModalTarget?.runId}
        defaultCaseName={suiteModalTarget?.defaultCaseName}
        evaluationApi={evaluationApi}
        onClose={() => setSuiteModalTarget(undefined)}
        onOpenSuites={onOpenSuites}
        onImported={(suiteName, caseCount) =>
          setNotice(t("screeningImportSuccess", suiteName, caseCount))
        }
      />

      <RunScreeningLaunchDrawer
        open={launchOpen}
        workspaces={spaceOptions}
        api={screeningApi}
        agentOptions={agentOptions}
        prefill={rerunPrefill}
        onClose={() => setLaunchOpen(false)}
        onLaunched={(group) => {
          setNotice(t("screeningLaunchedNotice"));
          if (onOpenGroup) onOpenGroup(group.id);
          else onBack();
        }}
      />
    </div>
  );
}
