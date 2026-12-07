type DrainTenant = (tenantId: string) => Promise<number>;

interface TenantPollingConsumer {
  drainTenant: DrainTenant;
  prepareDrain?(): Promise<DrainTenant | undefined>;
  close(): Promise<void>;
}

export class TenantPollingLoop {
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(
    private readonly consumer: TenantPollingConsumer,
    private readonly listTenants: () => Promise<readonly string[]>,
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
      this.inFlight = this.poll().finally(() => {
        this.inFlight = undefined;
      });
    };
    tick();
    this.timer = setInterval(tick, this.intervalMs);
    this.timer.unref();
  }

  private async poll(): Promise<void> {
    let tenants: readonly string[];
    try {
      tenants = await this.listTenants();
    } catch {
      console.error(`${this.failureLabel}读取租户目录失败`);
      return;
    }
    if (this.stopping || tenants.length === 0) return;
    let drain: DrainTenant | undefined;
    try {
      drain = this.consumer.prepareDrain
        ? await this.consumer.prepareDrain()
        : (tenantId) => this.consumer.drainTenant(tenantId);
    } catch {
      console.error(`${this.failureLabel}准备失败`);
      return;
    }
    if (drain === undefined) return;
    // 每轮每租户最多领取一条；积压留到下一轮，不能抢占其他租户的机会。
    for (const tenantId of tenants) {
      if (this.stopping) return;
      try {
        await drain(tenantId);
      } catch {
        // 只输出稳定类别；底层异常可能携带数据库或 Provider 响应。
        console.error(`${this.failureLabel}失败`);
      }
    }
  }

  async close(): Promise<void> {
    this.stopping = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    // 消费器先停止新领取，随后等待已开始的操作完成持久化写回。
    await this.consumer.close();
    await this.inFlight;
  }
}
