interface SandboxPollingConsumer {
  drainTenant(tenantId: string): Promise<number>;
  close(): Promise<void>;
}

/** Scheduler 的每个 Sandbox 轮询实例仅服务一个明确的租户，且最多有一次在途消费。 */
export class SandboxPollingLoop {
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(
    private readonly consumer: SandboxPollingConsumer,
    private readonly tenantId: string,
    private readonly intervalMs: number,
    intervalError: string,
    private readonly failureLabel: string,
  ) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 50 || intervalMs > 600_000) {
      throw new TypeError(intervalError);
    }
  }

  start(): void {
    if (this.timer !== undefined || this.stopping) return;
    const tick = () => {
      if (this.stopping || this.inFlight !== undefined) return;
      this.inFlight = this.consumer
        .drainTenant(this.tenantId)
        .then(
          () => undefined,
          // 只输出稳定的轮询类别；消费器异常可能携带数据库、对象存储或 Provider 响应。
          () => console.error(`${this.failureLabel}失败`),
        )
        .finally(() => {
          this.inFlight = undefined;
        });
    };
    tick();
    this.timer = setInterval(tick, this.intervalMs);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.stopping = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    // 消费器先停止新领取，随后等待已开始的操作完成持久化写回。
    await this.consumer.close();
    await this.inFlight;
  }
}
