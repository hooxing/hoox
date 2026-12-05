import { randomUUID } from "node:crypto";
import type { StableBlobRetiredTombstoneScrubber } from "@hoox/persistence/blob";
import type { PgModelWireTraceCleanupRepository } from "@hoox/persistence/run-execution";

const RETENTION_POLL_INTERVAL_MS = 60_000;
const BATCH_SIZE = 100;

type WireCleanup = Pick<
  PgModelWireTraceCleanupRepository,
  "hasExpired" | "cleanupExpired" | "resumePending"
>;

type RetentionJob = "tombstone" | "wire";

type RetentionTask = "directory" | "tombstone" | "wire-resume" | "wire-expiry";

export class BlobRetentionPollingLoop {
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private readonly inFlight = new Map<RetentionJob, Promise<void>>();

  constructor(
    private readonly listTenants: () => Promise<readonly string[]>,
    private readonly scrubber: StableBlobRetiredTombstoneScrubber,
    private readonly wire: WireCleanup,
    private readonly onFailure: (task: RetentionTask) => void,
  ) {}

  async start(): Promise<void> {
    const tenants = await this.listTenants();
    if (this.timer !== undefined || this.stopping) return;
    this.tick(tenants);
    this.timer = setInterval(() => this.tick(), RETENTION_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.stopping = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    await Promise.all(this.inFlight.values());
  }

  private tick(initialTenants?: readonly string[]): void {
    if (this.stopping) return;
    const jobs = (["tombstone", "wire"] as const).filter((job) => !this.inFlight.has(job));
    if (jobs.length === 0) return;
    const directory =
      initialTenants === undefined
        ? this.listTenants().catch(() => {
            this.onFailure("directory");
            return [];
          })
        : Promise.resolve(initialTenants);
    // 清扫大量退役键或单次存储请求缓慢时，不能阻止另一个保留任务进入下一轮。
    for (const job of jobs) {
      const pass = directory
        .then((tenants) =>
          job === "tombstone" ? this.scrubTenants(tenants) : this.cleanupWireTenants(tenants),
        )
        .finally(() => {
          this.inFlight.delete(job);
        });
      this.inFlight.set(job, pass);
    }
  }

  private async scrubTenants(tenants: readonly string[]): Promise<void> {
    for (const tenantId of tenants) {
      let failed = false;
      for (let attempt = 0; attempt < BATCH_SIZE && !this.stopping; attempt += 1) {
        try {
          if ((await this.scrubber.scrubNext({ tenantId })) !== "scrubbed") break;
        } catch {
          // 失败的键保持已领取直到租约到期，不阻塞该租户其余待清扫键。
          if (!failed) this.onFailure("tombstone");
          failed = true;
        }
      }
      if (this.stopping) break;
    }
  }

  private async cleanupWireTenants(tenants: readonly string[]): Promise<void> {
    const expiresBefore = new Date();
    for (const tenantId of tenants) {
      if (this.stopping) break;
      try {
        await this.wire.resumePending({ tenantId, batchSize: BATCH_SIZE });
      } catch {
        this.onFailure("wire-resume");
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
      }
    }
  }
}
