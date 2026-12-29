import {
  FileDoneOutlined,
  FileTextOutlined,
  LoadingOutlined,
  RedoOutlined,
  RightOutlined,
  StopOutlined,
} from "@ant-design/icons";
import type { EvaluationRedesignResponse } from "@hoox/protocol";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Spin } from "antd";
import { useState } from "react";
import { displayError } from "./admin-error-message.js";
import {
  AdminDropdownSelect,
  formatRelativeAgentTime,
  VersionBadge,
  versionKindFor,
} from "./agent-ui.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import {
  batchStatusLabels,
  evaluationRedesignKey,
  isBatchActive,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import type { AgentRevisionSummaryItem } from "./evaluation-revision-labels.js";
import {
  RevokedNotice,
  Score,
  ScoreBar,
  useEvaluationView,
  useRevokeOnDenied,
} from "./evaluation-view-shared.js";
import { useAdminCopy } from "./i18n/copy.js";

export type HistoryBatch = EvaluationRedesignResponse<"listAgentBatches">["data"]["items"][number];

export interface AgentEvaluationHistoryProps {
  readonly api: EvaluationRedesignApiContract;
  readonly definitionId: string;
  readonly revisions: readonly AgentRevisionSummaryItem[];
  readonly onlineRevisionId: string | undefined;
  readonly suiteId: string | undefined;
  readonly revisionId: string | undefined;
  readonly highlight: readonly string[];
  readonly onFilter: (filter: { suiteId?: string; revisionId?: string }) => void;
  readonly onOpen: (batch: HistoryBatch) => void;
  readonly onCompare: (base: HistoryBatch, other: HistoryBatch) => void;
  readonly onLaunch: () => void;
}

export function AgentEvaluationHistory(props: AgentEvaluationHistoryProps) {
  const { session } = useEvaluationSessionIdentity(props.api);
  // 换了登录会话就整页重建，不沿用上一会话读到的内容和失权结论。
  return <SessionAgentEvaluationHistory key={session} {...props} />;
}

