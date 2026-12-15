import { Readable } from "node:stream";
import type { RunDto, RunEventStreamQuery } from "@hoox/protocol";
import type { RunExperienceReadPort } from "@hoox/persistence/postgres";

type EventRead = Extract<
  Awaited<ReturnType<RunExperienceReadPort["listEvents"]>>,
  { outcome: "found" }
>;
export type RunEventStreamRead = { readonly run: RunDto; readonly page: EventRead };

const defaultFallbackRetryMs = 15_000;
const defaultFallbackJitterRatio = 0.2;
const defaultHeartbeatMs = 10_000;
const defaultLifetimeMs = 30_000;

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  return Math.min(ratio, 0.5);
}

/** 通知只唤醒受背压约束的补读；每次读取均由调用方重新验证凭据与归属。 */
export async function openRunEventStream(options: {
  readonly cursor: RunEventStreamQuery;
  readonly signal: AbortSignal;
  readonly read: (after: number) => Promise<RunEventStreamRead>;
  readonly watch: (wake: () => void) => () => void;
  readonly publicType: (kind: string, payload: Readonly<Record<string, unknown>>) => string;
  readonly retryMs?: number;
  readonly retryJitterRatio?: number;
  readonly heartbeatMs?: number;
  readonly lifetimeMs?: number;
  readonly lifetimeJitterRatio?: number;
  readonly random?: () => number;
}): Promise<Readable> {
  const random = options.random ?? Math.random;
  const retryMs = options.retryMs ?? defaultFallbackRetryMs;
  const retryJitterRatio = clampRatio(
    options.retryJitterRatio ?? (options.retryMs === undefined ? defaultFallbackJitterRatio : 0),
  );
  const heartbeatMs = options.heartbeatMs ?? defaultHeartbeatMs;
  const baseLifetimeMs = options.lifetimeMs ?? defaultLifetimeMs;
  const lifetimeJitterRatio = clampRatio(options.lifetimeJitterRatio ?? 0);
  const effectiveLifetimeMs = Math.max(
    1,
    Math.round(baseLifetimeMs * (1 - lifetimeJitterRatio * random())),
  );
  const nextFallbackDelayMs = () => {
    const factor = retryJitterRatio === 0 ? 1 : 1 + (random() * 2 - 1) * retryJitterRatio;
    return Math.max(1, Math.round(retryMs * factor));
  };
  let revision = 0;
  let resume: (() => void) | undefined;
  const wake = () => {
    revision += 1;
    resume?.();
  };
  const unwatch = options.watch(wake);
  const { signal } = options;
  signal.addEventListener("abort", wake);
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unwatch();
    signal.removeEventListener("abort", wake);
    resume?.();
  };
  let after = options.cursor.after ?? -1;
  let attemptId = options.cursor.attemptId;
  const read = async () => {
    for (let resets = 0; resets < 8; resets += 1) {
      const value = await options.read(after);
      if (value.page.attemptId !== attemptId) {
        attemptId = value.page.attemptId;
        if (after !== -1) {
          after = -1;
          continue;
        }
      }
      return value;
    }
    throw new Error("Run Attempt 持续变化，需重新建立事件流");
  };
  let first: RunEventStreamRead;
  let readRevision = revision;
  try {
    first = await read();
  } catch (error) {
    dispose();
    throw error;
  }
  const startedAt = Date.now();
  const renewAt = startedAt + effectiveLifetimeMs;
  const waitUntil = (deadlineMs: number) =>
    new Promise<void>((resolve) => {
      const delay = Math.max(0, deadlineMs - Date.now());
      const timer = setTimeout(done, delay);
      function done() {
        clearTimeout(timer);
        resume = undefined;
        resolve();
      }
      resume = done;
      if (signal.aborted || disposed || revision !== readRevision || delay === 0) done();
    });
  const frame = (event: string, data: unknown, eventId?: string) =>
    `${eventId === undefined ? "" : `id: ${eventId}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  async function* frames() {
    let value = first;
    let snapshot: string | undefined;
    let lastFrameAt = startedAt;
    try {
      while (!signal.aborted && !disposed) {
        const { page, run } = value;
        const items = page.events.map((event) => ({
          eventId: `${page.attemptId ?? "pending"}-${event.sequence}`,
          sequence: event.sequence,
          kind: event.kind,
          type: options.publicType(event.kind, event.payload),
          payload: event.payload,
          occurredAt: event.occurredAt,
        }));
        const nextSnapshot = JSON.stringify([run, page.attemptId, page.hasMore]);
        const lastEvent = items.at(-1);
        after = lastEvent?.sequence ?? after;
        const now = Date.now();
        if (lastEvent !== undefined || nextSnapshot !== snapshot) {
          snapshot = nextSnapshot;
          lastFrameAt = now;
          // 状态帧复用当前游标；尚无事件时不把序号 0 标为已读。
          yield frame(
            "run-events",
            { run, page: { attemptId: page.attemptId, items, hasMore: page.hasMore } },
            `${page.attemptId ?? "pending"}-${after < 0 ? "start" : after}`,
          );
        } else if (now - lastFrameAt >= heartbeatMs) {
          lastFrameAt = now;
          yield ": heartbeat\n\n";
        }
        if (!page.hasMore && !["queued", "running"].includes(run.status)) {
          yield frame("end", { reason: "settled" });
          return;
        }
        if (Date.now() >= renewAt) {
          yield frame("end", { reason: "renew" });
          return;
        }
        if (!page.hasMore) {
          const fallbackAt = Date.now() + nextFallbackDelayMs();
          while (!signal.aborted && !disposed && revision === readRevision) {
            const current = Date.now();
            if (current >= renewAt) {
              yield frame("end", { reason: "renew" });
              return;
            }
            if (current >= fallbackAt) break;
            const nextHeartbeatAt = lastFrameAt + heartbeatMs;
            if (current >= nextHeartbeatAt) {
              lastFrameAt = current;
              yield ": heartbeat\n\n";
              continue;
            }
            await waitUntil(Math.min(fallbackAt, nextHeartbeatAt, renewAt));
          }
        }
        if (signal.aborted || disposed) return;
        readRevision = revision;
        value = await read();
      }
    } finally {
      dispose();
    }
  }
  const stream = Readable.from(frames(), { objectMode: false, highWaterMark: 16_384 });
  const abort = () => {
    stream.destroy();
  };
  signal.addEventListener("abort", abort, { once: true });
  stream.once("close", () => {
    signal.removeEventListener("abort", abort);
    dispose();
  });
  if (signal.aborted) stream.destroy();
  return stream;
}
