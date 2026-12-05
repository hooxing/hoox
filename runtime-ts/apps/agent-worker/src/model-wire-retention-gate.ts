const POLL_INTERVAL_MS = 30_000;

type CaptureHealth = "ready" | "stale" | "unavailable";

export class ModelWireRetentionGate {
  private validUntil = 0;
  private status: CaptureHealth | undefined;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private closed = false;

  constructor(
    private readonly freshForMs: () => Promise<number>,
    private readonly onStatus: (status: CaptureHealth) => void,
  ) {}

  readonly canCapture = (): boolean => !this.closed && performance.now() < this.validUntil;

  async start(): Promise<void> {
    await this.poll();
    if (this.closed) return;
    this.timer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    await this.inFlight;
  }

  private poll(): Promise<void> {
    if (this.inFlight !== undefined) return this.inFlight;
    this.inFlight = this.check().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async check(): Promise<void> {
    // 以请求开始的单调时间计算租约；慢查询或 Worker 时钟漂移不能延长数据库给出的有效期。
    const startedAt = performance.now();
    let status: CaptureHealth;
    try {
      const validity = await this.freshForMs();
      this.validUntil = validity > 0 ? startedAt + validity : 0;
      status = this.canCapture() ? "ready" : "stale";
    } catch {
      this.validUntil = 0;
      status = "unavailable";
    }
    if (!this.closed && this.status !== status) {
      this.status = status;
      this.onStatus(status);
    }
  }
}
