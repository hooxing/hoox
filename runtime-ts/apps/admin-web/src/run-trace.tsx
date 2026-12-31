import { EllipsisOutlined, LeftOutlined } from "@ant-design/icons";
import { Alert, Button, Popover, Select } from "antd";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AddRunsToSuiteModal } from "./add-runs-to-suite-modal.js";
import { operationDetail } from "./admin-error-message.js";
import { AdminApiError } from "./api.js";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { type AdminTranslate, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { apiErrorNotice, useAdminNotice } from "./i18n/notice.js";
import { Identifier } from "./identifier.js";
import { isSecretLikeProviderKey } from "./model-config-helpers.js";
import { MODEL_FAILURE_LABELS } from "./model-failure-labels.js";
import { PlaygroundArtifacts } from "./playground-artifacts.js";
import { computeRunUsageMetrics, runOriginLabel, runStatusLabel } from "./run-explorer.js";
import type {
  RunDetailDto,
  RunExplorerApiContract,
  RunTimelineRecordDto,
} from "./run-explorer-api.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import {
  isIssueCategory,
  screeningCategoryLabel,
  screeningSubLabel,
} from "./run-screening-catalog.js";
import { RunScreeningEvidenceDrawer } from "./run-screening-evidence-drawer.js";
import {
  defaultStepId,
  evidenceStepId,
  finalReply,
  isActiveRun,
  loadTraceEvents,
  projectTrace,
  stepsFromTimeline,
  stepsFromTrajectory,
  type TraceEvents,
} from "./run-trace-data.js";
import { TraceList, TracePane, TraceTrack, traceDuration } from "./run-trace-view.js";
import { runUserName } from "./workspace-label.js";

const refreshMs = 2_000;

function eventSummary(
  record: RunTimelineRecordDto,
  contentAccess: boolean,
  t: AdminTranslate,
): string {
  if (t === zh) return record.summary;
  // 只有结构时接口给的是中文占位摘要，按类型换成界面文字。
  if (!contentAccess) {
    if (record.kind === "assistant") return t("reply");
    if (record.kind === "reasoning") return t("reasoning");
    if (record.kind === "waiting") return t("waitingForAnswer");
  }
  if (record.kind === "assistant" || record.kind === "reasoning" || record.kind === "waiting")
    return record.summary;
  if (record.event === "todo.updated") return t("noticeChecklistUpdated");
  if (record.event === "queue.updated") return t("noticeQueueUpdated");
  if (record.kind === "error" || record.event === "runtime.notice") {
    const code = typeof record.detail?.code === "string" ? record.detail.code : undefined;
    return operationDetail(record.summary, code, t);
  }
  return t("noticeRunActivity");
}

const copyText = (text: string) => {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
};

function personText(name: string | undefined, email: string | undefined): string | undefined {
  const shown = name?.trim();
  if (!shown || shown === email) return email ?? shown;
  return email ? `${shown} · ${email}` : shown;
}

/** 单调时间的起点在事件缺失时未知，只按已读到的 Session 分别投影。 */
interface Trace extends TraceEvents {
  readonly projected: ReturnType<typeof projectTrace>;
}

/**
 * 一次运行的轨迹。不依赖所在页面；`embedded` 用在试跑侧栏，只留状态、轨迹和产物。
 * 持有正文权限的管理员自动读取正文并静默写审计；正文仅保存在组件状态中，切换 Attempt 或离开即丢弃。
 */
