import { validateAliyunSandboxTtl } from "@hoox/domain/aliyun-sandbox";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_MAX_CONCURRENT_RUNS_PER_TENANT,
  DEFAULT_WORKER_MAX_CONCURRENT_RUNS,
  MAX_WORKER_MAX_CONCURRENT_RUNS,
  type ResolvedSandboxProfile,
} from "@hoox/admin-control";
import { type ExecutionPhaseTimingObserver, measureExecutionPhase } from "@hoox/domain";
import {
  type PgClaimedRunDispatch,
  type PgClaimedWorkerTenantAssignment,
  type PgRunDispatchOutbox,
  type PgWorkerTenantAssignments,
  runEventWakeKey,
} from "@hoox/persistence/run-execution";
import type {
  CancellationPort,
  ClockPort,
  ExecutionScope,
  HeartbeatTask,
  OrphanSandboxCleanupPort,
  SandboxAcquireResult,
  SandboxSessionRef,
  SandboxSessionRegistryPort,
  SandboxSettlementResult,
  ScheduledTask,
  ThreadSandboxProviderPort,
} from "@hoox/run-contracts";
import {
  type AliyunGatewayOptions,
  AliyunSandboxGateway,
  type CubeGatewayOptions,
  CubeSandboxGateway,
  type CubeVolumeMount,
  type E2BGatewayOptions,
  E2BSandboxGateway,
  type OperationControl,
  type RuntimeSandboxGateway,
  SandboxCreateUnknownError,
  type SandboxProviderKey,
  SandboxRuntimeError,
  type SandboxWorkspaceAdapterOptions,
  type SandboxWorkspacePort,
  type TencentAgsGatewayOptions,
  TencentAgsSandboxGateway,
  type TrustedSandboxSessionCapability,
  type UncertainLifecycleEvent,
} from "@hoox/sandbox";
import type { RunWorker, RunWorkerResult } from "./run-worker.js";
import { prepareHistoryEntrypoints } from "./run-worker-resource-probe.js";
import { recordSandboxProvider } from "./sandbox-preparation-timing.js";
import type { SandboxResourceFilesystemMaterializerPort } from "./sandbox-resource-filesystem-materializer.js";
import { workerObservations } from "./telemetry/observations.js";
import { DEFAULT_PER_TENANT_CLAIM_LIMIT, TenantFairnessScheduler } from "./tenant-fairness.js";

export interface ScopedCubeVolumePort {
  ensure(scope: ExecutionScope, signal: AbortSignal): Promise<CubeVolumeMount>;
  probe(): Promise<void>;
}

const SANDBOX_PREFLIGHT_SIGNAL = new AbortController().signal;

export class SystemWorkerClock implements ClockPort {
  schedule(delayMs: number, callback: () => void): ScheduledTask {
    const timer = setTimeout(callback, delayMs);
    return Object.freeze({ cancel: () => clearTimeout(timer) });
  }

  startHeartbeat(intervalMs: number, callback: () => Promise<void>): HeartbeatTask {
    let stopped = false;
    let active = Promise.resolve();
    const timer = setInterval(() => {
      if (stopped) return;
      active = active.then(callback);
    }, intervalMs);
    return Object.freeze({
      async stop() {
        stopped = true;
        clearInterval(timer);
        await active;
      },
    });
  }

  startDeadlineHeartbeat(nextDelayMs: () => number, callback: () => Promise<void>): HeartbeatTask {
    let stopped = false;
    let active = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (stopped) return;
      const delayMs = Math.max(10, Math.floor(nextDelayMs()));
      timer = setTimeout(() => {
        timer = undefined;
        if (stopped) return;
        active = active.then(async () => {
          if (stopped) return;
          await callback();
          if (!stopped) arm();
        });
      }, delayMs);
      timer.unref();
    };
    arm();
    return Object.freeze({
      async stop() {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        await active;
      },
    });
  }
}

export interface DatabaseRunCancellationOptions {
  /** 启用通知唤醒模式：NOTIFY 触发立即复核，定时器仅作为带抖动的有界兜底。 */
  readonly wakeDriven?: boolean;
  /** 兜底轮询抖动比例（0..0.5），默认 0.15。 */
  readonly jitterRatio?: number;
}

interface CancellationEntry {
  readonly scope: ExecutionScope;
  readonly wakeKey: string;
  readonly controller: AbortController;
  readonly probe: () => Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
  lastActiveCheckAtMs: number;
  released: boolean;
  probeInFlight: boolean;
}

/** 业务取消由 PostgreSQL Run 状态提供；进程信号绝不能伪装成用户取消。 */
export class DatabaseRunCancellation implements CancellationPort {
  private readonly entries = new Map<string, CancellationEntry>();
  private readonly wakeIndex = new Map<string, Set<CancellationEntry>>();
  private readonly wakeDriven: boolean;
  private readonly jitterRatio: number;

  constructor(
    private readonly isCancelled: (scope: ExecutionScope) => Promise<boolean> = async () => false,
    private readonly pollIntervalMs = 1_000,
    options: DatabaseRunCancellationOptions = {},
  ) {
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 10 || pollIntervalMs > 60_000) {
      throw new TypeError("Run 取消轮询间隔无效");
    }
    this.wakeDriven = options.wakeDriven === true;
    this.jitterRatio = Math.min(0.5, Math.max(0, options.jitterRatio ?? 0.15));
  }

  signalFor(scope: ExecutionScope): AbortSignal {
    const key = cancellationKey(scope);
    const existing = this.entries.get(key);
    if (existing !== undefined) return existing.controller.signal;

    const controller = new AbortController();
    const wakeKey = runEventWakeKey(scope.tenantId, scope.runId);
    const entry: CancellationEntry = {
      scope,
      wakeKey,
      controller,
      probe: async () => undefined,
      timer: undefined,
      lastActiveCheckAtMs: Date.now(),
      released: false,
      probeInFlight: false,
    };
    const probe = async () => {
      if (entry.released || entry.probeInFlight || controller.signal.aborted) return;
      entry.probeInFlight = true;
      try {
        const cancelled = await this.isCancelled(scope);
        if (entry.released) return;
        if (cancelled) {
          controller.abort("run_cancelled");
        } else {
          entry.lastActiveCheckAtMs = Date.now();
        }
      } catch {
        // 短暂数据库故障不能伪造取消；下一轮继续探测，租约心跳仍负责 fail-closed。
      } finally {
        entry.probeInFlight = false;
      }
    };
    (entry as { probe: () => Promise<void> }).probe = probe;

    if (this.wakeDriven) {
      this.scheduleFallback(entry);
    } else {
      const interval = setInterval(() => void probe(), this.pollIntervalMs);
      interval.unref();
      entry.timer = interval;
      void probe();
    }

    this.entries.set(key, entry);
    let group = this.wakeIndex.get(wakeKey);
    if (group === undefined) {
      group = new Set<CancellationEntry>();
      this.wakeIndex.set(wakeKey, group);
    }
    group.add(entry);
    return controller.signal;
  }

  /** 收到 PG NOTIFY 取消唤醒信号后立即向 PG 复核对应 Run 的真实状态，绝不凭通知直接取消。 */
  wakeByKey(wakeKey: string): void {
    const group = this.wakeIndex.get(wakeKey);
    if (group === undefined) return;
    for (const entry of group) {
      void entry.probe();
    }
  }

  /** 监听建连或断线重连后对所有在途 Run 补查一次，防止断线期间漏通知。 */
  wakeAll(): void {
    for (const entry of this.entries.values()) {
      void entry.probe();
    }
  }

  /** 心跳或停止点已在 PG 确认 Run 仍为 running，刷新兜底窗口以跳过冗余取消查询。 */
  recordActiveCheck(scope: ExecutionScope): void {
    const entry = this.entries.get(cancellationKey(scope));
    if (entry !== undefined && !entry.released) {
      entry.lastActiveCheckAtMs = Date.now();
    }
  }

  release(scope: ExecutionScope): void {
    const key = cancellationKey(scope);
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    entry.released = true;
    if (entry.timer !== undefined) {
      if (this.wakeDriven) clearTimeout(entry.timer);
      else clearInterval(entry.timer);
      entry.timer = undefined;
    }
    this.entries.delete(key);
    const group = this.wakeIndex.get(entry.wakeKey);
    if (group !== undefined) {
      group.delete(entry);
      if (group.size === 0) this.wakeIndex.delete(entry.wakeKey);
    }
  }

  private scheduleFallback(entry: CancellationEntry, customDelayMs?: number): void {
    if (entry.released || entry.controller.signal.aborted) return;
    const jitter = 1 - this.jitterRatio + 2 * this.jitterRatio * Math.random();
    const delayMs = Math.max(10, Math.floor(customDelayMs ?? this.pollIntervalMs * jitter));
    const timer = setTimeout(() => {
      entry.timer = undefined;
      if (entry.released || entry.controller.signal.aborted) return;
      const elapsed = Date.now() - entry.lastActiveCheckAtMs;
      const minFreshWindow = this.pollIntervalMs * 0.85;
      if (elapsed < minFreshWindow) {
        // 心跳或停止点刚刚在 PG 验证过运行中状态，仅等待剩余窗口后复查。
        this.scheduleFallback(entry, Math.max(50, this.pollIntervalMs - elapsed));
        return;
      }
      void entry.probe().finally(() => {
        if (!entry.released && !entry.controller.signal.aborted) {
          this.scheduleFallback(entry);
        }
      });
    }, delayMs);
    timer.unref();
    entry.timer = timer;
  }
}

