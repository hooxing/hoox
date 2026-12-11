import { Select } from "antd";
import { PlatformDate } from "./platform-page.js";
import type {
  AgentMetricsQueryDto,
  AgentMetricsRowDto,
  AdminControlOverviewDto,
  PlatformUserPageDto,
  PlatformUserSummaryDto,
} from "@hoox/protocol";
import { UserAvatar } from "@hoox/ui-theme/user-avatar";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AdminControlApiContract } from "./control-api.js";
import { formatDuration, isoToLocalInput, localInputToIso } from "./run-explorer.js";

function formatDate(value: string | undefined): string {
  if (value === undefined) return "尚无活动";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
}

function MetricCard({
  label,
  value,
  note,
  tone = "default",
}: {
  readonly label: string;
  readonly value: number | string;
  readonly note: string;
  readonly tone?: "default" | "positive" | "warning";
}) {
  return (
    <article className={`operation-metric ${tone}`}>
      <span>{label}</span>
      <strong>{typeof value === "number" ? value.toLocaleString("zh-CN") : value}</strong>
      <small>{note}</small>
    </article>
  );
}

function formatThroughput(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
}

function formatRate(value: number | null): string {
  return value === null
    ? "—"
    : `${(value * 100).toLocaleString("zh-CN", { maximumFractionDigits: 1 })}%`;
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
  return (
    <section className="control-panel control-data-unavailable">
      <span className="service-state-dot" aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        <p>{description}</p>
        {onRetry && (
          <button type="button" className="quiet-button" onClick={onRetry}>
            重试
          </button>
        )}
      </div>
    </section>
  );
}

