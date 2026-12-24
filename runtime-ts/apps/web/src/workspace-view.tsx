import { filePreviewKind, readFileReferences } from "@hoox/protocol/file-references";
import { MAX_ATTACHMENTS_PER_INPUT, MAX_RESOURCE_UPLOAD_BYTES } from "@hoox/protocol/upload-limits";
import { BrandLogo, useBranding } from "@hoox/ui-theme/branding";
import type { UiLocale } from "@hoox/ui-theme/locale";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Download,
  Eye,
  GitBranch,
  LoaderCircle,
  MessageSquarePlus,
  PanelLeftClose,
  Paperclip,
  Pencil,
  Send,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  Users,
  X,
} from "lucide-react";
import {
  type FormEventHandler,
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  type Artifact,
  type AvailableAgent,
  canPreviewArtifact,
  type HistoryFile,
  type Run,
  type RunEvent,
  type RunFeedback,
  type RunStatus,
  type RuntimeApi,
  type Thread,
  type ThreadContextAttachment,
  type ThreadContextMessage,
} from "./api.js";
import { HOOX_HORIZONTAL_PATH } from "./brand.js";
import {
  buildConversationBlocks,
  buildConversationSections,
  buildRunProgress,
  type ConversationBlock,
  createConversationProjector,
  type ToolAction,
} from "./event-view.js";
import { MessageFileReferences } from "./file-reference-view.js";
import { FileTypeIcon } from "./file-type-icon.js";
import { type MessageKey, type Translate, useWorkspaceCopy, zh } from "./i18n/copy.js";
import { AssistantMarkdown, AssistantMessage, ReplyAvatar } from "./markdown-view.js";
import { publicSiteHref } from "./site-route.js";

/** 追加时只折叠新事件；补页、Attempt 切换或已有事件替换时才重建投影。 */
function useConversationBlocks(events: readonly RunEvent[]) {
  const cache = useRef({
    events: [] as readonly RunEvent[],
    projector: createConversationProjector(),
    blocks: [] as readonly ConversationBlock[],
  });
  const current = cache.current;
  if (current.events !== events) {
    if (
      events.length < current.events.length ||
      !current.events.every((event, index) => events[index] === event)
    ) {
      current.events = [];
      current.projector = createConversationProjector();
    }
    current.blocks = current.projector
      .append(events.slice(current.events.length))
      .filter(
        (block) =>
          !(block.type === "tool" && block.status === "failed") &&
          !(block.type === "answer" && block.id.startsWith("runtime-notice-")),
      );
    current.events = events;
  }
  return current.blocks;
}

function CurrentAgentTurn({
  run,
  events,
  recovering,
  messages = [],
  eventsComplete,
  feedbackApi,
  artifacts = [],
  onPreviewArtifact,
  onDownloadArtifact,
}: {
  readonly run: Run;
  readonly events: readonly RunEvent[];
  readonly recovering: boolean;
  readonly messages?: readonly ThreadContextMessage[];
  readonly eventsComplete: boolean;
  readonly feedbackApi?: Pick<
    RuntimeApi,
    "getRunFeedback" | "putRunFeedback" | "deleteRunFeedback"
  >;
  readonly artifacts?: readonly Artifact[];
  readonly onPreviewArtifact?: (artifactId: string) => void;
  readonly onDownloadArtifact?: (artifactId: string) => void;
}) {
  const { t } = useWorkspaceCopy();
  const projected = useConversationBlocks(events);
  const storedFinal = messages.some((m) => m.role === "assistant" && m.phase === "final_answer");
  const fallback =
    eventsComplete && !storedFinal ? terminalFallbackAnswer(run, projected, t) : undefined;
  const stored = messages.filter((m) => m.role === "assistant");
  const projectedAnswers = projected.filter((block) => block.type === "answer");
  const committedBlocks = stored.map((m) => ({
    id: `persisted-${m.sequence}`,
    type: "answer" as const,
    text: m.text,
    status: "completed" as const,
  }));
  const firstEvent = events[0]?.occurredAt;
  const prefix = stored
    .filter(
      (m) =>
        firstEvent && m.createdAt < firstEvent && !projectedAnswers.some((b) => b.text === m.text),
    )
    .map((m) => ({
      id: `persisted-${m.sequence}`,
      type: "answer" as const,
      text: m.text,
      status: "completed" as const,
    }));
  const blocks =
    storedFinal && run.status === "failed"
      ? committedBlocks
      : [
          ...prefix,
          ...projected,
          ...(!projectedAnswers.length
            ? committedBlocks.filter((b) => !prefix.some((prior) => prior.id === b.id))
            : []),
          ...(fallback ? [fallback] : []),
        ];
  const question = buildRunProgress(events, t).waitingQuestion;
  const feedbackControl =
    feedbackApi !== undefined && ["succeeded", "failed", "cancelled"].includes(run.status) ? (
      <RunFeedbackControl api={feedbackApi} threadId={run.threadId} runId={run.id} />
    ) : undefined;
  return (
    <>
      {blocks.length > 0 ? (
        <AgentTurn
          run={run}
          blocks={blocks}
          recovering={recovering}
          {...(feedbackControl === undefined ? {} : { footer: feedbackControl })}
        />
      ) : (
        feedbackControl
      )}
      {question !== undefined && <AssistantMessage label={t("inputRequired")} text={question} />}
      {artifacts.length > 0 &&
        onPreviewArtifact !== undefined &&
        onDownloadArtifact !== undefined && (
          <InlineArtifactDelivery
            artifacts={artifacts}
            onPreview={onPreviewArtifact}
            onDownload={onDownloadArtifact}
          />
        )}
    </>
  );
}

/** waiting 仍可取消，但不代表 Worker 正在执行。 */
export const cancellableRunStatuses = new Set<RunStatus>(["queued", "running", "waiting"]);
/** 仅尚会自行变化的 Run 继续短轮询；waiting 由用户下一次提交恢复。 */
export const pollingRunStatuses = new Set<RunStatus>(["queued", "running"]);
export const timedRunStatuses = new Set<RunStatus>(["running"]);
export const compactWorkspaceMedia = "(max-width: 820px)";
export const composerTextareaResize = "none";
export const userRequestCollapsedHeight = 264;
export const userRequestCollapseCharacterThreshold = 600;
const uploadSizeLimitMb = MAX_RESOURCE_UPLOAD_BYTES / (1_024 * 1_024);

type ComposerFileKind = "archive" | "audio" | "code" | "document" | "image" | "sheet" | "video";

function composerFileKind(name: string, mediaType: string): ComposerFileKind {
  const normalizedName = name.toLowerCase();
  const normalizedMediaType = mediaType.toLowerCase();
  if (normalizedMediaType.startsWith("image/")) return "image";
  if (normalizedMediaType.startsWith("audio/")) return "audio";
  if (normalizedMediaType.startsWith("video/")) return "video";
  if (
    normalizedMediaType.includes("spreadsheet") ||
    normalizedMediaType.includes("excel") ||
    /\.(?:csv|ods|xls|xlsx)$/u.test(normalizedName)
  )
    return "sheet";
  if (
    normalizedMediaType.includes("zip") ||
    normalizedMediaType.includes("compressed") ||
    /\.(?:7z|bz2|gz|rar|tar|tgz|zip)$/u.test(normalizedName)
  )
    return "archive";
  if (
    normalizedMediaType.includes("json") ||
    normalizedMediaType.includes("javascript") ||
    normalizedMediaType.includes("typescript") ||
    normalizedMediaType.includes("xml") ||
    /\.(?:c|cc|cpp|css|go|h|html|java|js|jsx|json|md|php|py|rb|rs|sh|sql|ts|tsx|vue|xml|yaml|yml)$/u.test(
      normalizedName,
    )
  )
    return "code";
  return "document";
}

export function shouldInitiallyCollapseUserRequest(text: string): boolean {
  const visualLines = text.split(/\r?\n/u).length;
  return text.length > userRequestCollapseCharacterThreshold || visualLines > 11;
}

function useElapsedSeconds(run: Run | undefined, recovering = false): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (run === undefined || recovering || !timedRunStatuses.has(run.status)) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [run, recovering]);
  if (run === undefined) return 0;
  const startedAt = Date.parse(run.createdAt);
  return Number.isFinite(startedAt) ? Math.max(0, Math.floor((now - startedAt) / 1_000)) : 0;
}

function elapsedLabel(seconds: number, t: Translate = zh): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? t("elapsedMinutesAndSeconds", minutes, rest) : t("elapsedSeconds", rest);
}

