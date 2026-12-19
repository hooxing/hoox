import type { RunScreeningCoverageSource, RunScreeningMetrics } from "@hoox/protocol";
import { Button, Space } from "antd";
import { type AdminMessageKey, useAdminCopy } from "./i18n/copy.js";

const coverageNames = {
  turn: "screeningMetricTurn",
  history: "screeningMetricHistory",
  instructions: "screeningMetricAgentInstructions",
  skills: "screeningMetricSkills",
  tools: "screeningMetricTools",
  attempts: "screeningMetricAttempts",
  feedback: "screeningMetricFeedback",
  files: "screeningMetricFiles",
} satisfies Record<RunScreeningCoverageSource, AdminMessageKey>;

const improvements = {
  replace_tool: "screeningMetricReplaceTool",
  fewer_steps: "screeningMetricFewerSteps",
  skill: "screeningMetricSkill",
  instructions: "screeningMetricInstructions",
} as const;
const outcomes = {
  deliver: "screeningMetricDeliver",
  clarify: "screeningMetricClarify",
  refuse: "screeningMetricRefuse",
  report: "screeningMetricReport",
  cancelled: "screeningMetricCancelled",
} as const;
const constraints = {
  followed: "screeningMetricFollowed",
  history: "screeningMetricHistoryViolated",
  current: "screeningMetricCurrentViolated",
  agent: "screeningMetricAgentViolated",
} as const;
const facts = {
  supported: "screeningMetricSupported",
  unsupported: "screeningMetricUnsupported",
  conflict: "screeningMetricFactConflict",
} as const;
const stages = {
  understanding: "screeningMetricUnderstanding",
  planning: "screeningMetricPlanning",
  tool: "screeningMetricTool",
  runtime: "screeningMetricRuntime",
  delivery: "screeningMetricDelivery",
} as const;

export function RunScreeningMetricsPanel({
  metrics,
  onJump,
}: {
  metrics: RunScreeningMetrics;
  onJump: (anchor: NonNullable<RunScreeningMetrics["outcomeEvidence"]>) => void;
}) {
  const { t, locale } = useAdminCopy();
  const unknown = t("screeningMetricUnknown");
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const score = (value?: { value: number }) =>
    value ? `${number.format(value.value)} / 4` : unknown;
  const rows: [AdminMessageKey, string][] = [
    [
      "screeningMetricCompleted",
      metrics.completed === undefined
        ? unknown
        : t(metrics.completed ? "screeningMetricCompletedYes" : "screeningMetricIncomplete"),
    ],
    [
      "screeningMetricExpected",
      metrics.expectedOutcome ? t(outcomes[metrics.expectedOutcome]) : unknown,
    ],
    ["screeningMetricCompleteness", score(metrics.completeness)],
    ["screeningMetricQuality", score(metrics.replyQuality)],
    [
      "screeningMetricConstraints",
      metrics.constraints ? t(constraints[metrics.constraints]) : unknown,
    ],
    ["screeningMetricFacts", metrics.facts ? t(facts[metrics.facts]) : unknown],
    ["screeningMetricEfficiency", score(metrics.toolEfficiency)],
    [
      "screeningMetricBetterPath",
      metrics.betterPath === false
        ? t("screeningMetricNoBetterPath")
        : metrics.improvement
          ? t(improvements[metrics.improvement.kind])
          : unknown,
    ],
  ];
  if (metrics.failureStage)
    rows.push(["screeningMetricFailureStage", t(stages[metrics.failureStage])]);
  return (
    <section className="screening-review-card" aria-label={t("screeningMetricsTitle")}>
      <strong>{t("screeningMetricsTitle")}</strong>
      <dl className="screening-review-grid">
        {rows.map(([key, value]) => (
          <div key={key}>
            <dt>{t(key)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Space wrap>
        {metrics.outcomeEvidence && (
          <Button
            size="small"
            onClick={() => {
              if (metrics.outcomeEvidence) onJump(metrics.outcomeEvidence);
            }}
          >
            {t("screeningJumpToEvidence")} (#{metrics.outcomeEvidence.sequence})
          </Button>
        )}
      </Space>
      {metrics.improvement && (
        <div className="screening-form-field">
          <div>
            <Button
              size="small"
              onClick={() => {
                if (metrics.improvement) onJump(metrics.improvement.evidence);
              }}
            >
              {t("screeningJumpToEvidence")} (#{metrics.improvement.evidence.sequence})
            </Button>
          </div>
        </div>
      )}
      {(["missing", "reduced"] as const).map(
        (item) =>
          metrics.coverage[item].length > 0 && (
            <p className="screening-form-hint" key={item}>
              {t(item === "missing" ? "screeningMetricMissing" : "screeningMetricReduced")} ·{" "}
              {new Intl.ListFormat(locale).format(
                metrics.coverage[item].map((source) => t(coverageNames[source])),
              )}
            </p>
          ),
      )}
    </section>
  );
}