function cancellationKey(scope: ExecutionScope): string {
  return `${scope.tenantId}\u0000${scope.runId}`;
}

export class ProcessShutdown {
  private readonly controller = new AbortController();

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  request(): void {
    this.controller.abort(new Error("Agent Worker 正在关闭"));
  }
}

interface SandboxSessionInitializerPort {
  initialize(input: {
    readonly sandbox: SandboxSessionRef["sandbox"];
    readonly signal: AbortSignal;
  }): Promise<void>;
}

class E2BSandboxBaselineInitializer implements SandboxSessionInitializerPort {
  constructor(private readonly timeoutMs: number) {}

  async initialize(input: {
    readonly sandbox: SandboxSessionRef["sandbox"];
    readonly signal: AbortSignal;
  }): Promise<void> {
    const result = await input.sandbox.command(
      `set -eu
if [ -L /workspace ]; then exit 72; fi
uid=$(id -u)
gid=$(id -g)
sudo install -d -o "$uid" -g "$gid" -m 0700 /workspace
[ -d /workspace ]
[ ! -L /workspace ]`,
      { signal: input.signal, timeoutMs: this.timeoutMs },
    );
    if (result.exitCode !== 0 || result.stderr !== "") {
      throw new SandboxRuntimeError("PROTOCOL", "E2B Workspace 根目录初始化失败");
    }
  }
}

