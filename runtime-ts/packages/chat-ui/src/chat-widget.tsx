import { ClientTools, type ArtifactDto, type ClientToolHandler, type HooxClient } from "@hoox/sdk";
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
  readonly className?: string;
};

const copy = {
  "zh-CN": {
    send: "发送",
    attach: "选择附件",
    tooManyFiles: "每条消息最多发送 20 个附件。",
    fileThread: "文件对话",
    placeholder: "输入消息…",
    working: "正在回复…",
    failed: "暂时无法完成请求，请重试。",
    cancelled: "回复已取消。",
    artifacts: "文件与交付物",
    download: "下载",
    preview: "预览",
    openFile: "打开文件",
    tool: "正在处理页面操作…",
  },
  en: {
    send: "Send",
    attach: "Choose attachments",
    tooManyFiles: "You can send up to 20 attachments per message.",
    fileThread: "File conversation",
    placeholder: "Type a message…",
    working: "Replying…",
    failed: "The request could not be completed. Please try again.",
    cancelled: "The reply was cancelled.",
    artifacts: "Files and artifacts",
    download: "Download",
    preview: "Preview",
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

export function ChatWidget({
  client,
  agentDefinitionId,
  threadId: initialThreadId,
  initialMessages = [],
  locale = "zh-CN",
  theme,
  tools = {},
  className,
}: ChatWidgetProps) {
  const labels = copy[locale];
  const [threadId, setThreadId] = useState(initialThreadId);
  const [messages, setMessages] = useState<readonly ChatMessage[]>(() =>
    initialMessages.map((message) => ({ ...message, id: message.id ?? requestKey() })),
  );
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingKeys = useRef<{ thread: string; run: string; uploads: string[] } | undefined>(
    undefined,
  );
  const [busy, setBusy] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);
  const [error, setError] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [artifacts, setArtifacts] = useState<readonly ArtifactDto[]>([]);
  const [preview, setPreview] = useState<{ readonly text: string } | { readonly url: string }>();
  const [downloadUrl, setDownloadUrl] = useState<string>();
  const controller = useRef<AbortController | undefined>(undefined);
  const artifactController = useRef<AbortController | undefined>(undefined);
  const artifactRequest = useRef(0);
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
    setError(false);
    setCancelled(false);
    artifactController.current?.abort();
    artifactRequest.current += 1;
    setPreview(undefined);
    setDownloadUrl(undefined);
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
      for (const [index, file] of files.entries()) {
        const idempotencyKey = keys.uploads[index];
        if (idempotencyKey === undefined) throw new Error("附件缺少幂等键");
        const { resourceId, versionId } = await client.uploadResource(
          { name: file.name, mediaType: file.type, bytes: file },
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
          content: [input, ...files.map((file) => file.name)].filter(Boolean).join("\n"),
        },
        { id: requestKey(), role: "assistant", content: "" },
      ]);
      for await (const event of clientTools.stream(client, activeThreadId, run.id, {
        signal: runController.signal,
        retry: { initialDelayMs: 100, maxDelayMs: 1_000, maxRetries: 8 },
      })) {
        if (event.event !== "run-events") continue;
        for (const item of event.data.page.items) {
          const payload = item.payload;
          if (item.type === "message.delta" && typeof payload.delta === "string") {
            setMessages((current) => {
              const last = current.at(-1);
              if (last?.role !== "assistant") return current;
              return [...current.slice(0, -1), { ...last, content: last.content + payload.delta }];
            });
          }
        }
        if (
          ["succeeded", "failed", "cancelled"].includes(event.data.run.status) ||
          event.data.run.executionStatus === "recovery_required"
        ) {
          if (event.data.run.status === "failed") setError(true);
          if (event.data.run.status === "cancelled") setCancelled(true);
          if (event.data.run.executionStatus === "recovery_required") setError(true);
          const result = await client.listArtifacts(activeThreadId, run.id, {
            signal: runController.signal,
          });
          setArtifacts(result.items);
        }
      }
    } catch {
      if (!runController.signal.aborted) setError(true);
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
    try {
      const result = await client.previewArtifact(threadId, artifact.runId, artifact.id, {
        signal: requestController.signal,
      });
      if (currentRequest !== artifactRequest.current) return;
      if ("text" in result) setPreview({ text: result.text });
      else setPreview({ url: safeDeliveryUrl(result.url) });
    } catch {
      if (!requestController.signal.aborted && currentRequest === artifactRequest.current)
        setError(true);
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
    try {
      const result = await client.downloadArtifact(threadId, artifact.runId, artifact.id, {
        signal: requestController.signal,
      });
      if (currentRequest !== artifactRequest.current) return;
      if ("url" in result) setDownloadUrl(safeDeliveryUrl(result.url));
      else setPreview({ text: result.text });
    } catch {
      if (!requestController.signal.aborted && currentRequest === artifactRequest.current)
        setError(true);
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
        {error && (
          <p className="hoox-chat-error" role="alert">
            {labels.failed}
          </p>
        )}
        {cancelled && (
          <p className="hoox-chat-status" role="status">
            {labels.cancelled}
          </p>
        )}
      </div>
      {preview && (
        <section className="hoox-chat-preview" aria-label={labels.preview}>
          {"text" in preview ? (
            <pre>{preview.text}</pre>
          ) : (
            <a href={preview.url} target="_blank" rel="noopener noreferrer">
              {labels.openFile}
            </a>
          )}
          <button
            type="button"
            onClick={() => {
              artifactController.current?.abort();
              artifactRequest.current += 1;
              setPreview(undefined);
            }}
          >
            ×
          </button>
        </section>
      )}
      {downloadUrl && (
        <a href={downloadUrl} target="_blank" rel="noopener noreferrer">
          {labels.openFile}
        </a>
      )}
      {artifacts.length > 0 && (
        <section className="hoox-chat-artifacts" aria-label={labels.artifacts}>
          <h3>{labels.artifacts}</h3>
          <ul>
            {artifacts.map((artifact) => (
              <li key={artifact.id}>
                <span>{artifact.name}</span>
                <button type="button" onClick={() => void showPreview(artifact)}>
                  {labels.preview}
                </button>
                <button type="button" onClick={() => void download(artifact)}>
                  {labels.download}
                </button>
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
        <input
          type="file"
          multiple
          ref={fileInput}
          aria-label={labels.attach}
          disabled={busy}
          onChange={(event) => {
            setFiles(Array.from(event.currentTarget.files ?? []));
            pendingKeys.current = undefined;
          }}
        />
        <button
          type="submit"
          disabled={busy || files.length > 20 || (!draft.trim() && files.length === 0)}
        >
          {labels.send}
        </button>
        {files.length > 20 && (
          <p className="hoox-chat-error" role="alert">
            {labels.tooManyFiles}
          </p>
        )}
      </form>
    </section>
  );
}
