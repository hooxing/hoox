import type {
  ExecutionFence,
  ExecutionPersistencePort,
  FenceInspectionResult,
} from "@hoox/run-contracts";

export interface HeartbeatDelayInput {
  readonly fence: ExecutionFence;
  readonly databaseNow?: string;
  readonly leaseDurationMs: number;
  readonly heartbeatMs: number;
  /** 仅向截止时间之前打散的比例（0..0.5），默认 0.2（例如 10 s 目标打散至 8..10 s）。 */
  readonly jitterRatio?: number;
  readonly random?: () => number;
}

const MIN_HEARTBEAT_DELAY_MS = 50;
const DEFAULT_JITTER_RATIO = 0.2;

/**
 * 按数据库时钟与最短租约截止时间计算下一次续租延迟，并仅向提前方向打散，
 * 避免突发启动的 200 条 Run 同拍触发续租，同时在发生进程暂停或慢提交后自动提前补续。
 */
export function computeNextHeartbeatDelayMs(input: HeartbeatDelayInput): number {
  const jitterRatio = Math.min(0.5, Math.max(0, input.jitterRatio ?? DEFAULT_JITTER_RATIO));
  const random = input.random ?? Math.random;
  const dbNowMs = input.databaseNow === undefined ? Number.NaN : Date.parse(input.databaseNow);
  const claimExpMs = Date.parse(input.fence.runClaim.expiresAt);
  const leaseExpMs = Date.parse(input.fence.workspaceLease.expiresAt);

  let targetMs = input.heartbeatMs;
  if (Number.isFinite(dbNowMs) && Number.isFinite(claimExpMs) && Number.isFinite(leaseExpMs)) {
    const remainingMs = Math.min(claimExpMs, leaseExpMs) - dbNowMs;
    if (remainingMs <= 0) {
      return MIN_HEARTBEAT_DELAY_MS;
    }
    const clampedRemaining = Math.min(remainingMs, input.leaseDurationMs);
    targetMs = Math.min(
      input.heartbeatMs,
      Math.max(MIN_HEARTBEAT_DELAY_MS, Math.floor(clampedRemaining / 3)),
    );
  }

  const sample = Math.min(1, Math.max(0, random()));
  const staggered = Math.floor(targetMs * (1 - jitterRatio * sample));
  return Math.max(MIN_HEARTBEAT_DELAY_MS, Math.min(targetMs, staggered));
}

export interface HeartbeatRenewalBatcherOptions {
  /** false 时直接回退为逐条 inspectAndRenew，便于按配置即时回滚批处理。 */
  readonly enabled?: boolean;
  /** 单租户小批续租上限，默认 16。 */
  readonly maxBatchSize?: number;
  /** 同租户相邻续租请求的微合批窗口（ms），默认 15。 */
  readonly windowMs?: number;
}

interface PendingRenewal {
  readonly fence: ExecutionFence;
  readonly leaseDurationMs: number;
  readonly resolve: (result: FenceInspectionResult) => void;
}

interface TenantQueue {
  readonly items: PendingRenewal[];
  timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * 同租户小批续租协调器：仅合并同一 tenantId 在短窗口内的续租请求，不同租户始终各自进入
 * 独立 Tenant RLS 事务；关闭批处理或仅单条时直接调用逐条 inspectAndRenew。
 */
export class HeartbeatRenewalBatcher {
  readonly enabled: boolean;
  readonly maxBatchSize: number;
  readonly windowMs: number;
  readonly #queues = new Map<string, TenantQueue>();

  constructor(
    private readonly persistence: Pick<
      ExecutionPersistencePort,
      "inspectAndRenew" | "inspectAndRenewBatch"
    >,
    options: HeartbeatRenewalBatcherOptions = {},
  ) {
    const maxBatchSize = options.maxBatchSize ?? 16;
    const windowMs = options.windowMs ?? 15;
    if (!Number.isSafeInteger(maxBatchSize) || maxBatchSize < 1 || maxBatchSize > 64) {
      throw new TypeError("心跳小批续租上限无效");
    }
    if (!Number.isSafeInteger(windowMs) || windowMs < 0 || windowMs > 1_000) {
      throw new TypeError("心跳小批续租合批窗口无效");
    }
    this.enabled = options.enabled ?? true;
    this.maxBatchSize = maxBatchSize;
    this.windowMs = windowMs;
  }

  async renew(input: {
    readonly fence: ExecutionFence;
    readonly leaseDurationMs: number;
  }): Promise<FenceInspectionResult> {
    if (
      !this.enabled ||
      this.maxBatchSize <= 1 ||
      this.persistence.inspectAndRenewBatch === undefined
    ) {
      return await this.persistence.inspectAndRenew(input);
    }
    const tenantId = input.fence.scope.tenantId;
    return await new Promise<FenceInspectionResult>((resolve) => {
      let queue = this.#queues.get(tenantId);
      if (queue === undefined) {
        queue = { items: [], timer: undefined };
        this.#queues.set(tenantId, queue);
      }
      queue.items.push({
        fence: input.fence,
        leaseDurationMs: input.leaseDurationMs,
        resolve,
      });
      if (queue.items.length >= this.maxBatchSize) {
        this.#flushTenant(tenantId);
      } else if (queue.timer === undefined) {
        queue.timer = setTimeout(() => {
          this.#flushTenant(tenantId);
        }, this.windowMs);
        queue.timer.unref();
      }
    });
  }

  flushAll(): void {
    for (const tenantId of [...this.#queues.keys()]) {
      this.#flushTenant(tenantId);
    }
  }

  #flushTenant(tenantId: string): void {
    const queue = this.#queues.get(tenantId);
    if (queue === undefined) return;
    if (queue.timer !== undefined) {
      clearTimeout(queue.timer);
      queue.timer = undefined;
    }
    const batch = queue.items.splice(0, this.maxBatchSize);
    if (queue.items.length === 0) {
      this.#queues.delete(tenantId);
    } else {
      queue.timer = setTimeout(() => {
        this.#flushTenant(tenantId);
      }, this.windowMs);
      queue.timer.unref();
    }
    if (batch.length === 0) return;

    if (batch.length === 1 || this.persistence.inspectAndRenewBatch === undefined) {
      const only = batch[0];
      if (only === undefined) return;
      void this.persistence
        .inspectAndRenew({ fence: only.fence, leaseDurationMs: only.leaseDurationMs })
        .then(only.resolve, () => only.resolve({ outcome: "unavailable" }));
      return;
    }

    const first = batch[0];
    if (first === undefined) return;
    void this.persistence
      .inspectAndRenewBatch({
        tenantId: first.fence.scope.tenantId,
        items: batch.map((item) => ({
          fence: item.fence,
          leaseDurationMs: item.leaseDurationMs,
        })),
      })
      .then(
        (results) => {
          for (let index = 0; index < batch.length; index += 1) {
            batch[index]?.resolve(results[index] ?? { outcome: "unavailable" });
          }
        },
        () => {
          for (const item of batch) item.resolve({ outcome: "unavailable" });
        },
      );
  }
}