export function RunTimeline({
  run,
  events,
  recovering = false,
  offline = false,
  awaitingReply = false,
}: {
  readonly run: Run;
  readonly events: readonly RunEvent[];
  readonly recovering?: boolean;
  readonly offline?: boolean;
  /** 本页刚提交的输入还没有回复，当前持有的 Run 是上一轮的。 */
  readonly awaitingReply?: boolean;
}) {
  const { t } = useWorkspaceCopy();
  const progress = buildRunProgress(events, t);
  const isRunning = !recovering && timedRunStatuses.has(run.status);
  const isQueued = run.status === "queued";
  const isWaiting = run.status === "waiting";
  const settled =
    run.status === "succeeded" || run.status === "failed" || run.status === "cancelled";
  const catchingUp = awaitingReply && settled;
  const showActivity = isRunning || isQueued || catchingUp;
  const elapsed = useElapsedSeconds(run, recovering);

  const completedTodos = progress.todo?.todos.filter((todo) => todo.status === "completed").length;
  const currentTodo = progress.todo?.todos.find((todo) => todo.status === "in_progress");
  const defaultProgressExpanded = isRunning || isQueued || isWaiting;
  const progressDisclosureKey = `${run.id}:${run.status}:${recovering}`;
  const [progressDisclosure, setProgressDisclosure] = useState(() => ({
    key: progressDisclosureKey,
    open: defaultProgressExpanded,
  }));
  const progressExpanded =
    progressDisclosure.key === progressDisclosureKey
      ? progressDisclosure.open
      : defaultProgressExpanded;
  // 浏览器离线只影响观察，Run 状态以服务端为准。
  const disconnected = offline && (run.status === "queued" || run.status === "running");
  const summary = disconnected
    ? t("offlineWillResume")
    : catchingUp
      ? t("processingEllipsis")
      : recovering
        ? t("recovering")
        : run.status === "cancelled"
          ? t("stopped")
          : run.status === "failed"
            ? t("replied")
            : isWaiting
              ? t("awaitingYourInput")
              : isRunning
                ? progress.currentAction
                : isQueued
                  ? t("queued")
                  : run.status === "succeeded"
                    ? t("completed")
                    : t("ready");
  const summaryContent = (
    <div className="run-progress-primary">
      {progress.todo !== undefined ? (
        <ChevronRight className="run-progress-chevron" size={16} aria-hidden="true" />
      ) : showActivity ? (
        <LoaderCircle className="spin" size={16} aria-hidden="true" />
      ) : (
        <ChevronRight size={16} aria-hidden="true" />
      )}
      <div>
        <strong>{disconnected || catchingUp ? summary : (currentTodo?.content ?? summary)}</strong>
        {progress.todo !== undefined ? (
          <span>
            {completedTodos}/{progress.todo.todos.length}
          </span>
        ) : (
          isRunning && !disconnected && <span>{t("elapsedRunTime", elapsedLabel(elapsed, t))}</span>
        )}
      </div>
    </div>
  );
  const todoContent =
    progress.todo === undefined ? undefined : (
      <section className="run-todo" aria-label={t("taskChecklist")}>
        <div className="run-todo-heading">
          <span>{t("taskChecklist")}</span>
          <span>
            {completedTodos}/{progress.todo.todos.length}
          </span>
        </div>
        <ol className="run-todo-list">
          {progress.todo.todos.map((todo) => (
            <li className={`is-${todo.status}`} key={todo.id}>
              {todo.status === "completed" ? (
                <Check size={14} aria-hidden="true" />
              ) : todo.status === "in_progress" ? (
                <LoaderCircle className="spin" size={14} aria-hidden="true" />
              ) : (
                <Circle size={14} aria-hidden="true" />
              )}
              <span className="sr-only">
                {todo.status === "completed"
                  ? t("completedTaskLabel")
                  : todo.status === "in_progress"
                    ? t("inProgressTaskLabel")
                    : t("pendingTaskLabel")}
              </span>
              <span>{todo.content}</span>
            </li>
          ))}
        </ol>
      </section>
    );
  return (
    <section
      className={`run-progress ${showActivity ? "is-active" : ""}`}
      aria-label={t("runProgress")}
      aria-live="polite"
    >
      {todoContent === undefined ? (
        <div className="run-progress-summary">{summaryContent}</div>
      ) : (
        <details
          className="run-progress-details"
          open={progressExpanded}
          onToggle={(event) =>
            setProgressDisclosure({ key: progressDisclosureKey, open: event.currentTarget.open })
          }
        >
          <summary className="run-progress-summary">{summaryContent}</summary>
          {todoContent}
        </details>
      )}
    </section>
  );
}

function terminalFallbackAnswer(
  run: Run,
  blocks: readonly ConversationBlock[],
  t: Translate = zh,
): Extract<ConversationBlock, { type: "answer" }> | undefined {
  if (run.status !== "failed" && run.status !== "cancelled") return undefined;
  if (t !== zh && blocks.some((block) => block.type === "answer" && block.noticeCode !== undefined))
    return undefined;
  if (
    run.status === "failed" &&
    blocks.some(
      (block) =>
        block.type === "finalization" &&
        block.callId === `${run.id}/closing-answer` &&
        block.status === "committed",
    )
  )
    return undefined;
  return {
    id: `runtime-terminal-fallback-${run.id}`,
    type: "answer",
    text: run.status === "cancelled" ? t("stopped") : t("modelError"),
    status: "completed",
  };
}

export function RunTranscript({
  run,
  events,
}: {
  readonly run: Run;
  readonly events: readonly RunEvent[];
}) {
  const { t } = useWorkspaceCopy();
  const { configuration } = useBranding();
  const progress = buildRunProgress(events, t);
  const projectedBlocks = useConversationBlocks(events);
  const fallback = terminalFallbackAnswer(run, projectedBlocks, t);
  const blocks = fallback === undefined ? projectedBlocks : [...projectedBlocks, fallback];
  if (
    progress.thinking === undefined &&
    blocks.length === 0 &&
    progress.finalMessage === undefined &&
    progress.waitingQuestion === undefined
  )
    return null;
  return (
    <section
      className="assistant-transcript"
      aria-label={t("replyBody", configuration.productName)}
    >
      {blocks.length > 0 && <AgentTurn run={run} blocks={blocks} />}
      {progress.waitingQuestion !== undefined && (
        <AssistantMessage label={t("inputRequired")} text={progress.waitingQuestion} />
      )}
    </section>
  );
}

const toolActionText: Record<
  ToolAction,
  { running: MessageKey; completed: MessageKey; failed: MessageKey }
> = {
  search: { running: "searchingWeb", completed: "searchedWeb", failed: "webSearchIncomplete" },
  fetch: { running: "readingWebpage", completed: "readWebpage", failed: "webReadIncomplete" },
  read: { running: "reading", completed: "read", failed: "readStepIncomplete" },
  create: { running: "creatingTool", completed: "created", failed: "createStepIncomplete" },
  write: { running: "writing", completed: "wrote", failed: "writeStepIncomplete" },
  edit: { running: "editing", completed: "edited", failed: "editStepIncomplete" },
  deliver: { running: "delivering", completed: "delivered", failed: "deliveryStepIncomplete" },
  command: { running: "runningCommand", completed: "ranCommand", failed: "commandIncomplete" },
  other: { running: "runningStep", completed: "completed", failed: "stepIncomplete" },
};

function toolTitle(block: Extract<ConversationBlock, { type: "tool" }>, t: Translate) {
  return t === zh || block.titleKey === undefined
    ? block.title
    : t(block.titleKey, block.titleSubject);
}

const toolErrorKeys: Readonly<Record<string, MessageKey>> = {
  EXEC_INVALID_ARGUMENTS: "invalidToolInput",
  EXEC_INVALID_ARGUMENT: "invalidToolInput",
  EXEC_TIMEOUT: "toolTimeout",
  EXEC_CANCELLED: "toolCancelled",
  EXEC_REJECTED: "toolRejected",
  EXEC_UNAVAILABLE: "serviceUnavailable",
  READ_INVALID_ARGUMENTS: "invalidToolInput",
  READ_INVALID_ARGUMENT: "invalidToolInput",
  READ_TIMEOUT: "toolTimeout",
  READ_CANCELLED: "toolCancelled",
  READ_REJECTED: "toolRejected",
  READ_UNAVAILABLE: "serviceUnavailable",
  READ_NOT_FOUND: "notFound",
  READ_OFFSET_OUT_OF_RANGE: "invalidToolInput",
  READ_IMAGE_TOO_LARGE: "toolImageTooLarge",
  READ_INVALID_IMAGE: "unsupportedFile",
  EDIT_INVALID_ARGUMENTS: "invalidToolInput",
  EDIT_INVALID_ARGUMENT: "invalidToolInput",
  EDIT_TIMEOUT: "toolTimeout",
  EDIT_CANCELLED: "toolCancelled",
  EDIT_REJECTED: "toolRejected",
  EDIT_UNAVAILABLE: "serviceUnavailable",
  EDIT_NOT_FOUND: "notFound",
  EDIT_EMPTY_OLD_TEXT: "invalidToolInput",
  EDIT_NO_CHANGE: "editNoChange",
  EDIT_NO_MATCH: "editNoMatch",
  EDIT_NOT_UNIQUE: "editNotUnique",
  EDIT_OVERLAP: "editOverlap",
  WRITE_INVALID_ARGUMENTS: "invalidToolInput",
  WRITE_INVALID_ARGUMENT: "invalidToolInput",
  WRITE_TIMEOUT: "toolTimeout",
  WRITE_CANCELLED: "toolCancelled",
  WRITE_REJECTED: "toolRejected",
  WRITE_UNAVAILABLE: "serviceUnavailable",
  WRITE_NOT_FOUND: "notFound",
  WRITE_PARENT_FAILED: "writeParentError",
  FILE_BUSY: "toolFileBusy",
  TODO_ARGUMENTS_INVALID: "invalidToolInput",
  AUTOMATION_ARGUMENTS_INVALID: "invalidToolInput",
  SKILL_ARGUMENTS_INVALID: "invalidToolInput",
  SKILL_NOT_INSTALLED: "skillUnavailable",
  SKILL_REVOKED: "skillUnavailable",
  SKILL_CONTENT_UNAVAILABLE: "skillUnavailable",
  SKILL_CONTEXT_LIMIT: "skillContextLimit",
  SKILL_PROTOCOL: "skillUnavailable",
  PTC_TOOL_INVALID_ARGUMENTS: "invalidToolInput",
};

function toolFailureLabel(
  failure: { readonly code: string; readonly message: string },
  t: Translate,
) {
  if (t === zh) return failure.message;
  return t(
    Object.hasOwn(toolErrorKeys, failure.code)
      ? (toolErrorKeys[failure.code] ?? "requestError")
      : "requestError",
  );
}

/** 汇总已完成的网页搜索/读取调用，避免折叠后只剩「思考完成」或「查看执行过程」而隐藏联网事实。 */
function summarizeCompletedWebTools(
  items: readonly ConversationBlock[],
  t: Translate = zh,
): string | undefined {
  const completedSearch = items.filter(
    (item): item is Extract<ConversationBlock, { type: "tool" }> =>
      item.type === "tool" && item.status === "completed" && item.action === "search",
  );
  const completedFetch = items.filter(
    (item): item is Extract<ConversationBlock, { type: "tool" }> =>
      item.type === "tool" && item.status === "completed" && item.action === "fetch",
  );
  const total = completedSearch.length + completedFetch.length;
  if (total === 0) return undefined;
  if (total === 1) {
    const single = completedSearch[0] ?? completedFetch[0];
    if (single?.title !== undefined) {
      return `${t(toolActionText[single.action].completed)} · ${single.title}`;
    }
  }
  const parts: string[] = [];
  if (completedSearch.length === 1) parts.push(t("searchedWeb"));
  else if (completedSearch.length > 1) parts.push(t("searchCount", completedSearch.length));
  if (completedFetch.length === 1) parts.push(t("readWebpage"));
  else if (completedFetch.length > 1) parts.push(t("webpageReadCount", completedFetch.length));
  return parts.join(" · ");
}

