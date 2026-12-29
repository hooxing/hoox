import { CopyOutlined } from "@ant-design/icons";
import type { RunScreeningDetail, RunScreeningLabel } from "@hoox/protocol";
import { Alert, Button, Checkbox, Select, Space } from "antd";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AddRunsToSuiteModal, type SuiteRun } from "./add-runs-to-suite-modal.js";
import {
  type AgentOption,
  agentOptionLabel,
  historyAgentOptions,
  toAgentOption,
} from "./agent-options.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
  formatRevisionLabel,
  lookupRevisionLabel,
} from "./evaluation-revision-labels.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { apiErrorNotice, useAdminNotice } from "./i18n/notice.js";
import {
  type IntegrationApi,
  type IntegrationTenantDto,
  integrationApi,
} from "./integration-api.js";
import { PlatformDate } from "./platform-page.js";
import {
  type RunExplorerApiContract,
  type RunListFilters,
  type RunOrigin,
  type RunPageDto,
  type RunStatus,
  type RunSummaryDto,
  runStatuses,
} from "./run-explorer-api.js";
import {
  type RunViewFilters,
  readRunFilterParams,
  type TimePreset,
  toRunListFilters,
} from "./run-explorer-url.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import {
  RUN_SCREENING_CATEGORIES,
  RUN_SCREENING_LABELS,
  screeningCategoryLabel,
  screeningCategoryTone,
  screeningStatusText,
  screeningSubLabel,
} from "./run-screening-catalog.js";
import { RunScreeningEvidenceDrawer } from "./run-screening-evidence-drawer.js";
import { RunScreeningLaunchDrawer } from "./run-screening-launch-drawer.js";
import { RunScreeningSettingsDrawer } from "./run-screening-settings-drawer.js";
import { runUserName, workspaceOptions, workspacePopupClassNames } from "./workspace-label.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

export const runStatusLabels = (t: AdminTranslate = zh): Readonly<Record<RunStatus, string>> => ({
  queued: t("queued"),
  running: t("running"),
  waiting: t("waitingForAnswer"),
  succeeded: t("succeeded"),
  failed: t("failed"),
  cancelled: t("canceled"),
});

const runOriginLabels = (t: AdminTranslate = zh): Readonly<Record<RunOrigin, string>> => ({
  normal: t("sourceUserApp"),
  evaluation: t("evaluations"),
  playground: "Playground",
  api: "API",
});

