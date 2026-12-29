import { RightOutlined } from "@ant-design/icons";
import type { EvaluationRedesignResponse } from "@hoox/protocol";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Spin } from "antd";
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
      <div className="ev-toolbar">
        <span className="ev-muted">{t("evrPickTwo")}</span>
        <span className="ev-spacer" />
        <Button disabled={picked.length !== 2} onClick={compare}>
          {t("evrCompare")}
        </Button>
      </div>
      {items.length === 0 && !records.isError ? (
        <p className="ev-empty">{t("evrNeverRun")}</p>
      ) : (
        <table className="ev-table">
          <thead>
            <tr>
              <th aria-label={t("evrCompare")} />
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
              return (
                <tr key={item.definitionId}>
                  <td>
                    <Checkbox
                      aria-label={t("evrPick", item.displayName)}
                      disabled={!latest}
                      checked={picked.some((p) => p.definitionId === item.definitionId)}
                      onChange={(event) =>
                        setPicked((current) =>
                          event.target.checked
                            ? [...current, item].slice(-2)
                            : current.filter((p) => p.definitionId !== item.definitionId),
                        )
                      }
                    />
                  </td>
                  <th scope="row">
                    <button type="button" onClick={() => onOpenAgent(item.definitionId)}>
                      <AgentAvatar name={item.displayName} size="sm" /> {item.displayName}
                      <RightOutlined aria-hidden="true" />
                    </button>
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
                        <Score passed={latest.passedCases} total={latest.totalCases} />{" "}
                        <ScoreBar
                          passed={latest.passedCases}
                          failed={latest.failedCases}
                          total={latest.totalCases}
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