/** Provider 无关的生产 Session registry；PG 包装器会在返回 Worker 前提交 registry 事实。 */
export class ProviderSandboxSessionRegistry
  implements SandboxSessionRegistryPort, OrphanSandboxCleanupPort, ThreadSandboxProviderPort
{
  /**
   * Workspace capability 不只绑定对象身份：必须绑定 acquire 时已经由 Run fence 审核过的完整
   * ExecutionScope。否则攻击者可把同一 SandboxSessionRef 重放到另一 tenant/thread/workspace。
   */
  private readonly workspaceBindings = new WeakMap<object, WorkspaceCapabilityBinding>();

  constructor(
    readonly gateway: RuntimeSandboxGateway,
    private readonly templateId: string,
    private readonly ttlSeconds = 120,
    private readonly lifecycleTimeoutMs = 90_000,
    private readonly resourceFilesystemMaterializer?: SandboxResourceFilesystemMaterializerPort,
    private readonly sandboxInitializer?: SandboxSessionInitializerPort,
    private readonly threadLifecycle: { onTimeout: "kill" | "pause"; autoResume: boolean } = {
      onTimeout: "pause",
      autoResume: true,
    },
    private readonly scopedCubeVolume?: ScopedCubeVolumePort,
    private readonly browserTemplateId?: string,
  ) {
    if (
      !Number.isSafeInteger(lifecycleTimeoutMs) ||
      lifecycleTimeoutMs < 1 ||
      lifecycleTimeoutMs > 600_000
    ) {
      throw new TypeError("Sandbox lifecycle timeout 无效");
    }
  }

  get defaultProviderKey(): SandboxProviderKey {
    return this.gateway.providerKey;
  }

  async probe(): Promise<void> {
    await Promise.all([this.gateway.probe(), this.scopedCubeVolume?.probe()]);
  }

  /** 开发预检必须覆盖真实模板调度与数据面命令，避免管理面健康掩盖不可执行节点。 */
  async probeExecution(): Promise<void> {
    await this.probe();
    const sandbox = await this.gateway.create(
      { templateId: this.templateId, ttlSeconds: Math.min(this.ttlSeconds, 30) },
      { timeoutMs: this.lifecycleTimeoutMs },
    );
    try {
      await this.sandboxInitializer?.initialize({ sandbox, signal: SANDBOX_PREFLIGHT_SIGNAL });
      const output = await sandbox.command("printf hoox-sandbox-ready", {
        timeoutMs: Math.min(this.lifecycleTimeoutMs, 5_000),
      });
      if (output.exitCode !== 0 || output.stderr !== "" || output.stdout !== "hoox-sandbox-ready") {
        throw new SandboxRuntimeError("PROTOCOL", "Sandbox 开发执行预检返回异常结果");
      }
    } finally {
      await sandbox.kill({ timeoutMs: this.lifecycleTimeoutMs, ignoreNotFound: true });
    }
  }

  private resolveTemplateId(requiresBrowser?: boolean): string | undefined {
    return requiresBrowser === true ? this.browserTemplateId : this.templateId;
  }

  async acquire(input: {
    readonly scope: ExecutionScope;
    readonly signal: AbortSignal;
    readonly requiresResourceFilesystem: boolean;
    readonly requiresBrowser?: boolean;
    readonly phaseTiming?: ExecutionPhaseTimingObserver;
  }): Promise<SandboxAcquireResult> {
    recordSandboxProvider(this.gateway.providerKey, "cold_create");
    const templateId = this.resolveTemplateId(input.requiresBrowser);
    if (templateId === undefined) {
      return { outcome: "failed", code: "SANDBOX_BROWSER_TEMPLATE_REQUIRED" };
    }
    try {
      const volume = await this.prepareResourceVolume(input);
      const sandbox = await measureExecutionPhase(input.phaseTiming, "sandbox_create", async () =>
        this.gateway.create(
          {
            templateId,
            ttlSeconds: this.ttlSeconds,
            ...(volume === undefined ? {} : { volumeMounts: [volume] }),
          },
          { signal: input.signal, timeoutMs: this.lifecycleTimeoutMs },
        ),
      );
      await this.prepareCreatedSandbox(
        input.scope,
        sandbox,
        input.signal,
        input.requiresResourceFilesystem && volume === undefined,
        volume !== undefined,
        input.phaseTiming,
      );
      const session = this.bindSession(input.scope, `registry-${randomUUID()}`, sandbox, "created");
      return { outcome: "ready", session };
    } catch (error) {
      return this.createFailure(error);
    }
  }

  async create(
    input: Parameters<ThreadSandboxProviderPort["create"]>[0],
  ): Promise<SandboxAcquireResult> {
    recordSandboxProvider(this.gateway.providerKey, "cold_create");
    const templateId = this.resolveTemplateId(input.requiresBrowser);
    if (templateId === undefined) {
      return { outcome: "failed", code: "SANDBOX_BROWSER_TEMPLATE_REQUIRED" };
    }
    try {
      const volume = await this.prepareResourceVolume(input);
      const sandbox = await measureExecutionPhase(input.phaseTiming, "sandbox_create", async () =>
        this.gateway.create(
          {
            templateId,
            ...(input.tracking && { threadCreateRequestId: input.tracking.requestId }),
            ttlSeconds: this.ttlSeconds,
            ...(volume === undefined ? {} : { volumeMounts: [volume] }),
            lifecycle: this.threadLifecycle,
          },
          { signal: input.signal, timeoutMs: this.lifecycleTimeoutMs },
        ),
      );
      const [recorded] = await Promise.all([
        input.tracking?.recordId(sandbox.id),
        this.prepareCreatedSandbox(
          input.scope,
          sandbox,
          input.signal,
          input.requiresResourceFilesystem && volume === undefined,
          volume !== undefined,
          input.phaseTiming,
        ),
      ]);
      if (input.tracking && !recorded) {
        throw new SandboxCreateUnknownError(
          "沙箱创建回执未确认",
          undefined,
          fallbackUncertainEvent(
            this.gateway.providerKey,
            input.tracking.requestId,
            this.ttlSeconds,
            sandbox.id,
          ),
        );
      }
      return {
        outcome: "ready",
        session: this.bindSession(input.scope, input.registryId, sandbox, "created"),
      };
    } catch (error) {
      return this.createFailure(error);
    }
  }

  private createFailure(error: unknown): SandboxAcquireResult {
    // 取消可能先于远端清理结束，不能把仍待确认的创建记为未发生。
    if (
      error instanceof SandboxRuntimeError &&
      error.code === "CANCELLED" &&
      error.cause instanceof SandboxCreateUnknownError
    ) {
      return { outcome: "unknown", event: error.cause.event };
    }
    if (error instanceof SandboxRuntimeError && error.code === "UNKNOWN") {
      return {
        outcome: "unknown",
        event:
          error instanceof SandboxCreateUnknownError
            ? error.event
            : fallbackUncertainEvent(
                this.gateway.providerKey,
                `create-${randomUUID()}`,
                this.ttlSeconds,
              ),
      };
    }
    return { outcome: "failed", code: "SANDBOX_FAILED" };
  }

  private async prepareResourceVolume(input: {
    readonly scope: ExecutionScope;
    readonly signal: AbortSignal;
    readonly phaseTiming?: ExecutionPhaseTimingObserver;
    readonly requiresResourceFilesystem: boolean;
  }) {
    if (!input.requiresResourceFilesystem) return undefined;
    const volume = this.scopedCubeVolume;
    if (volume !== undefined) {
      return measureExecutionPhase(input.phaseTiming, "sandbox_resource_prepare", () =>
        volume.ensure(input.scope, input.signal),
      );
    }
    if (this.resourceFilesystemMaterializer === undefined)
      throw new Error("ResourceFS provider 未配置");
    return undefined;
  }

  private async prepareCreatedSandbox(
    scope: ExecutionScope,
    sandbox: SandboxSessionRef["sandbox"],
    signal: AbortSignal,
    requiresResourceFilesystem: boolean,
    scopedMount: boolean,
    phaseTiming?: ExecutionPhaseTimingObserver,
  ): Promise<void> {
    try {
      if (this.sandboxInitializer !== undefined) {
        await measureExecutionPhase(phaseTiming, "sandbox_initialize", async () =>
          this.sandboxInitializer?.initialize({ sandbox, signal }),
        );
      }
      if (scopedMount) await prepareHistoryEntrypoints(sandbox, scope.threadId, signal);
      if (requiresResourceFilesystem && this.resourceFilesystemMaterializer !== undefined) {
        await measureExecutionPhase(phaseTiming, "sandbox_resource_prepare", async () =>
          this.resourceFilesystemMaterializer?.materialize({
            scope,
            sandbox,
            signal,
            ...(this.gateway.providerKey === "e2b" || this.gateway.providerKey === "aliyun"
              ? { snapshotMode: "bounded" }
              : {}),
          }),
        );
      }
    } catch (error) {
      console.warn(`SANDBOX_PREPARE_FAILED category=${sandboxFailureCategory(error)}`);
      try {
        await sandbox.kill({ timeoutMs: this.lifecycleTimeoutMs, ignoreNotFound: true });
      } catch (cleanupError) {
        console.warn(
          `SANDBOX_PREPARE_CLEANUP_FAILED category=${sandboxFailureCategory(cleanupError)}`,
        );
        const event = fallbackUncertainEvent(
          this.gateway.providerKey,
          `prepare-${randomUUID()}`,
          this.ttlSeconds,
          sandbox.id,
        );
        throw new SandboxCreateUnknownError(
          "Sandbox 初始化失败且清理结果未知",
          cleanupError,
          event,
        );
      }
      throw error;
    }
  }

  async connect(
    input: Parameters<ThreadSandboxProviderPort["connect"]>[0],
  ): Promise<SandboxAcquireResult | { readonly outcome: "not_found" }> {
    if (!input.forCleanup) recordSandboxProvider(this.gateway.providerKey, "reconnect");
    if (input.providerKey !== this.gateway.providerKey) {
      throw new Error(`Sandbox Provider 路由不匹配: ${input.providerKey}`);
    }
    try {
      const sandbox = await measureExecutionPhase(input.phaseTiming, "sandbox_connect", async () =>
        this.gateway.connect(input.providerSandboxId, {
          signal: input.signal,
          timeoutMs: this.lifecycleTimeoutMs,
        }),
      );
      if (!input.forCleanup && this.sandboxInitializer !== undefined) {
        await measureExecutionPhase(input.phaseTiming, "sandbox_initialize", async () =>
          this.sandboxInitializer?.initialize({ sandbox, signal: input.signal }),
        );
      }
      if (
        !input.forCleanup &&
        input.requiresResourceFilesystem !== false &&
        this.scopedCubeVolume === undefined &&
        this.resourceFilesystemMaterializer !== undefined
      ) {
        try {
          await measureExecutionPhase(input.phaseTiming, "sandbox_resource_prepare", async () =>
            this.resourceFilesystemMaterializer?.materialize({
              scope: input.scope,
              sandbox,
              signal: input.signal,
              reuse: true,
              ...(this.gateway.providerKey === "e2b" || this.gateway.providerKey === "aliyun"
                ? { snapshotMode: "bounded" }
                : {}),
            }),
          );
        } catch (error) {
          // 失败的刷新可能保留已撤权的旧视图，或已执行切换但回执丢失。
          console.warn(`SANDBOX_PREPARE_FAILED category=${sandboxFailureCategory(error)}`);
          try {
            await sandbox.kill({ timeoutMs: this.lifecycleTimeoutMs, ignoreNotFound: true });
            return { outcome: "not_found" };
          } catch {
            return {
              outcome: "unknown",
              event: fallbackUncertainEvent(
                this.gateway.providerKey,
                input.registryId,
                this.ttlSeconds,
                sandbox.id,
              ),
            };
          }
        }
      }
      return {
        outcome: "ready",
        session: this.bindSession(input.scope, input.registryId, sandbox, "connected"),
      };
    } catch (error) {
      if (error instanceof SandboxRuntimeError && error.code === "NOT_FOUND") {
        return { outcome: "not_found" };
      }
      return error instanceof SandboxRuntimeError &&
        (error.code === "TIMEOUT" || error.code === "UNKNOWN")
        ? {
            outcome: "unknown",
            event: fallbackUncertainEvent(
              this.gateway.providerKey,
              input.registryId,
              this.ttlSeconds,
              input.providerSandboxId,
            ),
          }
        : { outcome: "failed", code: "SANDBOX_FAILED" };
    }
  }

  async settle(
    input: Parameters<SandboxSessionRegistryPort["settle"]>[0],
  ): Promise<SandboxSettlementResult> {
    try {
      if (input.disposition === "pause") {
        await input.session.sandbox.pause({ timeoutMs: this.lifecycleTimeoutMs });
      } else {
        await input.session.sandbox.kill({
          timeoutMs: this.lifecycleTimeoutMs,
          ignoreNotFound: true,
        });
      }
      return { outcome: "settled" };
    } catch {
      return {
        outcome: "unknown",
        event: fallbackUncertainEvent(
          input.session.providerKey,
          input.cleanupIntentId,
          this.ttlSeconds,
          input.session.providerSandboxId,
        ),
      };
    }
  }

  closeOrphan(
    input: Parameters<OrphanSandboxCleanupPort["closeOrphan"]>[0],
  ): Promise<SandboxSettlementResult> {
    return this.settle({
      ...input,
      cleanupIntentId: `registry:${input.session.registryId}:orphan-cleanup`,
      disposition: "close",
    });
  }

  private bindSession(
    scope: ExecutionScope,
    registryId: string,
    sandbox: SandboxSessionRef["sandbox"],
    mode: SandboxSessionRef["mode"],
  ): SandboxSessionRef {
    const session: SandboxSessionRef = Object.freeze({
      registryId,
      providerKey: this.gateway.providerKey,
      providerSandboxId: sandbox.id,
      mode,
      sandbox,
    });
    this.workspaceBindings.set(
      session,
      Object.freeze({
        registryId,
        providerKey: this.gateway.providerKey,
        providerSandboxId: sandbox.id,
        scope: freezeExecutionScope(scope),
      }),
    );
    return session;
  }

  workspaceCapability(input: {
    readonly scope: ExecutionScope;
    readonly session: SandboxSessionRef;
  }): TrustedSandboxSessionCapability {
    const recorded = this.workspaceBindings.get(input.session);
    if (
      recorded === undefined ||
      recorded.registryId !== input.session.registryId ||
      recorded.providerKey !== input.session.providerKey ||
      recorded.providerSandboxId !== input.session.providerSandboxId ||
      input.session.sandbox.id !== input.session.providerSandboxId ||
      !sameExecutionScope(recorded.scope, input.scope)
    ) {
      throw new Error("未授予 Sandbox Workspace capability");
    }
    const binding = Object.freeze({
      sessionId: recorded.providerSandboxId,
      generation: 1,
      scope: Object.freeze({
        tenantId: recorded.scope.tenantId,
        threadId: recorded.scope.threadId,
        workspaceId: recorded.scope.workspaceId,
      }),
    });
    return Object.freeze({
      async current() {
        // 不能回读调用方可变对象；上面的 capability 已在 registry 私有 WeakSet 中完成对象身份校验。
        return binding;
      },
    });
  }
}

