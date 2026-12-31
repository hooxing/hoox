import { DownOutlined, RightOutlined, UpOutlined } from "@ant-design/icons";
import type {
  AdminControlOverviewDto,
  AgentMetricsQueryDto,
  AgentMetricsRowDto,
  PlatformUserPageDto,
  PlatformUserSummaryDto,
} from "@hoox/protocol";
import { UserAvatar } from "@hoox/ui-theme/user-avatar";
import { Select } from "antd";
import { Fragment, type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AdminControlApiContract } from "./control-api.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { adminNotice, useAdminNotice } from "./i18n/notice.js";
import { CopyIdButton } from "./identifier.js";
import { PlatformDate } from "./platform-page.js";
import { formatDuration, isoToLocalInput, localInputToIso } from "./run-explorer.js";
import { adminBasePath } from "./site-route.js";
import { metricWorkspaceName } from "./workspace-label.js";

function formatDate(value: string | undefined, t: AdminTranslate = zh): string {
  if (value === undefined) return t("noActivityYet");
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString(localeOf(t), { hour12: false });
}

function MetricCard({
  label,
  value,
  note,
  tone = "default",
}: {
  readonly label: string;
  readonly value: number | string;
  readonly note?: string;
  readonly tone?: "default" | "positive" | "warning";
}) {
  const { t } = useAdminCopy();
  return (
    <article className={`operation-metric ${tone}`}>
      <span>{label}</span>
      <strong>{typeof value === "number" ? value.toLocaleString(localeOf(t)) : value}</strong>
      {note && <small>{note}</small>}
    </article>
  );
}

function formatThroughput(value: number | null, t: AdminTranslate): string {
  return value === null ? "—" : value.toLocaleString(localeOf(t), { maximumFractionDigits: 1 });
}

function formatRate(value: number | null, t: AdminTranslate): string {
  return value === null
    ? "—"
    : `${(value * 100).toLocaleString(localeOf(t), { maximumFractionDigits: 1 })}%`;
}

export function ControlDataUnavailable({
  title,
  description,
  onRetry,
}: {
  readonly title: string;
  readonly description: string;
  readonly onRetry?: () => void;
}) {
  const { t } = useAdminCopy();
  return (
    <section className="control-panel control-data-unavailable">
      <span className="service-state-dot" aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        <p>{description}</p>
        {onRetry && (
          <button type="button" className="quiet-button" onClick={onRetry}>
            {t("retry")}
          </button>
        )}
      </div>
    </section>
  );
}

