import type { HooxClient } from "./client.js";
import { HooxError } from "./errors.js";
import { aborted, pause, retryDelay, retryPolicy } from "./retry.js";
import type {
  ClientToolAction,
  ClientToolHandler,
  RequestOptions,
  RunStreamEvent,
  StreamOptions,
  SubmitToolResult,
} from "./types.js";

function actionOf(value: Record<string, unknown>): ClientToolAction {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HooxError("客户端工具调用无效：payload 必须是对象", "INVALID_STREAM");
  }
  for (const key of ["threadId", "runId", "callId", "toolName", "deadline"] as const) {
    if (typeof value[key] !== "string" || value[key] === "") {
      throw new HooxError(`客户端工具调用无效：payload.${key} 必须是非空字符串`, "INVALID_STREAM");
    }
  }
  if (!Number.isFinite(Date.parse(String(value.deadline)))) {
    throw new HooxError(
      "客户端工具调用无效：payload.deadline 必须是有效的 ISO 时间字符串",
      "INVALID_STREAM",
    );
  }
  if (
    typeof value.arguments !== "object" ||
    value.arguments === null ||
    Array.isArray(value.arguments)
  ) {
    throw new HooxError("客户端工具调用无效：payload.arguments 必须是 JSON 对象", "INVALID_STREAM");
  }
  return value as ClientToolAction;
}