export function RunTrace({
  api,
  agentApi,
  modelProviderApi,
  screeningApi,
  evaluationApi,
  tenantId,
  runId,
  onBack,
  backLabel,
  onOpenAgent,
  onOpenSuite,
  onOpenSandboxes,
  onOpenSkills,
  embedded = false,
  onOpenFullRun,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi?: Partial<AgentDefinitionApiContract> | undefined;
  readonly modelProviderApi?:
    | Partial<Pick<AdminControlApiContract, "listModelProviders">>
    | undefined;
  readonly screeningApi?: RunScreeningApiContract | undefined;
  readonly evaluationApi?: EvaluationRedesignApiContract | undefined;
  readonly tenantId: string;
  readonly runId: string;
  readonly onBack?: () => void;
  readonly backLabel?: string | undefined;
  readonly onOpenAgent?: ((definitionId: string, revisionId?: string) => void) | undefined;
  readonly onOpenSuite?: ((suiteId: string) => void) | undefined;
  readonly onOpenSandboxes?: (() => void) | undefined;
  readonly onOpenSkills?: (() => void) | undefined;
  readonly embedded?: boolean;
  readonly onOpenFullRun?: (() => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const titleId = useId();
  const [attemptId, setAttemptId] = useState<string>();
  const [detail, setDetail] = useState<RunDetailDto>();
  const [trace, setTrace] = useState<Trace>();
  const [progress, setProgress] = useState<{ events: number; bytes: number }>();
  const [traceFailed, setTraceFailed] = useState(false);
  const [error, setError] = useAdminNotice();
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [jumps, setJumps] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  /** 证据在另一次尝试里：切过去读完后再定位。 */
  const [pendingEvidence, setPendingEvidence] = useState<string>();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [suiteOpen, setSuiteOpen] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [agent, setAgent] = useState<{
    name?: string | undefined;
    revision?: number | undefined;
    status?: string | undefined;
    notes?: string | undefined;
  }>({});
  const [providerNames, setProviderNames] = useState<ReadonlyMap<string, string>>();
  const shownKey = useRef("");
  const followed = useRef<string>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload 只用于手动重读，不重新受理 Run。
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let loaded: TraceEvents | undefined;
    let shownAttempt: string | undefined;
    let following = false;
    const key = JSON.stringify([tenantId, runId, attemptId]);
    if (shownKey.current !== key) {
      shownKey.current = key;
      followed.current = undefined;
      setDetail(undefined);
      setTrace(undefined);
      setSelected(undefined);
    }
    setError(undefined);
    setTraceFailed(false);
    async function read() {
      try {
        const next = await api.getRun(tenantId, runId, attemptId);
        if (cancelled) return;
        // 默认看最新尝试时，重试会换一次尝试：旧的事件和游标都不能接着用。
        if (shownAttempt !== undefined && shownAttempt !== next.attemptId) {
          loaded = undefined;
          followed.current = undefined;
          setTrace(undefined);
          setSelected(undefined);
          setTraceFailed(false);
        }
        shownAttempt = next.attemptId;
        setDetail(next);
        setError(undefined);
        following = isActiveRun(next.run.status);
        if (!next.contentAccess) {
          loaded = undefined;
          setTrace(undefined);
        } else if (api.readTrajectory && next.attemptId !== undefined) {
          try {
            const events = await loadTraceEvents(
              api.readTrajectory.bind(api),
              tenantId,
              runId,
              next.attemptId,
              {
                // 结束后整份重读一次，补上迟到写入、排在游标之前的事件。
                previous: following ? loaded : undefined,
                stopped: () => cancelled,
                onProgress: (count, bytes) => {
                  if (!cancelled && !loaded) setProgress({ events: count, bytes });
                },
              },
            );
            if (cancelled) return;
            loaded = events;
            setTrace({ ...events, projected: projectTrace(events.events) });
            setTraceFailed(false);
          } catch {
            if (cancelled) return;
            setTraceFailed(true);
          }
          setProgress(undefined);
        }
        if (following) timer = setTimeout(() => void read(), refreshMs);
      } catch (reason) {
        if (cancelled) return;
        setError(apiErrorNotice(reason));
        // 不能再看时丢掉已读内容；一时的失败留着内容，下一轮照常再取。
        if (reason instanceof AdminApiError && [401, 403, 404].includes(reason.status)) {
          setDetail(undefined);
          setTrace(undefined);
        } else if (following) {
          timer = setTimeout(() => void read(), refreshMs);
        }
      }
    }
    void read();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, tenantId, runId, attemptId, reload]);

  const run = detail?.run;
  const definitionId = run?.agentDefinitionId;
  const revisionId = run?.agentRevisionId;
  const needsRevision =
    run !== undefined && (run.agentRevisionNumber === undefined || !run.agentDisplayName);
  // 后端没有直出版本号时，回查版本列表换成可读名称。
  useEffect(() => {
    let live = true;
    setAgent({});
    if (!needsRevision || !definitionId || !agentApi?.listAgentRevisions) return;
    void agentApi
      .listAgentRevisions(definitionId)
      .then((history) => {
        const match = history.items.find((item) => item.id === revisionId);
        if (live)
          setAgent({
            name: match?.displayName ?? history.items[0]?.displayName,
            revision: match?.revision,
            status: match?.status,
            notes: match?.versionNotes,
          });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [agentApi, definitionId, revisionId, needsRevision]);

  useEffect(() => {
    const listModelProviders = modelProviderApi?.listModelProviders;
    if (typeof listModelProviders !== "function") {
      setProviderNames(undefined);
      return;
    }
    let live = true;
    void listModelProviders
      .call(modelProviderApi)
      .then((revisions) => {
        if (!live) return;
        const map = new Map<string, string>();
        const latestRev = new Map<string, number>();
        for (const rev of revisions) {
          const { providerKey, displayName } = rev.configuration;
          const trimmed = displayName.trim();
          if (!providerKey || !trimmed || isSecretLikeProviderKey(providerKey)) continue;
          const prev = latestRev.get(providerKey);
          if (prev === undefined || rev.revision >= prev) {
            latestRev.set(providerKey, rev.revision);
            map.set(providerKey, trimmed);
          }
        }
        setProviderNames(map);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [modelProviderApi]);

  const active = run !== undefined && isActiveRun(run.status);
  const full = trace !== undefined && trace.projected.records.length > 0;
  const steps = useMemo(() => {
    if (!detail) return [];
    if (full) {
      const { status, userInput } = detail.run;
      return stepsFromTrajectory(
        trace.projected.records,
        isActiveRun(status),
        userInput,
        providerNames,
      );
    }
    return stepsFromTimeline(detail, (record) => eventSummary(record, detail.contentAccess, t));
  }, [detail, trace, full, providerNames, t]);
  const loading = progress !== undefined && !trace;
  const shownSteps = loading ? [] : steps;

  const current =
    selected && shownSteps.some((step) => step.id === selected)
      ? selected
      : defaultStepId(shownSteps, run?.status ?? "");
  if (!selected) followed.current = current;
  const step = shownSteps.find((item) => item.id === current);
  const select = (id: string) => setSelected(id);
  const jump = (id: string) => {
    setSelected(id);
    followed.current = id;
    setJumps((value) => value + 1);
  };
  /** 用户开始看某处后固定选中，刷新不再跟着最新一步走。 */
  const hold = () => setSelected((value) => value ?? current);

  const screening = run?.screening;
  const evidence = screening?.evidence;
  const evidenceStep =
    detail && evidence && evidence.attemptId === detail.attemptId
      ? evidenceStepId(detail, shownSteps, evidence.sequence)
      : undefined;
  const finished = run !== undefined && ["succeeded", "failed", "cancelled"].includes(run.status);
  const metrics = run && computeRunUsageMetrics(run.usage);
  const duration = run?.durationMs ?? 0;
  const errorStep = steps.findLast((item) => item.isError);
  const failure = run?.attempts.find((item) => item.attemptId === detail?.attemptId)?.modelFailure;
  const revisionNumber = run?.agentRevisionNumber ?? agent.revision;
  const revisionStatus = run?.agentRevisionStatus ?? agent.status;
  const notes = (run?.agentRevisionNotes ?? agent.notes)?.trim();
  const agentName = run?.agentDisplayName ?? agent.name ?? definitionId ?? t("notRecorded");
  const title = run?.userInput || run?.threadTitle || t("runDetails");
  const initiator = run && personText(runUserName(run, t), run.userEmail);
  const creator =
    run && personText(run.conversationCreatorDisplayName, run.conversationCreatorEmail);
  const artifacts =
    detail?.contentAccess &&
    run &&
    finished &&
    (run.origin === "playground" || run.origin === "evaluation") ? (
      <PlaygroundArtifacts key={`${tenantId}/${runId}`} tenantId={tenantId} runId={runId} />
    ) : null;

  const waitingRecord = detail?.timeline.records.findLast((record) => record.kind === "waiting");
  const waiting =
    run?.status === "waiting" && waitingRecord
      ? eventSummary(waitingRecord, detail?.contentAccess === true, t)
      : undefined;

  const traceSettled =
    trace !== undefined || traceFailed || !detail?.contentAccess || !api.readTrajectory;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在目标尝试读完时定位一次。
  useEffect(() => {
    if (!pendingEvidence || detail?.attemptId !== pendingEvidence || !traceSettled) return;
    setPendingEvidence(undefined);
    if (evidenceStep) jump(evidenceStep);
    else setDrawerOpen(true);
  }, [pendingEvidence, detail?.attemptId, traceSettled]);
  const count = (kind: string) => steps.filter((item) => item.kind === kind).length;
  const errorCount = steps.filter((item) => item.isError).length;
  const footer = !run
    ? ""
    : run.status === "cancelled"
      ? t("runStoppedNotice")
      : active
        ? (waiting ?? runStatusLabel(run.status, t))
        : [
            t(
              run.status === "failed" ? "runExecutionError" : "traceFinished",
              runStatusLabel(run.status, t),
            ),
            traceDuration(run.durationMs, t),
            t("traceTotals", count("model"), count("tool")),
            errorCount ? t("traceErrors", errorCount) : "",
          ]
            .filter(Boolean)
            .join(" · ");

  const failureReason =
    failure &&
    t(
      "modelFailureReason",
      [
        t(MODEL_FAILURE_LABELS[failure.category]),
        failure.httpStatus === undefined ? undefined : `HTTP ${failure.httpStatus}`,
        failure.providerCode,
        failure.providerMessage,
      ]
        .filter((part) => part !== undefined)
        .join(" · "),
    );
  const errorDetail = (errorStep?.errorCode || failureReason) && (
    <div className="trace-failure">
      {errorStep?.errorCode && (
        <>
          <code>{errorStep.errorCode}</code>
          <button
            type="button"
            className="text-button"
            onClick={() => copyText(errorStep.errorCode ?? "")}
          >
            {t("copyErrorCode")}
          </button>
        </>
      )}
      {failureReason && <span>{failureReason}</span>}
    </div>
  );

  function launchScreening() {
    if (!screeningApi || !run) return;
    const at = Date.parse(run.createdAt);
    // 数据库时间精确到微秒，窗口向两侧各扩 1 秒；记录仍由 runIds 精确限定。
    void screeningApi
      .launch({
        tenantId,
        createdFrom: new Date(at - 1_000).toISOString(),
        createdTo: new Date(at + 1_000).toISOString(),
        runIds: [runId],
      })
      .then(() => {
        setNotice(t("screeningSingleQueued"));
        setReload((value) => value + 1);
      })
      .catch((reason) => setError(apiErrorNotice(reason)));
  }

  const action = (label: string, onClick: () => void) => (
    <button
      type="button"
      key={label}
      onClick={() => {
        setMenuOpen(false);
        onClick();
      }}
    >
      {label}
    </button>
  );

  const menu = run && metrics && (
    <div className="trace-menu">
      <div className="trace-menu-actions">
        {screeningApi &&
          screening &&
          action(t("screeningReviewCategory"), () => setDrawerOpen(true))}
        {evidence &&
          action(`${t("screeningJumpToEvidence")} (#${evidence.sequence})`, () => {
            if (evidenceStep) jump(evidenceStep);
            else if (evidence.attemptId !== detail?.attemptId) {
              setPendingEvidence(evidence.attemptId);
              setAttemptId(evidence.attemptId);
            } else setDrawerOpen(true);
          })}
        {screeningApi &&
          !screening &&
          finished &&
          (run.origin === "normal" || run.origin === "api") &&
          action(t("screeningSingleRun"), launchScreening)}
        {action(t("copyId"), () => copyText(runId))}
        {detail?.contentAccess &&
          run.userInput &&
          action(t("traceCopyConversation"), () =>
            copyText(`${run.userInput}\n\n${finalReply(steps)?.reply ?? ""}`.trim()),
          )}
      </div>
      <h4>{t("traceUsage")}</h4>
      <dl>
        <dt>{t("callCountModelTool")}</dt>
        <dd>
          {run.modelCalls} / {run.toolCalls}
          {run.failedToolCalls > 0 && ` · ${t("failedToolCalls", run.failedToolCalls)}`}
        </dd>
        <dt>{t("tokensTotalInOut")}</dt>
        <dd>
          {metrics.totalTokens.toLocaleString(localeOf(t))}（
          {metrics.totalInputTokens.toLocaleString(localeOf(t))} /{" "}
          {run.usage.outputTokens.toLocaleString(localeOf(t))}）
        </dd>
        <dt>{t("cacheHitRate")}</dt>
        <dd>
          {metrics.cacheHitRate === null
            ? "—"
            : `${Number((metrics.cacheHitRate * 100).toFixed(1))}%`}
        </dd>
        {metrics.outputTokensPerSecond !== null && (
          <>
            <dt>{t("generationSpeed", "")}</dt>
            <dd>{metrics.outputTokensPerSecond.toFixed(1)} tok/s</dd>
          </>
        )}
      </dl>
      <h4>{t("attributionAndContext")}</h4>
      <dl>
        <dt>{t("ownerAgent")}</dt>
        <dd>
          {definitionId && onOpenAgent ? (
            <button type="button" className="text-button" onClick={() => onOpenAgent(definitionId)}>
              {agentName} ↗
            </button>
          ) : (
            agentName
          )}
        </dd>
        <dt>{t("executedVersion")}</dt>
        <dd>
          {(() => {
            const label =
              revisionNumber === undefined
                ? (revisionId ?? t("notRecorded"))
                : t("versionWithSuffix", revisionNumber, notes ? ` · ${notes}` : "");
            return definitionId && revisionId && onOpenAgent ? (
              <button
                type="button"
                className="text-button"
                onClick={() => onOpenAgent(definitionId, revisionId)}
              >
                {label}
              </button>
            ) : (
              label
            );
          })()}
          {revisionStatus === "published" && ` · ${t("published")}`}
          {revisionStatus === "draft" && ` · ${t("draft")}`}
          {revisionStatus === "revoked" && ` · ${t("revoked")}`}
        </dd>
        <dt>{t("runSource")}</dt>
        <dd>{runOriginLabel(run.origin, t)}</dd>
        <dt>{t("traceStartedAt")}</dt>
        <dd>{new Date(run.createdAt).toLocaleString(localeOf(t), { hour12: false })}</dd>
        <dt>{t("runInitiator")}</dt>
        <dd>{initiator ?? t("unknownUser")}</dd>
        {creator && (
          <>
            <dt>{t("conversationCreator")}</dt>
            <dd>{creator}</dd>
          </>
        )}
        <dt>{t("traceWorkspace")}</dt>
        <dd>
          <Identifier value={tenantId} />
        </dd>
      </dl>
      {detail?.contentAccess && run.feedback !== undefined && (
        <section aria-label={t("endUserFeedback")}>
          <h4>{t("endUserFeedback")}</h4>
          {run.feedback.length === 0 ? (
            <p className="trace-muted">{t("noFeedbackYet")}</p>
          ) : (
            run.feedback.map((item) => (
              <p key={item.userId}>
                <strong>{item.rating === "up" ? t("thumbsUp") : t("thumbsDown")}</strong>
                {" · "}
                <Identifier value={item.userId} />
                {" · "}
                {new Date(item.updatedAt).toLocaleString(localeOf(t), { hour12: false })}
                {item.comment !== undefined && (
                  <span className="trace-comment">{item.comment}</span>
                )}
              </p>
            ))
          )}
        </section>
      )}
    </div>
  );

  return (
    <section className={`run-trace${embedded ? " is-embedded" : ""}`} aria-label={t("runDetails")}>
      <header className="trace-head">
        {!embedded && onBack && (
          <Button type="text" size="small" icon={<LeftOutlined />} onClick={onBack}>
            {backLabel ?? t("runsBackToList")}
          </Button>
        )}
        {!embedded && (
          <h1 id={titleId} title={title}>
            {title}
          </h1>
        )}
        {run && (
          <>
            <span className={`trace-state is-${run.status}`}>{runStatusLabel(run.status, t)}</span>
            <span className="trace-meta">{traceDuration(run.durationMs, t)}</span>
            {embedded && metrics ? (
              <>
                <span className="trace-meta">
                  {metrics.totalTokens.toLocaleString(localeOf(t))} Token
                </span>
                {onOpenFullRun && (
                  <Button type="link" size="small" onClick={onOpenFullRun}>
                    {t("fullRunRecord")}
                  </Button>
                )}
              </>
            ) : (
              revisionNumber !== undefined && (
                <span className={`trace-version${revisionStatus === "draft" ? " is-draft" : ""}`}>
                  {t("versionN", revisionNumber)}
                </span>
              )
            )}
          </>
        )}
        {/* 发起人与对话创建者不是同一人时放在首屏，不收进「更多」。 */}
        {!embedded && creator && creator !== initiator && (
          <span className="trace-people">
            {t("runInitiator")} {initiator ?? t("unknownUser")} · {t("conversationCreator")}{" "}
            {creator}
          </span>
        )}
        {!embedded && run && run.attempts.length > 1 && (
          <Select
            size="small"
            aria-label={t("selectRunRecord")}
            popupMatchSelectWidth={false}
            virtual={false}
            value={detail?.attemptId ?? null}
            onChange={(value: string) => setAttemptId(value)}
            options={run.attempts.map((attempt, index) => ({
              value: attempt.attemptId,
              label: `#${index + 1} · ${runStatusLabel(attempt.status, t)} · ${new Date(attempt.createdAt).toLocaleString(localeOf(t), { hour12: false })}`,
            }))}
          />
        )}
        {!embedded && screening && isIssueCategory(screening.category) && screening.category && (
          <button type="button" className="trace-chip is-error" onClick={() => setDrawerOpen(true)}>
            {screeningCategoryLabel(screening.category, t)}
            {screening.label && ` · ${screeningSubLabel(screening.label, t)}`}
          </button>
        )}
        {!embedded && run && (
          <div className="trace-head-actions">
            {evaluationApi && finished && (
              <Button size="small" onClick={() => setSuiteOpen(true)}>
                {t("screeningAddToSuite")}
              </Button>
            )}
            <Popover
              trigger="click"
              placement="bottomRight"
              open={menuOpen}
              onOpenChange={setMenuOpen}
              content={menu}
            >
              <Button size="small" icon={<EllipsisOutlined />} aria-label={t("more")} />
            </Popover>
          </div>
        )}
      </header>

      {notice && (
        <Alert
          type="success"
          showIcon
          closable
          title={notice}
          onClose={() => setNotice(undefined)}
        />
      )}
      {error !== undefined && (
        <div className="trace-note trace-bad" role="alert">
          {error}
          <button
            type="button"
            className="text-button"
            onClick={() => setReload((value) => value + 1)}
          >
            {t("reloadTrace")}
          </button>
        </div>
      )}
      {/* 找到出错步骤时页面已经停在那里，原因看右侧。 */}
      {run?.status === "failed" && !loading && !errorStep && (
        <div className="trace-note trace-bad" role="alert" aria-label={t("errorSummary")}>
          <strong>{t("runExecutionError", runStatusLabel(run.status, t))}</strong>
          {failureReason && <span>{failureReason}</span>}
        </div>
      )}
      {detail && !detail.contentAccess && <p className="trace-note">{t("traceOutlineOnly")}</p>}
      {loading && (
        <p className="trace-note" role="status">
          {t(
            "loadingFullTrace",
            progress.events.toLocaleString(localeOf(t)),
            (progress.bytes / (1024 * 1024)).toFixed(1),
          )}
        </p>
      )}
      {traceFailed && (
        <p className="trace-note" role="alert">
          {t("fullTraceError")}
        </p>
      )}
      {trace && !full && !active && steps.length > 0 && (
        <p className="trace-note">{t("runPredatesFullTrace")}</p>
      )}
      {trace && trace.projected.missing > 0 && !active && (
        <p className="trace-note" role="status">
          {t("missingEvents", trace.projected.missing.toLocaleString(localeOf(t)))}
        </p>
      )}
      {trace && (trace.limited || trace.truncated > 0) && (
        <p className="trace-note" role="status">
          {trace.truncated > 0
            ? t("oversizeEvents", trace.truncated.toLocaleString(localeOf(t)))
            : t("readLimitReached")}
          {t(
            "summaryPartial",
            trace.events.length.toLocaleString(localeOf(t)),
            (trace.bytes / (1024 * 1024)).toFixed(1),
          )}
        </p>
      )}

      {!detail && error === undefined && (
        <p className="trace-note" role="status">
          {t("loadingRun")}
        </p>
      )}
      {run && !loading && steps.length === 0 && (
        <p className="trace-note" role="status">
          {run.status === "cancelled"
            ? t("runStoppedNotice")
            : active
              ? t("noExecutionEventsYet", runStatusLabel(run.status, t))
              : t("runPredatesNoEvents")}
        </p>
      )}
      {shownSteps.length > 0 && (
        <>
          <TraceTrack
            steps={shownSteps}
            durationMs={duration}
            selectedId={current}
            onSelect={jump}
          />
          <div className="trace-split">
            <TraceList
              key={detail?.attemptId}
              steps={shownSteps}
              selectedId={current}
              revealKey={`${jumps}:${followed.current}`}
              jumps={jumps}
              keepFooter={run?.status === "cancelled"}
              short={shownSteps.length <= 5}
              footer={footer}
              evidenceId={evidenceStep}
              onSelect={select}
              onBrowse={hold}
            />
            <div className="trace-side-wrap" onPointerDown={hold}>
              <TracePane
                step={step}
                steps={shownSteps}
                runDurationMs={duration}
                isFinal={finished && step === finalReply(shownSteps)}
                failure={run?.status === "failed" && step === errorStep ? errorDetail : null}
                onSelect={jump}
                footer={artifacts}
              />
            </div>
          </div>
        </>
      )}
      {shownSteps.length === 0 && artifacts}

      {!embedded && screeningApi && (
        <RunScreeningEvidenceDrawer
          open={drawerOpen}
          tenantId={tenantId}
          runId={runId}
          initialScreening={screening}
          runApi={api}
          screeningApi={screeningApi}
          onClose={() => setDrawerOpen(false)}
          {...(onOpenAgent ? { onOpenAgent: (id: string) => onOpenAgent(id) } : {})}
          {...(onOpenSandboxes ? { onOpenSandboxes } : {})}
          {...(onOpenSkills ? { onOpenSkills } : {})}
          {...(evaluationApi ? { onAddToSuite: () => setSuiteOpen(true) } : {})}
          onReviewed={(_tenant, _run, updated) => {
            setDetail((value) =>
              value ? { ...value, run: { ...value.run, screening: updated } } : value,
            );
            setNotice(t("screeningReviewSaved"));
          }}
        />
      )}
      {!embedded && evaluationApi && suiteOpen && (
        <AddRunsToSuiteModal
          runs={[{ tenantId, runId }]}
          api={evaluationApi}
          onClose={() => setSuiteOpen(false)}
          onOpenSuite={onOpenSuite}
        />
      )}
    </section>
  );
}
