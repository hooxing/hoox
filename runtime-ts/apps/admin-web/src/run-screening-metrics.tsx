import type {
  RunScreeningAssessment,
  RunScreeningCoverageSource,
  RunScreeningMetrics,
} from "@hoox/protocol";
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
  acknowledge: "screeningMetricAcknowledge",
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
const questionNames = {
  verifiable: "screeningQuestionVerifiable",
  expected: "screeningMetricExpected",
  completed: "screeningMetricCompleted",
  completeness: "screeningMetricCompleteness",
  quality: "screeningMetricQuality",
  constraints: "screeningMetricConstraints",
  facts: "screeningMetricFacts",
  efficiency: "screeningMetricEfficiency",
  failure_stage: "screeningMetricFailureStage",
  category: "screeningReviewCategoryField",
  label: "screeningReviewLabelField",
  issue: "screeningQuestionIssue",
  outcome_evidence: "screeningOutcomeEvidence",
  evidence: "screeningQuestionCauseEvidence",
  better_path: "screeningMetricBetterPath",
  better_path_step: "screeningPathEvidence",
  better_path_kind: "screeningQuestionPathKind",
} satisfies Record<RunScreeningAssessment["questions"][number]["question"], AdminMessageKey>;

const decisionLabels = {
  accepted: "screeningDecisionAccepted",
  not_applicable: "screeningDecisionNotApplicable",
  insufficient_evidence: "screeningMetricUnknown",
  below_threshold: "screeningDecisionLowConfidence",
} satisfies Record<RunScreeningAssessment["questions"][number]["state"], AdminMessageKey>;

const fileReasons = {
  disabled: "screeningFileDisabled",
  unsupported: "screeningFileUnsupported",
  too_large: "screeningFileTooLarge",
  unavailable: "screeningFileUnavailable",
  upload_failed: "screeningFileUploadFailed",
  partial: "screeningFilePartial",
} as const;

export function RunScreeningAssessmentDetails({
  assessment,
  onJump,
}: {
  assessment: RunScreeningAssessment;
  onJump: (anchor: NonNullable<RunScreeningMetrics["outcomeEvidence"]>) => void;
}) {
  const { t, locale } = useAdminCopy();
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  return (
    <div className="screening-drawer-stack">
      {assessment.files.length > 0 && (
        <section className="screening-review-card">
          <strong>{t("screeningMetricFiles")}</strong>
          <ul>
            {assessment.files
              .map((file, index) => ({
                position: index + 1,
                ...file,
              }))
              .map((file) => (
                <li key={file.position}>
                  {t(
                    file.role === "attachment"
                      ? "screeningFileAttachment"
                      : "screeningFileDeliverable",
                    file.position,
                  )}
                  {" · "}
                  {t(
                    file.published
                      ? "screeningFilePublished"
                      : file.role === "attachment"
                        ? "screeningFileAttached"
                        : "screeningFileNotPublished",
                  )}
                  {" · "}
                  {t(
                    file.readable === undefined
                      ? "screeningFileReadUnchecked"
                      : file.readable
                        ? "screeningFileReadable"
                        : "screeningFileUnreadable",
                  )}
                  {" · "}
                  {t(file.sent ? "screeningFileSent" : "screeningFileNotSent")}
                  {file.reason && <> · {t(fileReasons[file.reason])}</>}
                </li>
              ))}
          </ul>
        </section>
      )}
      <details className="screening-review-card">
        <summary>{t("screeningQuestionDetails")}</summary>
        <dl className="screening-review-grid">
          {assessment.questions.map(({ question, state, confidence, evidence, basis }) => (
            <div key={question}>
              <dt>{t(questionNames[question])}</dt>
              <dd>
                {t(decisionLabels[state])}
                {basis ? (
                  <> · {t("screeningGreetingRule")}</>
                ) : (
                  confidence !== undefined && <> · {percent.format(confidence)}</>
                )}
                {evidence && (
                  <Button size="small" type="link" onClick={() => onJump(evidence)}>
                    {t("screeningReviewEvidence", evidence.sequence)}
                  </Button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}

export function RunScreeningMetricsPanel({
  metrics,
  assessment,
  onJump,
}: {
  metrics: RunScreeningMetrics;
  assessment?: RunScreeningAssessment | undefined;
  onJump: (anchor: NonNullable<RunScreeningMetrics["outcomeEvidence"]>) => void;
}) {
  const { t, locale } = useAdminCopy();
  const unknown = (question: RunScreeningAssessment["questions"][number]["question"]) => {
    const disposition = assessment?.questions.find((entry) => entry.question === question)?.state;
    return t(disposition ? decisionLabels[disposition] : "screeningMetricUnknown");
  };
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const score = (question: "completeness" | "quality" | "efficiency", value?: { value: number }) =>
    value ? `${number.format(value.value)} / 4` : unknown(question);
  const rows: [AdminMessageKey, string][] = [
    [
      "screeningMetricCompleted",
      metrics.completed === undefined
        ? unknown("completed")
        : t(metrics.completed ? "screeningMetricCompletedYes" : "screeningMetricIncomplete"),
    ],
    [
      "screeningMetricExpected",
      metrics.expectedOutcome ? t(outcomes[metrics.expectedOutcome]) : unknown("expected"),
    ],
    ["screeningMetricCompleteness", score("completeness", metrics.completeness)],
    ["screeningMetricQuality", score("quality", metrics.replyQuality)],
    [
      "screeningMetricConstraints",
      metrics.constraints ? t(constraints[metrics.constraints]) : unknown("constraints"),
    ],
    ["screeningMetricFacts", metrics.facts ? t(facts[metrics.facts]) : unknown("facts")],
    ["screeningMetricEfficiency", score("efficiency", metrics.toolEfficiency)],
    [
      "screeningMetricBetterPath",
      metrics.betterPath === false
        ? t("screeningMetricNoBetterPath")
        : metrics.improvement
          ? t(improvements[metrics.improvement.kind])
          : unknown("better_path"),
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
            {t("screeningOutcomeEvidence")} (#{metrics.outcomeEvidence.sequence})
          </Button>
        )}
        {metrics.factEvidence && (
          <Button
            size="small"
            onClick={() => {
              if (metrics.factEvidence) onJump(metrics.factEvidence);
            }}
          >
            {t("screeningFactsEvidence")} (#{metrics.factEvidence.sequence})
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
              {t("screeningPathEvidence")} (#{metrics.improvement.evidence.sequence})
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