type Entry = { result: Promise<SubmitToolResult | undefined>; submission?: Promise<void> };

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(aborted());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export class ClientTools {
  readonly #handlers = new Map<string, ClientToolHandler>();
  readonly #calls = new WeakMap<HooxClient, Map<string, Entry>>();

  register(name: string, handler: ClientToolHandler): this {
    if (this.#handlers.has(name)) throw new HooxError("客户端工具重复注册", "INVALID_CONFIG");
    this.#handlers.set(name, handler);
    return this;
  }

  async handle(
    client: HooxClient,
    action: ClientToolAction,
    options: StreamOptions = {},
  ): Promise<void> {
    return this.handleScoped(client, action, options);
  }

  private async handleScoped(
    client: HooxClient,
    action: ClientToolAction,
    options: StreamOptions,
    operationSignal?: AbortSignal,
  ): Promise<void> {
    if (options.signal?.aborted) throw aborted();
    action = actionOf(action);
    const requestOptions = { ...options };
    delete requestOptions.signal;
    let calls = this.#calls.get(client);
    if (!calls) {
      calls = new Map();
      this.#calls.set(client, calls);
    }
    const key = JSON.stringify([action.threadId, action.runId, action.callId]);
    let entry = calls.get(key);
    if (!entry) {
      entry = {
        result: this.execute(action, {
          ...requestOptions,
          ...(operationSignal ? { signal: operationSignal } : {}),
        }),
      };
      calls.set(key, entry);
    }
    const result = await waitWithSignal(entry.result, options.signal);
    if (!result) return;
    if (!entry.submission) {
      const policy = retryPolicy(options.retry);
      const submit = async () => {
        for (let attempt = 0; ; attempt += 1) {
          if (operationSignal?.aborted) throw aborted();
          if (Date.now() >= Date.parse(action.deadline)) return;
          try {
            await client.submitToolResult(action.threadId, action.runId, result, {
              ...requestOptions,
              ...(operationSignal ? { signal: operationSignal } : {}),
            });
            return;
          } catch (error) {
            if (!(error instanceof HooxError) || !error.retryable || attempt >= policy.maxRetries) {
              throw error;
            }
            await pause(retryDelay(attempt, policy), operationSignal);
          }
        }
      };
      entry.submission = submit().catch((error: unknown) => {
        delete entry.submission;
        throw error;
      });
    }
    await waitWithSignal(entry.submission, options.signal);
  }

  async *stream(
    client: HooxClient,
    threadId: string,
    runId: string,
    options: StreamOptions = {},
  ): AsyncGenerator<RunStreamEvent> {
    const scope = new AbortController();
    const relayAbort = () => scope.abort();
    if (options.signal?.aborted) scope.abort();
    else options.signal?.addEventListener("abort", relayAbort, { once: true });
    const scopedOptions = { ...options, signal: scope.signal };
    const tasks = new Set<Promise<void>>();
    let cursor = options.lastEventId;
    const policy = retryPolicy(options.retry);
    let idle = 0;
    try {
      while (true) {
        let waiting = false;
        let progress = false;
        for await (const event of client.streamRunEvents(threadId, runId, {
          ...scopedOptions,
          ...(cursor === undefined ? {} : { lastEventId: cursor }),
        })) {
          if (event.event === "run-events") {
            cursor = event.id ?? cursor;
            const active = !["succeeded", "failed", "cancelled"].includes(event.data.run.status);
            waiting = active && event.data.run.status === "waiting";
            progress ||= event.data.page.items.length > 0;
            const actions = event.data.page.items
              .filter((item) => active && item.type === "requires_action")
              .map((item) => actionOf(item.payload));
            for (const action of actions) {
              if (action.threadId !== threadId) {
                throw new HooxError(
                  "客户端工具调用无效：payload.threadId 与当前 Thread 不匹配",
                  "INVALID_STREAM",
                );
              }
              if (action.runId !== runId) {
                throw new HooxError(
                  "客户端工具调用无效：payload.runId 与当前 Run 不匹配",
                  "INVALID_STREAM",
                );
              }
            }
            const batch = actions.map((action) =>
              this.handleScoped(client, action, scopedOptions, scope.signal),
            );
            for (const task of batch) tasks.add(task);
            await Promise.all(batch);
            for (const task of batch) tasks.delete(task);
          }
          if (event.event !== "end" || !waiting) yield event;
        }
        if (!waiting) return;
        idle = progress ? 0 : idle + 1;
        if (idle > policy.maxRetries) {
          throw new HooxError("客户端工具回传后 Run 未恢复", "RECONNECT_LIMIT");
        }
        await pause(retryDelay(idle, policy), scope.signal);
      }
    } finally {
      options.signal?.removeEventListener("abort", relayAbort);
      scope.abort();
      await Promise.allSettled(tasks);
    }
  }

  private async execute(
    action: ClientToolAction,
    options: RequestOptions,
  ): Promise<SubmitToolResult | undefined> {
    const remaining = Date.parse(action.deadline) - Date.now();
    if (remaining <= 0) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const stopped = new Promise<undefined>((resolve, reject) => {
      timer = setTimeout(
        () => {
          controller.abort();
          resolve(undefined);
        },
        Math.min(remaining, 2_147_483_647),
      );
      abort = () => {
        controller.abort();
        reject(aborted());
      };
      options.signal?.addEventListener("abort", abort, { once: true });
    });
    const work = async (): Promise<SubmitToolResult> => {
      const handler = this.#handlers.get(action.toolName);
      try {
        if (!handler) throw new Error("未注册客户端工具");
        const result = await handler(action.arguments, {
          threadId: action.threadId,
          runId: action.runId,
          callId: action.callId,
          deadline: action.deadline,
          signal: controller.signal,
        });
        if (
          typeof result !== "string" ||
          result.includes("\0") ||
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
            new TextEncoder().encode(result),
          ) !== result ||
          new TextEncoder().encode(result).byteLength > 1_048_576
        ) {
          throw new Error("客户端工具结果无效");
        }
        return { callId: action.callId, outcome: "succeeded", result };
      } catch {
        return {
          callId: action.callId,
          outcome: "failed",
          result: handler ? "客户端工具执行失败" : "未注册客户端工具",
        };
      }
    };
    try {
      return await Promise.race([stopped, work()]);
    } finally {
      clearTimeout(timer);
      if (abort) options.signal?.removeEventListener("abort", abort);
    }
  }
}
