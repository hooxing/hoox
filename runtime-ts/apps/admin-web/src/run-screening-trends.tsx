import type {
  RunScreeningCategory,
  RunScreeningTrend,
  RunScreeningTrendQuery,
} from "@hoox/protocol";
import { Alert, Button, Empty, Segmented, Select, Spin } from "antd";
import { useEffect, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { type AgentOption, agentOptionLabel, historyAgentOptions } from "./agent-options.js";
import { type AdminTranslate, useAdminCopy } from "./i18n/copy.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import { screeningCategoryLabel } from "./run-screening-catalog.js";

type Version = RunScreeningTrend["versions"][number];
type Counts = Version["counts"];
type TrendMetric = "completion" | "constraints" | "facts";

const metrics = {
  completion: {
    label: "screeningTrendCompletion",
    numerator: "completed",
    denominator: "completionJudged",
  },
  constraints: {
    label: "screeningTrendViolations",
    numerator: "violations",
    denominator: "constraintsJudged",
  },
  facts: { label: "screeningTrendConflicts", numerator: "conflicts", denominator: "factsJudged" },
} as const satisfies Record<
  TrendMetric,
  { label: Parameters<AdminTranslate>[0]; numerator: keyof Counts; denominator: keyof Counts }
>;

function keyOf(version: Version) {
  return JSON.stringify([version.agentDefinitionId, version.agentRevisionId]);
}

function ratio(n: number, d: number, locale: string) {
  if (!d) return "—";
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(
    n / d,
  );
}

function CountRate({ n, d, locale }: { n: number; d: number; locale: string }) {
  return (
    <div>
      <span>{ratio(n, d, locale)}</span>
      <span className="screening-cell-meta">
        {n.toLocaleString(locale)} / {d.toLocaleString(locale)}
      </span>
    </div>
  );
}

function QualityBands({
  counts,
  t,
  locale,
}: {
  counts: readonly number[];
  t: AdminTranslate;
  locale: string;
}) {
  const total = counts.reduce((sum, n) => sum + n, 0);
  if (!total) return <span>—</span>;
  const bands = [0, 1, 2, 3, 4].map((band) => ({ band, n: counts[band] ?? 0 }));
  return (
    <div className="screening-trend-quality">
      <div className="screening-trend-quality-bar" aria-hidden="true">
        {bands.map(
          ({ n, band }) => n > 0 && <span key={band} data-band={band} style={{ flexGrow: n }} />,
        )}
      </div>
      <span className="screening-cell-meta">
        {bands.map(({ n, band }) => (
          <span key={band} title={t("screeningTrendBand", band, n)}>
            {band} · {n.toLocaleString(locale)}
          </span>
        ))}
      </span>
    </div>
  );
}

function MainCategories({
  categories,
  t,
  locale,
}: {
  categories: Version["categories"];
  t: AdminTranslate;
  locale: string;
}) {
  const sorted = (Object.entries(categories) as [RunScreeningCategory, number][]).sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );
  return sorted.length ? (
    <span className="screening-trend-categories">
      {sorted.slice(0, 3).map(([category, n]) => (
        <span key={category}>
          {screeningCategoryLabel(category, t)} · {n.toLocaleString(locale)}
        </span>
      ))}
    </span>
  ) : (
    <span>—</span>
  );
}