function ToolActivity({
  block,
  live = false,
}: {
  readonly block: Extract<ConversationBlock, { type: "tool" }>;
  readonly live?: boolean;
}) {
  const { t } = useWorkspaceCopy();
  const title = toolTitle(block, t);
  const running = live && block.status === "running";
  const status = !running && block.status === "running" ? "unconfirmed" : block.status;
  return (
    <div className={`activity-item tool-activity is-${status}`}>
      {running ? (
        <LoaderCircle className="spin" size={14} aria-hidden="true" />
      ) : block.status !== "completed" ? (
        <TriangleAlert size={14} aria-hidden="true" />
      ) : (
        <Check size={14} aria-hidden="true" />
      )}
      <span>{running ? t(toolActionText[block.action].running) : settledToolLabel(block, t)}</span>
      {title !== undefined && <strong>· {title}</strong>}
      {block.status === "failed" && block.failure !== undefined && (
        <span className="tool-failure-detail">{toolFailureLabel(block.failure, t)}</span>
      )}
    </div>
  );
}

function settledToolLabel(block: Extract<ConversationBlock, { type: "tool" }>, t: Translate = zh) {
  return block.status === "running"
    ? t("toolResultMissing")
    : t(toolActionText[block.action][block.status]);
}

function ThinkingActivity({
  block,
  runIsLive,
  recovering,
}: {
  readonly block: Extract<ConversationBlock, { type: "thinking" }>;
  readonly runIsLive: boolean;
  readonly recovering: boolean;
}) {
  const { t } = useWorkspaceCopy();
  const label = thinkingActivityLabel(block, recovering, t);
  return (
    <details className="activity-item thinking-activity">
      <summary>
        <ChevronRight className="thinking-activity-chevron" size={14} aria-hidden="true" />
        <span>{label}</span>
      </summary>
      <div className="thinking-activity-content">
        <AssistantMarkdown text={block.text} streaming={block.status === "running" && runIsLive} />
      </div>
    </details>
  );
}

function thinkingActivityLabel(
  block: Extract<ConversationBlock, { type: "thinking" }>,
  recovering: boolean,
  t: Translate = zh,
) {
  if (block.status === "completed") return t("thinkingDone");
  return recovering ? t("recovering") : t("thinkingEnded");
}

function ActivityGroup({
  runIsLive,
  recovering,
  items,
}: {
  readonly runIsLive: boolean;
  readonly recovering: boolean;
  readonly items: readonly (
    | Extract<ConversationBlock, { type: "thinking" }>
    | Extract<ConversationBlock, { type: "tool" }>
  )[];
}) {
  const { t } = useWorkspaceCopy();
  const active = runIsLive
    ? [...items].reverse().find((item) => item.status === "running")
    : undefined;
  const completed = runIsLive ? items.filter((item) => item.status !== "running") : items;
  const lastCompleted = completed.at(-1);
  const lastTitle = lastCompleted?.type === "tool" ? toolTitle(lastCompleted, t) : undefined;
  const activeTitle = active?.type === "tool" ? toolTitle(active, t) : undefined;
  const webSummary = summarizeCompletedWebTools(completed, t);
  const completedSummary =
    lastCompleted?.type === "thinking"
      ? webSummary === undefined
        ? thinkingActivityLabel(lastCompleted, recovering, t)
        : `${webSummary} · ${thinkingActivityLabel(lastCompleted, recovering, t)}`
      : lastCompleted?.type === "tool"
        ? (lastCompleted.action === "search" || lastCompleted.action === "fetch") &&
          lastCompleted.status === "completed" &&
          webSummary !== undefined
          ? webSummary
          : `${settledToolLabel(lastCompleted, t)}${lastTitle === undefined ? "" : ` · ${lastTitle}`}`
        : t("activity");
  const summary =
    active?.type === "thinking"
      ? t("thinking")
      : active?.type === "tool"
        ? `${t(toolActionText[active.action].running)}${activeTitle === undefined ? "" : ` · ${activeTitle}`}`
        : completedSummary;
  const onlyItem = active === undefined && items.length === 1 ? items[0] : undefined;
  if (onlyItem?.type === "thinking") {
    return <ThinkingActivity block={onlyItem} runIsLive={runIsLive} recovering={recovering} />;
  }
  if (onlyItem?.type === "tool") {
    return <ToolActivity block={onlyItem} />;
  }
  return (
    <details className={`activity-group ${active === undefined ? "is-completed" : "is-running"}`}>
      <summary>
        {active === undefined ? (
          <ChevronRight className="activity-group-chevron" size={14} aria-hidden="true" />
        ) : (
          <LoaderCircle className="spin" size={14} aria-hidden="true" />
        )}
        <strong>{summary}</strong>
      </summary>
      {completed.length > 0 && (
        <div className="activity-group-content">
          {completed.map((item) =>
            item.type === "thinking" ? (
              <ThinkingActivity
                key={item.id}
                block={item}
                runIsLive={runIsLive}
                recovering={recovering}
              />
            ) : (
              <ToolActivity key={item.id} block={item} />
            ),
          )}
        </div>
      )}
    </details>
  );
}

function answerText(block: Extract<ConversationBlock, { type: "answer" }>, run: Run, t: Translate) {
  if (block.noticeCode === undefined || t === zh) return block.text;
  if (run.status === "cancelled" || block.noticeCode === "CANCELLED") return t("stopped");
  if (run.status === "failed" || block.text === zh("modelError") || block.noticeCode === "PROVIDER")
    return t("modelError");
  if (block.noticeCode === "EXTERNAL_TOOL_RESULT_UNKNOWN") return t("outcomeUnknown");
  return t("requestError");
}

function AgentTurn({
  run,
  blocks,
  recovering = false,
  onProcessExpand,
  processLoading = false,
  processLoadFailed = false,
  footer,
}: {
  readonly run: Run;
  readonly blocks: readonly ConversationBlock[];
  readonly recovering?: boolean;
  readonly onProcessExpand?: () => void;
  readonly processLoading?: boolean;
  readonly processLoadFailed?: boolean;
  readonly footer?: ReactNode;
}) {
  const { t } = useWorkspaceCopy();
  const { configuration } = useBranding();
  const markerIndex = blocks.findLastIndex((block) => block.type === "finalization");
  const marker = markerIndex < 0 ? undefined : blocks[markerIndex];
  const runIsLive = run.status === "running" && !recovering;
  const finalizationActive =
    marker?.type === "finalization" &&
    marker.callId !== `${run.id}/closing-answer` &&
    (marker.status === "committed" || (marker.status === "started" && runIsLive));
  const processBlocks = finalizationActive
    ? blocks.slice(0, markerIndex).filter((block) => block.type !== "finalization")
    : [];
  const processWebSummary = summarizeCompletedWebTools(processBlocks, t);
  const answerBlocks = finalizationActive
    ? blocks.slice(markerIndex + 1).filter((block) => block.type !== "finalization")
    : blocks.filter((block) => block.type !== "finalization");
  const renderBlocks = (items: readonly ConversationBlock[]) =>
    buildConversationSections(items).map((section) =>
      section.type === "activity" ? (
        <ActivityGroup
          key={section.id}
          runIsLive={runIsLive}
          recovering={recovering}
          items={section.items}
        />
      ) : section.type === "answer" ? (
        <div className="agent-answer-block" key={section.id}>
          <AssistantMarkdown
            text={answerText(section, run, t)}
            streaming={section.status === "streaming" && runIsLive}
          />
        </div>
      ) : (
        <ToolActivity key={section.id} block={section} live={runIsLive} />
      ),
    );
  return (
    <article
      className="message assistant-message agent-turn"
      aria-label={configuration.productName}
    >
      <span className="message-avatar" aria-hidden="true">
        <ReplyAvatar />
      </span>
      <div className="message-card">
        <span className="message-label">{configuration.productName}</span>
        <div className="agent-turn-blocks">
          {finalizationActive && processBlocks.length > 0 && (
            <details
              className="final-answer-process"
              onToggle={(event) => {
                if (event.currentTarget.open) onProcessExpand?.();
              }}
            >
              <summary>
                <ChevronRight
                  className="final-answer-process-chevron"
                  size={14}
                  aria-hidden="true"
                />
                <strong>
                  {processLoading
                    ? t("loadingActivity")
                    : processWebSummary === undefined
                      ? t("viewActivity")
                      : t("viewActivityWithDetails", processWebSummary)}
                </strong>
              </summary>
              <div className="final-answer-process-content">
                {renderBlocks(processBlocks)}
                {processLoadFailed && (
                  <small className="final-answer-process-error">{t("activityDetailsError")}</small>
                )}
              </div>
            </details>
          )}
          {renderBlocks(answerBlocks)}
          {finalizationActive && answerBlocks.length === 0 && marker.status === "started" && (
            <div className="final-answer-placeholder">
              <LoaderCircle className="spin" size={14} aria-hidden="true" />
              <span>{t("preparingFinalReply")}</span>
            </div>
          )}
        </div>
        {footer}
      </div>
    </article>
  );
}

type AssistantThreadContextMessage = ThreadContextMessage & { readonly role: "assistant" };

type AssistantTranscriptSegment = {
  readonly kind: "assistant";
  readonly runId: string;
  readonly messages: AssistantThreadContextMessage[];
  readonly after?: string;
  before?: string;
};

type ThreadTranscriptItem =
  | AssistantTranscriptSegment
  | { readonly kind: "message"; readonly message: ThreadContextMessage };

function buildThreadTranscriptItems(
  messages: readonly ThreadContextMessage[],
): readonly ThreadTranscriptItem[] {
  const items: ThreadTranscriptItem[] = [];
  let lastUserAt: string | undefined;
  let latestAssistantSegment: AssistantTranscriptSegment | undefined;
  for (const message of messages) {
    if (message.role === "assistant" && message.runId !== undefined) {
      const tail = items.at(-1);
      if (tail?.kind === "assistant" && tail.runId === message.runId) {
        tail.messages.push(message as AssistantThreadContextMessage);
        latestAssistantSegment = tail;
        continue;
      }
      const segment: AssistantTranscriptSegment = {
        kind: "assistant",
        runId: message.runId,
        messages: [message as AssistantThreadContextMessage],
        ...(lastUserAt === undefined ? {} : { after: lastUserAt }),
      };
      items.push(segment);
      latestAssistantSegment = segment;
      continue;
    }
    items.push({ kind: "message", message });
    if (message.role === "user") {
      if (latestAssistantSegment !== undefined) latestAssistantSegment.before = message.createdAt;
      lastUserAt = message.createdAt;
      latestAssistantSegment = undefined;
    }
  }
  return items;
}