export function OperationsDashboard({
  value,
  api,
}: {
  readonly value: AdminControlOverviewDto;
  readonly api?: Pick<AdminControlApiContract, "modelUsage">;
}) {
  const { t } = useAdminCopy();
  const stats = value.statistics;
  const [modelId, setModelId] = useState<string>();
  const [filtered, setFiltered] =
    useState<AdminControlOverviewDto["statistics"]["modelUsage24h"]>();
  const [filterError, setFilterError] = useAdminNotice();
  const requestSequence = useRef(0);
  const models = stats.modelUsage24h.models;
  useEffect(() => {
    const sequence = ++requestSequence.current;
    setFilterError(undefined);
    if (modelId === undefined || api === undefined) {
      setFiltered(undefined);
      return;
    }
    api
      .modelUsage(modelId)
      .then((result) => {
        if (requestSequence.current === sequence) setFiltered(result);
      })
      .catch(() => {
        if (requestSequence.current !== sequence) return;
        setFiltered(undefined);
        setFilterError(adminNotice("metricsLoadError"));
      });
  }, [api, modelId, setFilterError]);
  // 筛选请求未返回前不展示全量数据冒充该模型，避免混算。
  const usage = modelId === undefined ? stats.modelUsage24h : filtered;
  return (
    <div className="operations-dashboard">
      <section className="operations-summary">
        <div>
          <h2 className="admin-section-title">{t("platformUsage")}</h2>
          <p>{t("usageSubtitle")}</p>
        </div>
        <div className="operations-summary-actions">
          <span>
            {t("updatedOnPrefix")}
            <PlatformDate value={stats.generatedAt} />
          </span>
        </div>
      </section>

      <section className="metric-section model-usage-section" aria-labelledby="model-usage-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 className="admin-section-title" id="model-usage-title">
                {t("modelUsageThroughput")}
              </h3>
            </span>
          </div>
          <span className="metric-window">{t("last24Hours")}</span>
        </div>
        {api !== undefined && models.length > 0 && (
          <label htmlFor="model-usage-filter" className="model-usage-filter">
            {t("modelFilter")}
            <Select
              id="model-usage-filter"
              aria-label={t("modelFilter")}
              allowClear
              showSearch={{ optionFilterProp: "label" }}
              placeholder={t("allModels")}
              value={modelId ?? null}
              onChange={(id: string | undefined) => setModelId(id)}
              options={models.map((id) => ({ value: id, label: id }))}
            />
          </label>
        )}
        {filterError !== undefined && <p role="alert">{filterError}</p>}
        <div className="operation-metric-grid model-usage-grid">
          <MetricCard
            label="Tokens/s"
            value={formatThroughput(usage?.outputTokensPerSecond ?? null, t)}
            note={t("tokensPerSecondHint")}
            tone="positive"
          />
          <MetricCard
            label={t("cacheHitRate")}
            value={formatRate(usage?.cacheHitRate ?? null, t)}
            note={t("cacheHitHint")}
          />
          <MetricCard
            label={t("inputTokens")}
            value={usage?.inputTokens ?? 0}
            note={t("inputTokensHint")}
          />
          <MetricCard label={t("outputTokens")} value={usage?.outputTokens ?? 0} />
          <MetricCard
            label={t("cacheReadTokens")}
            value={usage?.cacheReadTokens ?? 0}
            note={t("cacheReadTokensHint")}
          />
          <MetricCard
            label={t("cacheWriteTokens")}
            value={usage?.cacheWriteTokens ?? 0}
            note={t("cacheWriteTokensHint")}
          />
        </div>
      </section>

      <section className="metric-section" aria-labelledby="user-metrics-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 className="admin-section-title" id="user-metrics-title">
                {t("productAccounts")}
              </h3>
              <p>{t("productAccountsHint")}</p>
            </span>
          </div>
        </div>
        <div className="operation-metric-grid">
          <MetricCard label={t("totalProductAccounts")} value={stats.users.total} />
          <MetricCard label={t("newIn24h")} value={stats.users.registered24h} tone="positive" />
          <MetricCard
            label={t("disabledAccounts")}
            value={stats.users.disabled}
            tone={stats.users.disabled > 0 ? "warning" : "default"}
          />
        </div>
      </section>

      <section className="metric-section" aria-labelledby="conversation-metrics-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 id="conversation-metrics-title">{t("conversationUsage")}</h3>
            </span>
          </div>
        </div>
        <div className="operation-metric-grid">
          <MetricCard label={t("totalConversations")} value={stats.conversations.total} />
          <MetricCard
            label={t("newConversations24h")}
            value={stats.conversations.created24h}
            tone="positive"
          />
          <MetricCard label={t("activeConversations24h")} value={stats.conversations.active24h} />
          <MetricCard
            label={t("activeCreators7d")}
            value={stats.users.active7d}
            note={t("dedupedByCreator")}
          />
          <MetricCard label={t("archivedConversations")} value={stats.conversations.archived} />
        </div>
      </section>

      <section className="metric-section" aria-labelledby="reliability-metrics-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 id="reliability-metrics-title">{t("runReliability")}</h3>
            </span>
          </div>
        </div>
        <div className="operation-metric-grid dense">
          <MetricCard label={t("totalRuns")} value={stats.runs.total} />
          <MetricCard
            label={t("queuedAndRunning")}
            value={stats.runs.queued + stats.runs.running}
            note={t("queuedRunningCounts", stats.runs.queued, stats.runs.running)}
          />
          <MetricCard label={t("succeeded24h")} value={stats.runs.succeeded24h} tone="positive" />
          <MetricCard
            label={t("failed24h")}
            value={stats.runs.failed24h}
            note={t("canceledCount", stats.runs.cancelled24h)}
            tone={stats.runs.failed24h > 0 ? "warning" : "default"}
          />
          <MetricCard
            label={t("pendingDispatch")}
            value={stats.dispatch.pending}
            note={t("claimedCount", stats.dispatch.claimed)}
          />
          <MetricCard
            label={t("activeSandboxes")}
            value={stats.sandboxes.active}
            note={t(
              "pausedAndPendingCleanup",
              stats.sandboxes.paused,
              stats.sandboxes.cleanupPending,
            )}
          />
          <MetricCard
            label={t("memoryBacklog")}
            value={stats.memory.pending}
            note={t("waitingToWriteMem0")}
            tone={stats.memory.pending > 0 ? "warning" : "default"}
          />
          <MetricCard
            label={t("memoryErrors")}
            value={stats.memory.failed}
            note={t("checkMem0OrRetryQueue")}
            tone={stats.memory.failed > 0 ? "warning" : "default"}
          />
          <MetricCard
            label={t("activeScheduledTasks")}
            value={stats.automations.active}
            note={t("failedTimesLast24h", stats.automations.failedOccurrences24h)}
          />
          <MetricCard
            label={t("publishedSkills")}
            value={stats.skills.published}
            note={t("installedTimes", stats.skills.installed)}
          />
        </div>
      </section>

      <details className="metric-definition-panel">
        <summary>{t("howMeasured")}</summary>
        <dl>
          <div>
            <dt>{t("activeCreators7d")}</dt>
            <dd>{t("activeCreatorsExplain")}</dd>
          </div>
        </dl>
      </details>
    </div>
  );
}

