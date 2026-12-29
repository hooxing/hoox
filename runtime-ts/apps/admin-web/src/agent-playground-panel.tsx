import {
  ApiOutlined,
  ArrowUpOutlined,
  BulbOutlined,
  CheckOutlined,
  CloseOutlined,
  CommentOutlined,
  DownOutlined,
  ExclamationCircleOutlined,
  ExpandAltOutlined,
  EyeOutlined,
  FileTextOutlined,
  MessageOutlined,
  PlusSquareOutlined,
  ShrinkOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import type { AdminAgentDefinitionList } from "@hoox/protocol";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { displayError } from "./admin-error-message.js";
import { AgentAvatar, VersionBadge, type VersionBadgeKind } from "./agent-ui.js";
import { AdminApiError, isWriteDiscarded } from "./api.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";
import {
  type PlaygroundInput,
  type PlaygroundReceipt,
  startPlaygroundRun,
} from "./playground-api.js";
import { PlaygroundArtifacts } from "./playground-artifacts.js";
import { computeRunUsageMetrics, formatDuration } from "./run-explorer.js";
import type {
  RunDetailDto,
  RunExplorerApiContract,
  RunTimelineRecordDto,
} from "./run-explorer-api.js";
import {
  contentText,
  loadTraceEvents,
  projectTrace,
  stepsFromTrajectory,
  type TraceEvents,
} from "./run-trace-data.js";

export interface PlaygroundMockToolSpec {
  readonly key: string;
  readonly name: string;
}

export interface PlaygroundSendResolution {
  readonly definitionId: string;
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly revisionKind: VersionBadgeKind;
  readonly autoSaved: boolean;
}

interface PlaygroundTurn {
  readonly id: string;
  readonly userMessage: string;
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly revisionKind: VersionBadgeKind;
  readonly autoSaved: boolean;
  readonly receipt?: PlaygroundReceipt | undefined;
  readonly detail?: RunDetailDto | undefined;
  readonly startError?: string | undefined;
  readonly pollError?: string | undefined;
  readonly polling: boolean;
}

function isRunActiveStatus(status: string | undefined): boolean {
  return status === "queued" || status === "running" || status === "waiting";
}

function extractRecordText(record: RunTimelineRecordDto): string {
  const detail = record.detail;
  if (detail && typeof detail === "object") {
    if ("text" in detail && typeof detail.text === "string" && detail.text.trim()) {
      return detail.text;
    }
    if ("content" in detail && typeof detail.content === "string" && detail.content.trim()) {
      return detail.content;
    }
    if ("message" in detail && typeof detail.message === "string" && detail.message.trim()) {
      return detail.message;
    }
  }
  return record.summary;
}

function formatRecordDetailBody(record: RunTimelineRecordDto): string | undefined {
  if (!record.detail) return undefined;
  if (record.kind === "reasoning") {
    const text = extractRecordText(record);
    return text !== record.summary ? text : undefined;
  }
  const keys = Object.keys(record.detail);
  if (keys.length === 0) return undefined;
  try {
    return JSON.stringify(record.detail, null, 2);
  } catch {
    return undefined;
  }
}

function compactInlineValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value.replace(/\s+/gu, " ").trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => compactInlineValue(item))
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, val]) => {
        const rendered = compactInlineValue(val);
        return rendered ? `${key}: ${rendered}` : "";
      })
      .filter(Boolean);
    if (entries.length === 1) {
      const onlyVal = Object.values(value as Record<string, unknown>)[0];
      if (typeof onlyVal === "string" && onlyVal.trim())
        return onlyVal.replace(/\s+/gu, " ").trim();
    }
    return entries.join(" · ");
  }
  return "";
}

/** 时间线里还有状态流转、Agent 启停等内部记录，对话里只留用户看得懂的部分。 */
function isChatRecord(record: RunTimelineRecordDto): boolean {
  return ["reasoning", "assistant", "tool", "waiting"].includes(record.kind) || isRunError(record);
}

function isRunError(record: RunTimelineRecordDto): boolean {
  return record.event === "error" || record.event === "runtime.notice";
}

/** 时间线的工具记录不带参数和结果，两者只在运行轨迹里，按调用号对应。 */
interface ToolCallContent {
  readonly args: unknown;
  readonly result: string;
}