export function OperationsDashboard({ value }: { readonly value: AdminControlOverviewDto }) {
  const stats = value.statistics;
  const usage = stats.modelUsage24h;
  return (
    <div className="operations-dashboard">
      <section className="operations-summary">
        <div>
          <h2 className="admin-section-title">平台用量</h2>
          <p>查看账号、对话和任务的使用情况。</p>
        </div>
        <div className="operations-summary-actions">
          <span>
            更新于 <PlatformDate value={stats.generatedAt} />
          </span>
        </div>
      </section>

      <section className="metric-section model-usage-section" aria-labelledby="model-usage-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 className="admin-section-title" id="model-usage-title">
                模型用量与吞吐
              </h3>
              <p>过去 24 小时已观测模型调用的聚合结果，不读取请求或响应正文。</p>
            </span>
          </div>
          <span className="metric-window">24 小时</span>
        </div>
        <div className="operation-metric-grid model-usage-grid">
          <MetricCard
            label="Tokens/s"
            value={formatThroughput(usage.outputTokensPerSecond)}
            note="输出 Token ÷ 模型生成时长"
            tone="positive"
          />
          <MetricCard
            label="缓存命中率"
            value={formatRate(usage.cacheHitRate)}
            note="缓存读取 ÷ 全部输入 Token"
          />
          <MetricCard label="输入 Token" value={usage.inputTokens} note="未缓存输入 + 缓存读取" />
          <MetricCard label="输出 Token" value={usage.outputTokens} note="模型生成总量" />
        </div>
      </section>

      <section className="metric-section" aria-labelledby="user-metrics-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 className="admin-section-title" id="user-metrics-title">
                产品账号
              </h3>
              <p>按已注册的产品账号统计，不含仅通过 API 使用的身份。</p>
            </span>
          </div>
        </div>
        <div className="operation-metric-grid">
          <MetricCard label="累计产品账号" value={stats.users.total} note="全部产品登录账号" />
          <MetricCard
            label="24h 新增"
            value={stats.users.registered24h}
            note="过去 24 小时完成注册"
            tone="positive"
          />
          <MetricCard
            label="已停用账号"
            value={stats.users.disabled}
            note="无法登录且会话已撤销"
            tone={stats.users.disabled > 0 ? "warning" : "default"}
          />
        </div>
      </section>

      <section className="metric-section" aria-labelledby="conversation-metrics-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 id="conversation-metrics-title">对话使用情况</h3>
            </span>
          </div>
        </div>
        <div className="operation-metric-grid">
          <MetricCard label="累计对话" value={stats.conversations.total} note="所有对话" />
          <MetricCard
            label="24h 新对话"
            value={stats.conversations.created24h}
            note="过去 24 小时创建"
            tone="positive"
          />
          <MetricCard
            label="24h 活跃对话"
            value={stats.conversations.active24h}
            note="过去 24 小时发生更新"
          />
          <MetricCard
            label="7 日活跃对话创建者"
            value={stats.users.active7d}
            note="按创建者去重，含 API 身份"
          />
          <MetricCard
            label="已归档对话"
            value={stats.conversations.archived}
            note="用户主动归档的对话"
          />
        </div>
      </section>

      <section className="metric-section" aria-labelledby="reliability-metrics-title">
        <div className="metric-section-heading">
          <div>
            <span>
              <h3 id="reliability-metrics-title">运行可靠性</h3>
            </span>
          </div>
        </div>
        <div className="operation-metric-grid dense">
          <MetricCard label="累计运行" value={stats.runs.total} note="所有执行记录" />
          <MetricCard
            label="排队 / 执行"
            value={stats.runs.queued + stats.runs.running}
            note={`${stats.runs.queued} 排队 · ${stats.runs.running} 执行`}
          />
          <MetricCard
            label="24h 成功"
            value={stats.runs.succeeded24h}
            note="过去 24 小时成功完成"
            tone="positive"
          />
          <MetricCard
            label="24h 失败"
            value={stats.runs.failed24h}
            note={`${stats.runs.cancelled24h} 个取消`}
            tone={stats.runs.failed24h > 0 ? "warning" : "default"}
          />
          <MetricCard
            label="待派发"
            value={stats.dispatch.pending}
            note={`${stats.dispatch.claimed} 个已认领`}
          />
          <MetricCard
            label="活跃沙箱"
            value={stats.sandboxes.active}
            note={`${stats.sandboxes.paused} 暂停 · ${stats.sandboxes.cleanupPending} 待清理`}
          />
          <MetricCard
            label="记忆积压"
            value={stats.memory.pending}
            note="等待写入 Mem0"
            tone={stats.memory.pending > 0 ? "warning" : "default"}
          />
          <MetricCard
            label="记忆失败"
            value={stats.memory.failed}
            note="需要检查 Mem0 或重试队列"
            tone={stats.memory.failed > 0 ? "warning" : "default"}
          />
          <MetricCard
            label="活跃定时任务"
            value={stats.automations.active}
            note={`过去 24 小时失败 ${stats.automations.failedOccurrences24h} 次`}
          />
          <MetricCard
            label="已发布技能"
            value={stats.skills.published}
            note={`累计安装 ${stats.skills.installed} 次`}
          />
        </div>
      </section>

      <details className="metric-definition-panel">
        <summary>统计口径</summary>
        <dl>
          <div>
            <dt>7 日活跃对话创建者</dt>
            <dd>
              统计最近 7 日发生更新的对话，按创建者去重，含 API 身份；不是已注册账号的活跃人数。
            </dd>
          </div>
          <div>
            <dt>活跃对话</dt>
            <dd>最近 24 小时更新过的对话，按对话计数。</dd>
          </div>
          <div>
            <dt>记忆积压</dt>
            <dd>写入队列处于 pending、claimed 或 submitted 的记录。</dd>
          </div>
          <div>
            <dt>统计隔离</dt>
            <dd>
              控制服务只能读取聚合视图；模型用量不含 Provider 身份、请求正文、响应正文或密钥。
            </dd>
          </div>
          <div>
            <dt>Tokens/s 与缓存率</dt>
            <dd>
              Tokens/s 使用输出 Token
              总数除以模型生成总时长；缓存率使用缓存读取除以未缓存输入与缓存读取之和。
            </dd>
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

const metricFilters = [
  ["agentDefinitionId", "Agent"],
  ["agentRevisionId", "版本"],
  ["tenantId", "空间"],
] as const;

function metricLabel(row: MetricRow, key: (typeof metricFilters)[number][0]) {
  if (key === "agentDefinitionId") return row.agentName || "未记录 Agent 名称";
  if (key === "tenantId") return row.tenantName || "未记录空间名称";
  if (row.revisionLabel) return row.revisionLabel;
  return row.revisionNumber != null ? `第 ${row.revisionNumber} 版` : "未记录版本";
}

function metricOptions(
  rows: readonly MetricRow[],
  key: (typeof metricFilters)[number][0],
  agentId: string,
) {
  const choices = new Map<string, { value: string; label: string; title: string }>();
  for (const row of rows) {
    const id = row[key];
    if (!id || choices.has(id)) continue;
    if (key === "agentRevisionId" && agentId && row.agentDefinitionId !== agentId) continue;
    const name = metricLabel(row, key);
    const label =
      key === "agentRevisionId" && !agentId
        ? `${metricLabel(row, "agentDefinitionId")} · ${name}`
        : name;
    choices.set(id, { value: id, label, title: id });
  }
  return [...choices.values()];
}

function MetricDetailRow({ item, href }: { item: MetricRow; href: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr>
        <td>
          <button
            type="button"
            className="metric-row-toggle"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <span aria-hidden="true">{open ? "▾" : "▸"}</span>
            <span>
              <strong title={item.agentDefinitionId ?? undefined}>
                {metricLabel(item, "agentDefinitionId")}
              </strong>
              <small title={item.agentRevisionId ?? undefined}>
                <span>{metricLabel(item, "agentRevisionId")}</span> ·{" "}
                <time dateTime={item.windowStart}>
                  {new Date(item.windowStart).toLocaleString("zh-CN", {
                    month: "long",
                    day: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  })}
                </time>
              </small>
            </span>
          </button>
        </td>
        <td>{item.runCount}</td>
        <td>{formatRate(item.successRate)}</td>
        <td>{formatDuration(item.latencyP50Ms ?? undefined)}</td>
        <td>
          {item.cost === null ? "未配置单价" : `${item.currency ?? ""} ${item.cost.toFixed(6)}`}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={5}>
            <dl className="metric-row-details">
              {[
                ["统计时间", formatDate(item.windowStart)],
                ["空间", metricLabel(item, "tenantId")],
                [
                  "来源",
                  item.originLabel ??
                    { normal: "工作台", api: "API", evaluation: "评测", playground: "Playground" }[
                      item.origin
                    ] ??
                    item.origin,
                ],

                [
                  "失败率 / 结果未知率",
                  [item.failureRate, item.resultUnknownRate].map(formatRate).join(" / "),
                ],
                ["工具失败率", formatRate(item.toolFailureRate)],
                [
                  "点赞 / 点踩",
                  `${item.feedbackUpCount}（${formatRate(item.feedbackUpRate)}） / ${item.feedbackDownCount}（${formatRate(item.feedbackDownRate)}）`,
                ],
                [
                  "耗时 P90 / P99",
                  [item.latencyP90Ms, item.latencyP99Ms]
                    .map((value) => formatDuration(value ?? undefined))
                    .join(" / "),
                ],
                ["平均轮次", formatThroughput(item.averageModelRounds)],
                [
                  "Token（输入 / 输出 / 缓存）",
                  [item.inputTokens, item.outputTokens, item.cacheReadTokens]
                    .map((v) => v.toLocaleString())
                    .join(" / "),
                ],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd title={label === "空间" ? item.tenantId : undefined}>{value}</dd>
                </div>
              ))}
            </dl>
            <a href={href}>查看运行</a>
          </td>
        </tr>
      )}
    </>
  );
}

