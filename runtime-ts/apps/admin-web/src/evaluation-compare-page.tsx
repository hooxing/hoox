import {
  ArrowRightOutlined,
  FileDoneOutlined,
  RightOutlined,
  SwapOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Segmented, Spin } from "antd";
import { useState } from "react";
import { displayError } from "./admin-error-message.js";
import { AgentAvatar, formatRelativeAgentTime, VersionBadge, versionKindFor } from "./agent-ui.js";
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
  ScoreBar,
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
  readonly onOpenSuite: (suiteId: string) => void;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
  readonly openCase?: { readonly batchId: string; readonly caseId: string } | undefined;
  readonly onOpenCase: (next: { batchId: string; caseId: string } | undefined) => void;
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
  const [filter, setFilter] = useState<"all" | "changed" | "regressed">("all");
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
  const changed = rows.filter((item) => change(item) !== "unchanged");
  const regressed = rows.filter((item) => change(item) === "regressed");
  const improved = rows.filter((item) => change(item) === "improved");
  const shown = filter === "all" ? rows : filter === "changed" ? changed : regressed;
  const badge = (column: typeof base) => {
    const revision = revisions.data?.find((item) => item.batchId === column.batchId)?.revision;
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
  const revisionInfo = (column: typeof base) => {
    const sequenceNumber = revisions.data?.find(
      (item) => item.batchId === column.batchId,
    )?.revision;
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
  const names = [...new Set([base, other].map((c) => agentName(c.target.definitionId)))];
  const card = (column: typeof base, label: string) => (
    <section className="ev-card ev-compare-card" aria-label={label}>
      <button type="button" onClick={() => onOpenBatch(column.target.definitionId, column.batchId)}>
        <span className="ev-compare-head">
          <span className="ev-pill">{label}</span> {badge(column)}
          <RightOutlined aria-hidden="true" />
        </span>
        <span className="ev-big">
          <strong>{column.passedCases}</strong>
          <span>/ {t("evrCases", column.totalCases)}</span>
        </span>
        <ScoreBar
          passed={column.passedCases}
          failed={column.failedCases}
          total={column.totalCases}
        />
        <time dateTime={column.createdAt}>{formatRelativeAgentTime(column.createdAt, t)}</time>
      </button>
    </section>
  );
  const drawerColumn = columns.find((column) => column?.batchId === open?.batchId);

  return (
    <div className="ev-page">
      <div className="ev-crumbs">
        {badge(base)}
        <ArrowRightOutlined aria-hidden="true" />
        {badge(other)}
      </div>
      <div className="ev-crumbs">
        <button type="button" className="ev-link-chip" onClick={() => onOpenSuite(suiteId)}>
          <span className="ev-suite-icon" aria-hidden="true">
            <FileDoneOutlined />
          </span>
          {suite.data.name} <RightOutlined />
        </button>
        {names.map(
          (name) =>
            name && (
              <span className="ev-pill" key={name}>
                <AgentAvatar name={name} size="sm" /> {name}
              </span>
            ),
        )}
        {other.suiteVersionDiffers && (
          <span className="ev-pill is-warning">{t("evrSuiteChanged")}</span>
        )}
        {other.reviewerConfigDiffers && (
          <span className="ev-pill is-warning">{t("evrReviewerChanged")}</span>
        )}
      </div>
      <div className="ev-compare">
        {card(base, t("evrBase"))}
        <div className="ev-compare-middle">
          <span className="ev-tag is-passed">▲ {t("evrImproved", improved.length)}</span>
          <span className="ev-tag is-failed">▼ {t("evrRegressed", regressed.length)}</span>
          <Button icon={<SwapOutlined />} onClick={onSwap}>
            {t("evrSwap")}
          </Button>
        </div>
        {card(other, t("evrCompare"))}
      </div>
      <section className="ev-card">
        <Segmented
          value={filter}
          onChange={(value) => setFilter(value as typeof filter)}
          options={[
            { value: "all", label: t("evrAll", rows.length) },
            { value: "changed", label: t("evrOnlyChanged", changed.length) },
            { value: "regressed", label: t("evrOnlyRegressed", regressed.length) },
          ]}
        />
        <table className="ev-table">
          <thead>
            <tr>
              <th>{t("evrCase")}</th>
              <th>{badge(base) ?? t("evrBase")}</th>
              <th>{badge(other) ?? t("evrCompare")}</th>
              <th>{t("evrChange")}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <tr key={item.row.caseId}>
                <th scope="row">{item.row.name}</th>
                {item.cells.map((cell, index) => (
                  <td key={batchIds[index]}>
                    {cell && !cell.canOpenDetail && <OutcomeTag outcome={cell.outcome} />}
                    {cell?.canOpenDetail && (
                      <button
                        type="button"
                        onClick={() => setOpen({ batchId: cell.batchId, caseId: item.row.caseId })}
                      >
                        <OutcomeTag
                          outcome={cell.outcome}
                          waitingForScript={cell.waitingForScript}
                        />
                        <RightOutlined aria-hidden="true" />
                      </button>
                    )}
                  </td>
                ))}
                <td>
                  {change(item) === "improved" && (
                    <span className="ev-tag is-passed">▲ {t("evrBetter")}</span>
                  )}
                  {change(item) === "regressed" && (
                    <span className="ev-tag is-failed">▼ {t("evrWorse")}</span>
                  )}
                  {item.cells[1]?.changeReason === "passed_to_unknown" ? (
                    <span className="ev-pill is-warning">{t("evaluationPassedToUnknown")}</span>
                  ) : item.cells[1]?.changeReason === "coverage_change" ? (
                    <span className="ev-pill">{t("coverageChange")}</span>
                  ) : (
                    change(item) === "changed" && <span className="ev-pill">{t("evrChanged")}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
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
        />
      )}
    </div>
  );
}