export class CubeSandboxSessionRegistry extends ProviderSandboxSessionRegistry {
  constructor(
    options: CubeGatewayOptions,
    templateId: string,
    ttlSeconds = 120,
    lifecycleTimeoutMs = 90_000,
    resourceFilesystemMaterializer?: SandboxResourceFilesystemMaterializerPort,
    scopedVolume?: ScopedCubeVolumePort,
    browserTemplateId?: string,
  ) {
    const gateway = new CubeSandboxGateway({
      ...options,
      maxCreateTtlSeconds: ttlSeconds,
      timeout: ttlSeconds,
    });
    super(
      gateway,
      templateId,
      ttlSeconds,
      lifecycleTimeoutMs,
      resourceFilesystemMaterializer,
      undefined,
      undefined,
      scopedVolume,
      browserTemplateId,
    );
  }
}

export class E2BSandboxSessionRegistry extends ProviderSandboxSessionRegistry {
  constructor(
    options: E2BGatewayOptions,
    templateId: string,
    ttlSeconds = 120,
    lifecycleTimeoutMs = 90_000,
    resourceFilesystemMaterializer?: SandboxResourceFilesystemMaterializerPort,
    browserTemplateId?: string,
  ) {
    const gateway = new E2BSandboxGateway({
      ...options,
      maxCreateTtlSeconds: ttlSeconds,
      connectTtlSeconds: ttlSeconds,
    });
    // 受控快照只把 Tenant RLS 已授权的业务字节写入 E2B，不向 Sandbox 暴露数据库、S3 或签名凭据。
    super(
      gateway,
      templateId,
      ttlSeconds,
      lifecycleTimeoutMs,
      resourceFilesystemMaterializer,
      new E2BSandboxBaselineInitializer(lifecycleTimeoutMs),
      undefined,
      undefined,
      browserTemplateId,
    );
  }
}
export class AliyunSandboxSessionRegistry extends ProviderSandboxSessionRegistry {
  constructor(
    options: AliyunGatewayOptions,
    templateId: string,
    ttlSeconds: number,
    lifecycleTimeoutMs: number,
    materializer?: SandboxResourceFilesystemMaterializerPort,
    browserTemplateId?: string,
  ) {
    validateAliyunSandboxTtl(ttlSeconds);
    super(
      new AliyunSandboxGateway({
        ...options,
        maxCreateTtlSeconds: ttlSeconds,
        connectTtlSeconds: ttlSeconds,
      }),
      templateId,
      ttlSeconds,
      lifecycleTimeoutMs,
      materializer,
      new E2BSandboxBaselineInitializer(lifecycleTimeoutMs),
      undefined,
      undefined,
      browserTemplateId,
    );
  }
}

export class TencentAgsSandboxSessionRegistry extends ProviderSandboxSessionRegistry {
  constructor(
    options: TencentAgsGatewayOptions,
    templateId: string,
    ttlSeconds = 120,
    lifecycleTimeoutMs = 90_000,
    resourceFilesystemMaterializer?: SandboxResourceFilesystemMaterializerPort,
    browserTemplateId?: string,
  ) {
    const gateway = new TencentAgsSandboxGateway({
      ...options,
      maxCreateTtlSeconds: ttlSeconds,
      connectTtlSeconds: ttlSeconds,
    });
    // 受控快照只把 Tenant RLS 已授权的业务字节写入 AGS，不向 Sandbox 暴露数据库、S3 或签名凭据。
    super(
      gateway,
      templateId,
      ttlSeconds,
      lifecycleTimeoutMs,
      resourceFilesystemMaterializer,
      new E2BSandboxBaselineInitializer(lifecycleTimeoutMs),
      { onTimeout: "kill", autoResume: false },
      undefined,
      browserTemplateId,
    );
  }
}
function sandboxFailureCategory(error: unknown): string {
  if (error instanceof SandboxRuntimeError) return error.code.toLowerCase();
  if (error instanceof Error && error.name.trim().length > 0) {
    return error.name.replaceAll(/[^a-zA-Z0-9_-]/g, "_").toLowerCase();
  }
  return "unknown";
}

export interface ManagedSandboxRegistryConfiguration {
  readonly resolver: {
    bind(input: {
      tenantId: string;
      registryId: string;
    }): Promise<ResolvedSandboxProfile | undefined>;
    resolve(input: {
      tenantId: string;
      registryId: string;
    }): Promise<ResolvedSandboxProfile | undefined>;
    activeProfiles(): Promise<readonly ResolvedSandboxProfile[] | undefined>;
  };
  readonly createRegistry: (profile: ResolvedSandboxProfile) => ProviderSandboxSessionRegistry;
}

