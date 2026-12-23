import type {
  RunScreeningBatch,
  RunScreeningCategory,
  RunScreeningDetail,
  RunScreeningResultPage,
  RunScreeningSettings,
} from "@hoox/protocol";
import { Alert, Button, Empty, Input, Segmented, Select, Space, Spin } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { type AdminTranslate, localeOf, useAdminCopy } from "./i18n/copy.js";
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
import { RunScreeningTrendsPanel } from "./run-screening-trends.js";
import { RunScreeningLaunchDrawer } from "./run-screening-launch-drawer.js";
import {
  RunScreeningSettingsDrawer,
  type ScreeningAgentOption,
} from "./run-screening-settings-drawer.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

function readableWorkspaceName(
  tenant: IntegrationTenantDto | undefined,
  t: AdminTranslate,
): string {
  const name = tenant?.displayName.trim();
  return name && name !== tenant?.tenantId ? name : t("unknownWorkspace");
}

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

function describeBatchAgents(
  batch: RunScreeningBatch,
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

export interface RunScreeningListPageProps {
  readonly screeningApi: RunScreeningApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants">;
  readonly onOpenBatch: (tenantId: string, batchId: string) => void;
}

export function RunScreeningListPage({
  screeningApi,
  agentApi,
  tenantApi = integrationApi,
  onOpenBatch,
}: RunScreeningListPageProps) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);

  const [tenants, setTenants] = useState<readonly IntegrationTenantDto[]>([]);
  const [tenantId, setTenantId] = useState<string>();
  const [agentOptions, setAgentOptions] = useState<readonly ScreeningAgentOption[]>([]);
  const [settings, setSettings] = useState<RunScreeningSettings>();
  const [batches, setBatches] = useState<readonly RunScreeningBatch[]>([]);
  const [tenantsLoading, setTenantsLoading] = useState(true);
  const [loading, setLoading] = useState(true);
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

  const loadWorkspaceData = useCallback(
    async (targetTenantId: string) => {
      setLoading(true);
      setError(undefined);
      try {
        const [loadedSettings, batchPage] = await Promise.all([
          screeningApi.getSettings(targetTenantId),
          screeningApi.listBatches(targetTenantId, { limit: 50 }),
        ]);
        setSettings(loadedSettings);
        setBatches(batchPage.items);
      } catch (caught) {
        setError(adminErrorMessage(caught, t));
      } finally {
        setLoading(false);
      }
    },
    [screeningApi, t],
  );

  useEffect(() => {
    if (tenantsLoading) return;
    if (!tenantId) {
      setLoading(false);
      return;
    }
    void loadWorkspaceData(tenantId);
  }, [loadWorkspaceData, tenantId, tenantsLoading]);

  const hasActiveBatch = batches.some(
    (batch) => batch.status === "queued" || batch.status === "running",
  );
  useEffect(() => {
    if (!tenantId || !hasActiveBatch) return;
    const timer = window.setInterval(() => {
      void screeningApi
        .listBatches(tenantId, { limit: 50 })
        .then((page) => setBatches(page.items))
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasActiveBatch, screeningApi, tenantId]);

  async function handleCancelBatch(batchId: string) {
    if (!tenantId) return;
    try {
      const updated = await screeningApi.cancelBatch(tenantId, batchId);
      setBatches((current) => current.map((item) => (item.id === batchId ? updated : item)));
      setNotice(t("screeningBatchCancelled"));
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    }
  }

  const selectedTenant = tenants.find((item) => item.tenantId === tenantId);
  const selectedWorkspaceName = readableWorkspaceName(selectedTenant, t);

  return (
    <div className="admin-page agent-page-wide workspace-page screening-page">
      <WorkspacePageHead
        title={t("screeningTitle")}
        description={t("screeningSubtitle")}
        actions={
          <Space wrap>
            <Button disabled={!tenantId} onClick={() => setSettingsOpen(true)}>
              {t("screeningSettingsBtn")}
            </Button>
            <Button type="primary" disabled={!tenantId} onClick={() => setLaunchOpen(true)}>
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
          {tenants.length > 0 && (
            <Space size={8}>
              <span className="screening-form-label">{t("screeningWorkspaceLabel")}</span>
              <Select
                aria-label={t("screeningWorkspaceLabel")}
                className="screening-workspace-select"
                value={tenantId}
                virtual={false}
                options={tenants.map((item) => ({
                  value: item.tenantId,
                  label: readableWorkspaceName(item, t),
                }))}
                onChange={(next) => setTenantId(next)}
              />
            </Space>
          )}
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
            </div>
          )}
        </div>
        {activeView === "batches" && (
          <Button
            size="small"
            disabled={!tenantId}
            loading={loading}
            onClick={() => {
              if (tenantId) void loadWorkspaceData(tenantId);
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
        <RunScreeningTrendsPanel
          key={tenantId}
          tenantId={tenantId}
          api={screeningApi}
          agentOptions={agentOptions}
        />
      )}
      <section className="eval-redesign-panel" hidden={activeView !== "batches"}>
        {(tenantsLoading || loading) && batches.length === 0 ? (
          <div className="eval-redesign-state">
            <Spin aria-label={t("loadingEllipsis2")} />
          </div>
        ) : batches.length === 0 ? (
          <div className="eval-redesign-state">
            <Empty description={t("screeningNoBatches")} />
          </div>
        ) : (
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
                {batches.map((batch) => {
                  const issueRate =
                    batch.processed > 0
                      ? `${((batch.issues / batch.processed) * 100).toFixed(1)}%`
                      : "—";
                  return (
                    <tr key={batch.id}>
                      <td>
                        <div className="screening-cell-title">
                          {describeBatchAgents(batch, agentNameById, t)}
                        </div>
                        <div className="screening-cell-meta">
                          <span>
                            {formatDateRange(
                              batch.scope.createdFrom,
                              batch.scope.createdTo,
                              locale,
                            )}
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
                          <Button
                            size="small"
                            onClick={() => onOpenBatch(batch.tenantId, batch.id)}
                          >
                            {t("screeningViewDetail")}
                          </Button>
                          {(batch.status === "queued" || batch.status === "running") && (
                            <Button
                              size="small"
                              danger
                              onClick={() => void handleCancelBatch(batch.id)}
                            >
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
        )}
      </section>

      <RunScreeningLaunchDrawer
        open={launchOpen}
        tenantId={tenantId}
        workspaceName={selectedWorkspaceName}
        workspaces={tenants.map((item) => ({
          value: item.tenantId,
          label: readableWorkspaceName(item, t),
        }))}
        onWorkspaceChange={setTenantId}
        api={screeningApi}
        agentOptions={agentOptions}
        onClose={() => setLaunchOpen(false)}
        onOpenSettings={() => {
          setLaunchOpen(false);
          setSettingsOpen(true);
        }}
        onLaunched={(batch) => {
          setBatches((current) => [batch, ...current.filter((item) => item.id !== batch.id)]);
          setNotice(t("screeningLaunchedNotice"));
          onOpenBatch(batch.tenantId, batch.id);
        }}
      />

      <RunScreeningSettingsDrawer
        open={settingsOpen}
        tenantId={tenantId}
        workspaceName={selectedWorkspaceName}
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

export interface RunScreeningDetailPageProps {
  readonly tenantId: string;
  readonly batchId: string;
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
}

type BatchResultItem = RunScreeningResultPage["items"][number];

export function RunScreeningDetailPage({
  tenantId,
  batchId,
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
}: RunScreeningDetailPageProps) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);

  const [batch, setBatch] = useState<RunScreeningBatch>();
  const [results, setResults] = useState<readonly BatchResultItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [agentOptions, setAgentOptions] = useState<readonly ScreeningAgentOption[]>([]);
  const [workspaceName, setWorkspaceName] = useState<string>();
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
      const matched = tenantItems.find((item) => item.tenantId === tenantId);
      setWorkspaceName(matched ? readableWorkspaceName(matched, t) : undefined);
    });
    return () => {
      active = false;
    };
  }, [agentApi, t, tenantApi, tenantId]);

  const agentNameById = useMemo(
    () => new Map(agentOptions.map((item) => [item.id, item.name])),
    [agentOptions],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [loadedBatch, loadedResults] = await Promise.all([
        screeningApi.getBatch(tenantId, batchId),
        screeningApi.listResults(tenantId, batchId, { limit: 100 }),
      ]);
      setBatch(loadedBatch);
      setResults(loadedResults.items);
      setNextCursor(loadedResults.nextCursor);
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setLoading(false);
    }
  }, [batchId, screeningApi, t, tenantId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const isRunning = batch?.status === "queued" || batch?.status === "running";
  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void Promise.all([
        screeningApi.getBatch(tenantId, batchId),
        screeningApi.listResults(tenantId, batchId, { limit: 100 }),
      ])
        .then(([nextBatch, nextResults]) => {
          setBatch(nextBatch);
          setResults(nextResults.items);
          setNextCursor(nextResults.nextCursor);
        })
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [batchId, isRunning, screeningApi, tenantId]);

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
          screeningReasonTextLocalized(item.screening, t),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [results, search, selectedCategory, t]);

  async function handleLoadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await screeningApi.listResults(tenantId, batchId, {
        cursor: nextCursor,
        limit: 100,
      });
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
      const updated = await screeningApi.cancelBatch(tenantId, batchId);
      setBatch(updated);
      setNotice(t("screeningBatchCancelled"));
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    }
  }

  function handleReviewed(_tenant: string, reviewedRunId: string, updated: RunScreeningDetail) {
    setResults((current) =>
      current.map((item) =>
        item.runId === reviewedRunId ? { ...item, screening: updated } : item,
      ),
    );
    void screeningApi
      .getBatch(tenantId, batchId)
      .then((refreshed) => setBatch(refreshed))
      .catch(() => undefined);
  }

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
                        <tr key={item.runId}>
                          <td>
                            <div className="screening-cell-title">{promptText}</div>
                            <div className="screening-cell-meta">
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
                                    tenantId,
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
        tenantId={tenantId}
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
        tenantId={tenantId}
        workspaceName={workspaceName}
        api={screeningApi}
        agentOptions={agentOptions}
        prefill={
          batch?.scope.agentDefinitionIds?.[0]
            ? { agentDefinitionId: batch.scope.agentDefinitionIds[0] }
            : undefined
        }
        onClose={() => setLaunchOpen(false)}
        onLaunched={() => {
          setNotice(t("screeningLaunchedNotice"));
          onBack();
        }}
      />
    </div>
  );
}
