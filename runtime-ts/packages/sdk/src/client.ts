import { HooxError } from "./errors.js";
import { type Operations, routes } from "./openapi.generated.js";
import { aborted, pause, retryDelay, retryPolicy } from "./retry.js";
import { parseSse } from "./sse.js";
import type {
  CreateRunRequest,
  CreateThreadRequest,
  IdempotentRequestOptions,
  PutRunFeedbackRequest,
  RequestOptions,
  RunStreamEvent,
  StreamOptions,
  SubmitToolResult,
  UploadResourceRequest,
} from "./types.js";

const MAX_ARTIFACT_CONTENT_BYTES = 24 * 1024 * 1024;

export type HooxClientOptions = {
  baseUrl: string;
  apiKey?: string;
  endUser?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
};

type Operation = keyof Operations;
type TransportOptions = RequestOptions & { upload?: UploadResourceRequest };
type Data<Key extends Operation> = Operations[Key]["response"] extends { data: infer Value }
  ? Value
  : never;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const RUN_STATUSES = ["queued", "running", "waiting", "succeeded", "failed", "cancelled"] as const;

function validateRunEventsBatch(
  value: unknown,
  threadId: string,
  runId: string,
): Extract<RunStreamEvent, { event: "run-events" }>["data"] {
  if (!record(value)) {
    throw new HooxError("SSE Run 事件无效：data 必须是 JSON 对象", "INVALID_STREAM");
  }
  if (!record(value.run)) {
    throw new HooxError("SSE Run 事件无效：run 必须是对象", "INVALID_STREAM");
  }
  const { run, page } = value;
  if (typeof run.id !== "string") {
    throw new HooxError("SSE Run 事件无效：run.id 必须是字符串", "INVALID_STREAM");
  }
  if (typeof run.threadId !== "string") {
    throw new HooxError("SSE Run 事件无效：run.threadId 必须是字符串", "INVALID_STREAM");
  }
  if (typeof run.status !== "string" || !(RUN_STATUSES as readonly string[]).includes(run.status)) {
    throw new HooxError(
      "SSE Run 事件无效：run.status 必须是 queued、running、waiting、succeeded、failed 或 cancelled",
      "INVALID_STREAM",
    );
  }
  if (run.id !== runId) {
    throw new HooxError("SSE Run 事件无效：run.id 与当前 Run 不匹配", "INVALID_STREAM");
  }
  if (run.threadId !== threadId) {
    throw new HooxError("SSE Run 事件无效：run.threadId 与当前 Thread 不匹配", "INVALID_STREAM");
  }
  if (!record(page)) {
    throw new HooxError("SSE Run 事件无效：page 必须是对象", "INVALID_STREAM");
  }
  if (page.attemptId !== undefined && typeof page.attemptId !== "string") {
    throw new HooxError("SSE Run 事件无效：page.attemptId 必须是字符串或省略", "INVALID_STREAM");
  }
  if (page.hasMore !== undefined && typeof page.hasMore !== "boolean") {
    throw new HooxError("SSE Run 事件无效：page.hasMore 必须是布尔值或省略", "INVALID_STREAM");
  }
  if (!Array.isArray(page.items)) {
    throw new HooxError("SSE Run 事件无效：page.items 必须是数组", "INVALID_STREAM");
  }
  for (const [index, item] of page.items.entries()) {
    if (!record(item)) {
      throw new HooxError(`SSE Run 事件无效：page.items[${index}] 必须是对象`, "INVALID_STREAM");
    }
    if (typeof item.eventId !== "string") {
      throw new HooxError(
        `SSE Run 事件无效：page.items[${index}].eventId 必须是字符串`,
        "INVALID_STREAM",
      );
    }
    if (!Number.isSafeInteger(item.sequence)) {
      throw new HooxError(
        `SSE Run 事件无效：page.items[${index}].sequence 必须是安全整数`,
        "INVALID_STREAM",
      );
    }
    if (typeof item.type !== "string") {
      throw new HooxError(
        `SSE Run 事件无效：page.items[${index}].type 必须是字符串`,
        "INVALID_STREAM",
      );
    }
    if (!record(item.payload)) {
      throw new HooxError(
        `SSE Run 事件无效：page.items[${index}].payload 必须是对象`,
        "INVALID_STREAM",
      );
    }
  }
  return value as Extract<RunStreamEvent, { event: "run-events" }>["data"];
}

