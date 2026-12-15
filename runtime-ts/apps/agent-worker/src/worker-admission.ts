import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import v8 from "node:v8";
import { workerObservations } from "./telemetry/observations.js";

export interface AdmissionMetricsSample {
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  readonly eventLoopDelayP99Ms: number;
  readonly poolWaitingCount: number;
  readonly poolQueuedAcquireMs: number;
}

export interface WorkerAdmissionOptions {
  /** RSS 硬上限（字节）；未提供时在容器环境下默认取 cgroup 内存限额的 70%。 */
  readonly maxRssBytes?: number | null;
  /** Heap 硬上限（字节）；未提供时默认取 V8 heap_size_limit 的 80%。 */
  readonly maxHeapBytes?: number | null;
  /** 事件循环 P99 延迟高水位（ms），默认 250。 */
  readonly maxEventLoopDelayP99Ms?: number;
  /** PG 池等待者数量高水位，默认 32。 */
  readonly maxPoolWaitingCount?: number;
  /** PG 池排队取连接耗时高水位（ms），默认 250。 */
  readonly maxPoolQueuedAcquireMs?: number;
  /** 内存类滞回比例（低水位 / 高水位），默认 0.85。 */
  readonly memoryHysteresisRatio?: number;
  /** 延迟/队列类滞回比例（低水位 / 高水位），默认 0.5。 */
  readonly latencyHysteresisRatio?: number;
  /** 仅监控指定应用名的 PG 池事件；未提供时观察所有池。 */
  readonly poolApplicationName?: string;
  /** 实时读取 PG 池等待者数（如 pool.waitingCount）。 */
  readonly readPoolWaitingCount?: () => number;
  /** 测试可注入确定性指标采样器。 */
  readonly sampleMetrics?: () => AdmissionMetricsSample;
}

export interface AdmissionDecision {
  readonly admitting: boolean;
  readonly reasons: readonly string[];
  readonly metrics: AdmissionMetricsSample;
}

const DEFAULT_MAX_EVENT_LOOP_P99_MS = 250;
const DEFAULT_MAX_POOL_WAITING_COUNT = 32;
const DEFAULT_MAX_POOL_QUEUED_ACQUIRE_MS = 250;
const DEFAULT_MEMORY_HYSTERESIS = 0.85;
const DEFAULT_LATENCY_HYSTERESIS = 0.5;
const POOL_PRESSURE_WINDOW_MS = 2_000;
const POOL_PRESSURE_MAX_SAMPLES = 64;
const CONTAINER_RSS_BUDGET_RATIO = 0.7;
const HEAP_LIMIT_RATIO = 0.8;

/** 读取 Linux 容器 cgroup v2 / v1 内存上限；非受限环境返回 undefined。 */
export function detectContainerMemoryLimitBytes(
  readFile: (path: string) => string = (path) => readFileSync(path, "utf8"),
): number | undefined {
  for (const path of ["/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"]) {
    try {
      const raw = readFile(path).trim();
      if (raw === "" || raw === "max") continue;
      const parsed = Number(raw);
      // 忽略内核无限制哨兵值（通常接近 2^63）。
      if (Number.isFinite(parsed) && parsed >= 64 * 1024 * 1024 && parsed < 1e15) {
        return Math.floor(parsed);
      }
    } catch {
      // 宿主环境无 cgroup 文件时安静回退。
    }
  }
  return undefined;
}

/**
 * 基于 RSS、heap、事件循环延迟和 PG 池排队的滞回准入控制器。
 * 只限制新 Run 领取，不打断在途 Run 与租约续期；超限时需全部指标回落至低水位才恢复领取。
 */
export class WorkerAdmissionController {
  readonly maxRssBytes: number | null;
  readonly maxHeapBytes: number | null;
  readonly maxEventLoopDelayP99Ms: number;
  readonly maxPoolWaitingCount: number;
  readonly maxPoolQueuedAcquireMs: number;
  readonly #memoryLowRatio: number;
  readonly #latencyLowRatio: number;
  readonly #readPoolWaitingCount: () => number;
  readonly #customSampler: (() => AdmissionMetricsSample) | undefined;
  readonly #loopDelay: ReturnType<typeof monitorEventLoopDelay> | undefined;
  readonly #poolListener: ((message: unknown) => void) | undefined;
  #admitting = true;
  #reasons: readonly string[] = Object.freeze([]);
  readonly #recentQueuedAcquires: Array<{ readonly atMs: number; readonly durationMs: number }> =
    [];
  #lastEventLoopP99Ms = 0;
  #lastLoopResetAtMs = Date.now();
  #closed = false;