type MetricRow = AgentMetricsRowDto & {
  agentName?: string | null;
  revisionNumber?: number | null;
  revisionLabel?: string;
  versionNotes?: string | null;
  tenantName?: string | null;
  originLabel?: string;
};

function metricSource(row: MetricRow, t: AdminTranslate): string {
  const labels: Record<string, string> = {
    normal: t("sourceUserApp"),
    api: "API",
    evaluation: t("evaluations"),
    playground: "Playground",
  };
  return labels[row.origin] ?? row.originLabel ?? row.origin;
}

const metricFilters = (t: AdminTranslate = zh) =>
  [
    ["agentDefinitionId", "Agent", t("allAgents")],
    ["agentRevisionId", t("version"), t("allVersions")],
    ["tenantId", t("workspace"), t("allWorkspaces")],
  ] as const;

function metricLabel(
  row: MetricRow,
  key: ReturnType<typeof metricFilters>[number][0],
  t: AdminTranslate = zh,
) {
  if (key === "agentDefinitionId") return row.agentName || t("agentNameUnavailable");
  if (key === "tenantId") return metricWorkspaceName(row, t);
  if (row.revisionNumber != null) {
    const version = t("versionN", row.revisionNumber);
    return row.versionNotes ? `${version} · ${row.versionNotes}` : version;
  }
  // 没有版本号时，服务端的说明只有中文。
  return (t === zh && row.revisionLabel) || t("versionUnavailable");
}

function metricOptions(
  rows: readonly MetricRow[],
  key: ReturnType<typeof metricFilters>[number][0],
  agentId: string,
  t: AdminTranslate = zh,
) {
  const choices = new Map<string, { value: string; label: string; title: string }>();
  for (const row of rows) {
    const id = row[key];
    if (!id || choices.has(id)) continue;
    if (key === "agentRevisionId" && agentId && row.agentDefinitionId !== agentId) continue;
    const name = metricLabel(row, key, t);
    const label =
      key === "agentRevisionId" && !agentId
        ? `${metricLabel(row, "agentDefinitionId", t)} · ${name}`
        : name;
    choices.set(id, { value: id, label, title: id });
  }
  return [...choices.values()];
}