/** 新实例按后端路由固定版本；恢复与清理使用持久绑定，未托管实例沿用部署配置。 */
export class SandboxSessionRegistryRouter
  implements SandboxSessionRegistryPort, OrphanSandboxCleanupPort, ThreadSandboxProviderPort
{
  private readonly registries: ReadonlyMap<SandboxProviderKey, ProviderSandboxSessionRegistry>;
  private readonly workspaceOwners = new WeakMap<object, ProviderSandboxSessionRegistry>();
  /** capability 对应的 Run 已持有 Handle；网关据此复用连接而不是重新 connect。 */
  private readonly workspaceHandles = new WeakMap<object, SandboxSessionRef["sandbox"]>();
  private readonly sessionOwners = new WeakMap<object, ProviderSandboxSessionRegistry>();

  constructor(
    readonly defaultProviderKey: SandboxProviderKey,
    registries: readonly ProviderSandboxSessionRegistry[],
    private readonly managed?: ManagedSandboxRegistryConfiguration,
  ) {
    const indexed = new Map<SandboxProviderKey, ProviderSandboxSessionRegistry>();
    for (const registry of registries) {
      if (indexed.has(registry.gateway.providerKey))
        throw new TypeError("Sandbox Provider registry 重复");
      indexed.set(registry.gateway.providerKey, registry);
    }
    if (indexed.size > 0 && !indexed.has(defaultProviderKey))
      throw new TypeError("默认 Sandbox Provider 未启用");
    this.registries = indexed;
  }

  private require(providerKey: SandboxProviderKey): ProviderSandboxSessionRegistry {
    const registry = this.registries.get(providerKey);
    if (registry === undefined) throw new Error(`Sandbox Provider 未启用: ${providerKey}`);
    return registry;
  }

  async isConfigured(): Promise<boolean> {
    const profiles = await this.managed?.resolver.activeProfiles();
    return profiles === undefined ? this.registries.size > 0 : profiles.length > 0;
  }

  async probe(): Promise<void> {
    const profiles = await this.managed?.resolver.activeProfiles();
    const registries =
      profiles === undefined
        ? [...this.registries.values()]
        : profiles.map((profile) => this.managedRegistry(profile));
    if (registries.length === 0) throw new Error("SANDBOX_CONFIGURATION_REQUIRED");
    return Promise.all(registries.map((registry) => registry.probe())).then(() => undefined);
  }

  async probeExecution(): Promise<void> {
    const profiles = await this.managed?.resolver.activeProfiles();
    if (profiles === undefined) return this.require(this.defaultProviderKey).probeExecution();
    for (const profile of profiles) await this.managedRegistry(profile).probeExecution();
  }

  private managedRegistry(profile: ResolvedSandboxProfile): ProviderSandboxSessionRegistry {
    if (!this.managed) throw new Error("托管沙箱配置未装配");
    const registry = this.managed.createRegistry(profile);
    if (registry.gateway.providerKey !== profile.configuration.providerKey)
      throw new Error("托管沙箱供应商身份不一致");
    return registry;
  }

  async prepareCreate(input: { scope: ExecutionScope; registryId: string }) {
    const profile = await this.managed?.resolver.bind({
      tenantId: input.scope.tenantId,
      registryId: input.registryId,
    });
    const registry = profile
      ? this.managedRegistry(profile)
      : this.require(this.defaultProviderKey);
    const createVersion = registry.gateway.createVersion?.(profile?.profileRevision);
    return {
      providerKey: registry.gateway.providerKey,
      ...(profile && { lifecycleTimeoutMs: profile.configuration.policy.lifecycleTimeoutMs }),
      ...(createVersion && {
        createVersion,
        create: (request: Parameters<ThreadSandboxProviderPort["create"]>[0]) =>
          this.createWithRegistry(registry, request),
      }),
    };
  }

  private async remember(
    registry: ProviderSandboxSessionRegistry,
    operation: Promise<SandboxAcquireResult | { readonly outcome: "not_found" }>,
  ) {
    const result = await operation;
    if (result.outcome === "ready") this.sessionOwners.set(result.session, registry);
    return result;
  }

  async acquire(
    input: Parameters<SandboxSessionRegistryPort["acquire"]>[0],
  ): Promise<SandboxAcquireResult> {
    if (this.managed) {
      const registryId = `sandbox-registry-${randomUUID()}`;
      const profile = await this.managed.resolver.bind({
        tenantId: input.scope.tenantId,
        registryId,
      });
      if (profile !== undefined) {
        const registry = this.managedRegistry(profile);
        const result = await this.remember(registry, registry.create({ ...input, registryId }));
        if (result.outcome === "not_found") throw new Error("新建沙箱返回不存在");
        return result;
      }
    }
    const registry = this.require(this.defaultProviderKey);
    const result = await this.remember(registry, registry.acquire(input));
    if (result.outcome === "not_found") throw new Error("新建沙箱返回不存在");
    return result;
  }

  async create(
    input: Parameters<ThreadSandboxProviderPort["create"]>[0],
  ): Promise<SandboxAcquireResult> {
    const profile = await this.managed?.resolver.bind({
      tenantId: input.scope.tenantId,
      registryId: input.registryId,
    });
    const registry =
      profile === undefined ? this.require(this.defaultProviderKey) : this.managedRegistry(profile);
    return this.createWithRegistry(registry, input);
  }

  private async createWithRegistry(
    registry: ProviderSandboxSessionRegistry,
    input: Parameters<ThreadSandboxProviderPort["create"]>[0],
  ) {
    const result = await this.remember(registry, registry.create(input));
    if (result.outcome === "not_found") throw new Error("新建沙箱返回不存在");
    return result;
  }

  async connect(
    input: Parameters<ThreadSandboxProviderPort["connect"]>[0],
  ): Promise<SandboxAcquireResult | { readonly outcome: "not_found" }> {
    const profile = await this.managed?.resolver.resolve({
      tenantId: input.scope.tenantId,
      registryId: input.registryId,
    });
    if (profile !== undefined && profile.configuration.providerKey !== input.providerKey)
      throw new Error("持久沙箱供应商绑定不一致");
    const registry =
      profile === undefined ? this.require(input.providerKey) : this.managedRegistry(profile);
    return this.remember(registry, registry.connect(input));
  }

  settle(
    input: Parameters<SandboxSessionRegistryPort["settle"]>[0],
  ): Promise<SandboxSettlementResult> {
    return (
      this.sessionOwners.get(input.session) ?? this.require(input.session.providerKey)
    ).settle(input);
  }

  closeOrphan(
    input: Parameters<OrphanSandboxCleanupPort["closeOrphan"]>[0],
  ): Promise<SandboxSettlementResult> {
    return (
      this.sessionOwners.get(input.session) ?? this.require(input.session.providerKey)
    ).closeOrphan(input);
  }

  workspaceCapability(input: {
    readonly scope: ExecutionScope;
    readonly session: SandboxSessionRef;
  }): TrustedSandboxSessionCapability {
    const registry =
      this.sessionOwners.get(input.session) ?? this.require(input.session.providerKey);
    const capability = registry.workspaceCapability(input);
    this.workspaceOwners.set(capability, registry);
    this.workspaceHandles.set(capability, input.session.sandbox);
    return capability;
  }

  connectWorkspace(
    capability: TrustedSandboxSessionCapability,
    options: SandboxWorkspaceAdapterOptions,
    control?: OperationControl,
  ): Promise<SandboxWorkspacePort> {
    const registry = this.workspaceOwners.get(capability);
    if (registry === undefined) throw new Error("未授予 Sandbox Workspace capability");
    return registry.gateway.connectWorkspace(
      capability,
      options,
      control,
      this.workspaceHandles.get(capability),
    );
  }
}