function DailyTrend({
  version,
  from,
  to,
  t,
  locale,
}: {
  version: Version;
  from: string;
  to: string;
  t: AdminTranslate;
  locale: string;
}) {
  const [metric, setMetric] = useState<TrendMetric>("completion");
  const [selectedDate, setSelectedDate] = useState<string>();
  const field = metrics[metric];
  const data = new Map(version.days.map((day) => [day.date, day]));
  const days = [];
  const formatter = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  for (let time = Date.parse(from); time <= Date.parse(to); time += 86_400_000) {
    const date = new Date(time).toISOString().slice(0, 10);
    const day = data.get(date);
    const n = day?.[field.numerator] ?? 0;
    const d = day?.[field.denominator] ?? 0;
    days.push({ date, label: formatter.format(time), n, d, eligible: day?.eligible ?? 0 });
  }
  const selected =
    days.find((day) => day.date === selectedDate) ??
    days.findLast((day) => day.d > 0) ??
    days.at(-1);
  return (
    <section className="screening-trend-daily" aria-label={t("screeningTrendDaily")}>
      <div className="screening-auto-row">
        <strong>{t("screeningTrendDaily")}</strong>
        <Segmented<TrendMetric>
          value={metric}
          onChange={setMetric}
          options={(Object.keys(metrics) as TrendMetric[]).map((value) => ({
            value,
            label: t(metrics[value].label),
          }))}
        />
      </div>
      {days.some((day) => day.d > 0) ? (
        <>
          <div className="screening-trend-bars">
            {days.map((day) => {
              const label = `${day.label} · ${ratio(day.n, day.d, locale)} · ${day.n} / ${day.d}`;
              return (
                <button
                  type="button"
                  key={day.date}
                  title={label}
                  aria-label={label}
                  aria-pressed={selected?.date === day.date}
                  onClick={() => setSelectedDate(day.date)}
                >
                  <span
                    aria-hidden="true"
                    data-judged={day.d > 0}
                    style={{ height: day.d ? `max(3px, ${(day.n * 100) / day.d}%)` : "2px" }}
                  />
                </button>
              );
            })}
          </div>
          <div className="screening-auto-row screening-form-hint">
            <span>{days[0]?.label}</span>
            <span>{days.at(-1)?.label}</span>
          </div>
          {selected && (
            <p className="screening-form-hint">
              {t(
                "screeningTrendDailyPoint",
                selected.label,
                ratio(selected.n, selected.d, locale),
                selected.n,
                selected.d,
                selected.eligible,
              )}
            </p>
          )}
        </>
      ) : (
        <p className="screening-form-hint">{t("screeningTrendNoJudged")}</p>
      )}
    </section>
  );
}

