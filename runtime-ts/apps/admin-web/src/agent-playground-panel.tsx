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
import { PlaygroundArtifacts } from "./playground-artifacts.js";
import {
  type PlaygroundInput,
  type PlaygroundReceipt,
  startPlaygroundRun,
} from "./playground-api.js";
import { computeRunUsageMetrics, formatDuration } from "./run-explorer.js";
import type {
  RunDetailDto,
  RunExplorerApiContract,
  RunTimelineRecordDto,
} from "./run-explorer-api.js";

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

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJsonValue);
  if (value !== null && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      sorted[key] = canonicalizeJsonValue(entry);
    }
    return sorted;
  }
  return value;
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

function resolveToolLabel(record: RunTimelineRecordDto, fallback: string): string {
  const detail = record.detail;
  if (detail && typeof detail === "object") {
    for (const key of ["toolName", "name", "tool"] as const) {
      const candidate = detail[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
  }
  return record.event && record.event !== "tool" && record.event !== "subtool"
    ? record.event
    : fallback;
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

function formatToolStepSummary(record: RunTimelineRecordDto, toolName: string): string {
  const detail = record.detail && typeof record.detail === "object" ? record.detail : undefined;
  const rawArgs = detail?.arguments ?? detail?.args ?? detail?.input ?? detail?.params ?? undefined;
  const rawResult =
    detail?.result ?? detail?.output ?? detail?.response ?? detail?.error ?? undefined;
  const argsText = compactInlineValue(rawArgs);
  let resultText = compactInlineValue(rawResult);
  if (!resultText) {
    const summaryText = record.summary.replace(/\s+/gu, " ").trim();
    if (summaryText && summaryText !== toolName && summaryText !== record.event) {
      resultText = summaryText;
    }
  }
  if (argsText && resultText) return `${argsText} → ${resultText}`;
  return argsText || resultText;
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

  useEffect(() => {
    const receipt = turn.receipt;
    if (!receipt) {
      onActiveChange(turn.id, false);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    onActiveChange(turn.id, true);

    async function poll() {
      if (!receipt) return;
      try {
        const next = await runApi.getRun(receipt.tenantId, receipt.runId);
        if (cancelled) return;
        setDetail(next);
        setPollError(undefined);
        if (isRunActiveStatus(next.run.status)) {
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

  const errorRecord = [...records].reverse().find((item) => item.kind === "error");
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
      {records.map((record) => {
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
        if (record.kind === "error") {
          return null;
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
        const toolName = resolveToolLabel(record, t("tools"));
        const toolSummary = formatToolStepSummary(record, toolName);
        const body = formatRecordDetailBody(record);
        return (
          <details key={record.id} className="agent-step">
            <summary>
              <span className="agent-step-badge is-tool">
                <ToolOutlined aria-hidden="true" />
                {toolName}
              </span>
              {toolSummary && (
                <span className="agent-step-desc" title={toolSummary}>
                  {toolSummary}
                </span>
              )}
              <DownOutlined className="agent-step-chev" aria-hidden="true" />
            </summary>
            {body && <pre className="mono">{body}</pre>}
          </details>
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
        canonicalizeJsonValue(parsedMocks),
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