interface WorkspaceCapabilityBinding {
  readonly registryId: string;
  readonly providerKey: SandboxSessionRef["providerKey"];
  readonly providerSandboxId: string;
  readonly scope: ExecutionScope;
}

function freezeExecutionScope(scope: ExecutionScope): ExecutionScope {
  return Object.freeze({
    tenantId: scope.tenantId,
    threadId: scope.threadId,
    runId: scope.runId,
    rootRunId: scope.rootRunId,
    workspaceId: scope.workspaceId,
    ...(scope.baseRevisionId === undefined ? {} : { baseRevisionId: scope.baseRevisionId }),
  });
}

function sameExecutionScope(left: ExecutionScope, right: ExecutionScope): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.threadId === right.threadId &&
    left.runId === right.runId &&
    left.rootRunId === right.rootRunId &&
    left.workspaceId === right.workspaceId &&
    left.baseRevisionId === right.baseRevisionId
  );
}

function fallbackUncertainEvent(
  providerKey: UncertainLifecycleEvent["providerKey"],
  requestId: string,
  actualTtlSeconds: number,
  sandboxId?: string,
): UncertainLifecycleEvent {
  return {
    providerKey,
    kind: "sandbox_create_outcome_unknown",
    stage: sandboxId === undefined ? "create_response" : "cleanup_after_create",
    requestId,
    ...(sandboxId === undefined ? {} : { sandboxId }),
    actualTtlSeconds,
    occurredAt: new Date().toISOString(),
  };
}

interface DispatchQueue {
  claim(input: {
    readonly tenantId: string;
    readonly dispatcherId: string;
    readonly limit: number;
    readonly leaseMilliseconds: number;
    readonly userMaxConcurrentRunsPerTenant: number;
  }): ReturnType<PgRunDispatchOutbox["claim"]>;
  acknowledge(input: {
    readonly claim: PgClaimedRunDispatch;
    readonly outcome: "dispatched" | "terminal" | "waiting" | "defer";
    readonly retryAfterMilliseconds?: number;
  }): Promise<void>;
}

interface TenantAssignmentQueue {
  claimBatch?: PgWorkerTenantAssignments["claimBatch"];
  reconcileInterruptedTenant?(tenantId: string): Promise<void>;
  claim(input: {
    readonly workerId: string;
    readonly leaseMilliseconds: number;
  }): ReturnType<PgWorkerTenantAssignments["claim"]>;
  settle(assignment: PgClaimedWorkerTenantAssignment): Promise<boolean>;
  retry?(assignment: PgClaimedWorkerTenantAssignment): Promise<void>;
}

const DEFAULT_TENANT_MAINTENANCE_LIMIT = 4;
const DEFAULT_DISPATCH_CLAIM_BATCH_SIZE = 25;
const DEFAULT_TENANT_CLAIM_CONCURRENCY = 6;

export interface WorkerRunConcurrencySettings {
  readonly workerMaxConcurrentRuns: number;
  readonly userMaxConcurrentRunsPerTenant: number;
}

/** 动态 Tenant 消费闭环：Tenant 公平发现、用户全局占槽与 Worker 有界并发彼此独立。 */
export class AgentWorkerPollingLoop {
  private closed = false;
  private started = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pollInFlight: Promise<void> = Promise.resolve();
  private pollActive = false;
  private recoveryTimer: ReturnType<typeof setInterval> | undefined;
  private recoveryInFlight: Promise<void> | undefined;
  private wakeRequested = false;
  private readonly executions = new Set<Promise<void>>();
  private readonly maintenances = new Map<
    string,
    { assignment: PgClaimedWorkerTenantAssignment; promise: Promise<void> }
  >();
  private concurrencySettings: WorkerRunConcurrencySettings;
  private readonly dispatchClaimBatchSize: number;
  private readonly perTenantClaimLimit: number;
  private readonly tenantMaintenanceLimit: number;
  private readonly tenantClaimConcurrency: number;
  private readonly fairness = new TenantFairnessScheduler();

  constructor(
    private readonly tenantAssignments: TenantAssignmentQueue,
    private readonly queue: DispatchQueue,
    private readonly worker: Pick<RunWorker, "execute">,
    private readonly options: {
      readonly workerId: string;
      readonly pollIntervalMs: number;
      readonly tenantAssignmentLeaseMs: number;
      readonly dispatchLeaseMs: number;
      readonly concurrencySettings?: WorkerRunConcurrencySettings;
      /** 单次 PG dispatch/Tenant 领取批量上限，与 Worker 在途上限解耦（1..100）。 */
      readonly dispatchClaimBatchSize?: number;
      /** 多租户并发到达时每租户首轮公平领取上限（1..100），空闲槽位可在二轮借用。 */
      readonly perTenantClaimLimit?: number;
      /** 后台租户维护并行度，与 Run 槽位和领取批量解耦（1..32）。 */
      readonly tenantMaintenanceLimit?: number;
      /** 单轮并行执行 Tenant dispatch 领取的并发上限，保护 PG 池余量（1..32）。 */
      readonly tenantClaimConcurrency?: number;
      readonly canClaim?: () => Promise<boolean>;
      /** 负载准入检查（RSS/heap/事件循环/PG 池队列滞回）；只限制新领取，不打断在途任务。 */
      readonly canAdmit?: () => boolean;
      readonly reconcileInterruptedRuns?: () => Promise<void>;
      readonly resolveConcurrencySettings?: () => Promise<WorkerRunConcurrencySettings | undefined>;
      /** 有界后台维护完成后收敛 Tenant 租约，失败时保留待重试的调度记录。 */
      readonly maintenance?: (tenantId: string) => Promise<unknown>;
    },
  ) {
    const settings = options.concurrencySettings ?? {
      workerMaxConcurrentRuns: DEFAULT_WORKER_MAX_CONCURRENT_RUNS,
      userMaxConcurrentRunsPerTenant: DEFAULT_USER_MAX_CONCURRENT_RUNS_PER_TENANT,
    };
    const dispatchClaimBatchSize =
      options.dispatchClaimBatchSize ?? DEFAULT_DISPATCH_CLAIM_BATCH_SIZE;
    const perTenantClaimLimit = options.perTenantClaimLimit ?? DEFAULT_PER_TENANT_CLAIM_LIMIT;
    const tenantMaintenanceLimit =
      options.tenantMaintenanceLimit ?? DEFAULT_TENANT_MAINTENANCE_LIMIT;
    const tenantClaimConcurrency =
      options.tenantClaimConcurrency ?? DEFAULT_TENANT_CLAIM_CONCURRENCY;
    if (
      !Number.isSafeInteger(settings.workerMaxConcurrentRuns) ||
      settings.workerMaxConcurrentRuns < 1 ||
      settings.workerMaxConcurrentRuns > MAX_WORKER_MAX_CONCURRENT_RUNS ||
      !Number.isSafeInteger(settings.userMaxConcurrentRunsPerTenant) ||
      settings.userMaxConcurrentRunsPerTenant < 1 ||
      settings.userMaxConcurrentRunsPerTenant > 100 ||
      !Number.isSafeInteger(dispatchClaimBatchSize) ||
      dispatchClaimBatchSize < 1 ||
      dispatchClaimBatchSize > 100 ||
      !Number.isSafeInteger(perTenantClaimLimit) ||
      perTenantClaimLimit < 1 ||
      perTenantClaimLimit > 100 ||
      !Number.isSafeInteger(tenantMaintenanceLimit) ||
      tenantMaintenanceLimit < 1 ||
      tenantMaintenanceLimit > 32 ||
      !Number.isSafeInteger(tenantClaimConcurrency) ||
      tenantClaimConcurrency < 1 ||
      tenantClaimConcurrency > 32
    ) {
      throw new TypeError("Worker 部署并发配置无效");
    }
    this.concurrencySettings = Object.freeze({ ...settings });
    this.dispatchClaimBatchSize = dispatchClaimBatchSize;
    this.perTenantClaimLimit = perTenantClaimLimit;
    this.tenantMaintenanceLimit = tenantMaintenanceLimit;
    this.tenantClaimConcurrency = tenantClaimConcurrency;
  }