function toolCallContents(events: TraceEvents, active: boolean): Map<string, ToolCallContent> {
  const calls = new Map<string, ToolCallContent>();
  for (const step of stepsFromTrajectory(projectTrace(events.events).records, active)) {
    if (step.kind !== "tool" || !step.callId) continue;
    calls.set(step.callId, {
      args: step.args,
      result: contentText(step.result) || compactInlineValue(step.result),
    });
  }
  return calls;
}

function ToolStep({
  record,
  content,
}: {
  readonly record: RunTimelineRecordDto;
  readonly content: ToolCallContent | undefined;
}) {
  const { t } = useAdminCopy();
  const failure = record.detail?.failure as { readonly message?: string } | undefined;
  const argsText = compactInlineValue(content?.args);
  const resultText = failure?.message ?? compactInlineValue(content?.result);
  const summary = [argsText, resultText].filter(Boolean).join(" → ");
  const failed = record.status === "failed";
  return (
    <details className="agent-step">
      <summary>
        <span className={`agent-step-badge ${failed ? "is-err" : "is-tool"}`}>
          <ToolOutlined aria-hidden="true" />
          {record.event}
        </span>
        {failed && <span className="agent-step-badge is-err">{t("stepError")}</span>}
        {summary && (
          <span className="agent-step-desc" title={summary}>
            {summary}
          </span>
        )}
        <DownOutlined className="agent-step-chev" aria-hidden="true" />
      </summary>
      {content?.args !== undefined && (
        <>
          <strong>{t("traceArgs")}</strong>
          <pre className="mono">{JSON.stringify(content.args, null, 2)}</pre>
        </>
      )}
      {(content?.result || failure?.message) && (
        <>
          <strong>{t("traceResult")}</strong>
          <pre className="mono">{content?.result || failure?.message}</pre>
        </>
      )}
    </details>
  );
}