export function RunScreeningTrendsPanel({
  tenantId,
  api,
  agentOptions,
}: {
  tenantId: string;
  api: Pick<RunScreeningApiContract, "trends">;
  agentOptions: readonly AgentOption[];
}) {
  const { t, locale } = useAdminCopy();
  const [filters, setFilters] = useState({
    days: 30,
    agentDefinitionId: null as string | null,
    origin: null as NonNullable<RunScreeningTrendQuery["origin"]> | null,
    questionSetVersion: "full-context-v3" as NonNullable<
      RunScreeningTrendQuery["questionSetVersion"]
    >,
  });
  const [versionKey, setVersionKey] = useState<string>();
  const [data, setData] = useState<RunScreeningTrend>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;
    setData(undefined);
    setError(undefined);
    const { days, agentDefinitionId, origin, questionSetVersion } = filters;
    void api
      .trends(tenantId, {
        days,
        questionSetVersion,
        ...(agentDefinitionId ? { agentDefinitionId } : {}),
        ...(origin ? { origin } : {}),
      })
      .then((result) => {
        if (active) setData(result);
      })
      .catch((caught) => {
        if (active) setError(adminErrorMessage(caught, t));
      });
    return () => {
      active = false;
    };
  }, [api, filters, t, tenantId]);

  const versions = data?.versions ?? [];
  const selected = versions.find((item) => keyOf(item) === versionKey) ?? versions[0];
  return (
    <section className="eval-redesign-panel" aria-label={t("screeningTrendTab")}>
      <div className="eval-redesign-toolbar">
        <div className="screening-trend-filters">
          <Select<number>
            aria-label={t("screeningTrendWindow")}
            value={filters.days}
            onChange={(days) => setFilters((current) => ({ ...current, days }))}
            options={[7, 30, 90].map((value) => ({
              value,
              label: t("screeningTrendLastDays", value),
            }))}
          />
          <Select<string>
            aria-label={t("agents")}
            placeholder={t("screeningAllAgentsScope")}
            allowClear
            value={filters.agentDefinitionId}
            onChange={(agentDefinitionId) =>
              setFilters((current) => ({
                ...current,
                agentDefinitionId: agentDefinitionId ?? null,
              }))
            }
            options={historyAgentOptions(agentOptions).map((item) => ({
              value: item.id,
              label: agentOptionLabel(item, t),
            }))}
          />
          <Select<"normal" | "api">
            aria-label={t("screeningTrendOrigin")}
            allowClear
            placeholder={t("screeningTrendAllOrigins")}
            value={filters.origin}
            onChange={(origin) => setFilters((current) => ({ ...current, origin: origin ?? null }))}
            options={[
              { value: "normal", label: t("screeningTrendNormalOrigin") },
              { value: "api", label: t("screeningTrendApiOrigin") },
            ]}
          />
          <Button size="small" onClick={() => setFilters((current) => ({ ...current }))}>
            {t("refresh")}
          </Button>
          <Select<NonNullable<RunScreeningTrendQuery["questionSetVersion"]>>
            aria-label={t("screeningTrendQuestionSet")}
            value={filters.questionSetVersion}
            onChange={(questionSetVersion) =>
              setFilters((current) => ({ ...current, questionSetVersion }))
            }
            options={[
              { value: "full-context-v3", label: t("screeningTrendQuestionSetV3") },
              { value: "full-context-v2", label: t("screeningTrendQuestionSetV2") },
              { value: "full-context-v1", label: t("screeningTrendQuestionSetV1") },
            ]}
          />
        </div>
      </div>
      {error ? (
        <Alert type="error" showIcon title={error} />
      ) : !data ? (
        <div className="eval-redesign-state" aria-busy>
          <Spin />
        </div>
      ) : versions.length === 0 ? (
        <div className="eval-redesign-state">
          <Empty description={t("screeningTrendEmpty")} />
        </div>
      ) : (
        <>
          <p className="screening-trend-note screening-form-hint">{t("screeningTrendScopeNote")}</p>
          <p className="screening-trend-note screening-form-hint">
            {t("screeningTrendCompletionHelp")}
          </p>
          {data.totalVersions > versions.length && (
            <p className="screening-trend-note screening-form-hint">
              {t("screeningTrendVersionLimit", versions.length, data.totalVersions)}
            </p>
          )}
          <div className="eval-redesign-table-wrap">
            <table className="admin-table screening-trend-table">
              <thead>
                <tr>
                  <th>{t("screeningTrendVersion")}</th>
                  <th>{t("screeningTrendSamples")}</th>
                  <th>{t("screeningTrendCompletion")}</th>
                  <th>{t("screeningTrendAbstention")}</th>
                  <th>{t("screeningTrendQuality")}</th>
                  <th>{t("screeningTrendViolations")}</th>
                  <th>{t("screeningTrendConflicts")}</th>
                  <th>{t("screeningTrendCauses")}</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((version) => {
                  const { counts } = version;
                  const name =
                    version.agentName ||
                    agentOptions.find((agent) => agent.id === version.agentDefinitionId)?.name ||
                    t("agentNameUnavailable");
                  const revision = version.revision
                    ? t("screeningTrendRevision", version.revision)
                    : t("screeningTrendUnknownRevision");
                  const abstained = counts.completionApplicable - counts.completionJudged;
                  return (
                    <tr key={keyOf(version)} data-selected={version === selected}>
                      <td>
                        <button
                          className="text-button"
                          type="button"
                          onClick={() => setVersionKey(keyOf(version))}
                          aria-pressed={version === selected}
                        >
                          {name}
                          <span className="screening-cell-meta">{revision}</span>
                        </button>
                      </td>
                      <td>
                        <span>
                          {t("screeningTrendFullSamples", counts.full.toLocaleString(locale))}
                        </span>
                        <span className="screening-cell-meta">
                          {t(
                            "screeningTrendScreenedSamples",
                            counts.screened.toLocaleString(locale),
                            counts.eligible.toLocaleString(locale),
                          )}
                        </span>
                      </td>
                      <td>
                        <CountRate
                          n={counts.completed}
                          d={counts.completionJudged}
                          locale={locale}
                        />
                      </td>
                      <td>
                        <CountRate n={abstained} d={counts.completionApplicable} locale={locale} />
                      </td>
                      <td>
                        <QualityBands counts={counts.qualityBands} t={t} locale={locale} />
                      </td>
                      <td>
                        <CountRate
                          n={counts.violations}
                          d={counts.constraintsJudged}
                          locale={locale}
                        />
                      </td>
                      <td>
                        <CountRate n={counts.conflicts} d={counts.factsJudged} locale={locale} />
                      </td>
                      <td>
                        <MainCategories categories={version.categories} t={t} locale={locale} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {selected &&
            (selected.counts.full > 0 ? (
              <DailyTrend
                key={keyOf(selected)}
                version={selected}
                from={data.from}
                to={data.to}
                t={t}
                locale={locale}
              />
            ) : (
              <p className="screening-trend-note screening-form-hint">
                {t("screeningTrendNoAssessments")}
              </p>
            ))}
        </>
      )}
    </section>
  );
}