  start(): void {
    if (this.closed || this.started) throw new Error("Agent Worker polling loop 状态无效");
    this.started = true;
    this.observeSlots();
    const reconcile = this.options.reconcileInterruptedRuns;
    if (reconcile) {
      const poll = () => {
        if (this.recoveryInFlight || this.closed) return;
        this.recoveryInFlight = reconcile()
          .catch(() => {
            console.warn("中断任务巡检未能读取租户目录，下一轮重试");
          })
          .finally(() => {
            this.recoveryInFlight = undefined;
          });
      };
      poll();
      this.recoveryTimer = setInterval(poll, 15_000);
      this.recoveryTimer.unref();
    }
    this.schedule(0);
  }

  async close(): Promise<void> {
    this.stopAccepting();
    await this.drain();
  }

  stopAccepting(): void {
    this.closed = true;
    if (this.recoveryTimer !== undefined) clearInterval(this.recoveryTimer);
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async drain(): Promise<void> {
    await Promise.all([this.pollInFlight, this.recoveryInFlight]);
    await Promise.all([
      ...this.executions,
      ...[...this.maintenances.values()].map((entry) => entry.promise),
    ]);
  }

  /** PostgreSQL 通知只缩短下一次 claim 等待；重复、迟到或丢失都不改变 durable 语义。 */
  wake(): void {
    if (this.closed || !this.started) return;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.schedule(0);
      return;
    }
    if (this.pollActive) {
      this.wakeRequested = true;
      return;
    }
    this.schedule(0);
  }

