import {
  ClientTools,
  HooxError,
  type ArtifactDto,
  type ClientToolHandler,
  type HooxClient,
} from "@hoox/sdk";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { AssistantMarkdown } from "./markdown-view.js";

export type ChatLocale = "zh-CN" | "en";
export type ChatTheme = {
  readonly accentColor?: string;
  readonly backgroundColor?: string;
  readonly textColor?: string;
  readonly fontFamily?: string;
  readonly borderRadius?: string;
};
export type ChatMessage = {
  readonly id?: string;
  readonly role: "user" | "assistant";
  readonly content: string;
};
export type ChatWidgetProps = {
  readonly client: HooxClient;
  readonly agentDefinitionId: string;
  readonly threadId?: string;
  readonly initialMessages?: readonly ChatMessage[];
  readonly locale?: ChatLocale;
  readonly theme?: ChatTheme;
  readonly tools?: Readonly<Record<string, ClientToolHandler>>;
  readonly sessionKey?: string | number;
  readonly className?: string;
};

type ChatErrorKind =
  | "unauthorized"
  | "forbidden"
  | "payload_too_large"
  | "preview_unsupported"
  | "invalid_state"
  | "service_unavailable";

const MAX_TEXT_PREVIEW_BYTES = 1_024 * 1_024;
const PREVIEWABLE_TEXT_MEDIA_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);
const PREVIEWABLE_TEXT_EXTENSIONS = new Set(["md", "markdown", "csv", "txt", "json"]);
const PREVIEWABLE_INLINE_BINARY_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
]);

const copy = {
  "zh-CN": {
    send: "发送",
    attach: "选择附件",
    pendingFiles: "待发送文件",
    removeFile: "移除附件",
    selectedCount: (count: number) => `已选 ${count} 个附件`,
    tooManyFiles: "每条消息最多发送 20 个附件。",
    fileThread: "文件对话",
    placeholder: "输入消息…",
    working: "正在回复…",
    modelError: "模型出错，请联系开发者",
    errorUnauthorized: "当前会话未认证或已过期，请先建立会话或重新登录后重试。",
    errorForbidden: "当前凭据或会话无权执行此操作。",
    errorPayloadTooLarge: "文件大小超过 16 MiB 上限，请压缩或拆分后重试。",
    errorPreviewUnsupported: "该文件暂不支持在线预览，请点击「下载」查看。",
    errorInvalidState: "当前状态不支持该操作，请检查后重试。",
    errorServiceUnavailable: "服务暂时不可用，请稍后重试。",
    cancelled: "已停止",
    artifacts: "文件与交付物",
    download: "下载",
    preview: "预览",
    closePreview: "关闭预览",
    openFile: "打开文件",
    tool: "正在处理页面操作…",
  },
  en: {
    send: "Send",
    attach: "Choose attachments",
    pendingFiles: "Pending attachments",
    removeFile: "Remove attachment",
    selectedCount: (count: number) => `${count} file${count === 1 ? "" : "s"} selected`,
    tooManyFiles: "You can send up to 20 attachments per message.",
    fileThread: "File conversation",
    placeholder: "Type a message…",
    working: "Replying…",
    modelError: "Model error. Please contact the developer.",
    errorUnauthorized:
      "Your session is not authenticated or has expired. Please sign in and retry.",
    errorForbidden: "Your session does not have permission to perform this action.",
    errorPayloadTooLarge: "The file exceeds the 16 MiB upload limit. Please use a smaller file.",
    errorPreviewUnsupported: "This file cannot be previewed inline. Please download it instead.",
    errorInvalidState: "This action is not supported in the current state. Please retry.",
    errorServiceUnavailable: "The service is temporarily unavailable. Please try again later.",
    cancelled: "Stopped",
    artifacts: "Files and artifacts",
    download: "Download",
    preview: "Preview",
    closePreview: "Close preview",
    openFile: "Open file",
    tool: "Handling page action…",
  },
} as const;

function requestKey(): string {
  return globalThis.crypto.randomUUID();
}

function safeDeliveryUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("文件交付地址协议无效");
  }
  return url.href;
}