export function formatDuration(value: number | undefined, t: AdminTranslate = zh): string {
  if (value === undefined) return "—";
  if (value < 1_000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1_000).toFixed(1)} s`;
  const minutes = Math.floor(value / 60_000);
  const seconds = Math.round((value % 60_000) / 1_000);
  return t("minutesSeconds", minutes, seconds);
}

function formatCount(value: number | undefined, t: AdminTranslate): string {
  return (value ?? 0).toLocaleString(localeOf(t));
}

export function runStatusLabel(value: string, t: AdminTranslate = zh): string {
  return runStatusLabels(t)[value as RunStatus] ?? value;
}

export function runOriginLabel(origin: string | null, t: AdminTranslate = zh): string {
  if (origin === null) return t("notRecorded");
  return runOriginLabels(t)[origin as RunOrigin] ?? origin;
}

/**
 * 统一以运行账本 run.usage 计算全部 Token 与缓存统计，确保列表、详情顶部 KPI 与详情底部汇总 100% 一致。
 */
export function computeRunUsageMetrics(usage: RunSummaryDto["usage"]) {
  // 缓存写入缺失（历史 Run 或 Provider 未上报）按 0 计入分母。
  const totalInputTokens =
    usage.inputTokens + usage.cacheReadTokens + (usage.cacheWriteTokens ?? 0);
  const totalTokens = totalInputTokens + usage.outputTokens;
  const cacheHitRate = totalInputTokens > 0 ? usage.cacheReadTokens / totalInputTokens : null;
  const outputTokensPerSecond =
    usage.generationDurationMs > 0
      ? usage.outputTokens / (usage.generationDurationMs / 1_000)
      : null;
  return {
    totalInputTokens,
    totalTokens,
    cacheHitRate,
    outputTokensPerSecond,
  };
}

function formatCacheHitRate(rate: number | null): string {
  if (rate === null) return "—";
  const pct = Number((rate * 100).toFixed(1));
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

/** 姓名在前、邮箱作次要文字；没有姓名才只显示邮箱。 */
function Person({
  name,
  email,
  fallback,
}: {
  readonly name: string | undefined;
  readonly email: string | undefined;
  readonly fallback?: string;
}) {
  const shownName = name?.trim();
  if (!shownName || shownName === email) {
    return <span className="run-person">{email ?? shownName ?? fallback}</span>;
  }
  return (
    <span className="run-person">
      <span>{shownName}</span>
      {email && <span className="run-person-email">{email}</span>}
    </span>
  );
}

function copyText(text: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

/** datetime-local 输入按浏览器本地时区解释，提交前转为 UTC ISO 时间。 */
export function localInputToIso(value: string): string | undefined {
  if (value.length === 0) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) return undefined;
  const normalized = parsed.toISOString();
  return isoToLocalInput(normalized) === value ? normalized : undefined;
}

export function isoToLocalInput(value: string | null): string {
  if (value === null) return "";
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp - new Date(timestamp).getTimezoneOffset() * 60_000)
        .toISOString()
        .slice(0, 16)
    : "";
}

function resolveTimeRange(
  preset: TimePreset,
  customFrom: string,
  customTo: string,
): { readonly createdFrom?: string; readonly createdTo?: string } {
  if (preset === "all") return {};
  if (preset === "custom") {
    const from = localInputToIso(customFrom);
    const to = localInputToIso(customTo);
    return {
      ...(from === undefined ? {} : { createdFrom: from }),
      ...(to === undefined ? {} : { createdTo: to }),
    };
  }
  const now = Date.now();
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  return {
    createdFrom: new Date(now - hours * 3_600_000).toISOString(),
  };
}

/**
 * 数据库 `created_at` 精确到微秒，而 JS `ISOString` 截断到毫秒；
 * 单条筛查仍由 `runIds` 精确限定记录，时间窗口向两侧各扩 1 秒避免微秒截断导致误判 NOT_FOUND。
 */
function singleRunTimeWindow(createdAt: string): {
  readonly createdFrom: string;
  readonly createdTo: string;
} {
  const timestamp = Date.parse(createdAt);
  if (!Number.isFinite(timestamp)) {
    return { createdFrom: createdAt, createdTo: createdAt };
  }
  return {
    createdFrom: new Date(timestamp - 1_000).toISOString(),
    createdTo: new Date(timestamp + 1_000).toISOString(),
  };
}

function RunRow({
  run,
  agentNameById,
  onOpen,
  screeningEnabled = false,
  onInspectEvidence,
  onScreenSingle,
  selected = false,
  onSelect,
}: {
  readonly run: RunSummaryDto;
  readonly agentNameById: ReadonlyMap<string, string>;
  readonly onOpen: (run: RunSummaryDto) => void;
  readonly screeningEnabled?: boolean;
  readonly onInspectEvidence?: ((run: RunSummaryDto) => void) | undefined;
  readonly onScreenSingle?: ((run: RunSummaryDto) => void) | undefined;
  readonly selected?: boolean;
  readonly onSelect?: ((run: RunSummaryDto, selected: boolean) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const status = run.status;
  const metrics = computeRunUsageMetrics(run.usage);
  const agentName =
    run.agentDisplayName ??
    (run.agentDefinitionId ? agentNameById.get(run.agentDefinitionId) : undefined) ??
    run.agentDefinitionId ??
    t("agentNotRecorded");
  const revisionText =
    run.agentRevisionNumber !== undefined ? t("versionN", run.agentRevisionNumber) : undefined;
  const screening = run.screening;
  const finishedConversation =
    ["succeeded", "failed", "cancelled"].includes(run.status) &&
    (run.origin === "normal" || run.origin === "api");
  const canScreenSingle = screeningEnabled && !screening && finishedConversation;
  return (
    <tr
      className="run-row-clickable"
      onClick={(event) => {
        if (!(event.target as Element).closest(".run-select-cell")) onOpen(run);
      }}
    >
      {onSelect && (
        <td className="run-select-cell">
          {finishedConversation && (
            <Checkbox
              aria-label={t("selectRun", run.userInput ?? run.runId)}
              checked={selected}
              onChange={(event) => onSelect(run, event.target.checked)}
            />
          )}
        </td>
      )}
      <td className="run-primary-cell" title={run.userInput ?? t("noUserInputRecorded")}>
        <div className="run-question">{run.userInput ?? t("noUserInputRecorded")}</div>
        <div className="run-agent-row">
          <strong title={run.agentDefinitionId ?? undefined}>{agentName}</strong>
          {revisionText && <span className="run-inline-pill">{revisionText}</span>}
        </div>
        <div className="run-meta-line is-people">
          <Person name={runUserName(run, t)} email={run.userEmail} fallback={t("unknownUser")} />
        </div>
        <div className="run-meta-line">
          <span>{runOriginLabel(run.origin, t)}</span>
        </div>
        {(run.conversationCreatorDisplayName || run.conversationCreatorEmail) && (
          <div className="run-meta-line is-people">
            <span>{t("conversationCreator")}</span>
            <Person
              name={run.conversationCreatorDisplayName}
              email={run.conversationCreatorEmail}
            />
          </div>
        )}
      </td>
      {screeningEnabled && (
        <td className="run-screening-cell">
          {screening?.category ? (
            <div className="run-screening-cell-inner">
              <button
                type="button"
                className={`screening-pill is-${screeningCategoryTone(screening.category)}`}
                style={{ border: 0, cursor: "pointer" }}
                onClick={(event) => {
                  event.stopPropagation();
                  onInspectEvidence?.(run);
                }}
              >
                {screeningCategoryLabel(screening.category, t)}
              </button>
              {screening.label && (
                <span className="screening-sub-tag">{screeningSubLabel(screening.label, t)}</span>
              )}
            </div>
          ) : screening ? (
            <span className="screening-pill is-muted">
              {screeningStatusText(screening.status, t)}
            </span>
          ) : (
            <div className="run-screening-cell-inner">
              <span className="eval-redesign-muted-line">{t("screeningNotScreenedText")}</span>
              {canScreenSingle && onScreenSingle && (
                <Button
                  size="small"
                  onClick={(event) => {
                    event.stopPropagation();
                    onScreenSingle(run);
                  }}
                >
                  {t("screeningSingleRun")}
                </Button>
              )}
            </div>
          )}
        </td>
      )}
      <td>
        <span className={`run-status ${status}`}>{runStatusLabel(status, t)}</span>
      </td>
      <td>
        <PlatformDate value={run.createdAt} />
      </td>
      <td className="tnum">{formatDuration(run.durationMs, t)}</td>
      <td className="run-token-cell">
        <div className="tnum">
          <strong>{formatCount(metrics.totalInputTokens, t)}</strong> /{" "}
          {formatCount(run.usage.outputTokens, t)}
        </div>
        <div className="run-token-sub eval-mono">
          {run.usage.cacheReadTokens > 0
            ? t(
                "withCacheHit",
                formatCount(run.usage.cacheReadTokens, t),
                formatCacheHitRate(metrics.cacheHitRate),
              )
            : t("cacheHitZero")}
        </div>
      </td>
      <td className="run-table-actions">
        <div className="run-table-actions-inner">
          {screeningEnabled && onInspectEvidence && (
            <button
              type="button"
              className="run-view-btn"
              onClick={(event) => {
                event.stopPropagation();
                onInspectEvidence(run);
              }}
            >
              {t("screeningRowEvidence")}
            </button>
          )}
          <button
            type="button"
            className="run-view-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpen(run);
            }}
          >
            {t("view")}
          </button>
          <button
            type="button"
            className="text-button"
            onClick={(event) => {
              event.stopPropagation();
              copyText(run.runId);
            }}
            aria-label={t("copyRunId")}
            title={t === zh ? run.runId : t("copyRunId")}
          >
            <CopyOutlined />
          </button>
        </div>
      </td>
    </tr>
  );
}

const sameRun = (left: SuiteRun, right: SuiteRun) =>
  left.tenantId === right.tenantId && left.runId === right.runId;

/**
 * 运行记录列表。按 Agent 名称、Run 状态与时间快捷预设筛选。
 */
export function RunExplorerList({
  api,
  agentApi,
  screeningApi,
  evaluationApi,
  tenantApi,
  onOpen,
  onOpenScreening,
  onOpenGroup,
  onOpenAgent,
  onOpenSuite,
  onOpenSandboxes,
  onOpenSkills,
  initialSearch = window.location.search,
  onFiltersApplied,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi?: Partial<AgentDefinitionApiContract> | undefined;
  readonly screeningApi?: RunScreeningApiContract | undefined;
  readonly evaluationApi?: EvaluationRedesignApiContract | undefined;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants"> | undefined;
  readonly onOpen: (run: RunSummaryDto) => void;
  readonly onOpenScreening?: (() => void) | undefined;
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly onOpenAgent?: ((definitionId: string) => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenSandboxes?: (() => void) | undefined;
  readonly onOpenSkills?: (() => void) | undefined;
  /** 进入页面时的网址参数，用于恢复筛选条件。 */
  readonly initialSearch?: string | undefined;
  readonly onFiltersApplied?: ((filters: RunViewFilters, range: TimePreset) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const [initial] = useState(() => {
    const { filters: fromUrl, range } = readRunFilterParams(initialSearch);
    return {
      fromUrl,
      range,
      filters:
        range === "all" || range === "custom"
          ? fromUrl
          : { ...fromUrl, ...resolveTimeRange(range, "", "") },
    };
  });
  const [tenantId, setTenantId] = useState(initial.fromUrl.tenantId ?? "");
  // 空间下拉框里输入了但还没有选中的文字。
  const [tenantQuery, setTenantQuery] = useState("");
  const [tenantQueryProblem, setTenantQueryProblem] = useState<"none" | "many">();
  const tenantDropdownOpen = useRef(false);
  const [agentDefinitionId, setAgentDefinitionId] = useState(
    initial.fromUrl.agentDefinitionId ?? "",
  );
  const [agentRevisionId, setAgentRevisionId] = useState(initial.fromUrl.agentRevisionId ?? "");
  const [origin, setOrigin] = useState<RunViewFilters["origin"] | "">(initial.fromUrl.origin ?? "");
  const [showArchived, setShowArchived] = useState(initial.fromUrl.showArchived ?? false);
  const [status, setStatus] = useState<RunStatus | "">(initial.fromUrl.status ?? "");
  const [timePreset, setTimePreset] = useState<TimePreset>(initial.range);
  const [createdFrom, setCreatedFrom] = useState(
    isoToLocalInput(initial.fromUrl.createdFrom ?? null),
  );
  const [createdTo, setCreatedTo] = useState(isoToLocalInput(initial.fromUrl.createdTo ?? null));
  const [search, setSearch] = useState("");
  const [moreOpen, setMoreOpen] = useState(
    Boolean(
      initial.fromUrl.tenantId ||
        initial.fromUrl.origin ||
        initial.fromUrl.agentRevisionId ||
        initial.range === "custom",
    ),
  );
  const [filters, setFilters] = useState<RunViewFilters>(initial.filters);
  const [page, setPage] = useState<RunPageDto>();
  const [error, setError] = useAdminNotice();
  const [busy, setBusy] = useState(true);

  const [agentOptions, setAgentOptions] = useState<readonly AgentOption[]>([]);
  const [revisionOptions, setRevisionOptions] = useState<readonly AgentRevisionSummaryItem[]>([]);
  const [tenants, setTenants] = useState<readonly IntegrationTenantDto[]>([]);
  const [screeningCategory, setScreeningCategory] = useState<
    RunListFilters["screeningCategory"] | ""
  >(initial.fromUrl.screeningCategory ?? "");
  const [screeningLabel, setScreeningLabel] = useState<RunScreeningLabel | "">(
    initial.fromUrl.screeningLabel ?? "",
  );
  const [screeningStatus, setScreeningStatus] = useState<RunListFilters["screeningStatus"] | "">(
    initial.fromUrl.screeningStatus ?? "",
  );
  const [screeningMetric, setScreeningMetric] = useState<RunListFilters["screeningMetric"] | "">(
    initial.fromUrl.screeningMetric ?? "",
  );
  const [screeningNotice, setScreeningNotice] = useState<string>();
  const [launchOpen, setLaunchOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [evidenceIndex, setEvidenceIndex] = useState<number>();
  const [selected, setSelected] = useState<readonly SuiteRun[]>([]);
  const [suiteRuns, setSuiteRuns] = useState<readonly SuiteRun[]>();

  useEffect(() => {
    if (!screeningApi) return;
    let active = true;
    const reader = tenantApi ?? integrationApi;
    void reader
      .listTenants()
      .then((items) => {
        if (active) setTenants(items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [screeningApi, tenantApi]);

  useEffect(() => {
    let active = true;
    if (typeof agentApi?.listAgentDefinitions !== "function") return;
    void agentApi
      .listAgentDefinitions()
      .then((list) => {
        if (!active) return;
        setAgentOptions(
          list.items.map((item) =>
            toAgentOption(
              item,
              item.revision?.displayName ??
                (t === zh ? item.definition.id : t("agentNameUnavailable")),
            ),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [agentApi, t]);

  useEffect(() => {
    let active = true;
    if (!agentDefinitionId || typeof agentApi?.listAgentRevisions !== "function") {
      setRevisionOptions([]);
      return;
    }
    void agentApi
      .listAgentRevisions(agentDefinitionId)
      .then((history) => {
        if (!active) return;
        setRevisionOptions(history.items);
      })
      .catch(() => {
        if (active) setRevisionOptions([]);
      });
    return () => {
      active = false;
    };
  }, [agentApi, agentDefinitionId]);

  const agentNameById = useMemo(
    () => new Map(agentOptions.map((item) => [item.id, item.name])),
    [agentOptions],
  );
  const revisionMap = useMemo(() => buildRevisionLabelMap(revisionOptions), [revisionOptions]);

  const load = useCallback(
    async (next: RunViewFilters, append: boolean) => {
      setBusy(true);
      setError(undefined);
      try {
        const result = await api.listRuns(toRunListFilters(next));
        if (!append) setSelected([]);
        setPage((current) =>
          append && current !== undefined
            ? {
                ...result,
                items: [...current.items, ...result.items],
                // 续页不重复计算，沿用首页结论。
                ...(current.archivedHidden ? { archivedHidden: true } : {}),
              }
            : result,
        );
      } catch (reason) {
        setError(apiErrorNotice(reason));
      } finally {
        setBusy(false);
      }
    },
    [api, setError],
  );

  useEffect(() => {
    void load(initial.filters, false);
  }, [initial, load]);

  const runQuery = (next: RunViewFilters) => {
    setFilters(next);
    onFiltersApplied?.(next, timePreset);
    void load(next, false);
  };

  /**
   * 查询前确定空间条件。输入的文字只对应一个空间时直接采用；
   * 否则返回 undefined 并在输入框旁说明，不能沿用旧条件显示别的空间。
   */
  const settleTenant = (): string | undefined => {
    const text = tenantQuery.trim().toLowerCase();
    if (!text) return tenantId.trim();
    const options = workspaceOptions(tenants, t);
    const exact = options.filter((item) => item.label.toLowerCase() === text);
    const matches =
      exact.length === 1
        ? exact
        : options.filter((item) => item.label.toLowerCase().includes(text));
    const [match] = matches;
    if (matches.length !== 1 || !match) {
      setTenantQueryProblem(matches.length === 0 ? "none" : "many");
      setMoreOpen(true);
      return undefined;
    }
    setTenantId(match.value);
    setTenantQuery("");
    setTenantQueryProblem(undefined);
    return match.value;
  };

  const buildFilters = useCallback(
    (
      selectedTenant: string,
      overrides?: {
        readonly screeningCategory?: RunListFilters["screeningCategory"] | "";
        readonly screeningLabel?: RunScreeningLabel | "";
        readonly screeningStatus?: RunListFilters["screeningStatus"] | "";
        readonly screeningMetric?: RunListFilters["screeningMetric"] | "";
        readonly showArchived?: boolean;
      },
    ): RunViewFilters => {
      const nextCat =
        overrides?.screeningCategory !== undefined
          ? overrides.screeningCategory
          : screeningCategory;
      const nextLbl =
        overrides?.screeningLabel !== undefined ? overrides.screeningLabel : screeningLabel;
      const nextSt =
        overrides?.screeningStatus !== undefined ? overrides.screeningStatus : screeningStatus;
      const nextMetric = overrides?.screeningMetric ?? screeningMetric;
      const timeRange = resolveTimeRange(timePreset, createdFrom, createdTo);
      return {
        ...(selectedTenant ? { tenantId: selectedTenant } : {}),
        ...(agentDefinitionId.trim() ? { agentDefinitionId: agentDefinitionId.trim() } : {}),
        ...(agentRevisionId.trim() ? { agentRevisionId: agentRevisionId.trim() } : {}),
        ...(origin ? { origin } : {}),
        ...((overrides?.showArchived ?? showArchived) ? { showArchived: true } : {}),
        ...(status === "" ? {} : { status }),
        ...timeRange,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(nextCat ? { screeningCategory: nextCat } : {}),
        ...(nextLbl ? { screeningLabel: nextLbl } : {}),
        ...(nextSt ? { screeningStatus: nextSt } : {}),
        ...(nextMetric ? { screeningMetric: nextMetric } : {}),
      };
    },
    [
      agentDefinitionId,
      agentRevisionId,
      createdFrom,
      createdTo,
      origin,
      screeningCategory,
      screeningLabel,
      screeningStatus,
      screeningMetric,
      search,
      showArchived,
      status,
      timePreset,
    ],
  );

  const applyScreeningFilter = (next: {
    readonly category?: RunListFilters["screeningCategory"] | "";
    readonly label?: RunScreeningLabel | "";
    readonly status?: RunListFilters["screeningStatus"] | "";
    readonly metric?: RunListFilters["screeningMetric"] | "";
  }) => {
    const nextCat = next.category !== undefined ? next.category : screeningCategory;
    const nextLbl = next.label !== undefined ? next.label : screeningLabel;
    const nextSt = next.status !== undefined ? next.status : screeningStatus;
    const selectedTenant = settleTenant();
    if (selectedTenant === undefined) return;
    setScreeningNotice(undefined);
    setScreeningCategory(nextCat);
    setScreeningLabel(nextLbl);
    setScreeningStatus(nextSt);
    setScreeningMetric(next.metric ?? screeningMetric);
    runQuery(
      buildFilters(selectedTenant, {
        screeningCategory: nextCat,
        screeningLabel: nextLbl,
        screeningStatus: nextSt,
        screeningMetric: next.metric ?? screeningMetric,
      }),
    );
  };

  const applyShowArchived = (next: boolean) => {
    const selectedTenant = settleTenant();
    if (selectedTenant === undefined) return;
    setShowArchived(next);
    runQuery(buildFilters(selectedTenant, { showArchived: next }));
  };

  const handleScreenSingleRun = async (run: RunSummaryDto) => {
    if (!screeningApi) return;
    setError(undefined);
    try {
      await screeningApi.launch({
        tenantId: run.tenantId,
        ...singleRunTimeWindow(run.createdAt),
        runIds: [run.runId],
      });
      setScreeningNotice(t("screeningSingleQueued"));
      setPage((current) =>
        current
          ? {
              ...current,
              items: current.items.map((item) =>
                item.runId === run.runId && item.tenantId === run.tenantId
                  ? { ...item, screening: { status: "queued" } }
                  : item,
              ),
            }
          : current,
      );
    } catch (reason) {
      setError(apiErrorNotice(reason));
    }
  };

  const handleReviewedRun = (
    reviewedTenantId: string,
    reviewedRunId: string,
    updated: RunScreeningDetail,
  ) => {
    setPage((current) =>
      current
        ? {
            ...current,
            items: current.items.map((item) =>
              item.tenantId === reviewedTenantId && item.runId === reviewedRunId
                ? {
                    ...item,
                    screening: {
                      status: updated.status,
                      ...(updated.category ? { category: updated.category } : {}),
                      ...(updated.label ? { label: updated.label } : {}),
                      ...(updated.source ? { source: updated.source } : {}),
                      ...(updated.confidence !== undefined
                        ? { confidence: updated.confidence }
                        : {}),
                    },
                  }
                : item,
            ),
          }
        : current,
    );
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const selectedTenant = settleTenant();
    if (selectedTenant === undefined) return;
    runQuery(buildFilters(selectedTenant));
  };

  const resetFilters = () => {
    setSearch("");
    setAgentDefinitionId("");
    setAgentRevisionId("");
    setStatus("");
    setTimePreset("all");
    setCreatedFrom("");
    setCreatedTo("");
    setOrigin("");
    setShowArchived(false);
    setTenantId("");
    setTenantQuery("");
    setTenantQueryProblem(undefined);
    setScreeningCategory("");
    setScreeningLabel("");
    setScreeningStatus("");
    setScreeningMetric("");
    setScreeningNotice(undefined);
    setFilters({});
    onFiltersApplied?.({}, "all");
    void load({}, false);
  };

  const visibleItems = page?.items ?? [];
  const activeEvidenceRun = evidenceIndex !== undefined ? visibleItems[evidenceIndex] : undefined;
  const canScreenRuns = Boolean(screeningApi && page?.contentAccess);
  const canAddToSuite = Boolean(evaluationApi && page?.contentAccess);
  const toggleSelected = (run: SuiteRun, checked: boolean) =>
    setSelected((current) =>
      checked ? [...current, run] : current.filter((item) => !sameRun(item, run)),
    );

  return (
    <section
      className="admin-page agent-page-wide workspace-page run-explorer"
      aria-label={t("navRuns")}
    >
      <WorkspacePageHead
        title={t("navRuns")}
        actions={
          <Space wrap>
            <Button disabled={busy} onClick={() => void load(filters, false)}>
              {t("refresh")}
            </Button>
            {canScreenRuns && (
              <>
                <Button
                  onClick={() => {
                    setSettingsOpen(true);
                  }}
                >
                  {t("screeningSettingsBtn")}
                </Button>
                <Button
                  type="primary"
                  onClick={() => {
                    setLaunchOpen(true);
                  }}
                >
                  {t("screeningScreenCurrentRuns")}
                </Button>
              </>
            )}
          </Space>
        }
      />
      {screeningNotice && (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setScreeningNotice(undefined)}
          title={screeningNotice}
          style={{ marginBottom: 16 }}
        />
      )}
      <div className="admin-card run-list-card">
        <form id="run-filters" className="run-filters-card" onSubmit={submit}>
          <div className="run-filters-main">
            <input
              aria-label={t("searchUserQuestions")}
              className="run-filter-search"
              placeholder={t("searchRunsPlaceholder")}
              value={search}
              maxLength={200}
              onChange={(event) => setSearch(event.target.value)}
            />

            {agentOptions.length > 0 ? (
              <select
                aria-label={t("filterByAgentName")}
                value={agentDefinitionId}
                onChange={(event) => {
                  setAgentDefinitionId(event.target.value);
                  setAgentRevisionId("");
                }}
              >
                <option value="">{t("allAgents")}</option>
                {agentDefinitionId &&
                  !agentOptions.some((item) => item.id === agentDefinitionId) && (
                    <option value={agentDefinitionId}>{t("agentNameUnavailable")}</option>
                  )}
                {historyAgentOptions(agentOptions).map((item) => (
                  <option key={item.id} value={item.id}>
                    {agentOptionLabel(item, t)}
                  </option>
                ))}
              </select>
            ) : (
              <input
                aria-label="Agent ID"
                placeholder={t("filterByAgent")}
                value={agentDefinitionId}
                onChange={(event) => setAgentDefinitionId(event.target.value)}
              />
            )}

            <select
              aria-label={t("status")}
              value={status}
              onChange={(event) => setStatus(event.target.value as RunStatus | "")}
            >
              <option value="">{t("allStatuses")}</option>
              {runStatuses.map((value) => (
                <option key={value} value={value}>
                  {runStatusLabels(t)[value]}
                </option>
              ))}
            </select>

            <select
              aria-label={t("timeRange")}
              value={timePreset}
              onChange={(event) => {
                const next = event.target.value as TimePreset;
                setTimePreset(next);
                if (next === "custom") setMoreOpen(true);
              }}
            >
              <option value="all">{t("allTime")}</option>
              <option value="24h">{t("last24HoursOption")}</option>
              <option value="7d">{t("last7Days")}</option>
              <option value="30d">{t("last30Days")}</option>
              <option value="custom">{t("customRange")}</option>
            </select>

            <Checkbox
              checked={showArchived}
              disabled={busy}
              onChange={(event) => applyShowArchived(event.target.checked)}
            >
              {t("showArchived")}
            </Checkbox>

            <button
              type="button"
              className="text-button run-more-toggle"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((prev) => !prev)}
            >
              {moreOpen ? t("lessFilters") : t("moreFilters")}
            </button>

            <Button autoInsertSpace={false} htmlType="submit" disabled={busy}>
              {t("search")}
            </Button>
            <button type="button" className="text-button" disabled={busy} onClick={resetFilters}>
              {t("reset")}
            </button>
          </div>

          {moreOpen && (
            <div className="run-filters-extra">
              <label>
                {t("runSource")}
                <select
                  aria-label={t("runSource")}
                  value={origin}
                  onChange={(event) =>
                    setOrigin(event.target.value as RunViewFilters["origin"] | "")
                  }
                >
                  <option value="">{t("sourceFormal")}</option>
                  <option value="all">{t("allSources")}</option>
                  <option value="normal">{t("sourceUserApp")}</option>
                  <option value="evaluation">{t("evaluations")}</option>
                  <option value="playground">Playground</option>
                  <option value="api">API</option>
                </select>
              </label>

              {tenants.length > 0 ? (
                <div className="run-filter-field">
                  <span>{t("workspace")}</span>
                  <Select
                    className="run-filter-workspace"
                    classNames={workspacePopupClassNames}
                    aria-label={t("workspace")}
                    {...(tenantQueryProblem
                      ? { status: "error" as const, "aria-describedby": "run-workspace-problem" }
                      : {})}
                    showSearch={{
                      optionFilterProp: "label",
                      searchValue: tenantQuery,
                      // 下拉框收起时组件会清空搜索词，那不是用户删除，要保留给查询时判断。
                      onSearch: (next) => {
                        if (!next && !tenantDropdownOpen.current) return;
                        setTenantQuery(next);
                        setTenantQueryProblem(undefined);
                      },
                    }}
                    onOpenChange={(open) => {
                      tenantDropdownOpen.current = open;
                    }}
                    virtual={false}
                    value={tenantId}
                    options={[
                      { value: "", label: t("allWorkspaces") },
                      ...workspaceOptions(tenants, t),
                      ...(tenantId && !tenants.some((item) => item.tenantId === tenantId)
                        ? [{ value: tenantId, label: t("unknownWorkspace") }]
                        : []),
                    ]}
                    onChange={(next) => {
                      setTenantId(next);
                      setTenantQuery("");
                      setTenantQueryProblem(undefined);
                    }}
                  />
                  {tenantQueryProblem && (
                    <p id="run-workspace-problem" className="run-filter-problem" role="alert">
                      {t(
                        tenantQueryProblem === "none"
                          ? "workspaceQueryNoMatch"
                          : "workspaceQueryManyMatches",
                      )}
                    </p>
                  )}
                </div>
              ) : (
                <label>
                  {t("workspace")}
                  <input
                    aria-label={t("workspace")}
                    value={tenantId}
                    maxLength={256}
                    placeholder={t("allWorkspaces")}
                    onChange={(event) => setTenantId(event.target.value)}
                  />
                </label>
              )}

              {revisionOptions.length > 0 ? (
                <label>
                  {t("agentVersion")}
                  <select
                    aria-label={t("agentVersion")}
                    value={agentRevisionId}
                    onChange={(event) => setAgentRevisionId(event.target.value)}
                  >
                    <option value="">{t("allVersions")}</option>
                    {revisionOptions.map((item) => {
                      const info = lookupRevisionLabel(revisionMap, agentDefinitionId, item.id);
                      return (
                        <option key={item.id} value={item.id}>
                          {formatRevisionLabel({ info, fallbackStatus: item.status }, t)}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : (
                <label>
                  {t("agentVersion")}
                  <input
                    aria-label="Revision ID"
                    placeholder={agentDefinitionId ? t("allVersions") : t("selectAgentFirst")}
                    disabled={agentOptions.length > 0 && !agentDefinitionId}
                    value={agentRevisionId}
                    onChange={(event) => setAgentRevisionId(event.target.value)}
                  />
                </label>
              )}

              {timePreset === "custom" && (
                <>
                  <label>
                    {t("createdAfter")}
                    <input
                      aria-label={t("createdAfter")}
                      type="datetime-local"
                      value={createdFrom}
                      onChange={(event) => setCreatedFrom(event.target.value)}
                    />
                  </label>
                  <label>
                    {t("createdBefore")}
                    <input
                      aria-label={t("createdBefore")}
                      type="datetime-local"
                      value={createdTo}
                      onChange={(event) => setCreatedTo(event.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
          )}
        </form>

        {canScreenRuns && (
          <section className="runs-screening-strip" aria-label={t("screeningTitle")}>
            <div className="runs-screening-chips">
              <button
                type="button"
                className={`runs-screening-chip${!screeningCategory && !screeningStatus && !screeningLabel && !screeningMetric ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "", label: "", status: "", metric: "" })
                }
              >
                {t("screeningFilterAll")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip is-alert${screeningCategory === "has_issue" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "has_issue", label: "", status: "" })
                }
              >
                {t("screeningFilterHasIssue")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip${screeningStatus === "needs_review" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "", label: "", status: "needs_review" })
                }
              >
                {t("screeningFilterNeedsReview")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip${screeningStatus === "not_screened" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "", label: "", status: "not_screened" })
                }
              >
                {t("screeningFilterNotScreened")}
              </button>
              <button
                type="button"
                className={`runs-screening-chip${screeningCategory === "no_issue" ? " is-active" : ""}`}
                onClick={() =>
                  applyScreeningFilter({ category: "no_issue", label: "", status: "" })
                }
              >
                {t("screeningFilterNoIssue")}
              </button>
            </div>
            <div className="runs-screening-controls">
              <select
                aria-label={t("screeningFilterCategoryLabel")}
                className="runs-screening-select"
                value={screeningCategory}
                onChange={(event) =>
                  applyScreeningFilter({
                    category: event.target.value as RunListFilters["screeningCategory"] | "",
                    status: "",
                  })
                }
              >
                <option value="">{t("screeningAllCategories")}</option>
                <option value="has_issue">{t("screeningFilterHasIssue")}</option>
                {RUN_SCREENING_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {screeningCategoryLabel(cat, t)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("screeningFilterSubLabel")}
                className="runs-screening-select"
                value={screeningLabel}
                onChange={(event) =>
                  applyScreeningFilter({
                    label: event.target.value as RunScreeningLabel | "",
                  })
                }
              >
                <option value="">{t("screeningAllLabels")}</option>
                {RUN_SCREENING_LABELS.map((lbl) => (
                  <option key={lbl} value={lbl}>
                    {screeningSubLabel(lbl, t)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("screeningMetricFilter")}
                className="runs-screening-select"
                value={screeningMetric}
                onChange={(event) =>
                  applyScreeningFilter({
                    metric: event.target.value as RunListFilters["screeningMetric"] | "",
                  })
                }
              >
                <option value="">{t("screeningMetricFilter")}</option>
                <option value="incomplete">{t("screeningMetricIncomplete")}</option>
                <option value="constraint_violation">
                  {t("screeningMetricConstraintViolation")}
                </option>
                <option value="fact_conflict">{t("screeningMetricFactConflict")}</option>
                <option value="better_path">{t("screeningMetricBetterPath")}</option>
              </select>
              {onOpenScreening && (
                <button type="button" className="text-button" onClick={onOpenScreening}>
                  {t("screeningViewBatches")} ↗
                </button>
              )}
            </div>
          </section>
        )}

        {error !== undefined && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        {page !== undefined && filters.origin === undefined && (
          <p className="screening-form-hint run-scope-hint" role="status">
            <span>{t("formalRunsOnlyHint")}</span>
          </p>
        )}

        {page === undefined ? (
          <p className="empty-state">{busy ? t("loadingRuns") : t("noDataYet")}</p>
        ) : page.items.length === 0 ? (
          <div className="empty-state">
            <p>{t("noMatchingRunRecords")}</p>
            {page.qualityCoverage && (
              <p className="screening-form-hint">
                {t(
                  "qualityFilterCoverage",
                  page.qualityCoverage.judged,
                  page.qualityCoverage.unjudged,
                )}
              </p>
            )}
          </div>
        ) : (
          <div className="run-table-wrap">
            <table className="admin-table run-table">
              <thead>
                <tr>
                  {canAddToSuite && <th className="run-select-cell" />}
                  <th>{t("questionAgent")}</th>
                  {canScreenRuns && <th>{t("screeningFilterCategoryLabel")}</th>}
                  <th>{t("status")}</th>
                  <th>{t("createdAt")}</th>
                  <th>{t("duration")}</th>
                  <th>{t("tokensTotalInOut")}</th>
                  <th>{t("actions")}</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((run, index) => (
                  <RunRow
                    key={`${run.tenantId}/${run.runId}`}
                    run={run}
                    agentNameById={agentNameById}
                    onOpen={onOpen}
                    screeningEnabled={canScreenRuns}
                    onInspectEvidence={canScreenRuns ? () => setEvidenceIndex(index) : undefined}
                    onScreenSingle={
                      canScreenRuns ? (item) => void handleScreenSingleRun(item) : undefined
                    }
                    selected={selected.some((item) => sameRun(item, run))}
                    onSelect={canAddToSuite ? toggleSelected : undefined}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page?.nextCursor !== undefined && (
          <button
            type="button"
            className="quiet-button run-load-more"
            disabled={busy}
            onClick={() => {
              if (page.nextCursor !== undefined)
                void load({ ...filters, cursor: page.nextCursor }, true);
            }}
          >
            {t("loadMore")}
          </button>
        )}
        {selected.length > 0 && (
          <div className="run-selection-bar">
            <span>{t("runsSelected", selected.length)}</span>
            <Button type="primary" onClick={() => setSuiteRuns(selected)}>
              {t("screeningAddToSuite")}
            </Button>
          </div>
        )}
      </div>

      {evaluationApi && suiteRuns && (
        <AddRunsToSuiteModal
          runs={suiteRuns}
          api={evaluationApi}
          onClose={() => setSuiteRuns(undefined)}
          onAdded={() => setSelected([])}
          onOpenSuite={onOpenSuite}
        />
      )}

      {canScreenRuns && screeningApi && (
        <>
          <RunScreeningLaunchDrawer
            open={launchOpen}
            workspaces={workspaceOptions(tenants, t)}
            api={screeningApi}
            agentOptions={agentOptions}
            prefill={{
              ...(tenantId.trim() ? { tenantId: tenantId.trim() } : {}),
              ...(agentDefinitionId ? { agentDefinitionId } : {}),
              ...(origin === "normal" || origin === "api" ? { origin } : {}),
              ...(timePreset !== "all" ? { timePreset } : {}),
            }}
            onClose={() => setLaunchOpen(false)}
            onOpenSettings={() => {
              setLaunchOpen(false);
              setSettingsOpen(true);
            }}
            onLaunched={(group) => {
              setScreeningNotice(t("screeningLaunchedNotice"));
              if (onOpenGroup) onOpenGroup(group.id);
              else void load(filters, false);
            }}
          />

          <RunScreeningSettingsDrawer
            open={settingsOpen}
            api={screeningApi}
            agentOptions={agentOptions}
            onClose={() => setSettingsOpen(false)}
            onSaved={() => setScreeningNotice(t("screeningSettingsSaved"))}
          />

          <RunScreeningEvidenceDrawer
            open={activeEvidenceRun !== undefined}
            tenantId={activeEvidenceRun?.tenantId}
            runId={activeEvidenceRun?.runId}
            runApi={api}
            screeningApi={screeningApi}
            agentNameById={agentNameById}
            hasPrev={evidenceIndex !== undefined && evidenceIndex > 0}
            hasNext={evidenceIndex !== undefined && evidenceIndex < visibleItems.length - 1}
            onPrev={() => setEvidenceIndex((i) => (i !== undefined && i > 0 ? i - 1 : i))}
            onNext={() =>
              setEvidenceIndex((i) => (i !== undefined && i < visibleItems.length - 1 ? i + 1 : i))
            }
            onClose={() => setEvidenceIndex(undefined)}
            onOpenFullRun={(tid, rid) => {
              const matched = visibleItems.find(
                (item) => item.tenantId === tid && item.runId === rid,
              );
              setEvidenceIndex(undefined);
              if (matched) onOpen(matched);
            }}
            {...(onOpenAgent ? { onOpenAgent } : {})}
            {...(onOpenSandboxes ? { onOpenSandboxes } : {})}
            {...(onOpenSkills ? { onOpenSkills } : {})}
            {...(evaluationApi
              ? {
                  onAddToSuite: (tid: string, rid: string) =>
                    setSuiteRuns([{ tenantId: tid, runId: rid }]),
                }
              : {})}
            onReviewed={handleReviewedRun}
          />
        </>
      )}
    </section>
  );
}