function segmentedRunIds(
  items: readonly ThreadTranscriptItem[],
  messages: readonly ThreadContextMessage[],
): ReadonlySet<string> {
  const counts = new Map<string, number>();
  const segmented = new Set<string>();
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    const count = (counts.get(item.runId) ?? 0) + 1;
    counts.set(item.runId, count);
    if (count > 1) segmented.add(item.runId);
  }
  const seenAssistantRuns = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant" && message.runId !== undefined) {
      seenAssistantRuns.add(message.runId);
    } else if (
      message.role === "user" &&
      message.runId !== undefined &&
      seenAssistantRuns.has(message.runId)
    ) {
      segmented.add(message.runId);
    }
  }
  return segmented;
}

function eventsInTranscriptInterval(
  events: readonly RunEvent[],
  after: string | undefined,
  before: string | undefined,
): readonly RunEvent[] {
  // Thread Context 用户消息在 turn 安全点后持久化；时间边界禁止后续 steer 回复越过该消息。
  if (after === undefined && before === undefined) return events;
  const afterTime = after === undefined ? undefined : Date.parse(after);
  const beforeTime = before === undefined ? undefined : Date.parse(before);
  return events.filter((event) => {
    const occurredAt = Date.parse(event.occurredAt);
    if (!Number.isFinite(occurredAt)) return false;
    if (afterTime !== undefined && Number.isFinite(afterTime) && occurredAt <= afterTime)
      return false;
    if (beforeTime !== undefined && Number.isFinite(beforeTime) && occurredAt >= beforeTime)
      return false;
    return true;
  });
}

function HistoricalAgentTurn({
  runId,
  messages,
  loadRunEvents,
  footer,
}: {
  readonly runId: string;
  readonly messages: readonly AssistantThreadContextMessage[];
  readonly loadRunEvents?: (runId: string) => Promise<readonly RunEvent[]>;
  readonly loadAttachmentUrl?: (attachment: ThreadContextAttachment) => Promise<string>;
  readonly footer?: ReactNode;
}) {
  const [loadedEvents, setLoadedEvents] = useState<readonly RunEvent[] | undefined>();
  const [loadState, setLoadState] = useState<"idle" | "loading" | "failed">("idle");
  const finalMessages = messages.filter((message) => message.phase === "final_answer");
  if (finalMessages.length === 0) {
    return (
      <>
        <AssistantMessage text={messages.map((message) => message.text).join("\n\n")} />
        {footer}
      </>
    );
  }
  const fallbackBlocks: ConversationBlock[] = [
    ...messages
      .filter((message) => message.phase !== "final_answer")
      .map((message) => ({
        id: `persisted-process-${message.sequence}`,
        type: "answer" as const,
        text: message.text,
        status: "completed" as const,
      })),
    {
      id: `persisted-finalization-${runId}`,
      type: "finalization" as const,
      callId: `persisted-${runId}`,
      status: "committed" as const,
    },
    ...finalMessages.map((message) => ({
      id: `persisted-final-${message.sequence}`,
      type: "answer" as const,
      text: message.text,
      status: "completed" as const,
    })),
  ];
  const projected = loadedEvents === undefined ? undefined : buildConversationBlocks(loadedEvents);
  const blocks =
    projected?.some((block) => block.type === "finalization" && block.status === "committed") ===
    true
      ? projected
      : fallbackBlocks;
  const loadProcess = () => {
    if (loadRunEvents === undefined || loadedEvents !== undefined || loadState !== "idle") return;
    setLoadState("loading");
    void loadRunEvents(runId).then(
      (events) => {
        setLoadedEvents(events);
        setLoadState("idle");
      },
      () => setLoadState("failed"),
    );
  };
  const run: Run = {
    id: runId,
    threadId: "historical",
    status: "succeeded",
    createdAt: messages[0]?.createdAt ?? "",
    updatedAt: messages.at(-1)?.createdAt ?? "",
  };
  return (
    <AgentTurn
      run={run}
      blocks={blocks}
      onProcessExpand={loadProcess}
      processLoading={loadState === "loading"}
      processLoadFailed={loadState === "failed"}
      {...(footer === undefined ? {} : { footer })}
    />
  );
}

function canPreviewUserAttachment(attachment: ThreadContextAttachment): boolean {
  return new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]).has(attachment.mediaType);
}

function ImagePreviewDialog({
  name,
  url,
  onClose,
}: {
  readonly name: string;
  readonly url: string;
  readonly onClose: () => void;
}) {
  const { t } = useWorkspaceCopy();
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div
      className="image-preview-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={t("namedImagePreview", name)}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        type="button"
        className="image-preview-dialog-close"
        aria-label={t("closeImagePreview")}
        onClick={onClose}
      >
        <X size={20} aria-hidden="true" />
      </button>
      <img src={url} alt={name} />
    </div>
  );
}

