import {
  CheckOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  LoadingOutlined,
  RightOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StopOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import type { RunScreeningDetail, RunScreeningLabel } from "@hoox/protocol";
import { Alert, Button, Checkbox, Select } from "antd";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AddRunsToSuiteModal, type SuiteRun } from "./add-runs-to-suite-modal.js";
import { type AgentOption, toAgentOption } from "./agent-options.js";
import {
  AdminDropdownSelect,
  formatRelativeAgentTime,
  RevisionSelect,
  VersionBadge,
  versionKindFor,
} from "./agent-ui.js";
import type { AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  type AgentRevisionSummaryItem,
  buildRevisionLabelMap,
} from "./evaluation-revision-labels.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { apiErrorNotice, useAdminNotice } from "./i18n/notice.js";
import {
  type IntegrationApi,
  type IntegrationTenantDto,
  integrationApi,
} from "./integration-api.js";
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
import { runUserName, workspaceOptions, workspacePopupClassNames } from "./workspace-label.js";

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

function relativeRange(preset: TimePreset): { readonly createdFrom?: string } {
  if (preset === "all" || preset === "custom") return {};
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  return { createdFrom: new Date(Date.now() - hours * 3_600_000).toISOString() };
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

const finishedConversation = (run: RunSummaryDto) =>
  ["succeeded", "failed", "cancelled"].includes(run.status) &&
  (run.origin === "normal" || run.origin === "api");

const statusIcons: Readonly<Record<RunStatus, ReactNode>> = {
  queued: <ClockCircleOutlined aria-hidden="true" />,
  running: <LoadingOutlined aria-hidden="true" />,
  waiting: <ClockCircleOutlined aria-hidden="true" />,
  succeeded: <CheckOutlined aria-hidden="true" />,
  failed: <CloseOutlined aria-hidden="true" />,
  cancelled: <StopOutlined aria-hidden="true" />,
};

function RunRow({
  run,
  revision,
  onlineRevisionId,
  screeningEnabled,
  selected,
  onSelect,
  onOpen,
  onInspectEvidence,
  onScreenSingle,
}: {
  readonly run: RunSummaryDto;
  readonly revision: AgentRevisionSummaryItem | undefined;
  readonly onlineRevisionId: string | undefined;
  readonly screeningEnabled: boolean;
  readonly selected: boolean;
  readonly onSelect: ((run: RunSummaryDto, selected: boolean) => void) | undefined;
  readonly onOpen: (run: RunSummaryDto) => void;
  readonly onInspectEvidence: () => void;
  readonly onScreenSingle: (run: RunSummaryDto) => void;
}) {
  const { t } = useAdminCopy();
  const screening = run.screening;
  const question = run.userInput ?? t("noUserInputRecorded");
  const person = runUserName(run, t) ?? run.userEmail ?? t("unknownUser");
  const creator = run.conversationCreatorDisplayName ?? run.conversationCreatorEmail;
  const versionNumber = run.agentRevisionNumber ?? revision?.revision;
  const versionStatus = run.agentRevisionStatus ?? revision?.status;
  const status = run.status as RunStatus;
  return (
    <tr
      className="runs-row is-clickable"
      onClick={(event) => {
        if (!(event.target as Element).closest("button, .runs-cell-select")) onOpen(run);
      }}
    >
      {onSelect && (
        <td className="runs-cell-select">
          {finishedConversation(run) && (
            <Checkbox
              aria-label={t("selectRun", run.userInput ?? run.runId)}
              checked={selected}
              onChange={(event) => onSelect(run, event.target.checked)}
            />
          )}
        </td>
      )}
      <td className="runs-cell-question">
        <div className="runs-question" title={question}>
          {question}
        </div>
        <div className="runs-sub">
          <span title={run.userEmail}>{person}</span>
          {creator && creator !== (run.userDisplayName ?? run.userEmail) && (
            <span>
              {t("conversationCreator")} {creator}
            </span>
          )}
          {run.toolCalls > 0 && (
            <span>
              <ToolOutlined aria-hidden="true" /> {t("runsToolCount", run.toolCalls)}
            </span>
          )}
          {run.failedToolCalls > 0 && (
            <span className="runs-tool-errors">{t("runsToolErrors", run.failedToolCalls)}</span>
          )}
        </div>
      </td>
      <td>
        {versionNumber === undefined || versionStatus === undefined ? (
          <span className="runs-muted">—</span>
        ) : (
          <VersionBadge
            revision={versionNumber}
            kind={versionKindFor(
              {
                id: run.agentRevisionId ?? "",
                status: versionStatus as AgentRevisionSummaryItem["status"],
              },
              onlineRevisionId,
            )}
          />
        )}
      </td>
      <td className="runs-col-source">{runOriginLabel(run.origin, t)}</td>
      <td>
        <span className={`runs-status is-${status}`}>
          {statusIcons[status]}
          {runStatusLabel(status, t)}
        </span>
      </td>
      <td className="runs-col-duration runs-cell-number tnum">
        {formatDuration(run.durationMs, t)}
      </td>
      <td className="runs-cell-issue">
        {screeningEnabled &&
          (screening ? (
            <button
              type="button"
              className={`screening-pill is-action is-${
                screening.category ? screeningCategoryTone(screening.category) : "muted"
              }`}
              title={t("screeningRowEvidence")}
              onClick={onInspectEvidence}
            >
              {screening.category
                ? screeningCategoryLabel(screening.category, t)
                : screeningStatusText(screening.status, t)}
              {screening.label && ` · ${screeningSubLabel(screening.label, t)}`}
            </button>
          ) : finishedConversation(run) ? (
            <span className="runs-unscreened">
              <span className="runs-muted">{t("screeningNotScreenedText")}</span>
              <Button size="small" onClick={() => onScreenSingle(run)}>
                {t("screeningSingleRun")}
              </Button>
            </span>
          ) : (
            (run.origin === "normal" || run.origin === "api") && (
              <span className="runs-muted">{t("screeningNotScreenedText")}</span>
            )
          ))}
      </td>
      <td className="runs-cell-time">
        <time dateTime={run.createdAt} title={new Date(run.createdAt).toLocaleString(localeOf(t))}>
          {formatRelativeAgentTime(run.createdAt, t)}
        </time>
      </td>
      <td className="runs-cell-open">
        <button type="button" aria-label={t("runsOpen", question)} onClick={() => onOpen(run)}>
          <RightOutlined aria-hidden="true" />
        </button>
      </td>
    </tr>
  );
}

const sameRun = (left: SuiteRun, right: SuiteRun) =>
  left.tenantId === right.tenantId && left.runId === right.runId;

type ScreeningFilters = Pick<
  RunViewFilters,
  "screeningCategory" | "screeningLabel" | "screeningStatus" | "screeningMetric"
>;

/** 改一项筛选；空值表示去掉这一项。 */
function withFilters(
  current: RunViewFilters,
  patch: { readonly [K in keyof RunViewFilters]?: RunViewFilters[K] | "" | undefined },
): RunViewFilters {
  return Object.fromEntries(
    Object.entries({ ...current, ...patch }).filter(
      ([, value]) => value !== undefined && value !== "" && value !== false,
    ),
  ) as RunViewFilters;
}

/** 一个 Agent 各版本的运行记录。条件改了立即查询，并写进网址；搜索原文可能含个人信息，不进网址。 */
export function AgentRunList({
  api,
  agentApi,
  screeningApi,
  evaluationApi,
  tenantApi,
  definitionId,
  revisions,
  onlineRevisionId,
  initialSearch,
  initialText = "",
  subtabs,
  onTextChange,
  onFiltersApplied,
  onOpen,
  onOpenGroup,
  onOpenAgent,
  onOpenSuite,
  onOpenSandboxes,
  onOpenSkills,
  onOpenScreeningSettings,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi?: Partial<AgentDefinitionApiContract> | undefined;
  readonly screeningApi?: RunScreeningApiContract | undefined;
  readonly evaluationApi?: EvaluationRedesignApiContract | undefined;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants"> | undefined;
  readonly definitionId: string;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly onlineRevisionId?: string | undefined;
  /** 进入页面时的网址参数，用于恢复筛选条件。 */
  readonly initialSearch: string;
  readonly initialText?: string | undefined;
  readonly subtabs?: ReactNode;
  readonly onTextChange?: ((text: string) => void) | undefined;
  readonly onFiltersApplied?: ((filters: RunViewFilters, range: TimePreset) => void) | undefined;
  readonly onOpen: (run: RunSummaryDto) => void;
  readonly onOpenGroup?: ((groupId: string) => void) | undefined;
  readonly onOpenAgent?: ((definitionId: string) => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenSandboxes?: (() => void) | undefined;
  readonly onOpenSkills?: (() => void) | undefined;
  readonly onOpenScreeningSettings?: (() => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const [initial] = useState(() => {
    const { filters, range } = readRunFilterParams(initialSearch);
    // Agent 由页面决定，网址里带的忽略。
    const { agentDefinitionId: _agent, ...own } = filters;
    return { filters: own as RunViewFilters, range };
  });
  const [filters, setFilters] = useState<RunViewFilters>(initial.filters);
  const [range, setRange] = useState<TimePreset>(initial.range);
  const [customFrom, setCustomFrom] = useState(
    isoToLocalInput(initial.filters.createdFrom ?? null),
  );
  const [customTo, setCustomTo] = useState(isoToLocalInput(initial.filters.createdTo ?? null));
  const [text, setText] = useState(initialText);
  const appliedText = useRef(initialText);
  const [moreOpen, setMoreOpen] = useState(
    Boolean(
      initial.filters.tenantId ||
        initial.filters.showArchived ||
        initial.filters.screeningLabel ||
        initial.filters.screeningMetric ||
        initial.filters.screeningStatus ||
        (initial.filters.screeningCategory && initial.filters.screeningCategory !== "has_issue") ||
        initial.range !== "all",
    ),
  );
  const [page, setPage] = useState<RunPageDto>();
  const [error, setError] = useAdminNotice();
  const [busy, setBusy] = useState(true);
  const [agentOptions, setAgentOptions] = useState<readonly AgentOption[]>([]);
  const [tenants, setTenants] = useState<readonly IntegrationTenantDto[]>([]);
  const [screeningNotice, setScreeningNotice] = useState<string>();
  const [launchOpen, setLaunchOpen] = useState(false);
  const [evidenceIndex, setEvidenceIndex] = useState<number>();
  const [selected, setSelected] = useState<readonly SuiteRun[]>([]);
  const [suiteRuns, setSuiteRuns] = useState<readonly SuiteRun[]>();

  useEffect(() => {
    let active = true;
    void (tenantApi ?? integrationApi)
      .listTenants()
      .then((items) => {
        if (active) setTenants(items);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [tenantApi]);

  useEffect(() => {
    let active = true;
    if (typeof agentApi?.listAgentDefinitions !== "function") return;
    void agentApi
      .listAgentDefinitions()
      .then((list) => {
        if (!active) return;
        setAgentOptions(
          list.items.map((item) =>
            toAgentOption(item, item.revision?.displayName || t("agentNameUnavailable")),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [agentApi, t]);

  const agentNameById = useMemo(
    () => new Map(agentOptions.map((item) => [item.id, item.name])),
    [agentOptions],
  );
  const revisionById = useMemo(
    () => new Map(revisions.map((item) => [item.id, item])),
    [revisions],
  );
  const revisionMap = useMemo(() => buildRevisionLabelMap(revisions), [revisions]);

  const sequence = useRef(0);
  const request = useRef<RunListFilters>({});
  const load = useCallback(
    async (next: RunListFilters, append: boolean) => {
      // 条件连着改时只认最后一次请求。
      const turn = ++sequence.current;
      request.current = next;
      setBusy(true);
      setError(undefined);
      try {
        const result = await api.listRuns(next);
        if (turn !== sequence.current) return;
        if (!append) setSelected([]);
        setPage((current) =>
          append && current !== undefined
            ? { ...result, items: [...current.items, ...result.items] }
            : result,
        );
      } catch (reason) {
        if (turn === sequence.current) setError(apiErrorNotice(reason));
      } finally {
        if (turn === sequence.current) setBusy(false);
      }
    },
    [api, setError],
  );
  const reload = useCallback(
    (next: RunViewFilters, preset: TimePreset) => {
      const { cursor: _cursor, ...rest } = next as RunViewFilters & { cursor?: string };
      void load(
        toRunListFilters({
          ...rest,
          ...relativeRange(preset),
          agentDefinitionId: definitionId,
          ...(appliedText.current ? { search: appliedText.current } : {}),
        }),
        false,
      );
    },
    [definitionId, load],
  );

  useEffect(() => {
    reload(initial.filters, initial.range);
  }, [initial, reload]);

  const apply = (next: RunViewFilters, preset: TimePreset = range) => {
    setFilters(next);
    setRange(preset);
    setScreeningNotice(undefined);
    onFiltersApplied?.(next, preset);
    reload(next, preset);
  };
  const change = (patch: Parameters<typeof withFilters>[1]) => apply(withFilters(filters, patch));
  const changeScreening = (
    patch: { [K in keyof ScreeningFilters]?: NonNullable<ScreeningFilters[K]> | "" },
  ) => change(patch);

  const submitText = (event: FormEvent) => {
    event.preventDefault();
    appliedText.current = text.trim();
    onTextChange?.(appliedText.current);
    reload(filters, range);
  };

  const reset = () => {
    setText("");
    appliedText.current = "";
    onTextChange?.("");
    setCustomFrom("");
    setCustomTo("");
    apply({}, "all");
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

  const items = page?.items ?? [];
  const activeEvidenceRun = evidenceIndex !== undefined ? items[evidenceIndex] : undefined;
  const canScreenRuns = Boolean(screeningApi && page?.contentAccess);
  const canAddToSuite = Boolean(evaluationApi && page?.contentAccess);
  const toggleSelected = (run: SuiteRun, checked: boolean) =>
    setSelected((current) =>
      checked ? [...current, run] : current.filter((item) => !sameRun(item, run)),
    );
  const filtered = Object.keys(filters).length > 0 || range !== "all" || text !== "";
  const unfiltered =
    !filters.screeningCategory &&
    !filters.screeningStatus &&
    !filters.screeningLabel &&
    !filters.screeningMetric &&
    !filters.status;

  return (
    <div className="runs-section">
      <div className="runs-subbar">
        {subtabs}
        <div className="runs-subbar-actions">
          <Button disabled={busy} onClick={() => reload(filters, range)}>
            {t("refresh")}
          </Button>
          {canScreenRuns && (
            <Button
              icon={<SafetyCertificateOutlined aria-hidden="true" />}
              onClick={() => setLaunchOpen(true)}
            >
              {t("screeningScreenCurrentRuns")}
            </Button>
          )}
        </div>
      </div>
      {screeningNotice && (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setScreeningNotice(undefined)}
          title={screeningNotice}
        />
      )}
      <div className="runs-card">
        <div className="runs-filters">
          <form className="runs-search" onSubmit={submitText}>
            <button type="submit" aria-label={t("runsSearchSubmit")} disabled={busy}>
              <SearchOutlined aria-hidden="true" />
            </button>
            <input
              aria-label={t("searchUserQuestions")}
              placeholder={t("searchRunsPlaceholder")}
              value={text}
              maxLength={200}
              onChange={(event) => setText(event.target.value)}
            />
          </form>
          <RevisionSelect
            ariaLabel={t("agentVersion")}
            items={revisions}
            definitionId={definitionId}
            revisionMap={revisionMap}
            emptyLabel={t("allVersions")}
            value={filters.agentRevisionId ?? ""}
            fullWidth={false}
            className="runs-filter-version"
            onChange={(agentRevisionId) => change({ agentRevisionId })}
          />
          <AdminDropdownSelect
            ariaLabel={t("runsStatusFilter")}
            fullWidth={false}
            value={filters.status ?? ""}
            options={[
              { value: "", label: t("runsAllResults") },
              ...runStatuses.map((value) => ({ value, label: runStatusLabels(t)[value] })),
            ]}
            onChange={(status) => change({ status: status as RunStatus | "" })}
          />
          <AdminDropdownSelect
            ariaLabel={t("runSource")}
            fullWidth={false}
            value={filters.origin ?? ""}
            options={[
              { value: "", label: t("sourceFormal") },
              { value: "all", label: t("allSources") },
              { value: "normal", label: t("sourceUserApp") },
              { value: "evaluation", label: t("evaluations") },
              { value: "playground", label: "Playground" },
              { value: "api", label: "API" },
            ]}
            onChange={(origin) => change({ origin: origin as RunViewFilters["origin"] | "" })}
          />
          <fieldset className="runs-quick">
            <legend className="sr-only">{t("runsQuickFilter")}</legend>
            <button
              type="button"
              aria-pressed={unfiltered}
              onClick={() =>
                change({
                  status: "",
                  screeningCategory: "",
                  screeningLabel: "",
                  screeningStatus: "",
                  screeningMetric: "",
                })
              }
            >
              {t("screeningFilterAll")}
            </button>
            {canScreenRuns && (
              <button
                type="button"
                className="is-alert"
                aria-pressed={filters.screeningCategory === "has_issue"}
                onClick={() =>
                  change({
                    status: "",
                    screeningCategory: "has_issue",
                    screeningLabel: "",
                    screeningStatus: "",
                  })
                }
              >
                {t("screeningFilterHasIssue")}
              </button>
            )}
            <button
              type="button"
              className="is-alert"
              aria-pressed={filters.status === "failed"}
              onClick={() => change({ status: "failed", screeningCategory: "" })}
            >
              {t("failed")}
            </button>
          </fieldset>
          <button
            type="button"
            className="runs-text-button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            {moreOpen ? t("lessFilters") : t("moreFilters")}
          </button>
          {filtered && (
            <button type="button" className="runs-text-button" disabled={busy} onClick={reset}>
              {t("reset")}
            </button>
          )}
        </div>

        {moreOpen && (
          <div className="runs-filters is-extra">
            <AdminDropdownSelect
              ariaLabel={t("timeRange")}
              fullWidth={false}
              value={range}
              options={[
                { value: "all", label: t("allTime") },
                { value: "24h", label: t("last24HoursOption") },
                { value: "7d", label: t("last7Days") },
                { value: "30d", label: t("last30Days") },
                { value: "custom", label: t("customRange") },
              ]}
              onChange={(next) => {
                setCustomFrom("");
                setCustomTo("");
                apply(withFilters(filters, { createdFrom: "", createdTo: "" }), next as TimePreset);
              }}
            />
            {range === "custom" && (
              <>
                <label>
                  {t("createdAfter")}
                  <input
                    type="datetime-local"
                    value={customFrom}
                    onChange={(event) => {
                      setCustomFrom(event.target.value);
                      change({ createdFrom: localInputToIso(event.target.value) });
                    }}
                  />
                </label>
                <label>
                  {t("createdBefore")}
                  <input
                    type="datetime-local"
                    value={customTo}
                    onChange={(event) => {
                      setCustomTo(event.target.value);
                      change({ createdTo: localInputToIso(event.target.value) });
                    }}
                  />
                </label>
              </>
            )}
            {tenants.length > 0 && (
              <Select
                className="runs-filter-workspace"
                classNames={workspacePopupClassNames}
                aria-label={t("workspace")}
                showSearch={{ optionFilterProp: "label" }}
                virtual={false}
                value={filters.tenantId ?? ""}
                options={[
                  { value: "", label: t("allWorkspaces") },
                  ...workspaceOptions(tenants, t),
                  ...(filters.tenantId &&
                  !tenants.some((item) => item.tenantId === filters.tenantId)
                    ? [{ value: filters.tenantId, label: t("unknownWorkspace") }]
                    : []),
                ]}
                onChange={(tenantId) => change({ tenantId })}
              />
            )}
            {canScreenRuns && (
              <>
                <AdminDropdownSelect
                  ariaLabel={t("runsScreeningStatus")}
                  fullWidth={false}
                  value={filters.screeningStatus ?? ""}
                  options={[
                    { value: "", label: t("runsAllScreeningStatuses") },
                    { value: "needs_review", label: t("screeningFilterNeedsReview") },
                    { value: "not_screened", label: t("screeningFilterNotScreened") },
                  ]}
                  onChange={(value) =>
                    changeScreening({
                      screeningStatus: value as
                        | NonNullable<ScreeningFilters["screeningStatus"]>
                        | "",
                      screeningCategory: "",
                    })
                  }
                />
                <AdminDropdownSelect
                  ariaLabel={t("screeningFilterCategoryLabel")}
                  fullWidth={false}
                  value={filters.screeningCategory ?? ""}
                  options={[
                    { value: "", label: t("screeningAllCategories") },
                    { value: "has_issue", label: t("screeningFilterHasIssue") },
                    ...RUN_SCREENING_CATEGORIES.map((value) => ({
                      value,
                      label: screeningCategoryLabel(value, t),
                    })),
                  ]}
                  onChange={(value) =>
                    changeScreening({
                      screeningCategory: value as
                        | NonNullable<ScreeningFilters["screeningCategory"]>
                        | "",
                      screeningStatus: "",
                    })
                  }
                />
                <AdminDropdownSelect
                  ariaLabel={t("screeningFilterSubLabel")}
                  fullWidth={false}
                  value={filters.screeningLabel ?? ""}
                  options={[
                    { value: "", label: t("screeningAllLabels") },
                    ...RUN_SCREENING_LABELS.map((value) => ({
                      value,
                      label: screeningSubLabel(value, t),
                    })),
                  ]}
                  onChange={(value) =>
                    changeScreening({ screeningLabel: value as RunScreeningLabel | "" })
                  }
                />
                <AdminDropdownSelect
                  ariaLabel={t("screeningMetricFilter")}
                  fullWidth={false}
                  value={filters.screeningMetric ?? ""}
                  options={[
                    { value: "", label: t("screeningMetricFilter") },
                    { value: "incomplete", label: t("screeningMetricIncomplete") },
                    {
                      value: "constraint_violation",
                      label: t("screeningMetricConstraintViolation"),
                    },
                    { value: "fact_conflict", label: t("screeningMetricFactConflict") },
                    { value: "better_path", label: t("screeningMetricBetterPath") },
                  ]}
                  onChange={(value) =>
                    changeScreening({
                      screeningMetric: value as
                        | NonNullable<ScreeningFilters["screeningMetric"]>
                        | "",
                    })
                  }
                />
              </>
            )}
            <Checkbox
              checked={filters.showArchived ?? false}
              onChange={(event) => change({ showArchived: event.target.checked })}
            >
              {t("showArchived")}
            </Checkbox>
          </div>
        )}

        {error !== undefined && (
          <div className="error-banner" role="alert">
            {error}
          </div>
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
          <div className="runs-table-wrap">
            <table className="runs-table">
              <thead>
                <tr>
                  {canAddToSuite && <th className="runs-cell-select" />}
                  <th>{t("runsColQuestion")}</th>
                  <th className="runs-col-version">{t("runsColVersion")}</th>
                  <th className="runs-col-source">{t("runSource")}</th>
                  <th className="runs-col-result">{t("runsColResult")}</th>
                  <th className="runs-col-duration runs-cell-number">{t("duration")}</th>
                  <th className="runs-col-issue">{t("runsColIssue")}</th>
                  <th className="runs-col-time runs-cell-time">{t("runsColTime")}</th>
                  <th className="runs-cell-open" />
                </tr>
              </thead>
              <tbody>
                {page.items.map((run, index) => (
                  <RunRow
                    key={`${run.tenantId}/${run.runId}`}
                    run={run}
                    revision={revisionById.get(run.agentRevisionId ?? "")}
                    onlineRevisionId={onlineRevisionId}
                    screeningEnabled={canScreenRuns}
                    selected={selected.some((item) => sameRun(item, run))}
                    onSelect={canAddToSuite ? toggleSelected : undefined}
                    onOpen={onOpen}
                    onInspectEvidence={() => setEvidenceIndex(index)}
                    onScreenSingle={(item) => void handleScreenSingleRun(item)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {page?.nextCursor !== undefined && (
          <button
            type="button"
            className="quiet-button runs-load-more"
            disabled={busy}
            onClick={() => {
              if (page.nextCursor !== undefined)
                void load({ ...request.current, cursor: page.nextCursor }, true);
            }}
          >
            {t("loadMore")}
          </button>
        )}
        {selected.length > 0 && (
          <div className="runs-selection-bar">
            <span>{t("runsSelected", selected.length)}</span>
            <div>
              <Button onClick={() => setSelected([])}>{t("runsClearSelection")}</Button>
              <Button type="primary" onClick={() => setSuiteRuns(selected)}>
                {t("screeningAddToSuite")}
              </Button>
            </div>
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
              agentDefinitionId: definitionId,
              ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
              ...(filters.origin === "normal" || filters.origin === "api"
                ? { origin: filters.origin }
                : {}),
              ...(range !== "all" ? { timePreset: range } : {}),
            }}
            onClose={() => setLaunchOpen(false)}
            {...(onOpenScreeningSettings ? { onOpenSettings: onOpenScreeningSettings } : {})}
            onLaunched={(group) => {
              setScreeningNotice(t("screeningLaunchedNotice"));
              if (onOpenGroup) onOpenGroup(group.id);
              else reload(filters, range);
            }}
          />

          <RunScreeningEvidenceDrawer
            open={activeEvidenceRun !== undefined}
            tenantId={activeEvidenceRun?.tenantId}
            runId={activeEvidenceRun?.runId}
            runApi={api}
            screeningApi={screeningApi}
            agentNameById={agentNameById}
            hasPrev={evidenceIndex !== undefined && evidenceIndex > 0}
            hasNext={evidenceIndex !== undefined && evidenceIndex < items.length - 1}
            onPrev={() => setEvidenceIndex((i) => (i !== undefined && i > 0 ? i - 1 : i))}
            onNext={() =>
              setEvidenceIndex((i) => (i !== undefined && i < items.length - 1 ? i + 1 : i))
            }
            onClose={() => setEvidenceIndex(undefined)}
            onOpenFullRun={(tid, rid) => {
              const matched = items.find((item) => item.tenantId === tid && item.runId === rid);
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
    </div>
  );
}