function isPreviewableArtifact(
  artifact: Pick<ArtifactDto, "name" | "mediaType"> & { readonly sizeBytes?: number },
): boolean {
  const [rawBase = "", ...rawParams] = (artifact.mediaType ?? "").split(";");
  const base = rawBase.trim().toLowerCase();
  const params = rawParams.map((item) => item.trim()).filter(Boolean);
  if (params.length === 0 && PREVIEWABLE_INLINE_BINARY_MEDIA_TYPES.has(base)) {
    return true;
  }
  const withinTextLimit =
    typeof artifact.sizeBytes !== "number" || artifact.sizeBytes <= MAX_TEXT_PREVIEW_BYTES;
  if (!withinTextLimit) return false;
  const charsetParams = params.filter((param) => /^charset\s*=/iu.test(param));
  if (
    charsetParams.length > 1 ||
    charsetParams.some((param) => !/^charset\s*=\s*(?:utf-8|"utf-8")$/iu.test(param))
  ) {
    return false;
  }
  if (PREVIEWABLE_TEXT_MEDIA_TYPES.has(base)) return true;
  if (base === "" || base === "application/octet-stream") {
    const dot = artifact.name.lastIndexOf(".");
    if (dot > 0 && dot < artifact.name.length - 1) {
      const ext = artifact.name.slice(dot + 1).toLowerCase();
      return PREVIEWABLE_TEXT_EXTENSIONS.has(ext);
    }
  }
  return false;
}

function classifyError(error: unknown, context: "chat" | "preview" | "download"): ChatErrorKind {
  const status =
    error instanceof HooxError
      ? error.status
      : typeof error === "object" &&
          error !== null &&
          "status" in error &&
          typeof (error as { status: unknown }).status === "number"
        ? (error as { status: number }).status
        : undefined;
  const code =
    error instanceof HooxError
      ? error.code
      : typeof error === "object" &&
          error !== null &&
          "code" in error &&
          typeof (error as { code: unknown }).code === "string"
        ? (error as { code: string }).code
        : undefined;
  if (status === 401 || code === "UNAUTHORIZED") return "unauthorized";
  if (status === 403 || code === "FORBIDDEN") return "forbidden";
  if (status === 413 || code === "PAYLOAD_TOO_LARGE") return "payload_too_large";
  if (status === 422 || code === "INVALID_STATE") {
    return context === "preview" ? "preview_unsupported" : "invalid_state";
  }
  return "service_unavailable";
}