function UserRequestAttachment({
  attachment,
  loadAttachmentUrl,
}: {
  readonly attachment: ThreadContextAttachment;
  readonly loadAttachmentUrl?: (attachment: ThreadContextAttachment) => Promise<string>;
}) {
  const { t, locale } = useWorkspaceCopy();
  const previewable = canPreviewUserAttachment(attachment);
  const attachmentIdentity = `${attachment.resourceId}:${attachment.versionId}`;
  const attachmentRef = useRef(attachment);
  attachmentRef.current = attachment;
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    if (!previewable || loadAttachmentUrl === undefined) return;
    let active = true;
    setUrl(undefined);
    setFailed(false);
    // Run 轮询会重建消息投影对象；预览只随不可变的 ResourceVersion 身份变化，避免重复清空图片。
    void loadAttachmentUrl(attachmentRef.current).then(
      (resolved) => {
        const currentIdentity = `${attachmentRef.current.resourceId}:${attachmentRef.current.versionId}`;
        if (active && currentIdentity === attachmentIdentity) setUrl(resolved);
      },
      () => {
        const currentIdentity = `${attachmentRef.current.resourceId}:${attachmentRef.current.versionId}`;
        if (active && currentIdentity === attachmentIdentity) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [attachmentIdentity, loadAttachmentUrl, previewable]);

  return (
    <li className={`user-request-attachment${previewable ? " is-image" : ""}`}>
      {url === undefined ? (
        <div
          className="user-request-attachment-placeholder"
          role="img"
          aria-label={attachment.name}
        >
          {previewable && !failed ? (
            <LoaderCircle className="spin" size={18} aria-hidden="true" />
          ) : (
            <FileTypeIcon name={attachment.name} mediaType={attachment.mediaType} />
          )}
        </div>
      ) : (
        <button
          type="button"
          className="user-request-attachment-preview"
          aria-label={t("previewNamedImage", attachment.name)}
          onClick={() => setPreviewOpen(true)}
        >
          <img src={url} alt={attachment.name} />
        </button>
      )}
      <span className="user-request-attachment-meta">
        <strong title={attachment.name}>{attachment.name}</strong>
        <small>{formatArtifactSize(attachment.sizeBytes, locale)}</small>
      </span>
      {previewOpen && url !== undefined && (
        <ImagePreviewDialog
          name={attachment.name}
          url={url}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </li>
  );
}

function UserRequestMessage({
  text,
  attachments = [],
  loadAttachmentUrl,
  pendingInput,
  mergedIntoTask = false,
  sequence,
  marked = false,
}: {
  readonly sequence?: number;
  /** 搜索直达的目标：短暂标出，并展开折叠内容。 */
  readonly marked?: boolean;
  readonly mergedIntoTask?: boolean;
  readonly text: string;
  readonly attachments?: readonly ThreadContextAttachment[];
  readonly loadAttachmentUrl?: (attachment: ThreadContextAttachment) => Promise<string>;
  readonly pendingInput?: PendingThreadInputView;
}) {
  const { t } = useWorkspaceCopy();
  const contentRef = useRef<HTMLParagraphElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(() =>
    shouldInitiallyCollapseUserRequest(text),
  );
  const [expanded, setExpanded] = useState(false);

  // Thread 用户输入一经创建不可改写；宽度变化由观察器重新测量，避免每次展开状态变化都重建观察器。
  useEffect(() => {
    const content = contentRef.current;
    if (content === null) return;
    const updateOverflow = () => {
      setIsOverflowing(content.scrollHeight > userRequestCollapsedHeight + 1);
    };
    updateOverflow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (marked) setExpanded(true);
  }, [marked]);

  const collapsed = isOverflowing && !expanded;
  return (
    <article
      className={`message user-request${pendingInput === undefined ? "" : " is-pending"}${marked ? " is-marked" : ""}`}
      {...(sequence === undefined ? {} : { "data-context-sequence": sequence, tabIndex: -1 })}
    >
      {attachments.length > 0 && (
        <ul className="user-request-attachments" aria-label={t("messageAttachments")}>
          {attachments.map((attachment) => (
            <UserRequestAttachment
              attachment={attachment}
              {...(loadAttachmentUrl === undefined ? {} : { loadAttachmentUrl })}
              key={`${attachment.resourceId}:${attachment.versionId}`}
            />
          ))}
        </ul>
      )}
      <div className="message-card">
        <p ref={contentRef} className={`user-request-content${collapsed ? " is-collapsed" : ""}`}>
          {readFileReferences(text).text}
        </p>
        <MessageFileReferences text={text} />
        {isOverflowing && (
          <button
            type="button"
            className="user-request-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? t("collapse") : t("expand")}
            {expanded ? (
              <ChevronUp size={15} aria-hidden="true" />
            ) : (
              <ChevronDown size={15} aria-hidden="true" />
            )}
          </button>
        )}
        {pendingInput !== undefined && (
          <small className={`conversation-input-status is-${pendingInput.disposition}`}>
            {threadInputDispositionLabel(pendingInput, t)}
          </small>
        )}
        {mergedIntoTask && (
          <small className="conversation-input-status">{t("inputMergedIntoTask")}</small>
        )}
      </div>
    </article>
  );
}

export function ThreadTranscript({
  messages,
  pendingInputs = [],
  currentRun,
  currentRunEvents = [],
  recoveringRun = false,
  eventsComplete = false,
  loadRunEvents,
  loadAttachmentUrl,
  feedbackApi,
  threadId,
  artifactsByRun = {},
  onPreviewArtifact,
  onDownloadArtifact,
  markedSequence,
}: {
  readonly markedSequence?: number | undefined;
  readonly messages: readonly ThreadContextMessage[];
  readonly pendingInputs?: readonly PendingThreadInputView[];
  readonly currentRun?: Run;
  readonly currentRunEvents?: readonly RunEvent[];
  readonly recoveringRun?: boolean;
  readonly eventsComplete?: boolean;
  readonly loadRunEvents?: (runId: string) => Promise<readonly RunEvent[]>;
  readonly loadAttachmentUrl?: (attachment: ThreadContextAttachment) => Promise<string>;
  readonly feedbackApi?: Pick<
    RuntimeApi,
    "getRunFeedback" | "putRunFeedback" | "deleteRunFeedback"
  >;
  readonly threadId?: string;
  readonly artifactsByRun?: Readonly<Record<string, readonly Artifact[]>>;
  readonly onPreviewArtifact?: (artifactId: string) => void;
  readonly onDownloadArtifact?: (artifactId: string) => void;
}) {
  const { t } = useWorkspaceCopy();
  if (messages.length === 0 && pendingInputs.length === 0 && currentRun === undefined) return null;
  const transcriptItems = buildThreadTranscriptItems(messages);
  const segmentedRuns = segmentedRunIds(transcriptItems, messages);
  const currentRunTail =
    currentRun === undefined
      ? undefined
      : [...messages]
          .reverse()
          .find(
            (message) =>
              message.runId === currentRun.id &&
              (message.role === "user" || message.role === "assistant"),
          );
  const hasCurrentRunTail =
    currentRun !== undefined && currentRunTail?.role === "user" && segmentedRuns.has(currentRun.id);
  const tailEvents = hasCurrentRunTail
    ? eventsInTranscriptInterval(currentRunEvents, currentRunTail.createdAt, undefined)
    : [];
  // 当前回合内已写出「已停止」时，不再重复持久化的取消通知。
  const stopShownInTurn =
    currentRun?.status === "cancelled" &&
    eventsComplete &&
    !messages.some(
      (message) =>
        message.runId === currentRun.id &&
        message.role === "assistant" &&
        message.phase === "final_answer",
    );
  // 同一 Run 的第二条起的用户消息，是运行中追加并已被这次任务接收的输入。
  const mergedSequences = new Set<number>();
  const runsWithInput = new Set<string>();
  for (const message of messages) {
    if (message.role !== "user" || message.runId === undefined) continue;
    if (runsWithInput.has(message.runId)) mergedSequences.add(message.sequence);
    else runsWithInput.add(message.runId);
  }
  const content = transcriptItems.map((item) =>
    stopShownInTurn &&
    item.kind === "message" &&
    item.message.role === "runtime" &&
    item.message.runId === currentRun?.id &&
    item.message.text === zh("runtimeCancelled") ? null : item.kind === "message" &&
      item.message.role === "user" ? (
      <UserRequestMessage
        text={item.message.text}
        mergedIntoTask={mergedSequences.has(item.message.sequence)}
        sequence={item.message.sequence}
        marked={item.message.sequence === markedSequence}
        {...(item.message.attachments === undefined
          ? {}
          : { attachments: item.message.attachments })}
        {...(loadAttachmentUrl === undefined ? {} : { loadAttachmentUrl })}
        key={item.message.sequence}
      />
    ) : item.kind === "assistant" ? (
      (() => {
        const firstMessage = item.messages[0];
        if (firstMessage === undefined) return null;
        const segmented = segmentedRuns.has(item.runId);
        if (currentRun !== undefined && item.runId === currentRun.id) {
          const segmentEvents = segmented
            ? eventsInTranscriptInterval(currentRunEvents, item.after, item.before)
            : currentRunEvents;
          return (
            <CurrentAgentTurn
              eventsComplete={eventsComplete}
              key={
                segmented
                  ? `current-${currentRun.id}:${firstMessage.sequence}`
                  : `current-${currentRun.id}`
              }
              run={currentRun}
              recovering={recoveringRun}
              events={segmentEvents}
              messages={item.messages}
              artifacts={artifactsByRun[item.runId] ?? []}
              {...(onPreviewArtifact === undefined ? {} : { onPreviewArtifact })}
              {...(onDownloadArtifact === undefined ? {} : { onDownloadArtifact })}
              {...(feedbackApi === undefined ? {} : { feedbackApi })}
            />
          );
        }
        const loadSegmentEvents =
          loadRunEvents === undefined
            ? undefined
            : segmented
              ? async (runId: string) =>
                  eventsInTranscriptInterval(await loadRunEvents(runId), item.after, item.before)
              : loadRunEvents;
        const feedbackControl =
          feedbackApi !== undefined && threadId !== undefined ? (
            <RunFeedbackControl api={feedbackApi} threadId={threadId} runId={item.runId} />
          ) : undefined;
        return (
          <Fragment key={`historical-feedback-${item.runId}-${firstMessage.sequence}`}>
            <HistoricalAgentTurn
              key={firstMessage.sequence}
              runId={item.runId}
              messages={item.messages}
              {...(loadSegmentEvents === undefined ? {} : { loadRunEvents: loadSegmentEvents })}
              {...(feedbackControl === undefined ? {} : { footer: feedbackControl })}
            />
            {(artifactsByRun[item.runId]?.length ?? 0) > 0 &&
              onPreviewArtifact !== undefined &&
              onDownloadArtifact !== undefined && (
                <InlineArtifactDelivery
                  artifacts={artifactsByRun[item.runId] ?? []}
                  onPreview={onPreviewArtifact}
                  onDownload={onDownloadArtifact}
                />
              )}
          </Fragment>
        );
      })()
    ) : item.kind === "message" && item.message.role === "assistant" ? (
      <AssistantMessage key={item.message.sequence} text={item.message.text} />
    ) : item.kind === "message" &&
      item.message.text === zh("modelError") &&
      item.message.runId === currentRun?.id ? null : item.kind === "message" &&
      item.message.text === zh("modelError") ? (
      <AssistantMessage key={item.message.sequence} text={t("modelError")} />
    ) : item.kind === "message" && shouldDisplayRuntimeContextMessage(item.message.text) ? (
      <p className="runtime-context-notice" key={item.message.sequence}>
        {runtimeNotice(item.message.text, t)}
      </p>
    ) : null,
  );
  for (const input of pendingInputs) {
    content.push(
      <UserRequestMessage
        text={input.text}
        {...(input.attachments === undefined ? {} : { attachments: input.attachments })}
        {...(loadAttachmentUrl === undefined ? {} : { loadAttachmentUrl })}
        pendingInput={input}
        key={input.localId}
      />,
    );
  }
  if (currentRun !== undefined && hasCurrentRunTail) {
    content.push(
      <CurrentAgentTurn
        eventsComplete={eventsComplete}
        key={`current-run-tail-${currentRun.id}-${currentRunTail?.sequence ?? "unknown"}`}
        run={currentRun}
        recovering={recoveringRun}
        events={tailEvents}
        artifacts={artifactsByRun[currentRun.id] ?? []}
        {...(onPreviewArtifact === undefined ? {} : { onPreviewArtifact })}
        {...(onDownloadArtifact === undefined ? {} : { onDownloadArtifact })}
        {...(feedbackApi === undefined ? {} : { feedbackApi })}
      />,
    );
  } else if (
    currentRun !== undefined &&
    !messages.some((message) => message.role === "assistant" && message.runId === currentRun.id)
  ) {
    content.push(
      <CurrentAgentTurn
        eventsComplete={eventsComplete}
        key={`current-${currentRun.id}`}
        run={currentRun}
        recovering={recoveringRun}
        events={currentRunEvents}
        artifacts={artifactsByRun[currentRun.id] ?? []}
        {...(onPreviewArtifact === undefined ? {} : { onPreviewArtifact })}
        {...(onDownloadArtifact === undefined ? {} : { onDownloadArtifact })}
        {...(feedbackApi === undefined ? {} : { feedbackApi })}
      />,
    );
  }
  return (
    <section className="assistant-transcript" aria-label={t("conversationTranscript")}>
      {content}
    </section>
  );
}

function RunFeedbackControl({
  api,
  threadId,
  runId,
}: {
  readonly api: Pick<RuntimeApi, "getRunFeedback" | "putRunFeedback" | "deleteRunFeedback">;
  readonly threadId: string;
  readonly runId: string;
}) {
  const { t } = useWorkspaceCopy();
  const [feedback, setFeedback] = useState<RunFeedback | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [comment, setComment] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [rating, setRating] = useState<"up" | "down">();
  const editVersion = useRef(0);
  const mutationVersion = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let active = true;
    const initialEditVersion = editVersion.current;
    const initialMutationVersion = mutationVersion.current;
    setLoadState("loading");
    void api
      .getRunFeedback(threadId, runId)
      .then((value) => {
        if (
          active &&
          initialEditVersion === editVersion.current &&
          initialMutationVersion === mutationVersion.current
        ) {
          setFeedback(value.feedback);
          setComment(value.feedback?.comment ?? "");
          setRating(value.feedback?.rating);
        }
        if (active) setLoadState("ready");
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadState(
            error instanceof ApiError && (error.status === 403 || error.status === 404)
              ? "unavailable"
              : "ready",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [api, threadId, runId]);

  useEffect(() => {
    if (open && !pending) {
      textareaRef.current?.focus();
    }
  }, [open, pending]);

  // 评分点击即保存，附言只是对同一条反馈的后续更新。
  const selectRating = async (nextRating: "up" | "down") => {
    editVersion.current += 1;
    setRating(nextRating);
    if (!open) {
      setComment(feedback?.comment ?? "");
    }
    setSaveError(false);
    setOpen(true);
    if (feedback?.rating === nextRating) return;
    mutationVersion.current += 1;
    setPending(true);
    try {
      // PUT 整体覆盖记录，改评分时须带上已保存的附言，避免被清空。
      const value = await api.putRunFeedback(threadId, runId, nextRating, feedback?.comment);
      setFeedback(value.feedback);
      setRating(value.feedback.rating);
    } catch {
      setRating(feedback?.rating);
      setOpen(open && feedback !== null);
      setSaveError(true);
    } finally {
      setPending(false);
    }
  };

  const cancelDraft = () => {
    setOpen(false);
    setRating(feedback?.rating);
    setComment(feedback?.comment ?? "");
    setSaveError(false);
  };

  const save = async () => {
    if (rating === undefined) return;
    mutationVersion.current += 1;
    setSaveError(false);
    setPending(true);
    try {
      const trimmedComment = comment.trim();
      const value = await api.putRunFeedback(threadId, runId, rating, trimmedComment || undefined);
      setFeedback(value.feedback);
      setComment(value.feedback?.comment ?? "");
      setRating(value.feedback?.rating);
      setOpen(false);
    } catch {
      setSaveError(true);
    } finally {
      setPending(false);
    }
  };

  const revoke = async () => {
    mutationVersion.current += 1;
    setSaveError(false);
    setPending(true);
    try {
      await api.deleteRunFeedback(threadId, runId);
      setFeedback(null);
      setComment("");
      setRating(undefined);
      setOpen(false);
    } catch {
      setSaveError(true);
    } finally {
      setPending(false);
    }
  };

  if (loadState === "unavailable") return null;
  const activeRating = open ? rating : feedback?.rating;
  const isSubmitted = !open && loadState === "ready" && feedback !== null;
  const visualState = open ? "expanded" : isSubmitted ? "submitted" : "default";
  const upTooltip =
    feedback?.rating === "up" && !open
      ? t("markedHelpful")
      : feedback !== null && !open
        ? t("markHelpfulInstead")
        : t("helpful");
  const downTooltip =
    feedback?.rating === "down" && !open
      ? t("markedUnhelpful")
      : feedback !== null && !open
        ? t("markUnhelpfulInstead")
        : t("unhelpful");
  const panelTitle =
    feedback?.rating !== rating
      ? t("savingFeedback")
      : rating === "down"
        ? t("feedbackImprovementPrompt")
        : t("feedbackHelpfulPrompt");
  const panelPlaceholder =
    rating === "down" ? t("feedbackImprovementPlaceholder") : t("feedbackHelpfulPlaceholder");

  return (
    <fieldset className="run-feedback" data-state={visualState} aria-label={t("responseFeedback")}>
      <div className="run-feedback-bar">
        <button
          type="button"
          className="rf-icon-btn"
          data-rating="up"
          disabled={pending || loadState === "loading"}
          aria-pressed={activeRating === "up"}
          aria-label={upTooltip}
          onClick={() => void selectRating("up")}
        >
          <ThumbsUp size={15} strokeWidth={1.75} aria-hidden="true" />
          <span className="rf-tooltip" aria-hidden="true">
            {upTooltip}
          </span>
        </button>
        <button
          type="button"
          className="rf-icon-btn"
          data-rating="down"
          disabled={pending || loadState === "loading"}
          aria-pressed={activeRating === "down"}
          aria-label={downTooltip}
          onClick={() => void selectRating("down")}
        >
          <ThumbsDown size={15} strokeWidth={1.75} aria-hidden="true" />
          <span className="rf-tooltip" aria-hidden="true">
            {downTooltip}
          </span>
        </button>
        {isSubmitted && (
          <>
            <span className="rf-divider" aria-hidden="true" />
            <span className="rf-submitted-meta">
              <span className="rf-submitted-badge">
                <Check size={13} strokeWidth={2.2} aria-hidden="true" />
                {t("thanksForFeedback")}
              </span>
              {feedback.comment && (
                <span className="rf-comment-preview" title={feedback.comment}>
                  “{feedback.comment}”
                </span>
              )}
              <button
                type="button"
                className="rf-text-action"
                disabled={pending}
                onClick={() => {
                  editVersion.current += 1;
                  setRating(feedback.rating);
                  setComment(feedback.comment ?? "");
                  setSaveError(false);
                  setOpen(true);
                }}
              >
                {feedback.comment ? t("editFeedbackNote") : t("addFeedbackNote")}
              </button>
              <button
                type="button"
                className="rf-text-action is-revoke"
                disabled={pending}
                onClick={() => void revoke()}
              >
                {t("revoke")}
              </button>
            </span>
          </>
        )}
      </div>
      {open && (
        <div className="rf-panel">
          <div className="rf-panel-head">
            <span className="rf-panel-title">{panelTitle}</span>
            <button
              type="button"
              className="rf-panel-close"
              disabled={pending}
              aria-label={t("hideFeedbackNote")}
              onClick={cancelDraft}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <textarea
            ref={textareaRef}
            className="rf-textarea"
            rows={2}
            maxLength={2000}
            disabled={pending}
            aria-label={t("feedbackNote")}
            placeholder={panelPlaceholder}
            value={comment}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !pending) {
                event.preventDefault();
                cancelDraft();
              }
            }}
            onChange={(event) => {
              editVersion.current += 1;
              setComment(event.target.value);
              setSaveError(false);
            }}
          />
          <div className="rf-panel-footer">
            <span className="rf-hint">{t("feedbackNoteLength", comment.length)}</span>
            <div className="rf-panel-actions">
              <button
                type="button"
                className="rf-btn-cancel"
                disabled={pending}
                onClick={cancelDraft}
              >
                {t("hideFeedbackNote")}
              </button>
              <button
                type="button"
                className="rf-btn-submit"
                disabled={
                  pending || rating === undefined || comment.trim() === (feedback?.comment ?? "")
                }
                onClick={() => void save()}
              >
                {t("saveFeedbackNote")}
              </button>
            </div>
          </div>
        </div>
      )}
      {saveError && (
        <span className="rf-error" role="alert">
          {t("saveFeedbackError")}
        </span>
      )}
    </fieldset>
  );
}

function runtimeNotice(value: string, t: Translate): string {
  const key = (["legacyHistoryGap", "runtimeCancelled", "runtimeWaiting"] as const).find(
    (candidate) => value === zh(candidate),
  );
  return key === undefined ? (t === zh ? value : t("runtimeUpdate")) : t(key);
}

export function shouldDisplayRuntimeContextMessage(text: string): boolean {
  const normalized = text.trim();
  return (
    normalized !== zh("legacyRunIncomplete") &&
    normalized !== zh("legacyRunCompleted") &&
    normalized !== zh("legacyNoWorkspaceRevision")
  );
}

export type PendingThreadInputView = {
  readonly localId: string;
  readonly text: string;
  readonly attachments?: readonly ThreadContextAttachment[];
  readonly disposition:
    | "submitting"
    | "pending_steer"
    | "steered"
    | "queued"
    | "cancelled"
    | "rejected";
  readonly queuedForCurrentRun?: boolean;
};

function threadInputDispositionLabel(input: PendingThreadInputView, t: Translate = zh): string {
  switch (input.disposition) {
    case "submitting":
      return t("emailDeliverySending");
    case "pending_steer":
      return t("inputAfterCurrentStep");
    case "steered":
      return t("inputInCurrentTask");
    case "queued":
      return input.queuedForCurrentRun ? t("waitingForTaskStart") : t("inputAfterCurrentTask");
    case "cancelled":
      return t("cancelled");
    case "rejected":
      return t("messageUnsent");
  }
}

/**
 * Artifact 仍归属于整次 Run；抽屉用于集中操作，内联卡片保证交付物不会脱离 Agent 正文的阅读路径。
 */
export function InlineArtifactDelivery({
  artifacts,
  onPreview,
  onDownload,
  readOnly = false,
}: {
  readonly artifacts: readonly Artifact[];
  readonly readOnly?: boolean;
  readonly onPreview: (artifactId: string) => void;
  readonly onDownload: (artifactId: string) => void;
}) {
  const { t, locale } = useWorkspaceCopy();
  if (artifacts.length === 0) return null;
  return (
    <section className="inline-artifact-delivery" aria-labelledby="inline-deliverable-title">
      <div className="inline-artifact-heading">
        <div>
          <span className="message-label">{t("deliverables")}</span>
          <h2 id="inline-deliverable-title">{t("deliverableFiles")}</h2>
        </div>
        <span className="count-badge">{artifacts.length}</span>
      </div>
      <ul className="artifact-list inline-artifact-list">
        {artifacts.map((artifact) => (
          <li key={artifact.id}>
            <FileTypeIcon name={artifact.name} mediaType={artifact.mediaType} />
            <div className="artifact-details">
              <strong>{artifact.name}</strong>
              <small>
                {formatArtifactType(artifact.mediaType, artifact.name, t)}
                {artifact.sizeBytes === undefined
                  ? ""
                  : ` · ${formatArtifactSize(artifact.sizeBytes, locale)}`}
                {" · "}
                <time dateTime={artifact.createdAt}>
                  {formatDateTime(artifact.createdAt, locale)}
                </time>
              </small>
            </div>
            {!readOnly && (
              <fieldset className="artifact-actions">
                <legend className="sr-only">{t("fileActions", artifact.name)}</legend>
                {(filePreviewKind(artifact.name, artifact.mediaType) !== undefined ||
                  canPreviewArtifact(artifact.mediaType)) && (
                  <button
                    type="button"
                    className="artifact-action-button"
                    title={t("previewArtifact")}
                    aria-label={t("previewNamedFile", artifact.name)}
                    disabled={artifact.status !== "published"}
                    onClick={() => onPreview(artifact.id)}
                  >
                    <Eye size={16} />
                    <span>{t("preview")}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="artifact-action-button is-primary"
                  title={t("downloadArtifact")}
                  aria-label={t("downloadNamedFile", artifact.name)}
                  disabled={artifact.status !== "published"}
                  onClick={() => onDownload(artifact.id)}
                >
                  <Download size={16} />
                  <span>{t("download")}</span>
                </button>
              </fieldset>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function formatArtifactType(
  mediaType: string | undefined,
  name: string,
  t: Translate = zh,
): string {
  const normalized = mediaType?.split(";", 1)[0]?.trim().toLowerCase();
  const knownTypes: Readonly<Record<string, string>> = {
    "application/json": t("jsonFile"),
    "application/pdf": t("pdfDocument"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": t("excelWorkbook"),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": t("wordDocument"),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      t("powerpointPresentation"),
    "image/gif": t("gifImage"),
    "image/jpeg": t("jpegImage"),
    "image/png": t("pngImage"),
    "image/webp": t("webpImage"),
    "text/csv": t("csvFile"),
    "text/markdown": t("markdownDocument"),
    "text/plain": t("textFile"),
  };
  if (normalized !== undefined && knownTypes[normalized] !== undefined) {
    return knownTypes[normalized];
  }
  const extension = name.includes(".") ? name.split(".").pop()?.trim().toUpperCase() : undefined;
  return extension ? t("fileTypeFromExtension", extension) : t("file");
}

export function formatDateTime(value: string, locale: UiLocale): string {
  return new Date(value).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatArtifactSize(sizeBytes: number, locale: UiLocale = "zh-CN"): string {
  const format = (value: number, digits = 0) =>
    new Intl.NumberFormat(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  if (sizeBytes < 1_024) return `${format(sizeBytes)} B`;
  if (sizeBytes < 1_048_576) return `${format(sizeBytes / 1_024, sizeBytes < 10_240 ? 1 : 0)} KB`;
  return `${format(sizeBytes / 1_048_576, sizeBytes < 10_485_760 ? 1 : 0)} MB`;
}

export function NewThreadAgentWelcome({
  agent,
  onSuggestedQuestion,
}: {
  readonly agent?: AvailableAgent | undefined;
  readonly onSuggestedQuestion: (question: string) => void;
}) {
  const { t } = useWorkspaceCopy();
  const questions = Array.from(
    new Set(
      agent?.suggestedQuestions
        .map((question) => question.trim())
        .filter((item) => item.length > 0) ?? [],
    ),
  );
  if (questions.length === 0) return null;
  return (
    <div className="new-thread-agent-welcome">
      <section className="agent-welcome-questions" aria-label={t("suggestedQuestions")}>
        {questions.map((question) => (
          <button
            type="button"
            className="suggested-question"
            key={question}
            onClick={() => onSuggestedQuestion(question)}
          >
            {question}
          </button>
        ))}
      </section>
    </div>
  );
}

export function EmptyConversation({
  suggestedQuestions,
  onSuggestedQuestion,
}: {
  readonly suggestedQuestions?: readonly string[] | undefined;
  readonly onSuggestedQuestion?: (question: string) => void;
} = {}) {
  const { t } = useWorkspaceCopy();
  const questions = Array.from(
    new Set(
      (suggestedQuestions ?? [])
        .map((question) => question.trim())
        .filter((item) => item.length > 0),
    ),
  );
  if (questions.length === 0) return null;
  return (
    <div className="conversation-empty thread-empty-clean">
      <p>{t("suggestedQuestionsEmpty")}</p>
      <section className="agent-welcome-questions" aria-label={t("suggestedQuestions")}>
        {questions.map((question) => (
          <button
            type="button"
            className="suggested-question"
            key={question}
            onClick={() => onSuggestedQuestion?.(question)}
          >
            {question}
          </button>
        ))}
      </section>
    </div>
  );
}

export function RunRecoveryLoading() {
  const { t } = useWorkspaceCopy();
  return (
    <div className="conversation-empty" aria-live="polite">
      <LoaderCircle className="spin" size={18} aria-hidden="true" />
      <span>{t("restoringLatestRun")}</span>
    </div>
  );
}

type ComposerHistoryFileApi = Pick<RuntimeApi, "listHistoryFiles"> &
  Partial<Pick<RuntimeApi, "previewHistoryFile">>;

function appendComposerFiles(
  currentFiles: readonly File[],
  addedFiles: readonly File[],
  reservedSlots: number,
): readonly File[] {
  const availableSlots = Math.max(0, MAX_ATTACHMENTS_PER_INPUT - reservedSlots);
  return uniqueComposerFiles([...currentFiles, ...addedFiles]).slice(0, availableSlots);
}

function uniqueComposerFiles(files: readonly File[]): readonly File[] {
  return files.filter(
    (file, index, all) =>
      all.findIndex((candidate) => composerFileKey(candidate) === composerFileKey(file)) === index,
  );
}

function clipboardFileList(clipboardData: DataTransfer): readonly File[] {
  const directFiles = Array.from(clipboardData.files);
  if (directFiles.length > 0) return directFiles;
  return Array.from(clipboardData.items ?? []).flatMap((item) => {
    if (item.kind !== "file") return [];
    const file = item.getAsFile();
    return file === null ? [] : [file];
  });
}

function ComposerFileVisual({
  name,
  mediaType,
  previewUrl,
}: {
  readonly name: string;
  readonly mediaType: string;
  readonly previewUrl?: string | undefined;
}) {
  const { t } = useWorkspaceCopy();
  const kind = composerFileKind(name, mediaType);
  const [previewOpen, setPreviewOpen] = useState(false);
  return (
    <>
      {previewUrl === undefined ? (
        <span className={`composer-file-visual is-${kind}`} data-file-kind={kind}>
          <FileTypeIcon name={name} mediaType={mediaType} size={24} />
        </span>
      ) : (
        <button
          type="button"
          className={`composer-file-visual is-${kind}`}
          aria-label={t("previewNamedImage", name)}
          onClick={() => setPreviewOpen(true)}
        >
          <img className="composer-file-preview" src={previewUrl} alt="" />
        </button>
      )}
      {previewOpen && previewUrl !== undefined && (
        <ImagePreviewDialog name={name} url={previewUrl} onClose={() => setPreviewOpen(false)} />
      )}
    </>
  );
}

function ComposerLocalFileVisual({ file }: { readonly file: File }) {
  const [previewUrl, setPreviewUrl] = useState<string>();
  useEffect(() => {
    if (composerFileKind(file.name, file.type) !== "image") {
      setPreviewUrl(undefined);
      return;
    }
    if (typeof URL.createObjectURL !== "function") return;
    const nextPreviewUrl = URL.createObjectURL(file);
    setPreviewUrl(nextPreviewUrl);
    return () => {
      if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(nextPreviewUrl);
    };
  }, [file]);
  return <ComposerFileVisual name={file.name} mediaType={file.type} previewUrl={previewUrl} />;
}

function ComposerHistoryFileVisual({
  file,
  loadPreview,
}: {
  readonly file: HistoryFile;
  readonly loadPreview?: RuntimeApi["previewHistoryFile"] | undefined;
}) {
  const [previewUrl, setPreviewUrl] = useState<string>();
  useEffect(() => {
    setPreviewUrl(undefined);
    if (composerFileKind(file.name, file.mediaType) !== "image" || loadPreview === undefined)
      return;
    let cancelled = false;
    void loadPreview(file)
      .then((url) => {
        if (!cancelled) setPreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) setPreviewUrl(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [file, loadPreview]);
  return <ComposerFileVisual name={file.name} mediaType={file.mediaType} previewUrl={previewUrl} />;
}

export function ConversationComposer({
  references,
  referenceCount = 0,
  input,
  files,
  disabled,
  onChange,
  onFilesChange,
  onSubmit,
  selectedHistoryFiles = [],
  onHistoryFilesChange,
  historyFileApi,
  upload,
}: {
  // 仅在能取得真实进度时才可展示百分比；当前上传接口不提供进度事件。
  readonly upload?:
    | { readonly status: "uploading" }
    | { readonly status: "failed"; readonly reason: string };
  readonly input: string;
  readonly files: readonly File[];
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
  readonly onFilesChange: (files: readonly File[]) => void;
  readonly onSubmit: FormEventHandler<HTMLFormElement>;
  readonly referenceCount?: number;
  readonly references?: ReactNode;
  readonly selectedHistoryFiles?: readonly HistoryFile[];
  readonly onHistoryFilesChange?: (files: readonly HistoryFile[]) => void;
  readonly historyFileApi?: ComposerHistoryFileApi;
}) {
  const { t } = useWorkspaceCopy();
  const { configuration } = useBranding();
  const [mentionFiles, setMentionFiles] = useState<readonly HistoryFile[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [rejected, setRejected] = useState<{
    readonly oversized: readonly string[];
    readonly overflow: number;
  }>({ oversized: [], overflow: 0 });
  // 超限文件在挂载时就拒绝，不等发送后由服务端返回错误。
  const attach = (added: readonly File[]) => {
    const oversized = added.filter((file) => file.size > MAX_RESOURCE_UPLOAD_BYTES);
    const accepted = added.filter((file) => file.size <= MAX_RESOURCE_UPLOAD_BYTES);
    const next = appendComposerFiles(files, accepted, selectedHistoryFiles.length);
    const requested = uniqueComposerFiles([...files, ...accepted]).length;
    setRejected({
      oversized: oversized.map((file) => file.name),
      overflow: requested - next.length,
    });
    onFilesChange(next);
  };
  const mention = activeHistoryMention(input);
  const mentionQuery = mention?.query;

  useEffect(() => {
    if (historyFileApi === undefined || mentionQuery === undefined) {
      setMentionFiles([]);
      setMentionLoading(false);
      setMentionActiveIndex(0);
      return;
    }
    let cancelled = false;
    setMentionLoading(true);
    const timer = window.setTimeout(() => {
      void historyFileApi
        .listHistoryFiles({ query: mentionQuery, limit: 8 })
        .then((page) => {
          if (cancelled) return;
          const seen = new Set<string>();
          const files = page.items
            .flatMap((task) => task.files)
            .filter((file) => {
              const key = composerHistoryFileKey(file);
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            })
            .slice(0, 8);
          setMentionFiles(files);
          setMentionActiveIndex(0);
        })
        .catch(() => {
          if (!cancelled) {
            setMentionFiles([]);
            setMentionActiveIndex(0);
          }
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [historyFileApi, mentionQuery]);

  const selectMention = (file: HistoryFile) => {
    if (mention === undefined || onHistoryFilesChange === undefined) return;
    const exists = selectedHistoryFiles.some(
      (selected) => composerHistoryFileKey(selected) === composerHistoryFileKey(file),
    );
    if (!exists) {
      const full = selectedHistoryFiles.length + files.length >= MAX_ATTACHMENTS_PER_INPUT;
      setRejected({ oversized: [], overflow: full ? 1 : 0 });
      if (!full) onHistoryFilesChange([...selectedHistoryFiles, file]);
    }
    onChange(removeActiveHistoryMention(input, mention));
    setMentionFiles([]);
    setMentionActiveIndex(0);
  };

  const hasInput =
    input.trim().length > 0 ||
    files.length > 0 ||
    selectedHistoryFiles.length > 0 ||
    referenceCount > 0;
  return (
    <form
      className="composer"
      onSubmit={onSubmit}
      onPaste={(event) => {
        const pastedFiles = clipboardFileList(event.clipboardData);
        if (pastedFiles.length === 0) return;
        event.preventDefault();
        attach(pastedFiles);
      }}
    >
      {references}
      {(files.length > 0 || selectedHistoryFiles.length > 0) && (
        <ul className="composer-files" aria-label={t("pendingFiles")}>
          {selectedHistoryFiles.map((file, index) => (
            <li
              className={`composer-file is-history ${
                composerFileKind(file.name, file.mediaType) === "image" ? "is-image" : ""
              }`}
              key={composerHistoryFileKey(file)}
            >
              <ComposerHistoryFileVisual
                file={file}
                loadPreview={historyFileApi?.previewHistoryFile}
              />
              <span className="composer-file-name" title={file.name}>
                {file.name}
              </span>
              <button
                type="button"
                aria-label={t("removeHistoryFile", file.entryName)}
                disabled={disabled}
                onClick={() =>
                  onHistoryFilesChange?.(
                    selectedHistoryFiles.filter((_candidate, ordinal) => ordinal !== index),
                  )
                }
              >
                <X size={13} />
              </button>
            </li>
          ))}
          {files.map((file, index) => (
            <li
              className={`composer-file ${
                composerFileKind(file.name, file.type) === "image" ? "is-image" : ""
              }`}
              key={composerFileKey(file)}
            >
              <ComposerLocalFileVisual file={file} />
              <span className="composer-file-name" title={file.name}>
                {file.name}
              </span>
              <button
                type="button"
                aria-label={t("removeFile", file.name)}
                disabled={disabled}
                onClick={() =>
                  onFilesChange(files.filter((_candidate, ordinal) => ordinal !== index))
                }
              >
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(rejected.oversized.length > 0 || rejected.overflow > 0) && (
        <div className="composer-rejected" role="alert">
          {rejected.oversized.map((name) => (
            <p key={name}>{t("attachmentTooLarge", name, uploadSizeLimitMb)}</p>
          ))}
          {rejected.overflow > 0 && (
            <p>{t("attachmentCountExceeded", MAX_ATTACHMENTS_PER_INPUT, rejected.overflow)}</p>
          )}
        </div>
      )}
      {mention !== undefined &&
        historyFileApi !== undefined &&
        (mentionLoading || mentionFiles.length > 0) && (
          <div className="history-mention-menu" role="listbox" aria-label={t("chooseHistoryFile")}>
            {mentionLoading && mentionFiles.length === 0 ? (
              <span>
                <LoaderCircle className="spin" size={15} />
                {t("searchingDrive")}
              </span>
            ) : (
              mentionFiles.map((file, index) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={index === mentionActiveIndex}
                  className={index === mentionActiveIndex ? "is-active" : undefined}
                  key={composerHistoryFileKey(file)}
                  onMouseEnter={() => setMentionActiveIndex(index)}
                  onClick={() => selectMention(file)}
                >
                  <FileTypeIcon name={file.entryName} mediaType={file.mediaType} size={24} />
                  <span>
                    <strong>{file.name}</strong>
                    <small>{file.taskName}</small>
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      <label className="sr-only" htmlFor="agent-request">
        {t("composerLabel", configuration.productName)}
      </label>
      <textarea
        id="agent-request"
        value={input}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("composerPlaceholder")}
        rows={2}
        disabled={disabled}
        style={{ resize: composerTextareaResize }}
        onKeyDown={(event) => {
          if (mention !== undefined && mentionFiles.length > 0) {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const direction = event.key === "ArrowDown" ? 1 : -1;
              setMentionActiveIndex(
                (current) => (current + direction + mentionFiles.length) % mentionFiles.length,
              );
              return;
            }
            if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
              event.preventDefault();
              const selected = mentionFiles[mentionActiveIndex];
              if (selected !== undefined) selectMention(selected);
              return;
            }
          }
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {upload?.status === "uploading" && (
        <p className="composer-uploading" role="status">
          {t("uploadingAttachments")}
        </p>
      )}
      {upload?.status === "failed" && (
        <div className="composer-rejected" role="alert">
          <p>{t("attachmentUploadFailed")}</p>
          <p>{upload.reason}</p>
        </div>
      )}
      <div className="composer-footer">
        <label
          className="attachment-button"
          title={t("attachOrPasteFiles", uploadSizeLimitMb, MAX_ATTACHMENTS_PER_INPUT)}
        >
          <Paperclip size={16} aria-hidden="true" />
          <span>{t("uploadOrPaste")}</span>
          <input
            type="file"
            multiple
            disabled={disabled}
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? []);
              attach(selected);
              event.target.value = "";
            }}
          />
        </label>
        <span>{t("sendShortcut")}</span>
        <button
          type="submit"
          className="send-button"
          title={t("send")}
          aria-label={upload?.status === "uploading" ? t("uploadingAttachments") : t("sendTask")}
          aria-busy={upload?.status === "uploading"}
          disabled={disabled || !hasInput}
        >
          {upload?.status === "uploading" ? (
            <LoaderCircle className="spin" size={16} />
          ) : (
            <Send size={16} />
          )}
          <span className="send-label">{t("send")}</span>
        </button>
      </div>
    </form>
  );
}

export function removeActiveHistoryMention(
  input: string,
  mention: { readonly start: number; readonly end: number },
): string {
  const before = input.slice(0, mention.start).trimEnd();
  const after = input.slice(mention.end).trimStart();
  return before.length > 0 && after.length > 0 ? `${before} ${after}` : before || after;
}

export function activeHistoryMention(
  input: string,
): { readonly start: number; readonly end: number; readonly query: string } | undefined {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(input);
  if (match === null) return undefined;
  const query = match[1] ?? "";
  const atOffset = match[0].lastIndexOf("@");
  return { start: match.index + atOffset, end: input.length, query };
}

function composerHistoryFileKey(file: Pick<HistoryFile, "resourceId" | "versionId">): string {
  return `${file.resourceId}\0${file.versionId}`;
}

function composerFileKey(file: File): string {
  return `${file.name}\0${file.size}\0${file.type}\0${file.lastModified}`;
}

export function ThreadNavigation({
  children,
  ariaLabel,
}: {
  readonly children: ReactNode;
  readonly ariaLabel?: string;
}) {
  const { t } = useWorkspaceCopy();
  return (
    <nav className="thread-list" aria-label={ariaLabel ?? t("conversationList")}>
      {children}
    </nav>
  );
}

export function ThreadNavigationRow({
  thread,
  selected,
  running = false,
  scope,
  actionLoading,
  onSelect,
  onRename,
  onDelete,
}: {
  readonly thread: Thread;
  readonly selected: boolean;
  readonly running?: boolean;
  readonly scope: "personal" | "team";
  readonly actionLoading: boolean;
  readonly onSelect: () => void;
  readonly onRename?: () => void;
  readonly onDelete?: () => void;
}) {
  const { t } = useWorkspaceCopy();
  return (
    <div className="thread-row">
      <button
        type="button"
        className={selected ? "thread selected" : "thread"}
        onClick={onSelect}
        aria-label={thread.title}
      >
        {running && (
          <span
            className="thread-running-indicator"
            role="status"
            aria-label={t("running")}
            title={t("running")}
          >
            <LoaderCircle className="spin" size={13} aria-hidden="true" />
          </span>
        )}
        <span className="thread-title" title={thread.title}>
          {thread.title}
        </span>
      </button>
      {(onRename !== undefined || onDelete !== undefined) && (
        <div className="thread-actions">
          {onRename !== undefined && (
            <button
              type="button"
              title={t("renameTask")}
              aria-label={t("renameNamedTask", t(scope).toLowerCase(), thread.title)}
              disabled={actionLoading}
              onClick={onRename}
            >
              <Pencil size={14} />
            </button>
          )}
          {onDelete !== undefined && (
            <button
              type="button"
              className="danger"
              title={t("deleteTask")}
              aria-label={t("deleteNamedTask", t(scope).toLowerCase(), thread.title)}
              disabled={actionLoading}
              onClick={onDelete}
            >
              <Trash2 size={14} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function ThreadCreate({
  actionLoading,
  onCreate,
}: {
  readonly actionLoading: boolean;
  readonly onCreate: () => void;
}) {
  const { t } = useWorkspaceCopy();
  const requestCreate = () => {
    if (actionLoading) return;
    onCreate();
  };
  return (
    <div className="thread-create">
      <button
        data-navigation-initial-focus
        type="button"
        className="new-thread-button"
        title={t("newConversation")}
        aria-label={t("newConversation")}
        onClick={requestCreate}
        disabled={actionLoading}
      >
        <MessageSquarePlus size={17} />
        {t("newConversation")}
      </button>
    </div>
  );
}

export function NavigationSidebar({
  isCompact,
  isOpen,
  returnFocusRef,
  onClose,
  children,
}: {
  readonly isCompact: boolean;
  readonly isOpen: boolean;
  readonly returnFocusRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useWorkspaceCopy();
  const sidebarRef = useRef<HTMLElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!isCompact) {
      wasOpenRef.current = false;
      return;
    }
    if (isOpen) {
      wasOpenRef.current = true;
      const initialFocus =
        sidebarRef.current?.querySelector<HTMLElement>(
          "[data-navigation-initial-focus]:not(:disabled)",
        ) ?? sidebarRef.current?.querySelector<HTMLElement>("button:not(:disabled)");
      initialFocus?.focus();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      returnFocusRef.current?.focus();
    }
  }, [isCompact, isOpen, returnFocusRef]);

  const hidden = isCompact && !isOpen;
  return (
    <aside
      ref={sidebarRef}
      className="sidebar"
      aria-label={t("conversationNavigation")}
      aria-hidden={hidden || undefined}
      inert={hidden || undefined}
      onKeyDown={(event) => {
        if (isCompact && isOpen && event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="brand-row">
        <a
          className="brand"
          href={publicSiteHref()}
          aria-label={t("publicSite")}
          title={t("publicSite")}
        >
          <BrandLogo className="brand-logo" src={HOOX_HORIZONTAL_PATH} alt="Hoox" />
        </a>
        <button
          className="mobile-only icon-button"
          type="button"
          onClick={onClose}
          aria-label={t("closeConversationNavigation")}
        >
          <PanelLeftClose size={18} />
        </button>
      </div>
      {children}
    </aside>
  );
}

export function ThreadHeader({
  thread,
  run,
  actionLoading,
  onCancel,
  onFork,
  onPublishToTeam,
}: {
  readonly thread: Thread;
  readonly run: Run | undefined;
  readonly actionLoading: boolean;
  readonly onCancel: () => void;
  readonly onFork?: () => void;
  readonly onPublishToTeam?: () => void;
}) {
  const { t } = useWorkspaceCopy();
  return (
    <header className="conversation-header" data-run-id={run?.id}>
      <h1 title={thread.title}>{thread.title}</h1>
      <div className="header-actions">
        {onFork !== undefined && (
          <button
            type="button"
            className="quiet-button"
            aria-label={t("newBranch")}
            title={t("newBranch")}
            onClick={onFork}
            disabled={actionLoading}
          >
            <GitBranch size={15} />
            <span>{t("newBranch")}</span>
          </button>
        )}
        {onPublishToTeam !== undefined && (
          <button
            type="button"
            className="quiet-button"
            aria-label={t("publishToTeam")}
            title={t("publishToTeam")}
            onClick={onPublishToTeam}
            disabled={actionLoading}
          >
            <Users size={15} />
            <span>{t("publishToTeam")}</span>
          </button>
        )}
        {run && cancellableRunStatuses.has(run.status) && (
          <button
            type="button"
            className="quiet-button"
            aria-label={t("stopRun")}
            title={t("stopRun")}
            onClick={onCancel}
            disabled={actionLoading}
          >
            <Square size={14} />
            <span>{t("stopRun")}</span>
          </button>
        )}
      </div>
    </header>
  );
}
