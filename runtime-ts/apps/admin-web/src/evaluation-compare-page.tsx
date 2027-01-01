import { FileDoneOutlined, RightOutlined, SwapOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Segmented, Spin } from "antd";
import { useState } from "react";
import { displayError } from "./admin-error-message.js";
import { formatRelativeAgentTime, VersionBadge, versionKindFor } from "./agent-ui.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  evaluationRedesignKey,
  evaluationRedesignReauthorize,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import {
  CaseDrawer,
  OutcomeTag,
  RevokedNotice,
  useBatchMatrix,
  useEvaluationView,
  useRevokeOnDenied,
  useRevokeOnDowngrade,
} from "./evaluation-view-shared.js";
import { useAdminCopy } from "./i18n/copy.js";

export interface EvaluationComparePageProps {
  readonly api: EvaluationRedesignApiContract;
  readonly suiteId: string;
  /** 基线在前。 */
  readonly batchIds: readonly [string, string];
  readonly onlineRevisionId: string | undefined;
  readonly onSwap: () => void;
  readonly onOpenBatch: (definitionId: string, batchId: string) => void;
  readonly onOpenSuite: (suiteId: string, caseId?: string) => void;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
  readonly openCase?: { readonly batchId: string; readonly caseId: string } | undefined;
  readonly onOpenCase: (next: { batchId: string; caseId: string } | undefined) => void;
}

/** 带符号的差值；四舍五入后是 0 的不带符号。 */
function signed(value: number, digits: number, unit = "") {
  const text = Math.abs(value).toFixed(digits);
  const sign = Number(text) === 0 ? "" : value > 0 ? "+" : "−";
  return `${sign}${text}${unit}`;
}

export function EvaluationComparePage(props: EvaluationComparePageProps) {
  const { session } = useEvaluationSessionIdentity(props.api);
  // 换了登录会话就整页重建，不沿用上一会话读到的内容和失权结论。
  return <SessionEvaluationComparePage key={session} {...props} />;
}

