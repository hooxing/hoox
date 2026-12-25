import {
  type EvaluationImportFailure,
  type EvaluationReviewerModelOption,
  type EvaluationSuiteSummary,
  evaluationImportBatchLimit,
} from "@hoox/protocol";
import { Alert, Button, Input, Modal, Select } from "antd";
import { useEffect, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";

export interface SuiteRun {
  readonly tenantId: string;
  readonly runId: string;
}

const newSuite = "new";
const failureCopy = {
  not_found: "addRunsNotFound",
  input_unavailable: "addRunsUnreadable",
  attachments_unavailable: "addRunsUnreadable",
  prior_turns_unavailable: "addRunsUnreadable",
  input_too_long: "addRunsTooLarge",
  too_many_attachments: "addRunsTooLarge",
  prior_turns_too_long: "addRunsTooLarge",
  suite_unavailable: "addRunsSuiteArchived",
  assertion_invalid: "addRunsUnavailable",
  placeholder_unfilled: "addRunsUnavailable",
  unavailable: "addRunsUnavailable",
} as const satisfies Record<EvaluationImportFailure, string>;
/** 可能由自动带的前文引起的失败；去掉前文后再试一次。 */
const historyFailures: ReadonlySet<EvaluationImportFailure> = new Set([
  "attachments_unavailable",
  "too_many_attachments",
  "prior_turns_unavailable",
  "prior_turns_too_long",
]);
type FailureCopy = (typeof failureCopy)[EvaluationImportFailure];

interface AddResult {
  readonly suiteId?: string | undefined;
  readonly added: number;
  readonly existing: number;
  readonly partialHistory: number;
  readonly failures: readonly FailureCopy[];
}

function mostCommon(values: readonly FailureCopy[]): FailureCopy | undefined {
  const count = (value: FailureCopy) => values.filter((item) => item === value).length;
  return [...values].sort((left, right) => count(right) - count(left))[0];
}

/** 把选中的运行加入一个评测集；评分标准和前文由服务端起草。 */
export function AddRunsToSuiteModal({
  runs,
  api,
  onClose,
  onAdded,
  onOpenSuite,
}: {
  readonly runs: readonly SuiteRun[];
  readonly api: EvaluationRedesignApiContract;
  readonly onClose: () => void;
  readonly onAdded?: (() => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const [suites, setSuites] = useState<readonly EvaluationSuiteSummary[]>();
  const [reviewer, setReviewer] = useState<EvaluationReviewerModelOption>();
  const [choice, setChoice] = useState<string>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<AddResult>();

  useEffect(() => {
    let active = true;
    // 评分标准由评审模型执行，没有评审模型的评测集加入后无法运行，因此不列出。
    void Promise.all([
      api.listSuites({ limit: 100, reviewerConfigured: true }),
      api.listReviewerModels(),
    ])
      .then(([page, { models }]) => {
        if (!active) return;
        setSuites(page.items);
        setReviewer(models[0]);
        if (page.items.length === 0 && models[0]) setChoice(newSuite);
      })
      .catch((caught) => {
        if (active) setError(adminErrorMessage(caught, t));
      });
    return () => {
      active = false;
    };
  }, [api, t]);

  async function createSuite(): Promise<string> {
    const created = await api.createSuite({
      name: name.trim(),
      description: "",
      ...(reviewer ? { reviewer: { model: reviewer, rubric: t("addRunsSuiteRubric") } } : {}),
    });
    // 后续步骤失败时重试仍用这个评测集，不会再建一个。
    setSuites((current = []) => [created, ...current]);
    setChoice(created.suiteId);
    return created.suiteId;
  }

  async function add() {
    setBusy(true);
    setError(undefined);
    try {
      let suiteId = choice === newSuite ? undefined : choice;
      const statuses: string[] = [];
      const failures: FailureCopy[] = [];
      let partialHistory = 0;
      for (let start = 0; start < runs.length; start += evaluationImportBatchLimit) {
        const drafts = await api.draftImportCases({
          items: runs
            .slice(start, start + evaluationImportBatchLimit)
            .map(({ tenantId, runId }) => ({ tenantId, runId })),
          locale: localeOf(t) === "en" ? "en" : "zh",
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          omitPlaceholders: true,
        });
        const omitted = new Set<string>();
        const items = drafts.items.flatMap((item) => {
          if (item.status === "ready") {
            const { tenantId, runId, name: caseName, assertions, priorTurns } = item;
            if (item.limitations.includes("prior_turns_omitted")) omitted.add(runId);
            return [
              { tenantId, runId, name: caseName, assertions, priorTurnCount: priorTurns.length },
            ];
          }
          failures.push(failureCopy[item.reason]);
          return [];
        });
        if (items.length === 0) continue;
        suiteId ??= await createSuite();
        const imported = (await api.importSourceCases(suiteId, { items })).items;
        const retries = items.filter((item, index) => {
          const outcome = imported[index];
          return (
            item.priorTurnCount > 0 &&
            outcome?.status === "failed" &&
            historyFailures.has(outcome.reason)
          );
        });
        const retried = new Set(retries.map((item) => item.runId));
        const outcomes = imported.filter((item) => !retried.has(item.runId));
        if (retries.length > 0) {
          const withoutHistory = retries.map((item) => ({ ...item, priorTurnCount: 0 }));
          outcomes.push(...(await api.importSourceCases(suiteId, { items: withoutHistory })).items);
        }
        for (const item of outcomes) {
          if (item.status === "failed") failures.push(failureCopy[item.reason]);
          else statuses.push(item.status);
          if (item.status === "added" && (omitted.has(item.runId) || retried.has(item.runId)))
            partialHistory += 1;
        }
      }
      const added = statuses.filter((status) => status === "added").length;
      setResult({ suiteId, added, existing: statuses.length - added, partialHistory, failures });
      onAdded?.();
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setBusy(false);
    }
  }

  const suiteId = result?.suiteId;
  const reason = mostCommon(result?.failures ?? []);
  return (
    <Modal
      open
      width={420}
      title={t("screeningAddToSuite")}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={
        result ? (
          <>
            <Button onClick={onClose}>{t("close")}</Button>
            {suiteId && onOpenSuite && (
              <Button type="primary" onClick={() => onOpenSuite(suiteId)}>
                {t("addRunsOpenSuite")}
              </Button>
            )}
          </>
        ) : (
          <Button
            type="primary"
            loading={busy}
            disabled={!choice || (choice === newSuite && !name.trim())}
            onClick={() => void add()}
          >
            {t("addRunsConfirm")}
          </Button>
        )
      }
    >
      <div className="screening-drawer-stack">
        {error && <Alert type="error" showIcon title={error} />}
        {result ? (
          <p role="status">
            {[
              t("addRunsAdded", result.added),
              ...(result.partialHistory ? [t("addRunsPartialHistory", result.partialHistory)] : []),
              ...(result.existing ? [t("addRunsExisting", result.existing)] : []),
              ...(reason ? [t("addRunsFailed", result.failures.length, t(reason))] : []),
            ].join(t("addRunsSeparator"))}
          </p>
        ) : suites?.length === 0 && !reviewer ? (
          <p className="screening-form-hint">{t("addRunsNoReviewer")}</p>
        ) : (
          <>
            <Select
              aria-label={t("selectEvaluationSuite")}
              placeholder={t("selectEvaluationSuite")}
              showSearch={{ optionFilterProp: "label" }}
              virtual={false}
              loading={!suites && !error}
              disabled={busy}
              {...(choice === undefined ? {} : { value: choice })}
              onChange={setChoice}
              options={[
                ...(reviewer ? [{ value: newSuite, label: t("newEvaluationSuite") }] : []),
                ...(suites ?? []).map((suite) => ({ value: suite.suiteId, label: suite.name })),
              ]}
            />
            {choice === newSuite && (
              <Input
                aria-label={t("suiteName")}
                placeholder={t("suiteName")}
                maxLength={120}
                disabled={busy}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
