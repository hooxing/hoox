import { randomUUID } from "node:crypto";
import type { StableBlobRetiredTombstoneScrubber } from "@hoox/persistence/blob";
import type { SchedulerRetentionJob } from "@hoox/persistence/maintenance";
import type { PgModelWireTraceCleanupRepository } from "@hoox/persistence/run-execution";

const RETENTION_POLL_INTERVAL_MS = 60_000;
const BATCH_SIZE = 100;

type WireCleanup = Pick<
  PgModelWireTraceCleanupRepository,
  "hasExpired" | "cleanupExpired" | "resumePending"
>;

type RetentionTask = "directory" | "tombstone" | "wire-resume" | "wire-expiry" | "heartbeat";

export class BlobRetentionPollingLoop {
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly inFlight = new Map<SchedulerRetentionJob, Promise<void>>();

  constructor(
    private readonly listTenants: () => Promise<readonly string[]>,
    private readonly scrubber: StableBlobRetiredTombstoneScrubber,
    private readonly wire: WireCleanup,
    private readonly recordSuccess: (job: SchedulerRetentionJob) => Promise<void>,
    private readonly onFailure: (task: RetentionTask, job?: SchedulerRetentionJob) => void,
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
    // 两项任务独立推进；目录失败、未完成租户遍历或任务失败均不能续约心跳。
    for (const job of jobs) {
      const pass = directory
        .then(async (tenants) => {
          if (tenants === undefined || this.stopping) return;
          const succeeded = await (job === "tombstone"
            ? this.scrubTenants(tenants)
            : this.cleanupWireTenants(tenants));
          if (succeeded && !this.stopping) {
            await this.recordSuccess(job).catch(() => this.onFailure("heartbeat", job));
          }
        })
        .finally(() => {
          this.inFlight.delete(job);
        });
      this.inFlight.set(job, pass);
    }
  }

  private async scrubTenants(tenants: readonly string[]): Promise<boolean> {
    let succeeded = true;
    for (const tenantId of tenants) {
      let reportedFailure = false;
      for (let attempt = 0; attempt < BATCH_SIZE && !this.stopping; attempt += 1) {
        try {
          const result = await this.scrubber.scrubNext({ tenantId });
          if (result === "in_progress") succeeded = false;
          if (result !== "scrubbed") break;
        } catch {
          // 失败的键保持已领取，立即继续领取其它键，避免租约到期后坏键长期占据队首。
          if (!reportedFailure) this.onFailure("tombstone");
          reportedFailure = true;
          succeeded = false;
        }
      }
      if (this.stopping) break;
    }
    return succeeded;
  }

  private async cleanupWireTenants(tenants: readonly string[]): Promise<boolean> {
    let succeeded = true;
    const expiresBefore = new Date();
    for (const tenantId of tenants) {
      if (this.stopping) break;
      try {
        await this.wire.resumePending({ tenantId, batchSize: BATCH_SIZE });
      } catch {
        this.onFailure("wire-resume");
        succeeded = false;
      }
      if (this.stopping) break;
      try {
        // 空轮询不写入永久的清理命令；真实领取由 Repository 中的事务重新验证。
        if ((await this.wire.hasExpired(tenantId, expiresBefore)) && !this.stopping) {
          await this.wire.cleanupExpired({
            tenantId,
            expiresBefore,
            commandId: randomUUID(),
            batchSize: BATCH_SIZE,
          });
        }
      } catch {
        this.onFailure("wire-expiry");
        succeeded = false;
      }
    }
    return succeeded;
  }
}
