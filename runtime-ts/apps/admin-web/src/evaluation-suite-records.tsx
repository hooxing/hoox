import { RightOutlined } from "@ant-design/icons";
import type { EvaluationRedesignResponse } from "@hoox/protocol";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Alert, Button, message, Spin } from "antd";
import { useState } from "react";
import { displayError } from "./admin-error-message.js";
import { AgentAvatar, formatRelativeAgentTime, VersionBadge, versionKindFor } from "./agent-ui.js";
import type {
  EvaluationRedesignAgentApiContract,
  EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import { evaluationRedesignKey } from "./evaluation-redesign-session.js";
import { baselineFirst, Score, ScoreBar, useRevokeOnDenied } from "./evaluation-view-shared.js";
import { useAdminCopy } from "./i18n/copy.js";

type SuiteAgent = EvaluationRedesignResponse<"listSuiteAgents">["data"]["items"][number];

/** 评测集的评测记录：每个跑过它的 Agent 一行。 */
export function EvaluationSuiteRecords({
  api,
  agents,
  session,
  suiteId,
  onAccessRevoked,
  onOpenAgent,
  onCompare,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: EvaluationRedesignAgentApiContract;
  readonly session: string;
  readonly suiteId: string;
  readonly onAccessRevoked: () => void;
  readonly onOpenAgent: (definitionId: string) => void;
  readonly onCompare: (definitionId: string, batchIds: readonly [string, string]) => void;
}) {
  const { t } = useAdminCopy();
  const [compareMode, setCompareMode] = useState(false);
  const [picked, setPicked] = useState<readonly SuiteAgent[]>([]);
  const definitions = useQuery({
    queryKey: evaluationRedesignKey(session, "records-agents", suiteId),
    queryFn: () => agents.listAgentDefinitions(),
    gcTime: 0,
    retry: false,
  });
  const records = useInfiniteQuery({
    queryKey: evaluationRedesignKey(session, "suite-agents", suiteId, "records"),
    queryFn: ({ pageParam }) =>
      api.listSuiteAgents(suiteId, pageParam ? { cursor: pageParam } : {}),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  useRevokeOnDenied(onAccessRevoked, records.error);
  const items = records.data?.pages.flatMap((page) => page.items) ?? [];
  const comparableCount = items.filter((item) => item.latestCompletedBatch).length;

  const togglePick = (item: SuiteAgent) => {
    if (!item.latestCompletedBatch) return;
    setPicked((current) => {
      if (current.some((pickedItem) => pickedItem.definitionId === item.definitionId)) {
        return current.filter((pickedItem) => pickedItem.definitionId !== item.definitionId);
      }
      if (current.length >= 2) {
        void message.info(t("evrPickTwo"));
        return current;
      }
      return [...current, item];
    });
  };

  function compare() {
    const [first, second] = picked
      .flatMap((item) => (item.latestCompletedBatch ? [item.latestCompletedBatch] : []))
      .sort(baselineFirst);
    if (first && second) {
      onCompare(second.target.definitionId, [first.batchId, second.batchId]);
    }
  }

  if (records.isPending) return <Spin aria-label={t("loading")} />;
  return (
    <section className="ev-card">
      {records.isError && <Alert type="error" showIcon title={displayError(records.error, t)} />}
      <div className="ev-records-head">
        {compareMode ? (
          <>
            <span className="ev-muted tnum">{t("evrPickedAgentsCount", picked.length)}</span>
            <Button size="small" type="primary" disabled={picked.length !== 2} onClick={compare}>
              {t("evrStartCompare")}
            </Button>
            <Button
              size="small"
              onClick={() => {
                setCompareMode(false);
                setPicked([]);
              }}
            >
              {t("cancel")}
            </Button>
          </>
        ) : (
          <Button
            size="small"
            disabled={comparableCount < 2}
            onClick={() => {
              setCompareMode(true);
              setPicked([]);
            }}
          >
            {t("evrCompareTwoAgents")}
          </Button>
        )}
      </div>
      {items.length === 0 && !records.isError ? (
        <p className="ev-empty">{t("evrNeverRun")}</p>
      ) : (
        <table className="ev-table">
          <thead>
            <tr>
              {compareMode && <th className="ev-col-check" aria-label={t("evrCompare")} />}
              <th>Agent</th>
              <th>{t("evrVersion")}</th>
              <th>{t("evrLatestPassed")}</th>
              <th>{t("evrRepeat")}</th>
              <th>{t("evrRanTimes")}</th>
              <th>{t("evrTime")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const latest = item.latestCompletedBatch;
              const checked = picked.some((p) => p.definitionId === item.definitionId);
              return (
                <tr
                  key={item.definitionId}
                  className={`ev-history-row${checked ? " is-selected" : ""}`}
                  onClick={() => (compareMode ? togglePick(item) : onOpenAgent(item.definitionId))}
                >
                  {compareMode && (
                    <td className="ev-col-check">
                      <input
                        type="checkbox"
                        aria-label={t("evrPick", item.displayName)}
                        disabled={!latest}
                        checked={checked}
                        onClick={(event) => event.stopPropagation()}
                        onChange={() => togglePick(item)}
                      />
                    </td>
                  )}
                  <th scope="row">
                    {compareMode ? (
                      <span className="ev-history-suite-cell">
                        <AgentAvatar name={item.displayName} size="sm" /> {item.displayName}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenAgent(item.definitionId);
                        }}
                      >
                        <AgentAvatar name={item.displayName} size="sm" /> {item.displayName}
                        <RightOutlined aria-hidden="true" />
                      </button>
                    )}
                  </th>
                  <td>
                    {latest && (
                      <VersionBadge
                        revision={latest.revision}
                        kind={versionKindFor(
                          {
                            id: latest.target.revisionId,
                            status: latest.target.revisionStatus,
                          },
                          definitions.data?.items.find(
                            (agent) => agent.definition.id === item.definitionId,
                          )?.definition.currentRevisionId,
                        )}
                      />
                    )}
                  </td>
                  <td>
                    {latest && (
                      <>
                        {latest.passedCases + latest.failedCases > 0 ? (
                          <Score
                            passed={latest.passedCases}
                            total={latest.passedCases + latest.failedCases}
                          />
                        ) : (
                          "—"
                        )}{" "}
                        <ScoreBar
                          passed={latest.passedCases}
                          failed={latest.failedCases}
                          total={latest.totalCases - (latest.scoredCases ?? 0)}
                        />
                      </>
                    )}
                  </td>
                  <td>{latest?.samples?.map((sample) => sample.passedCases).join(" / ")}</td>
                  <td>{t("evrTimes", item.batchCount)}</td>
                  <td>{latest && formatRelativeAgentTime(latest.createdAt, t)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {records.hasNextPage && (
        <Button loading={records.isFetchingNextPage} onClick={() => void records.fetchNextPage()}>
          {t("loadMore")}
        </Button>
      )}
    </section>
  );
}