export class HooxClient {
  readonly #baseUrl: string;
  readonly #apiKey: string | undefined;
  readonly #endUser: string | undefined;
  readonly #timeoutMs: number;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: HooxClientOptions) {
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      throw new HooxError("baseUrl 必须是 HTTP(S) 绝对地址", "INVALID_CONFIG");
    }
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new HooxError("baseUrl 不允许凭据、查询参数或片段", "INVALID_CONFIG");
    }
    this.#baseUrl = url.href.replace(/\/$/u, "");
    this.#apiKey = options.apiKey;
    this.#endUser = options.endUser;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  listAgents(options?: RequestOptions): Promise<Data<"listAgents">> {
    return this.request("listAgents", {}, undefined, undefined, options);
  }

  createThread(
    body: CreateThreadRequest,
    options: IdempotentRequestOptions,
  ): Promise<Data<"createThread">> {
    return this.request("createThread", {}, body, undefined, options);
  }

  listThreads(
    query: Operations["listThreads"]["query"] = {},
    options?: RequestOptions,
  ): Promise<Data<"listThreads">> {
    return this.request("listThreads", {}, undefined, query, options);
  }

  getThread(threadId: string, options?: RequestOptions): Promise<Data<"getThread">> {
    return this.request("getThread", { threadId }, undefined, undefined, options);
  }

  createRun(
    threadId: string,
    body: CreateRunRequest,
    options: IdempotentRequestOptions,
  ): Promise<Data<"createRun">> {
    return this.request("createRun", { threadId }, body, undefined, options);
  }

  listThreadRuns(
    threadId: string,
    query: Operations["listThreadRuns"]["query"] = {},
    options?: RequestOptions,
  ): Promise<Data<"listThreadRuns">> {
    return this.request("listThreadRuns", { threadId }, undefined, query, options);
  }

  getRun(threadId: string, runId: string, options?: RequestOptions): Promise<Data<"getRun">> {
    return this.request("getRun", { threadId, runId }, undefined, undefined, options);
  }

  cancelRun(threadId: string, runId: string, options?: RequestOptions): Promise<Data<"cancelRun">> {
    return this.request("cancelRun", { threadId, runId }, undefined, undefined, options);
  }

  getRunFeedback(
    threadId: string,
    runId: string,
    options?: RequestOptions,
  ): Promise<Data<"getRunFeedback">> {
    return this.request("getRunFeedback", { threadId, runId }, undefined, undefined, options);
  }

  putRunFeedback(
    threadId: string,
    runId: string,
    body: PutRunFeedbackRequest,
    options?: RequestOptions,
  ): Promise<Data<"putRunFeedback">> {
    return this.request("putRunFeedback", { threadId, runId }, body, undefined, options);
  }

  deleteRunFeedback(
    threadId: string,
    runId: string,
    options?: RequestOptions,
  ): Promise<Data<"deleteRunFeedback">> {
    return this.request("deleteRunFeedback", { threadId, runId }, undefined, undefined, options);
  }

  listRunEvents(
    threadId: string,
    runId: string,
    query: Operations["listRunEvents"]["query"] = {},
    options?: RequestOptions,
  ): Promise<Data<"listRunEvents">> {
    return this.request("listRunEvents", { threadId, runId }, undefined, query, options);
  }

  submitToolResult(
    threadId: string,
    runId: string,
    body: SubmitToolResult,
    options?: RequestOptions,
  ): Promise<Data<"submitToolResult">> {
    return this.request("submitToolResult", { threadId, runId }, body, undefined, options);
  }

  async uploadResource(
    file: UploadResourceRequest,
    options: IdempotentRequestOptions,
  ): Promise<Data<"uploadResource">> {
    const size = "size" in file.bytes ? file.bytes.size : file.bytes.byteLength;
    if (size > 16 * 1024 * 1024) {
      throw new HooxError("上传文件不能超过 16 MiB", "PAYLOAD_TOO_LARGE");
    }
    return this.request("uploadResource", {}, undefined, undefined, { ...options, upload: file });
  }

  downloadThreadAttachment(
    threadId: string,
    resourceId: string,
    versionId: string,
    options?: RequestOptions,
  ): Promise<Data<"downloadThreadAttachment">> {
    return this.request(
      "downloadThreadAttachment",
      { threadId, resourceId, versionId },
      undefined,
      undefined,
      options,
    );
  }

  listArtifacts(
    threadId: string,
    runId: string,
    options?: RequestOptions,
  ): Promise<Data<"listArtifacts">> {
    return this.request("listArtifacts", { threadId, runId }, undefined, undefined, options);
  }

  previewArtifact(
    threadId: string,
    runId: string,
    artifactId: string,
    options?: RequestOptions,
  ): Promise<Data<"previewArtifact">> {
    return this.request(
      "previewArtifact",
      { threadId, runId, artifactId },
      undefined,
      undefined,
      options,
    );
  }

  downloadArtifact(
    threadId: string,
    runId: string,
    artifactId: string,
    options?: RequestOptions,
  ): Promise<Data<"downloadArtifact">> {
    return this.request(
      "downloadArtifact",
      { threadId, runId, artifactId },
      undefined,
      undefined,
      options,
    );
  }

  async readArtifactContent(
    threadId: string,
    runId: string,
    artifactId: string,
    options: RequestOptions = {},
  ): Promise<Uint8Array> {
    const connection = this.connection(options);
    try {
      const response = await this.send(
        "readArtifactContent",
        { threadId, runId, artifactId },
        undefined,
        undefined,
        options,
        connection.signal,
      );
      const declaredLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(declaredLength) && declaredLength > MAX_ARTIFACT_CONTENT_BYTES) {
        await response.body?.cancel();
        throw new HooxError("Artifact 内容超过读取上限", "RESPONSE_TOO_LARGE", response.status);
      }
      if (!response.body) return new Uint8Array();
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > MAX_ARTIFACT_CONTENT_BYTES) {
            await reader.cancel();
            throw new HooxError("Artifact 内容超过读取上限", "RESPONSE_TOO_LARGE", response.status);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const content = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        content.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return content;
    } catch (error) {
      throw connection.error(error);
    } finally {
      connection.close();
    }
  }

  async *streamRunEvents(
    threadId: string,
    runId: string,
    options: StreamOptions = {},
  ): AsyncGenerator<RunStreamEvent> {
    const policy = retryPolicy(options.retry);
    let cursor = options.lastEventId;
    let failures = 0;
    const seen = new Map<string, number>();
    if (cursor) {
      const separator = cursor.lastIndexOf("-");
      const sequence = Number(cursor.slice(separator + 1));
      if (separator > 0 && Number.isSafeInteger(sequence)) {
        seen.set(cursor.slice(0, separator), sequence);
      }
    }
    while (true) {
      let renew = false;
      const connection = this.connection(options);
      try {
        const response = await this.send(
          "streamRunEvents",
          { threadId, runId },
          undefined,
          undefined,
          options,
          connection.signal,
          cursor,
        );
        if (!response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
          await response.body?.cancel();
          throw new HooxError(
            "响应不是 SSE 事件流：Content-Type 必须是 text/event-stream",
            "INVALID_STREAM",
            response.status,
          );
        }
        if (!response.body) {
          throw new HooxError("响应不是 SSE 事件流：缺少响应体", "INVALID_STREAM", response.status);
        }
        for await (const frame of parseSse(response.body)) {
          let data: unknown;
          if (!["run-events", "end"].includes(frame.event)) continue;
          try {
            data = JSON.parse(frame.data);
          } catch {
            throw new HooxError("SSE 事件无效：data 必须是有效 JSON", "INVALID_STREAM");
          }
          if (frame.event === "end") {
            if (!record(data)) {
              throw new HooxError("SSE 结束事件无效：data 必须是 JSON 对象", "INVALID_STREAM");
            }
            if (data.reason !== "settled" && data.reason !== "renew") {
              throw new HooxError(
                "SSE 结束事件无效：reason 必须是 settled 或 renew",
                "INVALID_STREAM",
              );
            }
            if (data.reason === "settled") {
              yield { event: "end", data: { reason: "settled" } };
              return;
            }
            renew = true;
            break;
          }
          const verified = validateRunEventsBatch(data, threadId, runId);
          const attempt = verified.page.attemptId ?? "pending";
          const items = verified.page.items.filter((item) => {
            if (item.sequence <= (seen.get(attempt) ?? -1)) return false;
            seen.set(attempt, item.sequence);
            return true;
          });
          const last = items.at(-1);
          if (last !== undefined) {
            cursor = last.eventId;
            failures = 0;
          } else if (
            frame.id !== undefined &&
            frame.id === `${attempt}-${seen.get(attempt) ?? "start"}`
          ) {
            cursor = frame.id;
          }
          yield {
            event: "run-events",
            ...(cursor === undefined ? {} : { id: cursor }),
            data: { run: verified.run, page: { ...verified.page, items } },
          };
          if (
            !verified.page.hasMore &&
            ["succeeded", "failed", "cancelled"].includes(verified.run.status)
          ) {
            yield { event: "end", data: { reason: "settled" } };
            return;
          }
        }
      } catch (error) {
        const mapped = connection.error(error);
        if (!mapped.retryable) throw mapped;
      } finally {
        connection.close();
      }
      if (!renew && failures >= policy.maxRetries) {
        throw new HooxError("SSE 重连次数超过上限", "RECONNECT_LIMIT");
      }
      await pause(retryDelay(failures, policy), options.signal);
      if (!renew) failures += 1;
    }
  }

  private connection(options: RequestOptions) {
    const timeoutMs = options.timeoutMs ?? this.#timeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
      throw new HooxError("timeoutMs 必须是有效的正数毫秒值", "INVALID_CONFIG");
    }
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    return {
      signal: controller.signal,
      close: () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        controller.abort();
      },
      error: (error: unknown): HooxError => {
        if (options.signal?.aborted) return aborted();
        if (timedOut) return new HooxError("请求超时", "TIMEOUT", undefined, undefined, true);
        if (error instanceof HooxError) return error;
        return new HooxError("网络请求失败", "NETWORK_ERROR", undefined, undefined, true);
      },
    };
  }

  private async request<Key extends Operation>(
    operation: Key,
    params: Record<string, string>,
    body: unknown,
    query: object | undefined,
    options: TransportOptions = {},
  ): Promise<Data<Key>> {
    const connection = this.connection(options);
    try {
      const response = await this.send(operation, params, body, query, options, connection.signal);
      let envelope: unknown;
      try {
        envelope = await response.json();
      } catch {
        if (connection.signal.aborted) throw aborted();
        throw new HooxError("API 成功响应不是有效 JSON", "INVALID_RESPONSE", response.status);
      }
      if (!record(envelope) || envelope.version !== "v1" || !("data" in envelope)) {
        throw new HooxError("API 成功响应格式无效", "INVALID_RESPONSE", response.status);
      }
      return envelope.data as Data<Key>;
    } catch (error) {
      throw connection.error(error);
    } finally {
      connection.close();
    }
  }

  private async send(
    operation: Operation,
    params: Record<string, string>,
    body: unknown,
    query: object | undefined,
    options: TransportOptions,
    signal: AbortSignal,
    cursor?: string,
  ): Promise<Response> {
    if (signal.aborted) throw aborted();
    if (
      ["createThread", "createRun", "uploadResource"].includes(operation) &&
      !options.idempotencyKey
    ) {
      throw new HooxError("此请求必须提供 idempotencyKey", "INVALID_REQUEST");
    }
    const route = routes[operation];
    const path = route.path.replace(/\{(\w+)\}/gu, (_, key: string) =>
      encodeURIComponent(params[key] ?? ""),
    );
    const url = new URL(`${this.#baseUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers = new Headers({
      accept:
        operation === "streamRunEvents"
          ? "text/event-stream"
          : operation === "readArtifactContent"
            ? "application/octet-stream"
            : "application/json",
    });
    if (this.#apiKey) headers.set("Authorization", `Bearer ${this.#apiKey}`);
    if (this.#endUser !== undefined) headers.set("Hoox-End-User", this.#endUser);
    if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
    if (cursor !== undefined) headers.set("Last-Event-ID", cursor);
    let requestBody: UploadResourceRequest["bytes"] | string | undefined;
    if (operation === "uploadResource" && options.upload !== undefined) {
      const { bytes, name, mediaType } = options.upload;
      headers.set("Content-Type", "application/octet-stream");
      headers.set("X-File-Name", encodeURIComponent(name));
      if (mediaType) headers.set("X-File-Media-Type", mediaType);
      requestBody = bytes;
    } else if (body !== undefined) {
      headers.set("Content-Type", "application/json");
      requestBody = JSON.stringify(body);
    }
    const response = await this.#fetch(url, {
      method: route.method,
      headers,
      signal,
      redirect: "error",
      ...(requestBody === undefined ? {} : { body: requestBody }),
    });
    if (response.ok) return response;
    let envelope: unknown;
    try {
      envelope = await response.json();
    } catch {
      envelope = undefined;
    }
    const detail = record(envelope) && record(envelope.error) ? envelope.error : undefined;
    const redact = (value: string) =>
      [this.#apiKey, this.#endUser]
        .filter((secret): secret is string => Boolean(secret))
        .sort((left, right) => right.length - left.length)
        .reduce((result, secret) => result.split(secret).join("[REDACTED]"), value);
    throw new HooxError(
      redact(typeof detail?.message === "string" ? detail.message : "API 请求失败"),
      redact(typeof detail?.code === "string" ? detail.code : "HTTP_ERROR"),
      response.status,
      redact(
        record(envelope) && typeof envelope.requestId === "string"
          ? envelope.requestId
          : (response.headers.get("x-request-id") ?? ""),
      ) || undefined,
      typeof detail?.retryable === "boolean"
        ? detail.retryable
        : [408, 429, 500, 502, 503, 504].includes(response.status),
    );
  }
}
