import { AsyncLocalStorage } from "node:async_hooks";
import {
  type ExecutionPhaseTimingObserver,
  type ExecutionTimingPhase,
  measureExecutionPhase,
} from "@hoox/domain";
import type { SandboxProviderKey } from "@hoox/sandbox";

class ResourceTimer {
  active = 0;
  started = 0;
  elapsed = 0;
}

export interface SandboxPreparationIdentifiers {
  readonly tenantId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
}

interface SandboxPreparationStats {
  provider: SandboxProviderKey | "unknown";
  source: "cold_create" | "reconnect" | "unknown";
  readonly directory: ResourceTimer;
  readonly read: ResourceTimer;
  readonly upload: ResourceTimer;
  readonly command: ResourceTimer;
  directoryQueries: number;
  files: number;
  uploadedBytes: number;
}

// Materializer 由多个 Run 共享，仅在本次准备的异步调用链内累积数字。
const current = new AsyncLocalStorage<SandboxPreparationStats>();

export function recordSandboxProvider(
  provider: SandboxProviderKey,
  source: "cold_create" | "reconnect",
) {
  const stats = current.getStore();
  if (!stats) return;
  stats.provider = provider;
  stats.source = source;
}

export function recordResourceFileCount(count: number) {
  const stats = current.getStore();
  if (stats) stats.files = count;
}

export async function measureResourceOperation<T>(
  kind: "directory" | "read" | "upload" | "command",
  operation: () => Promise<T>,
  uploadBytes = 0,
): Promise<T> {
  const stats = current.getStore();
  if (!stats) return operation();
  if (kind === "directory") stats.directoryQueries++;
  // 多批正文可以并行读写，同类请求只累计至少有一个在途的时间。
  const timer = stats[kind];
  if (timer.active++ === 0) timer.started = performance.now();
  try {
    const result = await operation();
    stats.uploadedBytes += uploadBytes;
    return result;
  } finally {
    if (--timer.active === 0) timer.elapsed += performance.now() - timer.started;
  }
}

export function measureSandboxPreparation<T>(
  identifiers: SandboxPreparationIdentifiers,
  observer: ExecutionPhaseTimingObserver | undefined,
  prepare: (timing: ExecutionPhaseTimingObserver) => Promise<T>,
): Promise<T> {
  const durations = new Map<ExecutionTimingPhase, number>();
  const stats: SandboxPreparationStats = {
    provider: "unknown",
    source: "unknown",
    directory: new ResourceTimer(),
    read: new ResourceTimer(),
    upload: new ResourceTimer(),
    command: new ResourceTimer(),
    directoryQueries: 0,
    files: 0,
    uploadedBytes: 0,
  };
  const ms = (phase: ExecutionTimingPhase) => Math.round(durations.get(phase) ?? 0);
  const timing: ExecutionPhaseTimingObserver = {
    record(span) {
      durations.set(span.phase, (durations.get(span.phase) ?? 0) + span.durationMs);
      if (span.phase === "sandbox_prepare") {
        // 只输出运行标识、枚举和数字，禁止展开路径、文件名、正文、地址、密钥或异常消息。
        console.info(
          JSON.stringify({
            event: "sandbox_preparation",
            status: span.status,
            tenantId: identifiers.tenantId,
            threadId: identifiers.threadId,
            runId: identifiers.runId,
            attemptId: identifiers.attemptId,
            provider: stats.provider,
            source: stats.source,
            totalMs: ms("sandbox_prepare"),
            acquireMs: ms("sandbox_acquire"),
            createMs: ms("sandbox_create"),
            connectMs: ms("sandbox_connect"),
            initializeMs: ms("sandbox_initialize"),
            resourceFsMs: ms("sandbox_resource_prepare"),
            resourceProbeMs: ms("sandbox_resource_probe"),
            workspaceMaterializeMs: ms("workspace_materialize"),
            historyMs: ms("workspace_history_prepare"),
            directoryMs: Math.round(stats.directory.elapsed),
            readMs: Math.round(stats.read.elapsed),
            uploadMs: Math.round(stats.upload.elapsed),
            commandMs: Math.round(stats.command.elapsed),
            directoryQueries: stats.directoryQueries,
            files: stats.files,
            uploadedBytes: stats.uploadedBytes,
          }),
        );
      }
      observer?.record(span);
    },
  };
  return current.run(stats, () =>
    measureExecutionPhase(timing, "sandbox_prepare", () => prepare(timing)),
  );
}