function formatErrorMessage(kind: ChatErrorKind, labels: (typeof copy)[ChatLocale]): string {
  switch (kind) {
    case "unauthorized":
      return labels.errorUnauthorized;
    case "forbidden":
      return labels.errorForbidden;
    case "payload_too_large":
      return labels.errorPayloadTooLarge;
    case "preview_unsupported":
      return labels.errorPreviewUnsupported;
    case "invalid_state":
      return labels.errorInvalidState;
    case "service_unavailable":
      return labels.errorServiceUnavailable;
  }
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function triggerDirectDownload(url: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export function ChatWidget({
  client,
  agentDefinitionId,
  threadId: initialThreadId,
  initialMessages = [],
  locale = "zh-CN",
  theme,
  tools = {},
  sessionKey,
  className,
}: ChatWidgetProps) {
  const labels = copy[locale];
  const [threadId, setThreadId] = useState(initialThreadId);
  const [messages, setMessages] = useState<readonly ChatMessage[]>(() =>
    initialMessages.map((message) => ({ ...message, id: message.id ?? requestKey() })),
  );
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<readonly { readonly id: string; readonly file: File }[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingKeys = useRef<{ thread: string; run: string; uploads: string[] } | undefined>(
    undefined,
  );
  const [busy, setBusy] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);
  const [errorKind, setErrorKind] = useState<ChatErrorKind>();

  const [artifacts, setArtifacts] = useState<readonly ArtifactDto[]>([]);
  const [preview, setPreview] = useState<
    | { readonly name: string; readonly text: string }
    | { readonly name: string; readonly url: string }
  >();
  const controller = useRef<AbortController | undefined>(undefined);
  const artifactController = useRef<AbortController | undefined>(undefined);
  const artifactRequest = useRef(0);
  const previousSessionKey = useRef(sessionKey);

  useEffect(() => {
    if (previousSessionKey.current !== sessionKey) {
      previousSessionKey.current = sessionKey;
      setErrorKind(undefined);
    }
  }, [sessionKey]);

  const clientTools = useMemo(() => {
    const registered = new ClientTools();
    const activeCalls = new Set<string>();
    for (const [name, handler] of Object.entries(tools)) {
      registered.register(name, async (argumentsValue, context) => {
        activeCalls.add(context.callId);
        setToolBusy(true);
        try {
          return await handler(argumentsValue, context);
        } finally {
          activeCalls.delete(context.callId);
          setToolBusy(activeCalls.size > 0);
        }
      });
    }
    return registered;
  }, [tools]);

  useEffect(
    () => () => {
      controller.current?.abort();
      artifactController.current?.abort();
    },
    [],
  );

  const themeStyle: CSSProperties = {
    ...(theme?.accentColor ? { "--hoox-chat-accent": theme.accentColor } : {}),
    ...(theme?.backgroundColor ? { "--hoox-chat-background": theme.backgroundColor } : {}),
    ...(theme?.textColor ? { "--hoox-chat-text": theme.textColor } : {}),
    ...(theme?.fontFamily ? { "--hoox-chat-font": theme.fontFamily } : {}),
    ...(theme?.borderRadius ? { "--hoox-chat-radius": theme.borderRadius } : {}),
  } as CSSProperties;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = draft.trim();
    if ((!input && files.length === 0) || controller.current || files.length > 20) return;
    pendingKeys.current ??= {
      thread: requestKey(),
      run: requestKey(),
      uploads: files.map(requestKey),
    };
    const keys = pendingKeys.current;
    setBusy(true);
    setErrorKind(undefined);

    artifactController.current?.abort();
    artifactRequest.current += 1;
    setPreview(undefined);
    const runController = new AbortController();
    controller.current = runController;
    try {
      const activeThreadId =
        threadId ??
        (
          await client.createThread(
            { title: input.slice(0, 120) || labels.fileThread, agentDefinitionId },
            { idempotencyKey: keys.thread, signal: runController.signal },
          )
        ).id;
      if (!threadId) setThreadId(activeThreadId);
      const attachments = [];
      for (const [index, entry] of files.entries()) {
        const idempotencyKey = keys.uploads[index];
        if (idempotencyKey === undefined) throw new Error("附件缺少幂等键");
        const { resourceId, versionId } = await client.uploadResource(
          { name: entry.file.name, mediaType: entry.file.type, bytes: entry.file },
          { idempotencyKey, signal: runController.signal },
        );
        attachments.push({ resourceId, versionId });
      }
      const run = await client.createRun(
        activeThreadId,
        { input, ...(attachments.length === 0 ? {} : { attachments }) },
        { idempotencyKey: keys.run, signal: runController.signal },
      );
      pendingKeys.current = undefined;
      setDraft("");
      setFiles([]);
      if (fileInput.current) fileInput.current.value = "";
      setMessages((current) => [
        ...current,
        {
          id: requestKey(),
          role: "user",
          content: [input, ...files.map((entry) => entry.file.name)].filter(Boolean).join("\n"),
        },
        { id: requestKey(), role: "assistant", content: "" },
      ]);
      let assistantContent = "";
      let needsParagraphBreak = false;
      let committedLength = 0;
      let previousEnded = false;
      let replacing = false;
      let cursor: string | undefined;
      let attempt: string | undefined;
      let closingAnswer = false;
      let recovering = false;
      let backoff = 1000;
      do {
        try {
          for await (const event of clientTools.stream(client, activeThreadId, run.id, {
            signal: runController.signal,
            ...(cursor ? { lastEventId: cursor } : {}),
            retry: { initialDelayMs: 100, maxDelayMs: 1_000, maxRetries: 8 },
          })) {
            if (event.event !== "run-events") continue;
            if (event.data.page.items.length && event.id !== cursor) backoff = 1000;
            cursor = event.id ?? cursor;
            recovering = event.data.run.executionStatus === "recovery_required";
            if (attempt !== event.data.page.attemptId) {
              replacing = attempt !== undefined;
              previousEnded = false;
              needsParagraphBreak = assistantContent.length > 0;
              attempt = event.data.page.attemptId;
            }
            let changed = false;
            for (const item of event.data.page.items) {
              const payload = item.payload;
              const modelOutput =
                item.type === "message.delta" ||
                item.type === "message.completed" ||
                item.type === "thinking.started" ||
                item.type === "thinking.delta";
              if (replacing && (modelOutput || item.type.startsWith("tool."))) {
                assistantContent = assistantContent.slice(0, committedLength);
                needsParagraphBreak = assistantContent.length > 0;
                replacing = false;
                changed = true;
              }
              if (previousEnded && modelOutput) {
                committedLength = assistantContent.length;
                previousEnded = false;
              }
              if (item.type === "message.completed") previousEnded = true;

              if (
                item.type === "final_answer.committed" &&
                payload.callId === `${run.id}/closing-answer`
              )
                closingAnswer = true;
              if (
                item.type === "message.delta" &&
                typeof payload.delta === "string" &&
                payload.delta.length > 0
              ) {
                if (needsParagraphBreak && assistantContent.length > 0) {
                  if (!assistantContent.endsWith("\n\n") && !payload.delta.startsWith("\n\n")) {
                    assistantContent +=
                      assistantContent.endsWith("\n") || payload.delta.startsWith("\n")
                        ? "\n"
                        : "\n\n";
                  }
                  needsParagraphBreak = false;
                }
                assistantContent += payload.delta;
                changed = true;
              } else if (item.type === "message.completed" && assistantContent.length > 0) {
                needsParagraphBreak = true;
              }
            }
            if (
              !event.data.page.hasMore &&
              (event.data.run.status === "cancelled" ||
                (event.data.run.status === "failed" && !closingAnswer))
            ) {
              assistantContent +=
                (assistantContent ? "\n\n" : "") +
                (event.data.run.status === "cancelled" ? labels.cancelled : labels.modelError);
              changed = true;
            }
            if (changed) {
              const nextContent = assistantContent;
              setMessages((current) => {
                const last = current.at(-1);
                if (last?.role !== "assistant") return current;
                return [...current.slice(0, -1), { ...last, content: nextContent }];
              });
            }
            if (
              !event.data.page.hasMore &&
              ["succeeded", "failed", "cancelled"].includes(event.data.run.status)
            ) {
              const result = await client.listArtifacts(activeThreadId, run.id, {
                signal: runController.signal,
              });
              setArtifacts(result.items);
            }
          }
        } catch (error) {
          if (
            !(error instanceof HooxError) ||
            [401, 403, 404].includes(error.status ?? 0) ||
            (!error.retryable && error.code !== "RECONNECT_LIMIT")
          )
            throw error;
          recovering = true;
        }
        if (recovering && !runController.signal.aborted) {
          await new Promise<void>((resolve) => {
            const signal = runController.signal;
            const timer = setTimeout(done, backoff);
            function done() {
              clearTimeout(timer);
              signal.removeEventListener("abort", done);
              resolve();
            }
            signal.addEventListener("abort", done, { once: true });
            if (signal.aborted) done();
          });
          backoff = Math.min(15_000, backoff * 2);
        }
      } while (recovering && !runController.signal.aborted);
    } catch (reason) {
      if (!runController.signal.aborted) setErrorKind(classifyError(reason, "chat"));
    } finally {
      if (controller.current === runController) controller.current = undefined;
      setBusy(false);
      setToolBusy(false);
    }
  }

  async function showPreview(artifact: ArtifactDto) {
    if (!threadId) return;
    artifactController.current?.abort();
    const currentRequest = ++artifactRequest.current;
    const requestController = new AbortController();
    artifactController.current = requestController;
    setErrorKind(undefined);
    try {
      const result = await client.previewArtifact(threadId, artifact.runId, artifact.id, {
        signal: requestController.signal,
      });
      if (currentRequest !== artifactRequest.current) return;
      if ("text" in result) setPreview({ name: artifact.name, text: result.text });
      else setPreview({ name: artifact.name, url: safeDeliveryUrl(result.url) });
    } catch (reason) {
      if (!requestController.signal.aborted && currentRequest === artifactRequest.current) {
        setErrorKind(classifyError(reason, "preview"));
      }
    } finally {
      if (artifactController.current === requestController) artifactController.current = undefined;
    }
  }

  async function download(artifact: ArtifactDto) {
    if (!threadId) return;
    artifactController.current?.abort();
    const currentRequest = ++artifactRequest.current;
    const requestController = new AbortController();
    artifactController.current = requestController;
    setErrorKind(undefined);
    try {
      const result = await client.downloadArtifact(threadId, artifact.runId, artifact.id, {
        signal: requestController.signal,
      });
      if (currentRequest !== artifactRequest.current) return;
      if ("url" in result) {
        triggerDirectDownload(safeDeliveryUrl(result.url), artifact.name);
      } else {
        setPreview({ name: artifact.name, text: result.text });
      }
    } catch (reason) {
      if (!requestController.signal.aborted && currentRequest === artifactRequest.current) {
        setErrorKind(classifyError(reason, "download"));
      }
    } finally {
      if (artifactController.current === requestController) artifactController.current = undefined;
    }
  }

  return (
    <section
      className={`hoox-chat ${className ?? ""}`}
      style={themeStyle}
      aria-label={locale === "en" ? "Chat" : "对话"}
    >
      <div className="hoox-chat-messages" aria-live="polite">
        {messages.map((message) => (
          <article className={`hoox-chat-message is-${message.role}`} key={message.id}>
            {message.role === "assistant" ? (
              <AssistantMarkdown
                text={message.content}
                streaming={busy && message.id === messages.at(-1)?.id}
              />
            ) : (
              <p>{message.content}</p>
            )}
          </article>
        ))}
        {busy && (
          <p className="hoox-chat-status" role="status">
            {toolBusy ? labels.tool : labels.working}
          </p>
        )}
        {errorKind && (
          <p className="hoox-chat-error" role="alert">
            {formatErrorMessage(errorKind, labels)}
          </p>
        )}
      </div>
      {preview && (
        <section className="hoox-chat-preview" aria-label={labels.preview}>
          <div className="hoox-chat-preview-header">
            <strong className="hoox-chat-preview-title">{preview.name}</strong>
            <button
              type="button"
              className="hoox-chat-preview-close"
              aria-label={labels.closePreview}
              onClick={() => {
                artifactController.current?.abort();
                artifactRequest.current += 1;
                setPreview(undefined);
              }}
            >
              ×
            </button>
          </div>
          {"text" in preview ? (
            <pre>{preview.text}</pre>
          ) : (
            <a
              className="hoox-chat-preview-link"
              href={preview.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {labels.openFile}
            </a>
          )}
        </section>
      )}
      {artifacts.length > 0 && (
        <section className="hoox-chat-artifacts" aria-label={labels.artifacts}>
          <h3>{labels.artifacts}</h3>
          <ul>
            {artifacts.map((artifact) => (
              <li key={artifact.id}>
                <div className="hoox-chat-artifact-meta">
                  <span className="hoox-chat-artifact-name">{artifact.name}</span>
                  {typeof artifact.sizeBytes === "number" && (
                    <span className="hoox-chat-artifact-size">
                      {formatFileSize(artifact.sizeBytes)}
                    </span>
                  )}
                </div>
                <div className="hoox-chat-artifact-actions">
                  {isPreviewableArtifact(artifact) && (
                    <button
                      type="button"
                      className="hoox-chat-button-secondary"
                      onClick={() => void showPreview(artifact)}
                    >
                      {labels.preview}
                    </button>
                  )}
                  <button type="button" onClick={() => void download(artifact)}>
                    {labels.download}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <form className="hoox-chat-composer" onSubmit={(event) => void submit(event)}>
        <textarea
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            pendingKeys.current = undefined;
          }}
          placeholder={labels.placeholder}
          aria-label={labels.placeholder}
          disabled={busy}
        />
        {files.length > 0 && (
          <ul className="hoox-chat-pending-files" aria-label={labels.pendingFiles}>
            {files.map(({ id, file }) => (
              <li key={id} className="hoox-chat-file-chip">
                <span className="hoox-chat-file-chip-name" title={file.name}>
                  {file.name}
                </span>
                <span className="hoox-chat-file-chip-size">{formatFileSize(file.size)}</span>
                <button
                  type="button"
                  className="hoox-chat-file-chip-remove"
                  aria-label={`${labels.removeFile} ${file.name}`}
                  disabled={busy}
                  onClick={() => {
                    setFiles((current) => current.filter((item) => item.id !== id));
                    pendingKeys.current = undefined;
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="hoox-chat-composer-actions">
          <div className="hoox-chat-attach-group">
            <input
              type="file"
              multiple
              ref={fileInput}
              className="hoox-chat-file-input"
              aria-label={labels.attach}
              disabled={busy}
              onChange={(event) => {
                const picked = Array.from(event.currentTarget.files ?? []);
                if (picked.length > 0) {
                  setFiles((current) => [
                    ...current,
                    ...picked.map((file) => ({ id: requestKey(), file })),
                  ]);
                  pendingKeys.current = undefined;
                }
                event.currentTarget.value = "";
              }}
            />
            <button
              type="button"
              className="hoox-chat-button-secondary hoox-chat-attach-button"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              <svg
                className="hoox-chat-attach-icon"
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M13.5 7.5 7.8 13.2a3.2 3.2 0 0 1-4.5-4.5l6.2-6.2a2.1 2.1 0 0 1 3 3L6.3 11.7a1.1 1.1 0 1 1-1.5-1.5l5.4-5.4" />
              </svg>
              <span>{labels.attach}</span>
            </button>
            {files.length > 0 && (
              <span className="hoox-chat-attach-count">{labels.selectedCount(files.length)}</span>
            )}
          </div>
          <button
            type="submit"
            disabled={busy || files.length > 20 || (!draft.trim() && files.length === 0)}
          >
            {labels.send}
          </button>
        </div>
        {files.length > 20 && (
          <p className="hoox-chat-error" role="alert">
            {labels.tooManyFiles}
          </p>
        )}
      </form>
    </section>
  );
}
