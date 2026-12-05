import type { StableBlobRetiredTombstoneScrubber } from "@hoox/persistence/blob";
import type { SchedulerRetentionJob } from "@hoox/persistence/maintenance";
import type { PgModelWireTraceCleanupRepository } from "@hoox/persistence/run-execution";

const RETENTION_POLL_INTERVAL_MS = 60_000;
const BATCH_SIZE = 100;

type WireCleanup = Pick<PgModelWireTraceCleanupRepository, "cleanupNextExpired" | "resumePending">;

type RetentionTask = "directory" | "tombstone" | "wire-resume" | "wire-expiry" | "heartbeat";

export class BlobRetentionPollingLoop {
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly inFlight = new Map<SchedulerRetentionJob, Promise<void>>();
  private readonly lastHeartbeatAttempt = new Map<SchedulerRetentionJob, number>();

  constructor(
    private readonly listTenants: () => Promise<readonly string[]>,
    private readonly scrubber: StableBlobRetiredTombstoneScrubber,
    private readonly wire: WireCleanup,
    private readonly recordSuccess: (job: SchedulerRetentionJob) => Promise<void>,
    private readonly onFailure: (
      task: RetentionTask,
      tenantId?: string,
      job?: SchedulerRetentionJob,
    ) => void,
  ) {}

  start(): void {
    if (this.timer !== undefined || this.stopping) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), RETENTION_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.stopping = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    await Promise.all(this.inFlight.values());
  }

  private tick(): void {
    if (this.stopping) return;
    const jobs = (["tombstone", "wire"] as const).filter((job) => !this.inFlight.has(job));
    if (jobs.length === 0) return;
    const directory = this.listTenants().catch(() => {
      this.onFailure("directory");
      return undefined;
    });
    for (const job of jobs) {
      const pass = directory
        .then(async (tenants) => {
          if (tenants === undefined || this.stopping) return;
          if (tenants.length === 0) await this.recordProgress(job);
          else if (job === "tombstone") await this.scrubTenants(tenants);
          else await this.cleanupWireTenants(tenants);
        })
        .finally(() => {
          this.inFlight.delete(job);
        });
      this.inFlight.set(job, pass);
    }
  }

  private async recordProgress(job: SchedulerRetentionJob): Promise<void> {
    if (this.stopping) return;
    // 同一存储内的成功进度即可续约，不等待整轮；限频避免积压或数据库故障时逐对象写心跳。
    const now = performance.now();
    const previous = this.lastHeartbeatAttempt.get(job);
    if (previous !== undefined && now - previous < RETENTION_POLL_INTERVAL_MS) return;
    this.lastHeartbeatAttempt.set(job, now);
    await this.recordSuccess(job).catch(() => this.onFailure("heartbeat", undefined, job));
  }

  private async scrubTenants(tenants: readonly string[]): Promise<void> {
    for (const tenantId of tenants) {
      let reportedFailure = false;
      for (let attempt = 0; attempt < BATCH_SIZE && !this.stopping; attempt += 1) {
        try {
          const result = await this.scrubber.scrubNext({ tenantId });
          if (result === "scrubbed" || (result === "none" && !reportedFailure)) {
            await this.recordProgress("tombstone");
          }
          if (result !== "scrubbed") break;
        } catch {
          // 失败的键保持已领取，立即继续领取其它键，避免租约到期后坏键长期占据队首。
          if (!reportedFailure) this.onFailure("tombstone", tenantId);
          reportedFailure = true;
        }
      }
      if (this.stopping) break;
    }
  }

  private async cleanupWireTenants(tenants: readonly string[]): Promise<void> {
    const onProgress = () => this.recordProgress("wire");
    const expiresBefore = new Date();
    for (const tenantId of tenants) {
      if (this.stopping) break;
      const batch = { tenantId, batchSize: BATCH_SIZE, onProgress };
      let resumed = false;
      try {
        await this.wire.resumePending(batch);
        resumed = true;
      } catch {
        this.onFailure("wire-resume", tenantId);
      }
      if (this.stopping) break;
      try {
        await this.wire.cleanupNextExpired({ ...batch, expiresBefore });
        // 无待处理记录也是健康状态，但只在该租户两个阶段均成功时续约。
        if (resumed) await onProgress();
      } catch {
        this.onFailure("wire-expiry", tenantId);
      }
    }
  }
}