  constructor(options: WorkerAdmissionOptions = {}) {
    const containerLimit =
      options.maxRssBytes === undefined ? detectContainerMemoryLimitBytes() : undefined;
    this.maxRssBytes =
      options.maxRssBytes === undefined
        ? containerLimit === undefined
          ? null
          : Math.floor(containerLimit * CONTAINER_RSS_BUDGET_RATIO)
        : options.maxRssBytes;
    this.maxHeapBytes =
      options.maxHeapBytes === undefined
        ? Math.floor(v8.getHeapStatistics().heap_size_limit * HEAP_LIMIT_RATIO)
        : options.maxHeapBytes;
    this.maxEventLoopDelayP99Ms = options.maxEventLoopDelayP99Ms ?? DEFAULT_MAX_EVENT_LOOP_P99_MS;
    this.maxPoolWaitingCount = options.maxPoolWaitingCount ?? DEFAULT_MAX_POOL_WAITING_COUNT;
    this.maxPoolQueuedAcquireMs =
      options.maxPoolQueuedAcquireMs ?? DEFAULT_MAX_POOL_QUEUED_ACQUIRE_MS;
    this.#memoryLowRatio = options.memoryHysteresisRatio ?? DEFAULT_MEMORY_HYSTERESIS;
    this.#latencyLowRatio = options.latencyHysteresisRatio ?? DEFAULT_LATENCY_HYSTERESIS;
    this.#readPoolWaitingCount = options.readPoolWaitingCount ?? (() => 0);
    this.#customSampler = options.sampleMetrics;

    if (this.#customSampler === undefined) {
      this.#loopDelay = monitorEventLoopDelay({ resolution: 20 });
      this.#loopDelay.enable();
      this.#poolListener = (message: unknown) => {
        const event = message as {
          readonly name?: string;
          readonly queued?: boolean;
          readonly durationMs?: number;
          readonly atMs?: number;
        };
        if (
          options.poolApplicationName !== undefined &&
          event.name !== options.poolApplicationName
        ) {
          return;
        }
        if (event.queued === true && typeof event.durationMs === "number") {
          const now = Date.now();
          this.#recordQueuedAcquire(now, event.durationMs);
        }
      };
      subscribe("hoox.postgres.pool", this.#poolListener);
    }
  }

  evaluate(): AdmissionDecision {
    const metrics = this.#sample();
    if (this.#admitting) {
      const reasons = this.#breachedReasons(metrics, 1, 1);
      if (reasons.length > 0) {
        this.#admitting = false;
        this.#reasons = Object.freeze(reasons);
        this.#publishTransition();
      }
    } else {
      const reasons = this.#breachedReasons(metrics, this.#memoryLowRatio, this.#latencyLowRatio);
      if (reasons.length === 0) {
        this.#admitting = true;
        this.#reasons = Object.freeze([]);
        this.#publishTransition();
      } else {
        this.#reasons = Object.freeze(reasons);
      }
    }
    return {
      admitting: this.#admitting,
      reasons: this.#reasons,
      metrics,
    };
  }

  canAdmit(): boolean {
    return this.evaluate().admitting;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#loopDelay?.disable();
    if (this.#poolListener !== undefined) {
      unsubscribe("hoox.postgres.pool", this.#poolListener);
    }
  }

  #sample(): AdmissionMetricsSample {
    if (this.#customSampler !== undefined) return this.#customSampler();
    const now = Date.now();
    if (this.#loopDelay !== undefined) {
      const p99Ms = this.#loopDelay.percentile(99) / 1e6;
      if (Number.isFinite(p99Ms) && p99Ms >= 0) this.#lastEventLoopP99Ms = p99Ms;
      if (now - this.#lastLoopResetAtMs >= 2_000) {
        this.#loopDelay.reset();
        this.#lastLoopResetAtMs = now;
      }
    }
    const { rss, heapUsed } = process.memoryUsage();
    const poolQueuedAcquireMs = this.#recentQueuedAcquireP95Ms(now);
    return {
      rssBytes: rss,
      heapUsedBytes: heapUsed,
      eventLoopDelayP99Ms: this.#lastEventLoopP99Ms,
      poolWaitingCount: Math.max(0, this.#readPoolWaitingCount()),
      poolQueuedAcquireMs,
    };
  }

  #recordQueuedAcquire(now: number, durationMs: number): void {
    this.#pruneQueuedAcquires(now);
    this.#recentQueuedAcquires.push({ atMs: now, durationMs });
    if (this.#recentQueuedAcquires.length > POOL_PRESSURE_MAX_SAMPLES) {
      this.#recentQueuedAcquires.splice(
        0,
        this.#recentQueuedAcquires.length - POOL_PRESSURE_MAX_SAMPLES,
      );
    }
  }

  #pruneQueuedAcquires(now: number): void {
    const cutoff = now - POOL_PRESSURE_WINDOW_MS;
    while (
      this.#recentQueuedAcquires.length > 0 &&
      (this.#recentQueuedAcquires[0]?.atMs ?? 0) < cutoff
    ) {
      this.#recentQueuedAcquires.shift();
    }
  }

  #recentQueuedAcquireP95Ms(now: number): number {
    this.#pruneQueuedAcquires(now);
    if (this.#recentQueuedAcquires.length === 0) return 0;
    const sorted = this.#recentQueuedAcquires
      .map((entry) => entry.durationMs)
      .sort((left, right) => left - right);
    const index = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
    return sorted[index] ?? 0;
  }

  #breachedReasons(
    metrics: AdmissionMetricsSample,
    memoryScale: number,
    latencyScale: number,
  ): string[] {
    const reasons: string[] = [];
    if (this.maxRssBytes !== null && metrics.rssBytes > this.maxRssBytes * memoryScale) {
      reasons.push("rss");
    }
    if (this.maxHeapBytes !== null && metrics.heapUsedBytes > this.maxHeapBytes * memoryScale) {
      reasons.push("heap");
    }
    if (metrics.eventLoopDelayP99Ms > this.maxEventLoopDelayP99Ms * latencyScale) {
      reasons.push("event_loop_delay");
    }
    if (metrics.poolWaitingCount > this.maxPoolWaitingCount * latencyScale) {
      reasons.push("pool_waiters");
    }
    if (metrics.poolQueuedAcquireMs > this.maxPoolQueuedAcquireMs * latencyScale) {
      reasons.push("pool_queue_wait");
    }
    return reasons;
  }

  #publishTransition(): void {
    if (!workerObservations.hasSubscribers) return;
    workerObservations.publish({
      kind: "admission",
      atMs: Date.now(),
      admitting: this.#admitting,
      reasons: this.#reasons,
    });
  }
}