function SessionEvaluationComparePage({
  api,
  suiteId,
  batchIds,
  onlineRevisionId,
  onSwap,
  onOpenBatch,
  onOpenSuite,
  onOpenRun,
  openCase: open,
  onOpenCase: setOpen,
}: EvaluationComparePageProps) {
  const { t } = useAdminCopy();
  const view = useEvaluationView(api);
  const [filter, setFilter] = useState<"all" | "changed" | "scores" | "regressed">("all");
  const options = { gcTime: 0, staleTime: 0, retry: false } as const;
  const suite = useQuery({
    ...options,
    ...evaluationRedesignReauthorize,
    queryKey: evaluationRedesignKey(view.session, "suite", suiteId),
    enabled: !view.revoked,
    queryFn: () => api.getSuite(suiteId),
  });
  const agents = useQuery({
    ...options,
    queryKey: evaluationRedesignKey(view.session, "suite-agents", suiteId),
    enabled: !view.revoked,
    queryFn: () => api.listSuiteAgents(suiteId, { limit: 100 }),
  });
  const matrix = useBatchMatrix(
    api,
    view.session,
    suiteId,
    view.revoked ? [] : batchIds,
    batchIds[0],
  );
  const columns = batchIds.map((id) => matrix.data?.columns.find((item) => item.batchId === id));
  // 版本号只在评测历史里给出。
  const revisions = useQuery({
    ...options,
    queryKey: evaluationRedesignKey(view.session, "compare-revisions", suiteId, batchIds),
    enabled: !view.revoked && columns.every(Boolean),
    queryFn: async () => {
      const pages = await Promise.all(
        [...new Set(columns.map((column) => column?.target.definitionId as string))].map(
          (definitionId) => api.listAgentBatches({ definitionId, suiteId, limit: 100 }),
        ),
      );
      return pages.flatMap((page) => page.items);
    },
  });
  useRevokeOnDowngrade(view.revoke, suite.data?.contentAccess);
  useRevokeOnDenied(view.revoke, suite.error, agents.error, matrix.error, revisions.error);

  if (view.revoked) return <RevokedNotice />;
  const failure = matrix.error ?? suite.error;
  const [base, other] = columns;
  if (!base || !other || !suite.data) {
    return (
      <div className="ev-page">
        {failure ? (
          <Alert type="error" showIcon title={displayError(failure, t)} />
        ) : (
          <Spin aria-label={t("loading")} />
        )}
      </div>
    );
  }

  const rows = (matrix.data?.rows ?? []).map((row) => ({
    row,
    cells: batchIds.map((id) => row.cells.find((cell) => cell.batchId === id)),
  }));
  const change = (item: (typeof rows)[number]) => item.cells[1]?.change ?? "unchanged";
  // 汇总差值以后端为准；后端不给（不可比）时，升降题数和逐题差也不算。
  const passComparable = typeof other.passRateDelta === "number";
  const scoreComparable = typeof other.averageScoreDelta === "number";
  /** 原始分相减后取两位，筛选、计数和显示共用这一个值。 */
  const scoreDelta = (item: (typeof rows)[number]) => {
    const [left, right] = item.cells.map((cell) => cell?.score);
    return !scoreComparable || left === undefined || right === undefined
      ? undefined
      : Number((right - left).toFixed(2));
  };
  const changed = rows.filter((item) => change(item) !== "unchanged");
  const regressed = rows.filter((item) => change(item) === "regressed");
  const improved = rows.filter((item) => change(item) === "improved");
  const deltas = rows.map(scoreDelta);
  const raised = deltas.filter((delta) => delta !== undefined && delta > 0).length;
  const lowered = deltas.filter((delta) => delta !== undefined && delta < 0).length;
  const filtered = {
    all: rows,
    changed,
    scores: rows.filter((item) => scoreDelta(item)),
    regressed,
  };
  const shown = filtered[filter];
  const revisionNumber = (column: typeof base) =>
    revisions.data?.find((item) => item.batchId === column.batchId)?.revision;
  const badge = (column: typeof base) => {
    const revision = revisionNumber(column);
    return revision === undefined ? null : (
      <VersionBadge
        revision={revision}
        kind={versionKindFor(
          { id: column.target.revisionId, status: column.target.revisionStatus },
          onlineRevisionId,
        )}
      />
    );
  };
  const columnLabel = (column: typeof base, fallback: string) => {
    const revision = revisionNumber(column);
    return revision === undefined ? fallback : t("versionN", revision);
  };
  const revisionInfo = (column: typeof base) => {
    const sequenceNumber = revisionNumber(column);
    return sequenceNumber === undefined
      ? undefined
      : {
          revisionId: column.target.revisionId,
          definitionId: column.target.definitionId,
          status: column.target.revisionStatus,
          sequenceNumber,
        };
  };
  const agentName = (definitionId: string) =>
    agents.data?.items.find((item) => item.definitionId === definitionId)?.displayName;
  const acrossAgents = base.target.definitionId !== other.target.definitionId;
  const side = (column: typeof base) => (
    <>
      {acrossAgents && <span>{agentName(column.target.definitionId)}</span>}
      {badge(column)}
    </>
  );
  const openBatch = (column: typeof base) =>
    onOpenBatch(column.target.definitionId, column.batchId);
  const draft = [other, base].find((column) => column.target.revisionStatus === "draft");
  const passRate = (column: typeof base, label: string) => (
    <button type="button" aria-label={label} onClick={() => openBatch(column)}>
      <span className="ev-big">
        {column.passRate === null ? (
          <strong>—</strong>
        ) : (
          <>
            <strong>{Math.round(column.passRate * 100)}</strong>
            <span>%</span>
          </>
        )}
      </span>
      <small>
        {t("evalCasesOf", column.passedCases, column.passedCases + column.failedCases)} ·{" "}
        <time dateTime={column.createdAt}>{formatRelativeAgentTime(column.createdAt, t)}</time>
      </small>
    </button>
  );
  const averageScore = (column: typeof base) => (
    <span className="ev-big">
      <strong>
        {typeof column.averageScore === "number" ? column.averageScore.toFixed(2) : "—"}
      </strong>
    </span>
  );
  const drawerColumn = columns.find((column) => column?.batchId === open?.batchId);

  return (
    <div className="ev-page">
      <div className="ev-crumbs">
        <button type="button" className="ev-link-chip" onClick={() => onOpenSuite(suiteId)}>
          <span className="ev-suite-icon" aria-hidden="true">
            <FileDoneOutlined />
          </span>
          {suite.data.name} <RightOutlined />
        </button>
        {side(base)}
        <span aria-hidden="true">→</span>
        {side(other)}
        {other.suiteVersionDiffers && (
          <span className="ev-pill is-warning">{t("evrSuiteChanged")}</span>
        )}
        {other.reviewerConfigDiffers && (
          <span className="ev-pill is-warning">{t("evrReviewerChanged")}</span>
        )}
        <span className="ev-spacer" />
        <Button icon={<SwapOutlined />} onClick={onSwap}>
          {t("evrSwap")}
        </Button>
        {draft && <Button onClick={() => openBatch(draft)}>{t("evalViewDraftResult")}</Button>}
      </div>
      <div className="ev-compare">
        <section className="ev-card ev-compare-card" aria-label={t("evalPassRate")}>
          <h3>{t("evalPassRate")}</h3>
          <div className="ev-compare-values">
            {passRate(base, t("evrBase"))}
            <span aria-hidden="true">→</span>
            {passRate(other, t("evrCompare"))}
            {passComparable && (
              <p>
                <span>
                  {t("evalScoreDelta")} {signed((other.passRateDelta as number) * 100, 0, "%")}
                </span>
                <span>{t("evrImproved", improved.length)}</span>
                <span>{t("evrRegressed", regressed.length)}</span>
              </p>
            )}
          </div>
        </section>
        {[base, other].some((column) => typeof column.averageScore === "number") && (
          <section className="ev-card ev-compare-card" aria-label={t("evalAverageScore")}>
            <h3>{t("evalAverageScore")}</h3>
            <div className="ev-compare-values">
              {averageScore(base)}
              <span aria-hidden="true">→</span>
              {averageScore(other)}
              {scoreComparable && (
                <p>
                  <span>
                    {t("evalScoreDelta")} {signed(other.averageScoreDelta as number, 2)}
                  </span>
                  <span>{t("evalScoreRaised", raised)}</span>
                  <span>{t("evalScoreLowered", lowered)}</span>
                </p>
              )}
            </div>
          </section>
        )}
      </div>
      <section className="ev-card">
        <Segmented
          value={filter}
          onChange={(value) => setFilter(value as typeof filter)}
          options={[
            { value: "all", label: t("evalFilterAll") },
            { value: "changed", label: t("evalFilterPassChanged") },
            { value: "scores", label: t("evalFilterScoreChanged") },
            { value: "regressed", label: t("evrTurnedFailed") },
          ]}
        />
        <div className="ev-table-wrap">
          <table className="ev-table ev-diff-table">
            <thead>
              <tr>
                <th rowSpan={2}>{t("evrCase")}</th>
                <th colSpan={2}>{t("passed")}</th>
                <th colSpan={3} className="ev-split">
                  {t("evrScore")}
                </th>
              </tr>
              <tr>
                <th>{columnLabel(base, t("evrBase"))}</th>
                <th>{columnLabel(other, t("evrCompare"))}</th>
                <th className="ev-num ev-split">{columnLabel(base, t("evrBase"))}</th>
                <th className="ev-num">{columnLabel(other, t("evrCompare"))}</th>
                <th className="ev-num">{t("evalScoreDelta")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((item) => {
                const delta = scoreDelta(item);
                const reason = item.cells[1]?.changeReason;
                return (
                  <tr key={item.row.caseId}>
                    <th scope="row">
                      {item.row.name}
                      {reason === "passed_to_unknown" && (
                        <span className="ev-pill is-warning">{t("evaluationPassedToUnknown")}</span>
                      )}
                      {reason === "coverage_change" && (
                        <span className="ev-pill">{t("coverageChange")}</span>
                      )}
                    </th>
                    {item.cells.map((cell, index) => (
                      <td key={batchIds[index]}>
                        {cell && !cell.canOpenDetail && <OutcomeTag outcome={cell.outcome} />}
                        {cell?.canOpenDetail && (
                          <button
                            type="button"
                            onClick={() =>
                              setOpen({ batchId: cell.batchId, caseId: item.row.caseId })
                            }
                          >
                            <OutcomeTag
                              outcome={cell.outcome}
                              waitingForScript={cell.waitingForScript}
                            />
                          </button>
                        )}
                      </td>
                    ))}
                    {item.cells.map((cell, index) => (
                      <td
                        key={batchIds[index]}
                        className={index === 0 ? "ev-num ev-split" : "ev-num"}
                      >
                        {cell?.score === undefined ? "—" : cell.score.toFixed(2)}
                      </td>
                    ))}
                    <td className="ev-num ev-delta">
                      {delta === undefined ? (
                        "—"
                      ) : delta === 0 ? (
                        <span>0</span>
                      ) : (
                        <strong>{signed(delta, 2)}</strong>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      {open && drawerColumn && (
        <CaseDrawer
          api={api}
          session={view.session}
          sessionToken={view.sessionToken}
          suiteId={suiteId}
          batchId={open.batchId}
          caseIds={shown
            .filter((item) => item.cells[batchIds.indexOf(open.batchId)]?.canOpenDetail)
            .map((item) => item.row.caseId)}
          caseId={open.caseId}
          column={drawerColumn}
          agentName={agentName(drawerColumn.target.definitionId)}
          revisionInfo={revisionInfo(drawerColumn)}
          hadContentAccess={suite.data.contentAccess}
          onSelect={(caseId) => setOpen({ batchId: open.batchId, caseId })}
          onClose={() => setOpen(undefined)}
          onAccessRevoked={view.revoke}
          onOpenRun={onOpenRun}
          onEditChecks={(caseId) => onOpenSuite(suiteId, caseId)}
        />
      )}
    </div>
  );
}