function MetricDetailRow({ item, href }: { item: MetricRow; href: string | undefined }) {
  const { t } = useAdminCopy();
  const [open, setOpen] = useState(false);
  const agentName = metricLabel(item, "agentDefinitionId", t);
  const version = metricLabel(item, "agentRevisionId", t);
  const workspace = metricLabel(item, "tenantId", t);
  const source = metricSource(item, t);
  return (
    <>
      <tr className="metric-detail-row">
        <td>
          <div className="metric-row-agent">
            <small>
              <span title={version}>{version}</span> ·{" "}
              <time dateTime={item.windowStart}>
                {new Date(item.windowStart).toLocaleString(localeOf(t), {
                  month: "long",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })}
              </time>
            </small>
            <small>
              <span title={workspace}>{workspace}</span> · <span>{source}</span>
            </small>
            <button
              type="button"
              className="quiet-button metric-row-toggle"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? <UpOutlined aria-hidden="true" /> : <DownOutlined aria-hidden="true" />}
              {t(open ? "hideMetricDetails" : "viewDetailsPlain")}
              <span className="sr-only"> {agentName}</span>
            </button>
          </div>
        </td>
        <td>{item.runCount.toLocaleString(localeOf(t))}</td>
        <td>{formatRate(item.successRate, t)}</td>
        <td>{formatDuration(item.latencyP50Ms ?? undefined, t)}</td>
        <td>{item.cost === null ? "—" : `${item.currency ?? ""} ${item.cost.toFixed(6)}`}</td>
      </tr>
      {open && (
        <tr className="metric-detail-row">
          <td colSpan={5}>
            <dl className="metric-row-details">
              {[
                [t("statsTime"), formatDate(item.windowStart, t)],
                [t("workspace"), workspace],
                [t("source"), source],
                [
                  t("failureAndUnknownRate"),
                  [item.failureRate, item.resultUnknownRate]
                    .map((value) => formatRate(value, t))
                    .join(" / "),
                ],
                [t("toolFailureRate"), formatRate(item.toolFailureRate, t)],
                [
                  t("likesDislikes"),
                  `${item.feedbackUpCount}（${formatRate(item.feedbackUpRate, t)}） / ${item.feedbackDownCount}（${formatRate(item.feedbackDownRate, t)}）`,
                ],
                [
                  t("latencyP90P99"),
                  [item.latencyP90Ms, item.latencyP99Ms]
                    .map((value) => formatDuration(value ?? undefined, t))
                    .join(" / "),
                ],
                [t("averageTurns"), formatThroughput(item.averageModelRounds, t)],
                [
                  t("tokensInOutCache"),
                  [item.inputTokens, item.outputTokens, item.cacheReadTokens]
                    .map((v) => v.toLocaleString(localeOf(t)))
                    .join(" / "),
                ],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {href && <a href={href}>{t("viewRuns")}</a>}
          </td>
        </tr>
      )}
    </>
  );
}

const AGENT_METRICS_PAGE_SIZE = 5;

interface MetricSummary {
  readonly key: string;
  readonly runCount: number;
  readonly successRate: number | null;
  readonly cost: number | null;
  readonly currency: string | null;
  readonly rows: readonly MetricRow[];
}

interface AgentMetricGroup extends MetricSummary {
  readonly agentName: string;
  readonly versions: readonly MetricSummary[];
}

/** Agent 行和版本行共用的汇总口径：只做能由次数和总量准确算出的值。 */
function summarizeRows(key: string, rows: readonly MetricRow[]): MetricSummary {
  let runCount = 0;
  let succeeded = 0;
  let resolved = 0;
  let totalCost = 0;
  let costComplete = true;
  let currency: string | null = null;
  for (const row of rows) {
    runCount += row.runCount;
    succeeded += row.succeededCount;
    resolved += row.resolvedCount;
    // 没有模型调用的时段不带币种、成本为 0，不参与币种比较。
    if (row.cost === null || (currency && row.currency && row.currency !== currency))
      costComplete = false;
    else {
      currency ??= row.currency;
      totalCost += row.cost;
    }
  }
  return {
    key,
    runCount,
    successRate: resolved ? succeeded / resolved : null,
    cost: costComplete ? totalCost : null,
    currency,
    rows,
  };
}

function groupRows(
  rows: readonly MetricRow[],
  keyOf: (row: MetricRow) => string,
): ReadonlyMap<string, MetricRow[]> {
  const groups = new Map<string, MetricRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function summarizeAgentGroups(
  items: readonly MetricRow[],
  t: AdminTranslate,
): readonly AgentMetricGroup[] {
  const byAgent = groupRows(
    items,
    (row) => row.agentDefinitionId || `unknown:${metricLabel(row, "agentDefinitionId", t)}`,
  );
  return [...byAgent]
    .map(([key, rows]) => {
      // 新版本在前；Agent 改名后标题和搜索都用最新版本里的名称。
      const newestFirst = [...rows].sort(
        (left, right) => (right.revisionNumber ?? -1) - (left.revisionNumber ?? -1),
      );
      const versions = groupRows(
        newestFirst,
        (row) => row.agentRevisionId || metricLabel(row, "agentRevisionId", t),
      );
      return {
        ...summarizeRows(key, rows),
        agentName: metricLabel(newestFirst[0] as MetricRow, "agentDefinitionId", t),
        versions: [...versions].map(([version, list]) => summarizeRows(`${key}/${version}`, list)),
      };
    })
    .sort(
      (left, right) =>
        right.runCount - left.runCount || left.agentName.localeCompare(right.agentName),
    );
}

export function AgentMetricsDashboard({ api }: { readonly api: AdminControlApiContract }) {
  const { t } = useAdminCopy();
  const initialTo = new Date();
  const initialFrom = new Date(initialTo.valueOf() - 7 * 86_400_000);
  const initialQuery = {
    from: initialFrom.toISOString(),
    to: initialTo.toISOString(),
  } satisfies AgentMetricsQueryDto;
  const [filters, setFilters] = useState({
    from: isoToLocalInput(initialFrom.toISOString()),
    to: isoToLocalInput(initialTo.toISOString()),
    agentDefinitionId: "",
    agentRevisionId: "",
    tenantId: "",
    origin: "" as AgentMetricsQueryDto["origin"] | "",
  });
  const [appliedQuery, setAppliedQuery] = useState<AgentMetricsQueryDto>(initialQuery);
  const [items, setItems] = useState<readonly AgentMetricsRowDto[]>([]);
  const [options, setOptions] = useState<readonly MetricRow[]>([]);
  const [agentSearch, setAgentSearch] = useState("");
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useAdminNotice();
  const [busy, setBusy] = useState(false);
  const requestSequence = useRef(0);
  const load = useCallback(
    async (query: AgentMetricsQueryDto) => {
      const sequence = ++requestSequence.current;
      setBusy(true);
      setError(undefined);
      try {
        const result = await api.agentMetrics(query);
        if (requestSequence.current === sequence) {
          setItems(result);
          setPage(0);
          if (!query.agentDefinitionId && !query.agentRevisionId && !query.tenantId)
            setOptions(result);
        }
      } catch {
        if (requestSequence.current === sequence) setError(adminNotice("metricsLoadError"));
      } finally {
        if (requestSequence.current === sequence) setBusy(false);
      }
    },
    [api, setError],
  );
  useEffect(() => {
    void load(appliedQuery);
  }, [appliedQuery, load]);
  const groups = useMemo(() => summarizeAgentGroups(items, t), [items, t]);
  const filteredGroups = useMemo(() => {
    const keyword = agentSearch.trim().toLowerCase();
    if (!keyword) return groups;
    return groups.filter((group) => group.agentName.toLowerCase().includes(keyword));
  }, [agentSearch, groups]);
  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / AGENT_METRICS_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageGroups = useMemo(
    () =>
      filteredGroups.slice(
        safePage * AGENT_METRICS_PAGE_SIZE,
        (safePage + 1) * AGENT_METRICS_PAGE_SIZE,
      ),
    [filteredGroups, safePage],
  );
  const hasUnpricedCost = useMemo(() => items.some((item) => item.cost === null), [items]);
  const toggle = (key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const trend = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items)
      counts.set(item.windowStart, (counts.get(item.windowStart) ?? 0) + item.runCount);
    const entries = [...counts].sort(([left], [right]) => left.localeCompare(right));
    const maximum = Math.max(1, ...entries.map(([, count]) => count));
    return entries.map(([date, count]) => ({
      date,
      count,
      height: (count / maximum) * 100,
    }));
  }, [items]);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const from = localInputToIso(filters.from);
    const to = localInputToIso(filters.to);
    if (from === undefined || to === undefined || Date.parse(to) <= Date.parse(from)) {
      setError(adminNotice("invalidTimeRange"));
      return;
    }
    if (Date.parse(to) - Date.parse(from) > 90 * 86_400_000) {
      setError(adminNotice("timeRangeMax90Days"));
      return;
    }
    setAppliedQuery({
      from,
      to,
      ...(filters.agentDefinitionId ? { agentDefinitionId: filters.agentDefinitionId } : {}),
      ...(filters.agentRevisionId ? { agentRevisionId: filters.agentRevisionId } : {}),
      ...(filters.tenantId ? { tenantId: filters.tenantId } : {}),
      ...(filters.origin ? { origin: filters.origin } : {}),
    });
  };
  // 运行记录在所属 Agent 里看；这一行没有 Agent 时不给链接。
  const runLink = (item: AgentMetricsRowDto) => {
    if (!item.agentDefinitionId) return undefined;
    const hour = Date.parse(item.windowStart);
    const bucketEnd = hour + 3_599_999;
    const params = new URLSearchParams({
      tab: "runs",
      createdFrom: new Date(Math.max(hour, Date.parse(appliedQuery.from))).toISOString(),
      createdTo: new Date(Math.min(bucketEnd, Date.parse(appliedQuery.to))).toISOString(),
    });
    if (item.agentRevisionId) params.set("agentRevisionId", item.agentRevisionId);
    if (item.tenantId) params.set("tenantId", item.tenantId);
    params.set("origin", item.origin);
    return `${adminBasePath}agent-definitions/${encodeURIComponent(item.agentDefinitionId)}?${params}`;
  };
  return (
    <div className="operations-dashboard platform-agent-metrics">
      <section className="metric-section">
        <div className="metric-section-heading">
          <div>
            <h2 className="admin-section-title">{t("agentMetrics")}</h2>
          </div>
          <div className="panel-heading-actions">
            {groups.length > 0 && (
              <input
                type="search"
                className="admin-input metric-agent-search"
                aria-label={t("searchAgents")}
                placeholder={t("searchAgents")}
                value={agentSearch}
                onChange={(event) => {
                  setAgentSearch(event.target.value);
                  setPage(0);
                }}
              />
            )}
            {hasUnpricedCost && (
              <a className="quiet-button" href={`${adminBasePath}models`}>
                {t("configureModelPrices")}
              </a>
            )}
          </div>
        </div>
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>{t("agentVersionColumn")}</th>
                <th>{t("runCount")}</th>
                <th>{t("successRate")}</th>
                <th>{t("latencyP50")}</th>
                <th>{t("cost")}</th>
              </tr>
            </thead>
            <tbody>
              {pageGroups.map((group) => (
                <AgentGroupRows
                  key={group.key}
                  group={group}
                  expanded={expanded}
                  onToggle={toggle}
                  runLink={runLink}
                />
              ))}
              {!pageGroups.length && (
                <tr>
                  <td colSpan={5} className="empty-state">
                    {busy
                      ? t("loadingEllipsis2")
                      : error
                        ? t("noDetailsToShow")
                        : t("noMatchingRuns")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {filteredGroups.length > AGENT_METRICS_PAGE_SIZE && (
          <nav className="operations-pagination" aria-label={t("agentMetrics")}>
            <span className="operations-pagination-info">
              {t(
                "showingRangeOfTotal",
                safePage * AGENT_METRICS_PAGE_SIZE + 1,
                Math.min((safePage + 1) * AGENT_METRICS_PAGE_SIZE, filteredGroups.length),
                filteredGroups.length,
              )}
            </span>
            <div className="operations-pagination-actions">
              <button
                type="button"
                className="quiet-button"
                disabled={safePage === 0}
                onClick={() => setPage((current) => Math.max(0, current - 1))}
              >
                {t("previousPage")}
              </button>
              <span className="operations-pagination-page">
                {t("pageOfTotal", safePage + 1, totalPages)}
              </span>
              <button
                type="button"
                className="quiet-button"
                disabled={safePage >= totalPages - 1}
                onClick={() => setPage((current) => Math.min(totalPages - 1, current + 1))}
              >
                {t("nextPage")}
              </button>
            </div>
          </nav>
        )}
      </section>
      <details className="control-panel operations-detail-panel">
        <summary>{t("operationsRunDetails")}</summary>
        <form
          id="platform-metric-filters"
          className="control-form platform-metric-filters"
          onSubmit={submit}
        >
          <label>
            {t("startTime")}
            <input
              type="datetime-local"
              value={filters.from}
              onChange={(event) => setFilters({ ...filters, from: event.target.value })}
            />
          </label>
          <label>
            {t("endTime")}
            <input
              type="datetime-local"
              value={filters.to}
              onChange={(event) => setFilters({ ...filters, to: event.target.value })}
            />
          </label>
          {metricFilters(t).map(([key, label, allLabel]) => (
            <label key={key} htmlFor={`metrics-${key}`}>
              {label}
              <Select
                id={`metrics-${key}`}
                aria-label={label}
                allowClear
                showSearch={{ optionFilterProp: "label" }}
                placeholder={t === zh ? t("allOfType", label) : allLabel}
                value={filters[key] || null}
                onChange={(id: string | undefined) =>
                  setFilters({
                    ...filters,
                    [key]: id ?? "",
                    ...(key === "agentDefinitionId" ? { agentRevisionId: "" } : {}),
                  })
                }
                options={metricOptions(options, key, filters.agentDefinitionId, t)}
              />
            </label>
          ))}
          <label>
            {t("source")}
            <select
              aria-label={t("source")}
              value={filters.origin}
              onChange={(event) =>
                setFilters({ ...filters, origin: event.target.value as typeof filters.origin })
              }
            >
              <option value="">{t("productionSources")}</option>
              <option value="normal">{t("sourceUserApp")}</option>
              <option value="api">API</option>
              <option value="playground">Playground</option>
              <option value="evaluation">{t("evaluations")}</option>
            </select>
          </label>
          <button className="quiet-button" type="submit" disabled={busy}>
            {busy ? t("loadingEllipsis") : t("applyFilters")}
          </button>
        </form>
        {error && (
          <p role="alert" className="empty-state">
            {error}
          </p>
        )}
        <section className="metric-section">
          <div className="metric-section-heading">
            <div>
              <h3>{t("runTrend")}</h3>
            </div>
          </div>
          {trend.length ? (
            <figure className="metric-chart" aria-label={t("runsPerHour")}>
              <div className="metric-axis">
                <span>
                  {Math.max(...trend.map((p) => p.count))}
                  {t("runsSuffix")}
                </span>
                <span>0</span>
              </div>
              <div className="platform-metric-trend">
                {trend.map((point) => (
                  <span
                    key={point.date}
                    title={t("hourRuns", formatDate(point.date, t), point.count)}
                    style={{ height: `${point.height}%` }}
                  />
                ))}
              </div>
              <figcaption>
                <span>{formatDate(trend[0]?.date, t)}</span>
                {trend.length > 1 && <span>{formatDate(trend.at(-1)?.date, t)}</span>}
              </figcaption>
            </figure>
          ) : (
            <p className="empty-state">
              {busy ? t("loadingEllipsis2") : error ? t("noTrendToShow") : t("noRunsInPeriod")}
            </p>
          )}
        </section>
      </details>
    </div>
  );
}

function UserRow({
  user,
  busy,
  selected,
  onSelect,
  onSubmit,
}: {
  readonly user: PlatformUserSummaryDto;
  readonly busy: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onSubmit: () => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const nextStatus = user.status === "active" ? "disabled" : "active";
  const name = user.displayName.trim();
  const email = user.source === "api_mapping" ? "" : user.email.trim();
  const displayName = (name !== user.userId && name) || email || t("unknownUser");
  const detail = user.source === "api_mapping" ? t("apiMappedNoLogin") : email;
  return (
    <>
      <tr className={`user-row ${user.status}`}>
        <td>
          <div className="platform-user-identity">
            <UserAvatar userId={user.userId} displayName={displayName} className="user-avatar" />
            <span className="user-identity">
              <strong>{displayName}</strong>
              {detail && detail !== displayName && <small>{detail}</small>}
            </span>
            <CopyIdButton value={user.userId} label={t("copyUserId")} />
          </div>
        </td>
        <td>{user.conversationCount.toLocaleString(localeOf(t))}</td>
        <td>{user.runCount.toLocaleString(localeOf(t))}</td>
        <td>
          <PlatformDate value={user.lastActiveAt} empty={t("noActivityYet")} />
          <small>{t("validSessionCount", user.activeSessions)}</small>
        </td>
        <td>
          <span className={`user-status ${user.status}`}>
            {user.status === "active" ? t("normal") : t("disabled")}
          </span>
        </td>
        <td>
          <button
            type="button"
            className="admin-btn admin-btn-outline admin-btn-sm"
            disabled={busy}
            onClick={() => {
              if (user.status === "active") onSelect();
              else void onSubmit();
            }}
          >
            {selected ? t("cancel") : user.status === "active" ? t("disable") : t("restore")}
          </button>
        </td>
      </tr>
      {selected && user.status === "active" && (
        <tr>
          <td colSpan={6}>
            <form
              className="user-status-confirm"
              onSubmit={(event) => {
                event.preventDefault();
                void onSubmit();
              }}
            >
              <span>
                <strong>{nextStatus === "disabled" ? t("disableUser") : t("restoreUser")}</strong>
                <small>
                  {user.source === "api_mapping"
                    ? t("disableApiConsequence")
                    : nextStatus === "disabled"
                      ? t("disableSignInConsequence")
                      : t("restoreUserConsequence")}
                </small>
              </span>
              <button
                type="submit"
                className={nextStatus === "disabled" ? "danger-button" : "primary-button"}
                disabled={busy}
              >
                {t("confirm")}
                {nextStatus === "disabled" ? t("disable") : t("restore")}
              </button>
            </form>
          </td>
        </tr>
      )}
    </>
  );
}

function SummaryRow({
  summary,
  className,
  title,
  note,
  expanded,
  onToggle,
}: {
  readonly summary: MetricSummary;
  readonly className: string;
  readonly title: string;
  readonly note?: string;
  readonly expanded: boolean;
  readonly onToggle: (key: string) => void;
}) {
  const { t } = useAdminCopy();
  return (
    <tr className={className}>
      <td>
        <button
          type="button"
          className="metric-group-trigger"
          aria-expanded={expanded}
          onClick={() => onToggle(summary.key)}
        >
          <span className="metric-group-chevron" aria-hidden="true">
            {expanded ? <DownOutlined /> : <RightOutlined />}
          </span>
          <span className="metric-group-identity">
            <strong title={title}>{title}</strong>
            {note && <small>{note}</small>}
          </span>
        </button>
      </td>
      <td>{summary.runCount.toLocaleString(localeOf(t))}</td>
      <td>{formatRate(summary.successRate, t)}</td>
      {/* 接口只给分时段的分位数，合并不出全部运行的 P50。 */}
      <td>—</td>
      <td>
        {summary.cost === null ? "—" : `${summary.currency ?? ""} ${summary.cost.toFixed(6)}`}
      </td>
    </tr>
  );
}

function AgentGroupRows({
  group,
  expanded,
  onToggle,
  runLink,
}: {
  readonly group: AgentMetricGroup;
  readonly expanded: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  readonly runLink: (item: AgentMetricsRowDto) => string | undefined;
}) {
  const { t } = useAdminCopy();
  return (
    <>
      <SummaryRow
        summary={group}
        className="metric-group-row"
        title={group.agentName}
        note={
          group.versions.length === 1
            ? t("agentVersionRecordsCountOne")
            : t("agentVersionRecordsCount", group.versions.length)
        }
        expanded={expanded.has(group.key)}
        onToggle={onToggle}
      />
      {expanded.has(group.key) &&
        group.versions.map((version) => (
          <Fragment key={version.key}>
            <SummaryRow
              summary={version}
              className="metric-version-row"
              title={metricLabel(version.rows[0] as MetricRow, "agentRevisionId", t)}
              expanded={expanded.has(version.key)}
              onToggle={onToggle}
            />
            {expanded.has(version.key) &&
              version.rows.map((item) => (
                <MetricDetailRow
                  key={JSON.stringify([
                    item.windowStart,
                    item.tenantId,
                    item.origin,
                    item.currency,
                  ])}
                  item={item}
                  href={runLink(item)}
                />
              ))}
          </Fragment>
        ))}
    </>
  );
}

const USER_PAGE_SIZE = 20;

export function UserManagementWorkspace({
  value,
  loading,
  query,
  busy,
  onSearch,
  onStatusChange,
}: {
  readonly value: PlatformUserPageDto | undefined;
  readonly loading: boolean;
  readonly query: string;
  readonly busy: boolean;
  readonly onSearch: (query: string) => void;
  readonly onStatusChange: (userId: string, status: "active" | "disabled") => Promise<boolean>;
}) {
  const { t } = useAdminCopy();
  const [draftQuery, setDraftQuery] = useState(query);
  const [selectedUserId, setSelectedUserId] = useState<string>();
  const items = value?.items ?? [];
  const pageKey = `${query}:${value?.total ?? 0}:${items[0]?.userId ?? ""}`;
  const [pageState, setPageState] = useState({ key: pageKey, page: 0 });
  const page = pageState.key === pageKey ? pageState.page : 0;
  const setPage = (updater: (current: number) => number) =>
    setPageState((current) => ({
      key: pageKey,
      page: updater(current.key === pageKey ? current.page : 0),
    }));
  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSearch(draftQuery.trim());
  };
  const totalPages = Math.max(1, Math.ceil(items.length / USER_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageItems = items.slice(safePage * USER_PAGE_SIZE, (safePage + 1) * USER_PAGE_SIZE);
  return (
    <section className="control-panel user-management">
      <div className="user-management-heading">
        <div>
          <h2>{t("userDirectory")}</h2>
        </div>
        <span className="count">{value?.total ?? "—"}</span>
      </div>
      <form id="user-directory-search" className="user-search" onSubmit={submitSearch}>
        <input
          className="admin-input"
          aria-label={t("searchUsers")}
          value={draftQuery}
          maxLength={120}
          placeholder={t("searchUsers")}
          onChange={(event) => setDraftQuery(event.target.value)}
        />
        <button type="submit" className="quiet-button" disabled={busy}>
          {t("search")}
        </button>
        {query.length > 0 && (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setDraftQuery("");
              onSearch("");
            }}
          >
            {t("clearSearch")}
          </button>
        )}
      </form>
      {value === undefined ? (
        <p className="empty-state" role="status">
          {loading ? t("loadingUserDirectory") : t("userDirectoryError")}
        </p>
      ) : items.length === 0 ? (
        <p className="empty-state">{t("noUsersFound")}</p>
      ) : (
        <div className="user-list admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>{t("user")}</th>
                <th>{t("conversation")}</th>
                <th>{t("run")}</th>
                <th>{t("recentActivity")}</th>
                <th>{t("status")}</th>
                <th>{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((user) => (
                <UserRow
                  key={user.userId}
                  user={user}
                  busy={busy}
                  selected={selectedUserId === user.userId}
                  onSelect={() =>
                    setSelectedUserId((current) =>
                      current === user.userId ? undefined : user.userId,
                    )
                  }
                  onSubmit={async () => {
                    const saved = await onStatusChange(
                      user.userId,
                      user.status === "active" ? "disabled" : "active",
                    );
                    if (saved) setSelectedUserId(undefined);
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {items.length > USER_PAGE_SIZE && (
        <nav className="operations-pagination" aria-label={t("userDirectory")}>
          <span className="operations-pagination-info">
            {t(
              "showingRangeOfTotal",
              safePage * USER_PAGE_SIZE + 1,
              Math.min((safePage + 1) * USER_PAGE_SIZE, items.length),
              items.length,
            )}
          </span>
          <div className="operations-pagination-actions">
            <button
              type="button"
              className="quiet-button"
              disabled={safePage === 0}
              onClick={() => setPage((current) => Math.max(0, current - 1))}
            >
              {t("previousPage")}
            </button>
            <span className="operations-pagination-page">
              {t("pageOfTotal", safePage + 1, totalPages)}
            </span>
            <button
              type="button"
              className="quiet-button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((current) => Math.min(totalPages - 1, current + 1))}
            >
              {t("nextPage")}
            </button>
          </div>
        </nav>
      )}
      {value !== undefined && value.total > value.items.length && (
        <p className="boundary-note">{t("showingFirstUsers", value.items.length)}</p>
      )}
    </section>
  );
}