  private schedule(delay: number): void {
    if (this.closed || this.timer !== undefined || this.pollActive) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pollActive = true;
      let claimed = false;
      this.pollInFlight = this.tick()
        .then((result) => {
          claimed = result;
        })
        .finally(() => {
          this.pollActive = false;
          const wakeRequested = this.wakeRequested;
          this.wakeRequested = false;
          const hasCapacity =
            this.executions.size < this.concurrencySettings.workerMaxConcurrentRuns;
          this.schedule(
            wakeRequested || (claimed && hasCapacity)
              ? 0
              : Math.min(this.options.pollIntervalMs, 15_000),
          );
        });
    }, delay);
  }

  private async tick(): Promise<boolean> {
    if (this.closed) return false;
    if (this.options.canClaim !== undefined) {
      try {
        if (!(await this.options.canClaim())) return false;
      } catch {
        return false;
      }
    }
    if (this.options.resolveConcurrencySettings !== undefined) {
      try {
        const next = await this.options.resolveConcurrencySettings();
        if (
          next !== undefined &&
          Number.isSafeInteger(next.workerMaxConcurrentRuns) &&
          next.workerMaxConcurrentRuns >= 1 &&
          next.workerMaxConcurrentRuns <= MAX_WORKER_MAX_CONCURRENT_RUNS &&
          Number.isSafeInteger(next.userMaxConcurrentRunsPerTenant) &&
          next.userMaxConcurrentRunsPerTenant >= 1 &&
          next.userMaxConcurrentRunsPerTenant <= 100
        ) {
          const limitChanged =
            next.workerMaxConcurrentRuns !== this.concurrencySettings.workerMaxConcurrentRuns;
          this.concurrencySettings = Object.freeze({ ...next });
          if (limitChanged) this.observeSlots();
        }
      } catch {
        // 短暂读取失败继续采用最后有效值；下调上限只限制新领取，不打断正在运行的任务。
      }
    }
    if (this.closed) return false;
    if (this.options.canAdmit !== undefined && !this.options.canAdmit()) {
      return false;
    }
    const availableRunSlots = Math.max(
      0,
      this.concurrencySettings.workerMaxConcurrentRuns - this.executions.size,
    );
    const availableMaintenanceSlots =
      this.options.maintenance === undefined
        ? 0
        : Math.max(0, this.tenantMaintenanceLimit - this.maintenances.size);
    const runAssignmentBudget =
      this.tenantAssignments.claimBatch === undefined
        ? Math.min(availableRunSlots, 1)
        : Math.min(availableRunSlots, this.dispatchClaimBatchSize);
    const assignmentCount = Math.max(
      runAssignmentBudget,
      Math.min(availableMaintenanceSlots, Math.max(availableRunSlots, 1)),
    );
    if (assignmentCount === 0) return false;
    const rawAssignments = await this.claimAssignments(assignmentCount);
    if (rawAssignments.length === 0) return false;
    const orderedAssignments = this.fairness.orderAssignments(rawAssignments);
    const hardBatchCap = Math.min(this.dispatchClaimBatchSize, 100);
    const states: Array<{
      readonly assignment: PgClaimedWorkerTenantAssignment;
      readonly claims: PgClaimedRunDispatch[];
      settled: boolean;
      hungry: boolean;
    }> = orderedAssignments.map((assignment) => ({
      assignment,
      claims: [],
      settled: false,
      hungry: false,
    }));
    const pass1Budgets = this.fairness.computePass1Budgets({
      tenantCount: states.length,
      availableRunSlots,
      perTenantClaimLimit: this.perTenantClaimLimit,
      dispatchClaimBatchSize: this.dispatchClaimBatchSize,
    });
    let anyClaimed = false;
    try {
      // 第一轮按租户公平上限领取，保证低流量租户与恢复租户立即获得槽位；
      // 未打满预算的租户立即收敛租约并启动执行，打满的饥饿租户留待第二轮借用空闲槽位。
      let pass1Index = 0;
      const pass1Workers = Math.min(this.tenantClaimConcurrency, states.length);
      await Promise.all(
        Array.from({ length: pass1Workers }, async () => {
          while (pass1Index < states.length) {
            const index = pass1Index;
            pass1Index += 1;
            const state = states[index];
            if (state === undefined) return;
            const budget = pass1Budgets[index] ?? 0;
            if (!this.closed && budget > 0) {
              const claims = await this.claimDispatchBatch(state.assignment.tenantId, budget);
              if (claims.length > 0) {
                anyClaimed = true;
                state.claims.push(...claims);
                this.fairness.markServed(state.assignment.tenantId);
              }
              state.hungry =
                states.length > 1 && claims.length === budget && state.claims.length < hardBatchCap;
            }
            if (!state.hungry || this.closed) {
              await this.finalizeTenantClaim(state);
            }
          }
        }),
      );

      // 第二轮空闲额度借用（work-conserving）：把第一轮未用完的槽位均分给饥饿租户。
      const hungryStates = states.filter((state) => !state.settled && state.hungry);
      const pendingUnlaunched = hungryStates.reduce((sum, state) => sum + state.claims.length, 0);
      const remainingRunSlots = Math.max(
        0,
        this.concurrencySettings.workerMaxConcurrentRuns - this.executions.size - pendingUnlaunched,
      );
      if (
        hungryStates.length > 0 &&
        remainingRunSlots > 0 &&
        !this.closed &&
        (this.options.canAdmit === undefined || this.options.canAdmit())
      ) {
        const borrowBudgets = this.fairness.computeBorrowBudgets({
          hungry: hungryStates.map((state) => ({ alreadyClaimed: state.claims.length })),
          remainingRunSlots,
          dispatchClaimBatchSize: this.dispatchClaimBatchSize,
        });
        let pass2Index = 0;
        const pass2Workers = Math.min(this.tenantClaimConcurrency, hungryStates.length);
        await Promise.all(
          Array.from({ length: pass2Workers }, async () => {
            while (pass2Index < hungryStates.length) {
              const index = pass2Index;
              pass2Index += 1;
              const state = hungryStates[index];
              if (state === undefined) return;
              const borrowBudget = borrowBudgets[index] ?? 0;
              try {
                if (!this.closed && borrowBudget > 0) {
                  const extraClaims = await this.claimDispatchBatch(
                    state.assignment.tenantId,
                    borrowBudget,
                  );
                  if (extraClaims.length > 0) {
                    anyClaimed = true;
                    state.claims.push(...extraClaims);
                    this.fairness.markServed(state.assignment.tenantId);
                  }
                }
              } finally {
                await this.finalizeTenantClaim(state);
              }
            }
          }),
        );
      }
    } finally {
      const unsettled = states.filter((state) => !state.settled);
      if (unsettled.length > 0) {
        await Promise.all(unsettled.map((state) => this.finalizeTenantClaim(state)));
      }
    }
    return anyClaimed;
  }

  private async claimAssignments(
    limit: number,
  ): Promise<readonly PgClaimedWorkerTenantAssignment[]> {
    const input = {
      workerId: this.options.workerId,
      leaseMilliseconds: Math.min(this.options.tenantAssignmentLeaseMs, 60_000),
    };
    try {
      if (this.tenantAssignments.claimBatch !== undefined)
        return await this.tenantAssignments.claimBatch({ ...input, limit });
      const assignments = await Promise.all(
        Array.from({ length: limit }, () =>
          this.tenantAssignments.claim(input).catch(() => undefined),
        ),
      );
      return assignments.filter((assignment) => assignment !== undefined);
    } catch {
      return [];
    }
  }

  private async claimDispatchBatch(
    tenantId: string,
    limit: number,
  ): Promise<readonly PgClaimedRunDispatch[]> {
    if (this.closed || limit <= 0) return [];
    try {
      return await this.queue.claim({
        tenantId,
        dispatcherId: this.options.workerId,
        limit,
        leaseMilliseconds: this.options.dispatchLeaseMs,
        userMaxConcurrentRunsPerTenant: this.concurrencySettings.userMaxConcurrentRunsPerTenant,
      });
    } catch {
      return [];
    }
  }

  private async finalizeTenantClaim(state: {
    readonly assignment: PgClaimedWorkerTenantAssignment;
    readonly claims: readonly PgClaimedRunDispatch[];
    settled: boolean;
  }): Promise<void> {
    if (state.settled) return;
    state.settled = true;
    if (this.options.maintenance === undefined) await this.settleAssignment(state.assignment);
    else if (!this.closed) {
      const retry = this.launchMaintenance(state.assignment);
      if (retry !== undefined) await retry;
    }
    for (const claim of state.claims) {
      if (this.closed) {
        await this.deferClosedClaim(claim);
        continue;
      }
      if (this.executions.size >= this.concurrencySettings.workerMaxConcurrentRuns) {
        await this.deferClosedClaim(claim);
        continue;
      }
      this.launchExecution(claim);
    }
  }

  private launchMaintenance(
    assignment: PgClaimedWorkerTenantAssignment,
  ): Promise<void> | undefined {
    const existing = this.maintenances.get(assignment.tenantId);
    if (existing !== undefined) {
      existing.assignment = assignment;
      return;
    }
    // 维护饱和时仍可领取 Run，未开始的维护重新进入租户调度。
    if (this.maintenances.size >= this.tenantMaintenanceLimit)
      return this.retryAssignment(assignment);
    const entry = { assignment, promise: Promise.resolve() };
    entry.promise = Promise.resolve()
      .then(async () => {
        if (this.closed) return;
        do {
          const current = entry.assignment;
          await this.options.maintenance?.(current.tenantId);
          // 维护中重领的新 generation 可能带来新事实，不能用旧一轮结果提前 settle。
          if (current === entry.assignment) await this.settleAssignment(current);
          if (current === entry.assignment) return;
        } while (!this.closed);
      })
      .catch(() => this.retryAssignment(entry.assignment))
      .finally(() => {
        const freedCapacity = this.maintenances.size === this.tenantMaintenanceLimit;
        this.maintenances.delete(assignment.tenantId);
        if (
          freedCapacity &&
          this.executions.size < this.concurrencySettings.workerMaxConcurrentRuns
        )
          this.wake();
      });
    this.maintenances.set(assignment.tenantId, entry);
    return undefined;
  }

  private async settleAssignment(assignment: PgClaimedWorkerTenantAssignment): Promise<void> {
    try {
      await this.tenantAssignments.settle(assignment);
    } catch {
      await this.retryAssignment(assignment);
    }
  }

  private async retryAssignment(assignment: PgClaimedWorkerTenantAssignment): Promise<void> {
    try {
      await this.tenantAssignments.retry?.(assignment);
    } catch {
      // 暂时无法更新调度记录时，租约到期后仍可重领。
    }
  }

  private launchExecution(claim: PgClaimedRunDispatch): void {
    const execution = (async () => {
      const result = await this.executeSafely(claim.scope);
      try {
        await this.queue.acknowledge({ claim, ...acknowledgement(result) });
        if (result.outcome === "interrupted") {
          this.fairness.markRecoveryPriority(claim.scope.tenantId);
          await this.tenantAssignments.reconcileInterruptedTenant?.(claim.scope.tenantId);
        }
      } catch {
        // claim lease 会过期并由后续 tick 重领；RunWorker 的 Attempt claim 保证执行幂等。
      }
    })();
    this.executions.add(execution);
    this.observeSlots();
    void execution.finally(() => {
      this.executions.delete(execution);
      this.observeSlots();
      this.wake();
    });
  }

  private observeSlots(): void {
    if (workerObservations.hasSubscribers)
      workerObservations.publish({
        kind: "slots",
        atMs: Date.now(),
        used: this.executions.size,
        limit: this.concurrencySettings.workerMaxConcurrentRuns,
      });
  }

  private async deferClosedClaim(claim: PgClaimedRunDispatch): Promise<void> {
    try {
      await this.queue.acknowledge({
        claim,
        outcome: "defer",
        // 与 PgRunDispatchOutbox 的最小重试约束一致，确保未执行的 dispatch claim 被释放。
        retryAfterMilliseconds: 1_000,
      });
    } catch {
      // claim lease 会过期；未进入 RunWorker 的 claim 绝不被当作已执行。
    }
  }

  private async executeSafely(scope: PgClaimedRunDispatch["scope"]): Promise<RunWorkerResult> {
    try {
      return await this.worker.execute(scope as ExecutionScope);
    } catch {
      return { outcome: "retryable", code: "PERSISTENCE_UNAVAILABLE" };
    }
  }
}

function acknowledgement(result: RunWorkerResult): {
  readonly outcome: "dispatched" | "terminal" | "waiting" | "defer";
  readonly retryAfterMilliseconds?: number;
} {
  if (
    result.outcome === "succeeded" ||
    result.outcome === "failed" ||
    result.outcome === "cancelled"
  ) {
    return { outcome: "terminal" };
  }
  if (result.outcome === "waiting") return { outcome: "waiting" };
  if (result.outcome === "ignored") {
    if (result.reason === "terminal") return { outcome: "terminal" };
    if (result.reason === "waiting_for_answer") return { outcome: "waiting" };
    return { outcome: "defer", retryAfterMilliseconds: 5_000 };
  }
  if (result.outcome === "feature_paused")
    return { outcome: "defer", retryAfterMilliseconds: 1_000 };
  if (result.outcome === "interrupted") return { outcome: "defer", retryAfterMilliseconds: 1_000 };
  return { outcome: "defer", retryAfterMilliseconds: 5_000 };
}