function SessionAgentEvaluationHistory({
  api,
  definitionId,
  revisions,
  onlineRevisionId,
  suiteId,
  revisionId,
  highlight,
  onFilter,
  onOpen,
  onCompare,
  onLaunch,
}: AgentEvaluationHistoryProps) {
  const { t } = useAdminCopy();
  const view = useEvaluationView(api);
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<readonly HistoryBatch[]>([]);

  const historyKey = evaluationRedesignKey(
    view.session,
    "history",
    definitionId,
    suiteId,
    revisionId,
  );
  const history = useInfiniteQuery({
    enabled: !view.revoked,
    queryKey: historyKey,
    queryFn: ({ pageParam }) =>
      api.listAgentBatches({
        definitionId,
        ...(suiteId ? { suiteId } : {}),
        ...(revisionId ? { revisionId } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) => page.items.some((item) => isBatchActive(item.status)))
        ? 2_000
        : false,
  });
  const suites = useQuery({
    enabled: !view.revoked,
    queryKey: evaluationRedesignKey(view.session, "suite-options"),
    queryFn: () => api.listSuites({ limit: 100 }),
    gcTime: 0,
    retry: false,
  });
  const cancel = useMutation({
    mutationKey: evaluationRedesignKey(view.session, "cancel-batch"),
    mutationFn: (batch: HistoryBatch) => api.cancelBatch(batch.suiteId, batch.batchId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: historyKey }),
  });
  useRevokeOnDenied(view.revoke, history.error, suites.error, cancel.error);
  if (view.revoked) return <RevokedNotice />;

  const items = history.data?.pages.flatMap((page) => page.items) ?? [];
  const groups = new Map<string, HistoryBatch[]>();
  for (const item of [...items].sort((left, right) => right.revision - left.revision)) {
    const group = groups.get(item.target.revisionId);
    if (group) group.push(item);
    else groups.set(item.target.revisionId, [item]);
  }
  for (const group of groups.values()) {
    group.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }
  const sameSuite = picked.length === 2 && picked[0]?.suiteId === picked[1]?.suiteId;
  const toggle = (batch: HistoryBatch, on: boolean) =>
    setPicked((current) =>
      on
        ? [...current.filter((item) => item.batchId !== batch.batchId), batch].slice(-2)
        : current.filter((item) => item.batchId !== batch.batchId),
    );

  return (
    <div className="ev-page">
      <div className="ev-toolbar">
        <AdminDropdownSelect
          fullWidth={false}
          ariaLabel={t("evrSuiteFilter")}
          value={suiteId ?? ""}
          options={[
            { value: "", label: t("evrAllSuites") },
            ...(suites.data?.items ?? []).map((suite) => ({
              value: suite.suiteId,
              label: suite.name,
            })),
          ]}
          onChange={(value) =>
            onFilter({
              ...(value ? { suiteId: value } : {}),
              ...(revisionId ? { revisionId } : {}),
            })
          }
        />
        <AdminDropdownSelect
          fullWidth={false}
          ariaLabel={t("evrVersionFilter")}
          value={revisionId ?? ""}
          options={[
            { value: "", label: t("evrAllVersions") },
            ...revisions.map((revision) => ({
              value: revision.id,
              label: t("versionN", revision.revision),
            })),
          ]}
          onChange={(value) =>
            onFilter({ ...(suiteId ? { suiteId } : {}), ...(value ? { revisionId: value } : {}) })
          }
        />
        <span className="ev-spacer" />
        {picked.length === 2 && !sameSuite && (
          <span className="ev-muted" role="status">
            {t("evrCompareSameSuite")}
          </span>
        )}
        <Button
          disabled={!sameSuite}
          title={t("evrPickTwo")}
          onClick={() => {
            const [first, second] = [...picked].sort((left, right) =>
              left.createdAt.localeCompare(right.createdAt),
            );
            if (first && second) onCompare(first, second);
          }}
        >
          {t("evrCompare")}
        </Button>
        <Button type="primary" onClick={onLaunch}>
          {t("evrLaunch")}
        </Button>
      </div>

      {(history.isError || cancel.isError) && (
        <Alert
          type="error"
          showIcon
          title={displayError(history.error ?? cancel.error, t)}
          action={<Button onClick={() => void history.refetch()}>{t("retry")}</Button>}
        />
      )}
      {history.isPending && <Spin aria-label={t("loading")} />}
      {history.isSuccess && items.length === 0 && <p className="ev-empty">{t("evrNoHistory")}</p>}

      {[...groups].map(([id, batches]) => {
        const revision = revisions.find((item) => item.id === id);
        const first = batches[0] as HistoryBatch;
        return (
          <section className="ev-card" key={id} aria-label={t("versionN", first.revision)}>
            <header className="ev-group-head">
              <VersionBadge
                revision={first.revision}
                kind={versionKindFor({ id, status: first.target.revisionStatus }, onlineRevisionId)}
              />
              <span className="ev-group-notes" title={revision?.versionNotes}>
                {revision?.versionNotes && <FileTextOutlined aria-hidden="true" />}{" "}
                {revision?.versionNotes}
              </span>
              <span className="ev-pill">{t("evrTimes", batches.length)}</span>
            </header>
            {batches.map((batch) => (
              <HistoryRow
                key={batch.batchId}
                batch={batch}
                picked={picked.some((item) => item.batchId === batch.batchId)}
                highlighted={highlight.includes(batch.batchId)}
                onPick={(on) => toggle(batch, on)}
                onOpen={() => onOpen(batch)}
                onCancel={() => cancel.mutate(batch)}
                cancelling={cancel.isPending}
              />
            ))}
          </section>
        );
      })}
      {history.hasNextPage && (
        <Button loading={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
          {t("loadMore")}
        </Button>
      )}
    </div>
  );
}

function HistoryRow({
  batch,
  picked,
  highlighted,
  onPick,
  onOpen,
  onCancel,
  cancelling,
}: {
  readonly batch: HistoryBatch;
  readonly picked: boolean;
  readonly highlighted: boolean;
  readonly onPick: (on: boolean) => void;
  readonly onOpen: () => void;
  readonly onCancel: () => void;
  readonly cancelling: boolean;
}) {
  const { t } = useAdminCopy();
  const sample = batch.samples?.findIndex((item) => item.batchId === batch.batchId);
  const done = batch.passedCases + batch.failedCases + batch.unknownCases;
  return (
    <div className={`ev-row${highlighted ? " is-highlighted" : ""}`}>
      <Checkbox
        checked={picked}
        aria-label={t("evrPick", batch.suiteName)}
        onChange={(event) => onPick(event.target.checked)}
      />
      <button type="button" className="ev-row-main" onClick={onOpen}>
        <span className="ev-suite-icon" aria-hidden="true">
          <FileDoneOutlined />
        </span>
        <span className="ev-row-name" title={batch.suiteName}>
          {batch.suiteName}
        </span>
        {batch.samples && sample !== undefined && (
          <span className="ev-pill" title={t("evrRepeat")}>
            <RedoOutlined aria-hidden="true" /> {sample + 1}/{batch.samples.length}
          </span>
        )}
        <Score passed={batch.passedCases} total={batch.totalCases} />
        <ScoreBar passed={batch.passedCases} failed={batch.failedCases} total={batch.totalCases} />
        <span className="ev-row-status">
          {isBatchActive(batch.status) ? (
            <>
              <LoadingOutlined aria-hidden="true" /> {batchStatusLabels(t)[batch.status]} {done}/
              {batch.totalCases}
            </>
          ) : batch.status !== "completed" ? (
            <span className="ev-pill">{batchStatusLabels(t)[batch.status]}</span>
          ) : batch.unknownCases > 0 ? (
            <span className="ev-pill">{t("evrUnknownCount", batch.unknownCases)}</span>
          ) : null}
        </span>
        <time className="ev-row-time" dateTime={batch.createdAt}>
          {formatRelativeAgentTime(batch.createdAt, t)}
        </time>
        <RightOutlined aria-hidden="true" />
      </button>
      <span className="ev-row-action">
        {batch.canCancel && (
          <Button
            size="small"
            type="text"
            icon={<StopOutlined />}
            aria-label={t("evrCancelRun", batch.suiteName)}
            disabled={cancelling}
            onClick={onCancel}
          />
        )}
      </span>
    </div>
  );
}
