import { message } from "./i18n/message.js";
import { ApiError, type Run, type RunEventPage, type RuntimeApi } from "./api.js";

/** 首批与控制事件立即发布；文字合并由 50ms 定时器兜底，隐藏标签页不依赖动画帧排空。 */
export class RunOutputBuffer {
  private pending: RunEventPage | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frame: number | undefined;
  private published = false;

  constructor(private readonly publish: (page: RunEventPage) => void) {}

  push(page: RunEventPage): void {
    if (this.pending && this.pending.attemptId !== page.attemptId) this.flush();
    const previous = this.pending;
    this.pending =
      previous !== undefined && previous.attemptId === page.attemptId
        ? { ...page, items: [...previous.items, ...page.items] }
        : page;
    if (
      !this.published ||
      page.items.some((event) => event.type !== "message.delta" && event.type !== "thinking.delta")
    ) {
      this.flush();
      return;
    }
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => this.flush(), 50);
    if (typeof requestAnimationFrame === "function") {
      let remaining = 3;
      const next = () => {
        remaining -= 1;
        if (remaining === 0) this.flush();
        else this.frame = requestAnimationFrame(next);
      };
      this.frame = requestAnimationFrame(next);
    }
  }

  flush(): void {
    const page = this.pending;
    this.cancel();
    if (page === undefined) return;
    this.published ||= page.items.length > 0;
    this.publish(page);
  }

  cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.timer = undefined;
    this.frame = undefined;
    this.pending = undefined;
  }
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, milliseconds);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

/** 一个消费者拥有游标和重连；辅助接口与这个循环没有等待关系。 */
export async function followRunOutput(options: {
  readonly api: Pick<RuntimeApi, "streamEvents">;
  readonly threadId: string;
  readonly runId: string;
  readonly signal: AbortSignal;
  readonly onPage: (page: RunEventPage) => void;
  readonly onRun: (run: Run) => void;
  readonly onSettled: () => void;
  readonly onError: (error: ApiError) => void;
  readonly onReconnected: () => void;
}): Promise<void> {
  const { api, threadId, runId, signal } = options;
  let after = -1;
  let attemptId: string | undefined;
  let failures = 0;
  let disconnectedAt: number | undefined;
  let reportedDisconnect = false;
  const buffer = new RunOutputBuffer(options.onPage);
  const receive = (page: RunEventPage, run: Run) => {
    if (signal.aborted) return;
    let nextAfter = attemptId === page.attemptId ? after : -1;
    const fresh = page.items.filter((item) => item.sequence > nextAfter);
    for (const item of fresh) {
      if (item.sequence !== nextAfter + 1)
        throw new ApiError(message("discontinuousRunEvents"), 502, true);
      nextAfter = item.sequence;
    }
    // 整页验证成功才能推进游标，避免错误帧中的前半页在重连时被跳过。
    attemptId = page.attemptId;
    after = nextAfter;
    if (disconnectedAt !== undefined) {
      disconnectedAt = undefined;
      reportedDisconnect = false;
      failures = 0;
      options.onReconnected();
    }
    options.onRun(run);
    buffer.push({ ...page, items: fresh });
  };
  try {
    while (!signal.aborted) {
      try {
        const deadline = AbortSignal.timeout(45_000);
        const reason = await api.streamEvents(
          threadId,
          runId,
          { after, attemptId },
          AbortSignal.any([signal, deadline]),
          receive,
        );
        if (signal.aborted) return;
        buffer.flush();
        if (reason === "settled") {
          options.onSettled();
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        buffer.flush();
        const failure =
          error instanceof ApiError
            ? error
            : new ApiError(message("reconnectingLiveOutput"), 0, true);
        if (!failure.retryable) {
          options.onError(failure);
          return;
        }
        failures += 1;
        disconnectedAt ??= Date.now();
        if (!reportedDisconnect && Date.now() - disconnectedAt >= 3_000) {
          reportedDisconnect = true;
          options.onError(failure);
        }
        await pause(Math.min(5_000, 250 * 2 ** Math.min(failures - 1, 5)), signal);
      }
    }
  } finally {
    buffer.cancel();
  }
}