function TurnSteps({
  turn,
  runApi,
  onOpenRun,
  onRetry,
  onActiveChange,
}: {
  readonly turn: PlaygroundTurn;
  readonly runApi: RunExplorerApiContract;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
  readonly onRetry: () => void;
  readonly onActiveChange: (turnId: string, active: boolean) => void;
}) {
  const { t } = useAdminCopy();
  const [detail, setDetail] = useState<RunDetailDto | undefined>(turn.detail);
  const [pollError, setPollError] = useState<string | undefined>(turn.pollError);
  const [calls, setCalls] = useState<ReadonlyMap<string, ToolCallContent>>(new Map());

  useEffect(() => {
    const receipt = turn.receipt;
    if (!receipt) {
      onActiveChange(turn.id, false);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    onActiveChange(turn.id, true);

    let trace: TraceEvents | undefined;
    let traceKey = "";

    // 每次读轨迹都是一次正文读取审计，只在工具调用有进展或运行结束时读。
    async function readCalls(next: RunDetailDto, active: boolean) {
      const tools = next.timeline.records.filter((item) => item.kind === "tool");
      const attemptId = next.attemptId;
      if (!receipt || !runApi.readTrajectory || !next.contentAccess || !attemptId) return;
      if (tools.length === 0) return;
      const done = tools.filter((item) => item.status !== "running").length;
      const key = `${attemptId}:${tools.length}:${done}:${active}`;
      if (key === traceKey) return;
      try {
        trace = await loadTraceEvents(
          runApi.readTrajectory.bind(runApi),
          receipt.tenantId,
          receipt.runId,
          attemptId,
          { previous: trace, stopped: () => cancelled },
        );
        traceKey = key;
        if (!cancelled) setCalls(toolCallContents(trace, active));
      } catch {
        // 读不到轨迹时仍显示工具名和出错信息，参数与结果到运行详情里看。
      }
    }

    async function poll() {
      if (!receipt) return;
      try {
        const next = await runApi.getRun(receipt.tenantId, receipt.runId);
        if (cancelled) return;
        setDetail(next);
        setPollError(undefined);
        const active = isRunActiveStatus(next.run.status);
        await readCalls(next, active);
        if (cancelled) return;
        if (active) {
          timer = setTimeout(() => void poll(), 2000);
        } else {
          onActiveChange(turn.id, false);
        }
      } catch (reason) {
        if (cancelled) return;
        setPollError(displayError(reason, t));
        onActiveChange(turn.id, false);
      }
    }

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      onActiveChange(turn.id, false);
    };
  }, [onActiveChange, runApi, t, turn.id, turn.receipt]);

  const records = detail?.timeline.records ?? [];
  const run = detail?.run;
  const status = run?.status ?? (turn.receipt ? "queued" : "failed");
  const isRunning = turn.receipt !== undefined && isRunActiveStatus(status) && !pollError;
  const isFailed =
    Boolean(turn.startError) || Boolean(pollError) || status === "failed" || status === "cancelled";

  const errorRecord = records.findLast(isRunError);
  const failureMessage =
    turn.startError ??
    pollError ??
    (errorRecord ? extractRecordText(errorRecord) : undefined) ??
    run?.attempts.at(-1)?.modelFailure?.providerMessage ??
    run?.attempts.at(-1)?.modelFailure?.providerCode ??
    (status === "cancelled" ? t("canceled") : undefined);

  const usageMetrics = run ? computeRunUsageMetrics(run.usage) : undefined;

  return (
    <div className="agent-chat-turn-steps">
      {records.filter(isChatRecord).map((record) => {
        if (record.kind === "assistant") {
          const replyText = extractRecordText(record);
          return (
            <div key={record.id} className="agent-chat-reply">
              <span className="agent-step-badge is-reply">
                <CommentOutlined aria-hidden="true" />
                {t("stepReply")}
              </span>
              <div className="agent-chat-reply-text">{replyText}</div>
            </div>
          );
        }
        if (isRunError(record)) {
          // 运行整体失败时下面的出错框已经说明。
          if (isFailed) return null;
          return (
            <div key={record.id} className="agent-step is-static">
              <div className="agent-step-line">
                <span className="agent-step-badge is-err">
                  <ExclamationCircleOutlined aria-hidden="true" />
                  {t("stepError")}
                </span>
                <span className="agent-step-desc">{extractRecordText(record)}</span>
              </div>
            </div>
          );
        }
        if (record.kind === "reasoning") {
          const body = formatRecordDetailBody(record);
          return (
            <details key={record.id} className="agent-step">
              <summary>
                <span className="agent-step-badge is-think">
                  <BulbOutlined aria-hidden="true" />
                  {t("stepThinking")}
                </span>
                <span className="agent-step-desc">{record.summary}</span>
                <DownOutlined className="agent-step-chev" aria-hidden="true" />
              </summary>
              {body && <pre className="mono">{body}</pre>}
            </details>
          );
        }
        if (record.kind === "waiting") {
          return (
            <div key={record.id} className="agent-step is-static">
              <div className="agent-step-line">
                <span className="agent-step-badge is-tool">
                  <ExclamationCircleOutlined aria-hidden="true" />
                  {t("stepWaiting")}
                </span>
                <span className="agent-step-desc">{record.summary}</span>
              </div>
            </div>
          );
        }
        return (
          <ToolStep
            key={record.id}
            record={record}
            content={calls.get(String(record.detail?.callId))}
          />
        );
      })}

      {turn.receipt && status === "succeeded" && (
        <div className="agent-chat-artifacts">
          <PlaygroundArtifacts tenantId={turn.receipt.tenantId} runId={turn.receipt.runId} />
        </div>
      )}

      {isRunning && (
        <div className="agent-chat-meta" role="status">
          <span className="agent-tag is-run">
            <span className="agent-spin" aria-hidden="true" />
            {t("running")}
          </span>
          <span>{t("runningPollHint")}</span>
        </div>
      )}

      {isFailed && (
        <div className="agent-errbox" role="alert">
          <span className="agent-step-badge is-err">
            <ExclamationCircleOutlined aria-hidden="true" />
            {t("stepError")}
          </span>
          <div className="agent-errbox-copy">
            <strong>{t("runFailedTitle")}</strong>
            {failureMessage && <div className="agent-muted-text">{failureMessage}</div>}
          </div>
          {turn.receipt && onOpenRun && (
            <button
              type="button"
              className="admin-btn admin-btn-outline admin-btn-sm"
              onClick={() => onOpenRun(turn.receipt!.tenantId, turn.receipt!.runId)}
            >
              {t("runDetails")}
            </button>
          )}
          <button
            type="button"
            className="admin-btn admin-btn-outline admin-btn-sm"
            onClick={onRetry}
          >
            {t("resendAction")}
          </button>
        </div>
      )}

      {turn.receipt && status === "succeeded" && (
        <div className="agent-chat-meta">
          {run?.durationMs !== undefined && <span>{formatDuration(run.durationMs, t)}</span>}
          {run && usageMetrics && (run.usage.inputTokens > 0 || run.usage.outputTokens > 0) && (
            <span className="tnum">
              Token {run.usage.inputTokens.toLocaleString(localeOf(t))} /{" "}
              {run.usage.outputTokens.toLocaleString(localeOf(t))}
            </span>
          )}
          {onOpenRun && (
            <button
              type="button"
              className="agent-chat-detail-link"
              onClick={() => onOpenRun(turn.receipt!.tenantId, turn.receipt!.runId)}
            >
              {t("runDetailsChevron")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function AgentPlaygroundPanel({
  agentName,
  welcomeMessage,
  suggestedQuestions,
  missingRequiredFields,
  readOnly,
  creating,
  isDirty,
  targetRevisionNumber,
  targetRevisionKind,
  nextDraftRevisionNumber,
  mockTools,
  mocksJson,
  mocksValid,
  missingMockCount,
  disabled,
  expanded,
  runApi,
  startRun = startPlaygroundRun,
  onToggleExpand,
  onOpenMocks,
  onBeforeSend,
  onRefreshConflict,
  onOpenRun,
}: {
  readonly agentName: string;
  readonly welcomeMessage: string;
  readonly suggestedQuestions: readonly string[];
  readonly missingRequiredFields: readonly string[];
  readonly readOnly: boolean;
  readonly creating: boolean;
  readonly isDirty: boolean;
  readonly targetRevisionNumber: number | undefined;
  readonly targetRevisionKind: VersionBadgeKind;
  readonly nextDraftRevisionNumber: number;
  readonly mockTools: readonly PlaygroundMockToolSpec[];
  readonly mocksJson: string;
  readonly mocksValid: boolean;
  readonly missingMockCount: number;
  readonly disabled: boolean;
  readonly expanded: boolean;
  readonly runApi: RunExplorerApiContract;
  readonly startRun?:
    | ((input: PlaygroundInput, key: string) => Promise<PlaygroundReceipt>)
    | undefined;
  readonly onToggleExpand: () => void;
  readonly onOpenMocks: () => void;
  readonly onBeforeSend: () => Promise<PlaygroundSendResolution>;
  readonly onRefreshConflict?: ((onResolved: () => void) => void) | undefined;
  readonly onOpenRun?: ((tenantId: string, runId: string) => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const inputId = useId();
  const streamRef = useRef<HTMLDivElement>(null);
  const [input, setInput] = useState("");
  const [threadId, setThreadId] = useState<string>();
  const [turns, setTurns] = useState<readonly PlaygroundTurn[]>([]);
  const [sending, setSending] = useState(false);
  const [activeTurnIds, setActiveTurnIds] = useState<ReadonlySet<string>>(() => new Set());
  const [composerError, setComposerError] = useState<string>();
  const [conflictDetected, setConflictDetected] = useState(false);
  const pendingKeyRef = useRef<{ signature: string; key: string } | undefined>(undefined);

  const handleTurnActiveChange = useCallback((turnId: string, active: boolean) => {
    setActiveTurnIds((prev) => {
      const has = prev.has(turnId);
      if (has === active) return prev;
      const next = new Set(prev);
      if (active) next.add(turnId);
      else next.delete(turnId);
      return next;
    });
  }, []);

  const parsedMocks = useMemo<Readonly<Record<string, unknown>> | undefined>(() => {
    if (!mocksValid) return undefined;
    const trimmed = mocksJson.trim();
    if (mockTools.length === 0 || trimmed === "") return {};
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Readonly<Record<string, unknown>>;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }, [mockTools.length, mocksJson, mocksValid]);

  const willAutoSave = !readOnly && (isDirty || creating || targetRevisionNumber === undefined);
  const displayVersionNumber = willAutoSave
    ? nextDraftRevisionNumber
    : (targetRevisionNumber ?? nextDraftRevisionNumber);
  const displayVersionKind: VersionBadgeKind = willAutoSave ? "draft" : targetRevisionKind;

  const hasActiveRun = activeTurnIds.size > 0;

  useEffect(() => {
    const el = streamRef.current;
    if (el && turns.length > 0) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns.length]);

  const resetChat = useCallback(() => {
    setThreadId(undefined);
    setTurns([]);
    setActiveTurnIds(new Set());
    setComposerError(undefined);
    setConflictDetected(false);
    pendingKeyRef.current = undefined;
  }, []);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || sending || disabled) return;
      setComposerError(undefined);
      setConflictDetected(false);
      if (missingRequiredFields.length > 0) {
        setComposerError(
          t(
            "missingRequiredFieldsToast",
            missingRequiredFields.join(localeOf(t) === "en" ? ", " : "、"),
          ),
        );
        return;
      }
      if (parsedMocks === undefined) {
        setComposerError(t("mockConfigInvalid"));
        onOpenMocks();
        return;
      }
      setSending(true);
      let resolved: PlaygroundSendResolution;
      try {
        resolved = await onBeforeSend();
      } catch (reason) {
        setSending(false);
        if (isWriteDiscarded(reason)) return;
        if (reason instanceof AdminApiError && reason.status === 409) {
          setConflictDetected(true);
          return;
        }
        setComposerError(displayError(reason, t));
        return;
      }

      const signature = JSON.stringify([
        resolved.definitionId,
        resolved.revisionId,
        threadId ?? "",
        text,
        parsedMocks,
      ]);
      if (pendingKeyRef.current?.signature !== signature) {
        pendingKeyRef.current = { signature, key: crypto.randomUUID() };
      }
      const idempotencyKey = pendingKeyRef.current.key;
      const turnId = crypto.randomUUID();

      try {
        const receipt = await startRun(
          {
            definitionId: resolved.definitionId,
            revisionId: resolved.revisionId,
            message: text,
            mocks: parsedMocks,
            ...(threadId ? { threadId } : {}),
          },
          idempotencyKey,
        );
        pendingKeyRef.current = undefined;
        setThreadId(receipt.threadId);
        setInput("");
        setTurns((prev) => [
          ...prev,
          {
            id: turnId,
            userMessage: text,
            revisionId: resolved.revisionId,
            revisionNumber: resolved.revisionNumber,
            revisionKind: resolved.revisionKind,
            autoSaved: resolved.autoSaved,
            receipt,
            polling: true,
          },
        ]);
      } catch (reason) {
        if (!isWriteDiscarded(reason)) {
          setComposerError(displayError(reason, t));
        }
      } finally {
        setSending(false);
      }
    },
    [
      disabled,
      missingRequiredFields,
      onBeforeSend,
      onOpenMocks,
      parsedMocks,
      sending,
      startRun,
      t,
      threadId,
    ],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void sendMessage(input);
    }
  };

  const displayName = agentName.trim() || t("newAgentDefaultTitle");

  return (
    <section className="agent-split-chat admin-card" aria-label={t("playgroundPaneAria")}>
      <div className="agent-chat-head">
        <strong>{t("playgroundTitle")}</strong>
        <span className="agent-chat-spacer" />
        <button
          type="button"
          className="admin-btn admin-btn-outline admin-btn-sm"
          disabled={sending}
          onClick={resetChat}
        >
          <PlusSquareOutlined aria-hidden="true" />
          <span>{t("newConversation")}</span>
        </button>
        <button
          type="button"
          className="agent-icon-btn"
          aria-label={expanded ? t("restoreChat") : t("expandChat")}
          title={expanded ? t("restoreChat") : t("expandChat")}
          onClick={onToggleExpand}
        >
          {expanded ? (
            <ShrinkOutlined aria-hidden="true" />
          ) : (
            <ExpandAltOutlined aria-hidden="true" />
          )}
        </button>
      </div>

      <div ref={streamRef} className="agent-chat-msgs" aria-live="polite">
        {turns.length === 0 ? (
          <div className="agent-chat-empty">
            <AgentAvatar name={displayName} size="lg" />
            <div>
              <strong className="agent-chat-empty-title">{displayName}</strong>
              <p className="agent-muted-text">
                {missingRequiredFields.length > 0
                  ? t("fillRequiredToChat")
                  : welcomeMessage.trim() || ""}
              </p>
            </div>
            {suggestedQuestions.length > 0 && (
              <div className="agent-chat-qs">
                {Array.from(new Set(suggestedQuestions)).map((question) => (
                  <button
                    key={question}
                    type="button"
                    disabled={sending || disabled}
                    onClick={() => void sendMessage(question)}
                  >
                    <MessageOutlined aria-hidden="true" />
                    <span>{question}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          turns.map((turn, index) => {
            const prevTurn = index > 0 ? turns[index - 1] : undefined;
            const showDivider = !prevTurn || prevTurn.revisionId !== turn.revisionId;
            return (
              <div key={turn.id} className="agent-chat-turn">
                {showDivider && (
                  <div className="agent-chat-divider">
                    <span>{t("runWithVersionPrefix")}</span>
                    <VersionBadge revision={turn.revisionNumber} kind={turn.revisionKind} />
                    {t("runWithVersionSuffix") && <span>{t("runWithVersionSuffix")}</span>}
                    {turn.autoSaved && <span>{t("autoSavedOnSend")}</span>}
                  </div>
                )}
                <div className="agent-chat-user-bubble">{turn.userMessage}</div>
                <TurnSteps
                  turn={turn}
                  runApi={runApi}
                  onOpenRun={onOpenRun}
                  onRetry={() => void sendMessage(turn.userMessage)}
                  onActiveChange={handleTurnActiveChange}
                />
              </div>
            );
          })
        )}
      </div>

      <div className="agent-chat-composer">
        {conflictDetected && (
          <div className="agent-chat-alert" role="alert">
            <span>{t("conflictBeforeSend")}</span>
            {onRefreshConflict && (
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                onClick={() => {
                  onRefreshConflict(() => setConflictDetected(false));
                }}
              >
                {t("refreshLatest")}
              </button>
            )}
          </div>
        )}
        {composerError && (
          <div className="agent-chat-alert" role="alert">
            <span>{composerError}</span>
            <button
              type="button"
              className="agent-icon-btn"
              aria-label={t("close")}
              onClick={() => setComposerError(undefined)}
            >
              <CloseOutlined aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="agent-chat-above">
          <span className="agent-runs-as">
            {readOnly ? (
              <EyeOutlined aria-hidden="true" />
            ) : willAutoSave ? (
              <FileTextOutlined aria-hidden="true" />
            ) : (
              <CheckOutlined aria-hidden="true" />
            )}
            <span>{willAutoSave ? t("saveDraftBeforeRun") : t("runningOnVersion")}</span>
            <VersionBadge revision={displayVersionNumber} kind={displayVersionKind} />
          </span>

          {mockTools.length > 0 && (
            <button
              type="button"
              className={`agent-runs-as is-clickable${!mocksValid || missingMockCount > 0 ? " is-warn" : ""}`}
              onClick={onOpenMocks}
            >
              <ApiOutlined aria-hidden="true" />
              <span>
                {!mocksValid
                  ? t("mockConfigInvalid")
                  : missingMockCount > 0
                    ? t("externalToolsMockMissingPill", missingMockCount)
                    : t("externalToolsMockPill", mockTools.length)}
              </span>
            </button>
          )}
        </div>

        <div className="agent-chat-inbox">
          <textarea
            id={inputId}
            aria-label={t("userMessage")}
            placeholder={t("sendMessagePlaceholder", displayName)}
            value={input}
            disabled={disabled || sending}
            onChange={(event) => {
              setInput(event.target.value);
              if (composerError) setComposerError(undefined);
            }}
            onKeyDown={handleKeyDown}
          />
          <button
            type="button"
            className="agent-chat-send"
            aria-label={t("sendAction")}
            disabled={disabled || sending || !input.trim()}
            onClick={() => void sendMessage(input)}
          >
            {sending || hasActiveRun ? (
              <span className="agent-spin" aria-hidden="true" />
            ) : (
              <ArrowUpOutlined aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </section>
  );
}

export function buildPlaygroundMockTools(
  tools:
    | {
        readonly mode: "platform_default";
      }
    | {
        readonly mode: "configured";
        readonly externalTools: readonly { readonly versionId: string }[];
        readonly clientTools: readonly { readonly name: string }[];
      },
  externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>,
): readonly PlaygroundMockToolSpec[] {
  if (tools.mode !== "configured") return [];
  return [
    ...tools.externalTools.map(({ versionId }) => ({
      key: versionId,
      name:
        externalToolOptions.find((option) => option.toolVersionId === versionId)?.modelToolName ??
        versionId,
    })),
    ...tools.clientTools
      .filter((tool) => tool.name.trim() !== "")
      .map(({ name }) => ({ key: name, name })),
  ];
}