export function AgentMetricsDashboard({ api }: { readonly api: AdminControlApiContract }) {
  const initialTo = new Date();
  const initialFrom = new Date(initialTo.valueOf() - 30 * 86_400_000);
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
  const [error, setError] = useState<string>();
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
          if (!query.agentDefinitionId && !query.agentRevisionId && !query.tenantId)
            setOptions(result);
        }
      } catch {
        if (requestSequence.current === sequence)
          setError("指标读取失败，请缩短时间范围或增加筛选条件后重试。");
      } finally {
        if (requestSequence.current === sequence) setBusy(false);
      }
    },
    [api],
  );
  useEffect(() => {
    void load(appliedQuery);
  }, [appliedQuery, load]);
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
  const hasUnappliedFilters =
    filters.from !== isoToLocalInput(appliedQuery.from) ||
    filters.to !== isoToLocalInput(appliedQuery.to) ||
    filters.agentDefinitionId !== (appliedQuery.agentDefinitionId ?? "") ||
    filters.agentRevisionId !== (appliedQuery.agentRevisionId ?? "") ||
    filters.tenantId !== (appliedQuery.tenantId ?? "") ||
    filters.origin !== (appliedQuery.origin ?? "");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const from = localInputToIso(filters.from);
    const to = localInputToIso(filters.to);
    if (from === undefined || to === undefined || Date.parse(to) <= Date.parse(from)) {
      setError("请输入有效的开始和结束时间，并确保结束时间晚于开始时间。");
      return;
    }
    if (Date.parse(to) - Date.parse(from) > 90 * 86_400_000) {
      setError("指标时间范围不能超过 90 天。");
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
  const runLink = (item: AgentMetricsRowDto) => {
    const hour = Date.parse(item.windowStart);
    const bucketEnd = hour + 3_599_999;
    const params = new URLSearchParams({
      createdFrom: new Date(Math.max(hour, Date.parse(appliedQuery.from))).toISOString(),
      createdTo: new Date(Math.min(bucketEnd, Date.parse(appliedQuery.to))).toISOString(),
    });
    if (item.agentDefinitionId) params.set("agentDefinitionId", item.agentDefinitionId);
    if (item.agentRevisionId) params.set("agentRevisionId", item.agentRevisionId);
    if (item.tenantId) params.set("tenantId", item.tenantId);
    params.set("origin", item.origin);
    return `${import.meta.env.BASE_URL}runs?${params.toString()}`;
  };
  return (
    <div className="operations-dashboard platform-agent-metrics">
      <section className="operations-summary">
        <div>
          <h2 className="admin-section-title">Agent 运营指标</h2>
          <p>按小时查看运行结果、延迟、轮次和成本。</p>
        </div>
      </section>
      <form
        id="platform-metric-filters"
        className="control-form platform-metric-filters"
        onSubmit={submit}
      >
        <label>
          开始时间
          <input
            type="datetime-local"
            value={filters.from}
            onChange={(event) => setFilters({ ...filters, from: event.target.value })}
          />
        </label>
        <label>
          结束时间
          <input
            type="datetime-local"
            value={filters.to}
            onChange={(event) => setFilters({ ...filters, to: event.target.value })}
          />
        </label>
        {metricFilters.map(([key, label]) => (
          <label key={key} htmlFor={`metrics-${key}`}>
            {label}
            <Select
              id={`metrics-${key}`}
              aria-label={label}
              allowClear
              showSearch={{ optionFilterProp: "label" }}
              placeholder={`全部${label}`}
              value={filters[key] || null}
              onChange={(id: string | undefined) =>
                setFilters({
                  ...filters,
                  [key]: id ?? "",
                  ...(key === "agentDefinitionId" ? { agentRevisionId: "" } : {}),
                })
              }
              options={metricOptions(options, key, filters.agentDefinitionId)}
            />
          </label>
        ))}
        <label>
          来源
          <select
            aria-label="来源"
            value={filters.origin}
            onChange={(event) =>
              setFilters({ ...filters, origin: event.target.value as typeof filters.origin })
            }
          >
            <option value="">业务来源（默认排除 Playground、评测）</option>
            <option value="normal">工作台</option>
            <option value="api">API</option>
            <option value="playground">Playground</option>
            <option value="evaluation">评测</option>
          </select>
        </label>
        <button className="quiet-button" type="submit" disabled={busy}>
          {busy ? "读取中…" : "应用筛选"}
        </button>
      </form>
      {hasUnappliedFilters && (
        <p role="status" className="muted-note">
          筛选条件已修改；点击“应用筛选”后更新结果。
        </p>
      )}
      {error && (
        <p role="alert" className="empty-state">
          {error}
        </p>
      )}
      <section className="metric-section">
        <div className="metric-section-heading">
          <div>
            <h3>运行趋势</h3>
          </div>
        </div>
        {trend.length ? (
          <figure className="metric-chart" aria-label="每小时运行次数">
            <div className="metric-axis">
              <span>{Math.max(...trend.map((p) => p.count))} 次</span>
              <span>0</span>
            </div>
            <div className="platform-metric-trend">
              {trend.map((point) => (
                <span
                  key={point.date}
                  title={`${formatDate(point.date)} · ${point.count} 次运行`}
                  style={{ height: `${point.height}%` }}
                />
              ))}
            </div>
            <figcaption>
              <span>{formatDate(trend[0]?.date)}</span>
              {trend.length > 1 && <span>{formatDate(trend.at(-1)?.date)}</span>}
            </figcaption>
          </figure>
        ) : (
          <p className="empty-state">
            {busy ? "正在读取…" : error ? "暂无可显示的趋势" : "这段时间没有运行记录"}
          </p>
        )}
      </section>
      <section className="metric-section">
        <div className="metric-section-heading">
          <div>
            <h3 className="admin-section-title">版本对比与明细</h3>
            <p>
              成功/失败/结果未知率以已结束或结果未知运行为分母；工具失败率按失败调用数/工具调用数计算。延迟为运行创建至最新执行结束（含排队）的
              P50/P90/P99；平均轮次按已记录模型生成次数计算。
            </p>
          </div>
        </div>
        <div className="table-scroll">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Agent / 版本</th>
                <th>运行次数</th>
                <th>成功率</th>
                <th>耗时 P50</th>
                <th>成本</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <MetricDetailRow
                  key={JSON.stringify([
                    item.windowStart,
                    item.agentDefinitionId,
                    item.agentRevisionId,
                    item.tenantId,
                    item.origin,
                    item.currency,
                  ])}
                  item={item}
                  href={runLink(item)}
                />
              ))}
              {!items.length && (
                <tr>
                  <td colSpan={5} className="empty-state">
                    {busy ? "正在读取…" : error ? "暂无可显示的明细" : "没有符合条件的运行记录"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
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
  const nextStatus = user.status === "active" ? "disabled" : "active";
  return (
    <>
      <tr className={`user-row ${user.status}`}>
        <td>
          <div className="platform-user-identity">
            <UserAvatar
              userId={user.userId}
              displayName={user.displayName}
              className="user-avatar"
            />
            <span className="user-identity">
              <strong>{user.displayName}</strong>
              <small>
                {user.source === "api_mapping" ? "API 映射 · 无工作台登录身份" : user.email}
              </small>
              <code>{user.userId}</code>
            </span>
          </div>
        </td>
        <td>{user.conversationCount.toLocaleString("zh-CN")}</td>
        <td>{user.runCount.toLocaleString("zh-CN")}</td>
        <td>
          <PlatformDate value={user.lastActiveAt} empty="尚无活动" />
          <small>{user.activeSessions} 个有效登录会话</small>
        </td>
        <td>
          <span className={`user-status ${user.status}`}>
            {user.status === "active" ? "正常" : "已停用"}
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
            {selected ? "取消" : user.status === "active" ? "停用" : "恢复"}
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
                <strong>{nextStatus === "disabled" ? "停用该用户" : "恢复该用户"}</strong>
                <small>
                  {user.source === "api_mapping"
                    ? "提交后将拒绝该终端用户的后续 API 请求；已接受的任务 不会取消。"
                    : nextStatus === "disabled"
                      ? "提交后将立即拒绝登录并撤销现有会话。"
                      : "提交后允许用户重新登录；旧会话不会恢复。"}
                </small>
              </span>
              <button
                type="submit"
                className={nextStatus === "disabled" ? "danger-button" : "primary-button"}
                disabled={busy}
              >
                确认{nextStatus === "disabled" ? "停用" : "恢复"}
              </button>
            </form>
          </td>
        </tr>
      )}
    </>
  );
}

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
  const [draftQuery, setDraftQuery] = useState(query);
  const [selectedUserId, setSelectedUserId] = useState<string>();
  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSearch(draftQuery.trim());
  };
  return (
    <section className="control-panel user-management">
      <div className="user-management-heading">
        <div>
          <h2>用户目录</h2>
        </div>
        <span className="count">{value?.total ?? "—"}</span>
      </div>
      <form id="user-directory-search" className="user-search" onSubmit={submitSearch}>
        <input
          className="admin-input"
          aria-label="搜索用户"
          value={draftQuery}
          maxLength={120}
          placeholder="搜索用户"
          onChange={(event) => setDraftQuery(event.target.value)}
        />
        <button type="submit" className="quiet-button" disabled={busy}>
          查询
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
            清除
          </button>
        )}
      </form>
      {value === undefined ? (
        <p className="empty-state" role="status">
          {loading ? "正在读取用户目录…" : "暂时无法读取用户目录，请刷新重试。"}
        </p>
      ) : value.items.length === 0 ? (
        <p className="empty-state">没有找到符合条件的用户。</p>
      ) : (
        <div className="user-list admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>用户</th>
                <th>对话</th>
                <th>运行</th>
                <th>最近活动</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {value.items.map((user) => (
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
      {value !== undefined && value.total > value.items.length && (
        <p className="boundary-note">
          当前显示前 {value.items.length} 位用户；请使用搜索缩小范围。
        </p>
      )}
    </section>
  );
}
