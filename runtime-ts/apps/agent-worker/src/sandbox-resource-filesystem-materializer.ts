import { createHash, randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";
import { canonicalJson, type TenantId } from "@hoox/domain";
import type { BlobStore, StableBlobRef } from "@hoox/persistence/blob";
import {
  type CurrentThreadResourceFilesystemCatalog,
  type HistoryFilesystemListEntry,
  historyFilesystemEntryCollisionName,
  historyFilesystemEntryName,
  type ResourceFilesystemCatalog,
  type ResourceFilesystemFile,
  type ResourceFilesystemListEntry,
} from "@hoox/resource";
import type { ExecutionScope } from "@hoox/run-contracts";
import type { SandboxHandle } from "@hoox/sandbox";
import type { SkillContentStore, SkillFilesystemSnapshotCatalog } from "@hoox/skill";
import { ConcurrencyBudget } from "./concurrency-budget.js";
import { measureResourceOperation, recordResourceFileCount } from "./sandbox-preparation-timing.js";
import { resourceFilesystemCommand } from "./sandbox-resource-filesystem-program.js";
import { shellSingleQuote } from "./shell-quote.js";

const RESOURCE_ROOT = "/resources";
const SNAPSHOT_NOTICE = `${RESOURCE_ROOT}/RESOURCEFS-NOTICE.txt`;
const DEFAULT_MAX_FILES = 512;
const DEFAULT_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_SINGLE_FILE_BYTES = 32 * 1024 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;
// 部署主机到供应商数据面的链路差异很大：实测出现小请求持续成功、大请求体被静默丢弃并停满
// 超时的情况。只做大文件分块仍会卡在第一个大分块上，因此失败后按固定倍数缩小分块重试，
// 直到请求体足够小；每个分块独立重试，并用有界并发压缩总时长。
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;
const CHUNK_LEVEL_COUNT = 3;
const CHUNK_LEVEL_DIVISOR = 4;
const DEFAULT_WRITE_ATTEMPTS = 3;
const DEFAULT_WRITE_CONCURRENCY = 4;
const DEFAULT_WRITE_ATTEMPT_TIMEOUT_MS = 30_000;
// 新合包失败后还要执行原分批流程，额外的试传不能占满一次常规写入超时。
const MIXED_UPLOAD_TIMEOUT_MS = 3_000;
const HISTORY_DIRECTORY_BATCH = 16;
const SMALL_FILE_BYTES = 64 * 1024;
const PACK_BYTES = 2 * 1024 * 1024;
const INLINE_MANIFEST_BYTES = 48 * 1024;
const MAX_VIEW_REFRESHES = 2;
const CONTROL_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}]/u;

export interface SandboxResourceFilesystemMaterializerPort {
  materialize(input: {
    readonly scope: ExecutionScope;
    readonly sandbox: SandboxHandle;
    readonly signal: AbortSignal;
    readonly reuse?: boolean;
    readonly snapshotMode?: "bounded";
  }): Promise<void>;
}

interface SnapshotFile {
  readonly resource?: ResourceFilesystemFile;
  readonly path: string;
  readonly sizeBytes: number;
  readonly load: () => Promise<Uint8Array>;
  readonly digest: string;
}

interface SnapshotAlias {
  readonly path: string;
  readonly target: string;
}

interface Snapshot {
  readonly files: readonly SnapshotFile[];
  readonly aliases: readonly SnapshotAlias[];
}

interface SnapshotView {
  readonly files: readonly (readonly [string, number, string])[];
  readonly aliases: readonly (readonly [string, number])[];
  readonly dirs: readonly string[];
  readonly thread: string;
}

interface AssemblyPlan extends SnapshotView {
  readonly keep: readonly number[];
  readonly batches: readonly (readonly number[])[];
  readonly fromStaging: boolean;
  readonly batchBase: number;
  readonly direct: boolean;
}

type Publication =
  | { readonly outcome: "ready" }
  | { readonly outcome: "drift"; readonly snapshot: Snapshot }
  | { readonly outcome: "repair"; readonly snapshot: Snapshot; readonly published: Snapshot };

interface SnapshotLimits {
  readonly maxFiles?: number;
  readonly maxTotalBytes?: number;
  readonly maxSingleFileBytes?: number;
  readonly commandTimeoutMs?: number;
  readonly chunkBytes?: number;
  readonly writeAttempts?: number;
  readonly writeConcurrency?: number;
  readonly writeAttemptTimeoutMs?: number;
}

interface SnapshotAccess {
  readonly generation: string;
  readonly cloudDrive: boolean;
  readonly skillCenter: boolean;
}

interface ManagedResourceFilesystemDependencies {
  readonly readAccess: () => Promise<SnapshotAccess>;
  readonly currentFiles: Pick<CurrentThreadResourceFilesystemCatalog, "listCurrentThreadFiles">;
  readonly listAgentSkillPackages: (
    scope: ExecutionScope,
  ) => Promise<readonly (readonly [string, string])[]>;
  /** 本次运行的市场目录中不展示的 Skill。 */
  readonly listHiddenSkillKeys: (scope: ExecutionScope) => Promise<readonly string[]>;
  readonly resources: Omit<ResourceFilesystemCatalog, "list"> & {
    list(input: { readonly tenantId: TenantId }): Promise<readonly ResourceFilesystemListEntry[]>;
  };
  readonly history: {
    listRecentDirectories(input: {
      readonly tenantId: TenantId;
    }): Promise<readonly { readonly threadId: string }[] | undefined>;
    listRecentFiles(input: {
      readonly tenantId: TenantId;
      readonly threadIds?: readonly string[];
    }): Promise<readonly HistoryFilesystemListEntry[] | undefined>;
  };
  readonly blobs: BlobStore;
  readonly skills: SkillFilesystemSnapshotCatalog;
  readonly skillContents: SkillContentStore;
}

/**
 * Worker 在 Tenant RLS 内构造不可变来源快照，再通过
 * Provider 文件 API 写入 Sandbox。Sandbox 只得到业务字节，不得到 PostgreSQL、S3 或签名密钥；
 * 本地副本即使被 Sandbox 内 root 修改，也不会回写持久 Resource/Skill 来源。
 */
export class ManagedResourceFilesystemSnapshotMaterializer
  implements SandboxResourceFilesystemMaterializerPort
{
  private readonly maxFiles: number;
  private readonly maxTotalBytes: number;
  private readonly maxSingleFileBytes: number;
  private readonly commandTimeoutMs: number;
  private readonly chunkBytes: number;
  private readonly writeAttempts: number;
  private readonly writeConcurrency: number;
  private readonly writeAttemptTimeoutMs: number;
  private readonly payloadBudget: ConcurrencyBudget;
  private readonly refreshing = new Map<string, Promise<void>>();

  constructor(
    private readonly dependencies: ManagedResourceFilesystemDependencies,
    limits: SnapshotLimits = {},
  ) {
    this.maxFiles = positiveLimit(limits.maxFiles, DEFAULT_MAX_FILES, "文件数量");
    this.maxTotalBytes = positiveLimit(limits.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES, "总字节数");
    this.maxSingleFileBytes = positiveLimit(
      limits.maxSingleFileBytes,
      DEFAULT_MAX_SINGLE_FILE_BYTES,
      "单文件字节数",
    );
    this.commandTimeoutMs = positiveLimit(
      limits.commandTimeoutMs,
      DEFAULT_COMMAND_TIMEOUT_MS,
      "命令超时",
    );
    this.chunkBytes = positiveLimit(limits.chunkBytes, DEFAULT_CHUNK_BYTES, "分块字节数");
    this.writeAttempts = positiveLimit(
      limits.writeAttempts,
      DEFAULT_WRITE_ATTEMPTS,
      "写入尝试次数",
    );
    this.writeConcurrency = positiveLimit(
      limits.writeConcurrency,
      DEFAULT_WRITE_CONCURRENCY,
      "写入并发度",
    );
    this.payloadBudget = new ConcurrencyBudget(this.writeConcurrency, "ResourceFS 写入");
    this.writeAttemptTimeoutMs = positiveLimit(
      limits.writeAttemptTimeoutMs,
      DEFAULT_WRITE_ATTEMPT_TIMEOUT_MS,
      "写入单次超时",
    );
  }

  async materialize(
    input: Parameters<SandboxResourceFilesystemMaterializerPort["materialize"]>[0],
  ) {
    // Thread Sandbox 租约协调跨 Worker 所有权。同一 Worker 内，清理和 SDK 重试也须先于下一次刷新。
    const id = input.sandbox.id;
    const previous = this.refreshing.get(id);
    const current = (previous?.catch(() => undefined) ?? Promise.resolve()).then(() =>
      this.refresh(input),
    );
    this.refreshing.set(id, current);
    try {
      await current;
    } finally {
      if (this.refreshing.get(id) === current) this.refreshing.delete(id);
    }
  }

  private async refresh(
    input: Parameters<SandboxResourceFilesystemMaterializerPort["materialize"]>[0],
  ) {
    assertNotAborted(input.signal);
    const access = await this.dependencies.readAccess();
    let snapshot = await this.buildSnapshot(input.scope, access, input.signal, input.snapshotMode);
    recordResourceFileCount(snapshot.files.length);
    await this.assertAccessUnchanged(access);
    const budget = { bytes: this.chunkBytes };
    const changes = { remaining: MAX_VIEW_REFRESHES };
    let reuse = input.reuse === true;
    let cold = !reuse;
    // 探测后本地正文漂移时，完整重建最多一次。它与服务端视图变化的预算独立。
    let canRebuild = true;
    for (;;) {
      const result = await this.stageAndPublish({
        ...input,
        reuse,
        cold,
        snapshot,
        access,
        budget,
        changes,
      });
      if (result.outcome === "ready") return;
      if (result.outcome === "drift") {
        if (!canRebuild) throw new Error("ResourceFS 快照复用内容校验失败");
        canRebuild = false;
        reuse = false;
        snapshot = result.snapshot;
      } else {
        reuse = true;
        cold = false;
        snapshot =
          changes.remaining > 0
            ? result.snapshot
            : retainSnapshot(result.published, result.snapshot);
        if (changes.remaining > 0) changes.remaining--;
      }
    }
  }

  private async stageAndPublish(
    input: Parameters<SandboxResourceFilesystemMaterializerPort["materialize"]>[0] & {
      readonly snapshot: Snapshot;
      readonly cold: boolean;
      readonly access: SnapshotAccess;
      readonly budget: { bytes: number };
      readonly changes: { remaining: number };
    },
  ): Promise<Publication> {
    const { sandbox, signal, access, budget, changes } = input;
    const thread = input.scope.threadId;
    let snapshot = input.snapshot;
    recordResourceFileCount(snapshot.files.length);
    const staging = `/.hoox-resourcefs-${randomUUID()}`;
    const control = { signal, timeoutMs: this.commandTimeoutMs };
    let initialized = false;
    let directUpload = false;
    let canUploadDirectly = input.cold;
    let previousRoot = "-";
    const init = async () => {
      if (initialized) return;
      initialized = true;
      const result = await resourceCommand(
        sandbox,
        resourceFilesystemCommand("init", staging),
        control,
      );
      previousRoot = result.stdout.trim();
      if (result.exitCode !== 0 || !/^(?:-|[0-9]+:[0-9]+)$/u.test(previousRoot)) {
        throw new Error("ResourceFS 快照暂存目录创建失败");
      }
    };
    const cleanup = async () => {
      if (!initialized && !directUpload) return;
      const result = await resourceCommand(sandbox, resourceFilesystemCommand("cleanup", staging), {
        timeoutMs: Math.min(this.commandTimeoutMs, 10_000),
      });
      if (result.exitCode !== 0) throw new Error("ResourceFS 快照清理结果未知");
      initialized = false;
      directUpload = false;
    };
    const manifestArgs = async (manifest: SnapshotView | AssemblyPlan, filename: string) => {
      const body = gzipSync(canonicalJson(manifest));
      if (body.byteLength <= INLINE_MANIFEST_BYTES) {
        return [body.toString("base64"), "-", String(body.byteLength)];
      }
      await init();
      await this.payloadBudget.run(signal, () =>
        this.writeSnapshotFile(sandbox, `${staging}/incoming/${filename}`, body, signal, budget),
      );
      return [filename, sha256(body), String(body.byteLength)];
    };

    try {
      const probeArgs = input.reuse
        ? await manifestArgs(snapshotView(snapshot, thread), "probe-plan")
        : undefined;
      const result = probeArgs
        ? await resourceCommand(
            sandbox,
            resourceFilesystemCommand("probe", staging, probeArgs),
            control,
          ).catch(() => undefined)
        : undefined;
      assertNotAborted(signal);
      const probe =
        result?.exitCode === 0 && result.stderr === ""
          ? parseProbe(result.stdout, snapshot.files.length)
          : undefined;
      const reusable = new Set(probe?.keep);
      let cached: readonly SnapshotFile[] = snapshot.files.filter((_, index) =>
        reusable.has(index),
      );
      if (probe?.current) {
        const latest = await this.recheckSnapshot(input, snapshot, access);
        const retained = retainSnapshot(snapshot, latest);
        if (sameView(snapshot, retained)) {
          await cleanup();
          return { outcome: "ready" };
        }
        snapshot = changes.remaining > 0 ? latest : retained;
        if (changes.remaining > 0) changes.remaining--;
      }

      let batchBase = 0;
      let step = 0;
      let fromStaging = false;
      let prune = false;
      let cold = input.cold;
      for (;;) {
        if (prune) {
          snapshot = retainSnapshot(snapshot, await this.recheckSnapshot(input, snapshot, access));
        }
        recordResourceFileCount(snapshot.files.length);
        const view = snapshotView(snapshot, thread);
        const existing = new Map(cached.map((file) => [file.path, file]));
        const keep = snapshot.files.flatMap((file, index) =>
          sameFile(file, existing.get(file.path)) ? [index] : [],
        );
        // 整包与单个大文件等长时直接走原分块流程，避免降级后再次尝试同样大小。
        const totalBytes = snapshot.files.reduce((sum, file) => sum + file.sizeBytes, 0);
        const direct =
          canUploadDirectly &&
          cold &&
          !initialized &&
          keep.length === 0 &&
          budget.bytes >= PACK_BYTES &&
          snapshot.files.length > 0 &&
          snapshot.files.length <= DEFAULT_MAX_FILES &&
          totalBytes <= PACK_BYTES &&
          snapshot.files.every(
            (file) => file.sizeBytes <= SMALL_FILE_BYTES || file.sizeBytes < totalBytes,
          );
        const batches = direct
          ? [snapshot.files.map((_, index) => index)]
          : planBatches(
              snapshot.files,
              new Set(keep),
              Math.min(SMALL_FILE_BYTES, budget.bytes),
              Math.min(PACK_BYTES, budget.bytes),
            );
        if (direct) directUpload = true;
        else await init();
        try {
          await this.writeSnapshotBatches(
            sandbox,
            staging,
            snapshot.files,
            batches,
            batchBase,
            signal,
            budget,
            direct ? `/tmp${staging}` : undefined,
          );
        } catch (error) {
          assertNotAborted(signal);
          if (direct) {
            await cleanup();
            canUploadDirectly = false;
          }
          const latest = await this.recheckSnapshot(input, snapshot, access);
          const retained = retainSnapshot(snapshot, latest);
          if (sameView(snapshot, retained)) {
            if (!direct) throw error;
            continue;
          }
          batchBase += batches.length;
          if (changes.remaining > 0) {
            changes.remaining--;
            snapshot = latest;
          } else {
            const files = retained.files.filter((file) => sameFile(file, existing.get(file.path)));
            const targets = new Set(files.map(({ path }) => path));
            snapshot = {
              files,
              aliases: retained.aliases.filter(({ target }) => targets.has(target)),
            };
            prune = true;
          }
          continue;
        }
        const plan = await manifestArgs(
          {
            ...view,
            keep,
            batches,
            fromStaging,
            batchBase,
            direct,
          },
          `assemble-plan-${step++}`,
        );
        // 最后一次只从上一次已校验的暂存树裁剪，正文包仍须按精确大小完整展开。
        if (prune && batches.length !== 0) throw new Error("ResourceFS 快照裁剪缺少暂存正文");
        const commit =
          prune ||
          (cold &&
            sameView(
              snapshot,
              retainSnapshot(snapshot, await this.recheckSnapshot(input, snapshot, access)),
            ));
        const action = commit ? (initialized ? "commit" : "cold") : "assemble";
        if (!commit) await init();
        assertNotAborted(signal);
        const result = await resourceCommand(
          sandbox,
          resourceFilesystemCommand(action, staging, [...plan, previousRoot]),
          control,
        );
        if (result.exitCode === 75 && keep.length > 0) {
          await cleanup();
          return { outcome: "drift", snapshot };
        }
        if (result.exitCode !== 0) throw new Error("ResourceFS 快照展开、校验或发布失败");
        if (direct) directUpload = false;
        if (commit) {
          initialized = false;
          // 冷建的实例还未交付给 Run。覆盖合并命令在沙箱内展开正文的窗口。
          if (cold) {
            const current = await this.recheckSnapshot(input, snapshot, access);
            if (!sameView(snapshot, retainSnapshot(snapshot, current))) {
              return { outcome: "repair", snapshot: current, published: snapshot };
            }
          } else {
            await this.assertAccessUnchanged(access);
          }
          return { outcome: "ready" };
        }
        const latest = await this.recheckSnapshot(input, snapshot, access);
        const retained = retainSnapshot(snapshot, latest);
        if (sameView(snapshot, retained)) {
          const published = await resourceCommand(
            sandbox,
            resourceFilesystemCommand("publish", staging, [thread, previousRoot]),
            control,
          );
          if (published.exitCode !== 0) throw new Error("ResourceFS 快照发布失败");
          initialized = false;
          await this.assertAccessUnchanged(access);
          return { outcome: "ready" };
        }
        cached = snapshot.files;
        fromStaging = true;
        cold = false;
        batchBase += batches.length;
        prune = changes.remaining === 0;
        snapshot = prune ? retained : latest;
        if (!prune) changes.remaining--;
      }
    } catch (error) {
      await cleanup().catch(() => undefined);
      throw error;
    }
  }

  private async recheckSnapshot(
    input: Parameters<SandboxResourceFilesystemMaterializerPort["materialize"]>[0],
    expected: Snapshot,
    access: SnapshotAccess,
  ): Promise<Snapshot> {
    await this.assertAccessUnchanged(access);
    const latest = await this.buildSnapshot(
      input.scope,
      access,
      input.signal,
      input.snapshotMode,
      expected,
    );
    await this.assertAccessUnchanged(access);
    return latest;
  }

  private async assertAccessUnchanged(expected: SnapshotAccess): Promise<void> {
    const current = await this.dependencies.readAccess();
    if (
      current.generation !== expected.generation ||
      current.cloudDrive !== expected.cloudDrive ||
      current.skillCenter !== expected.skillCenter
    )
      throw new Error("ResourceFS 物化期间功能策略已变化");
  }

  /**
   * 有界并发写出全部快照文件。任一次写入在重试后仍失败就让其余写入自然收尾，再抛出首个失败，
   * 避免清理 staging 之后仍有写入落回远端目录。
   */
  private async writeSnapshotBatches(
    sandbox: SandboxHandle,
    staging: string,
    files: readonly SnapshotFile[],
    batches: readonly (readonly number[])[],
    batchBase: number,
    signal: AbortSignal,
    budget: { bytes: number },
    directPath?: string,
  ): Promise<void> {
    let next = 0;
    let failure: { readonly error: unknown } | undefined;
    const write = async () => {
      while (failure === undefined && next < batches.length) {
        const sequence = next++;
        const batch = batches[sequence] as readonly number[];
        try {
          await this.payloadBudget.run(signal, async () => {
            if (failure !== undefined) return;
            const selected = batch.map((index) => files[index] as SnapshotFile);
            const body = await loadBatch(selected, signal);
            if (directPath === undefined) {
              await this.writeSnapshotFile(
                sandbox,
                `${staging}/incoming/body-${batchBase + sequence}`,
                body,
                signal,
                budget,
              );
            } else {
              const mixed = selected.some((file) => file.sizeBytes > SMALL_FILE_BYTES);
              await this.writeChunkWithRetry(
                sandbox,
                directPath,
                body,
                signal,
                1,
                mixed ? MIXED_UPLOAD_TIMEOUT_MS : this.writeAttemptTimeoutMs,
              );
            }
          });
        } catch (error) {
          failure ??= { error };
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(this.writeConcurrency, batches.length) }, () => write()),
    );
    if (failure !== undefined) throw failure.error;
  }

  /**
   * 先按当前分块预算写出；写不进去就换更小的分块重试同一文件。请求体越小越可能通过链路，
   * 而且每次失败只损失一个分块的等待时间。全部档位都失败才让整轮准备失败。
   */
  private async writeSnapshotFile(
    sandbox: SandboxHandle,
    path: string,
    body: Uint8Array,
    signal: AbortSignal,
    budget: { bytes: number },
  ): Promise<void> {
    let lastError: unknown;
    // 初值不能为 0：零字节文件的首档分块也是 0，否则会被当作重复档位全部跳过而误报写入失败。
    let previousPartBytes = -1;
    for (const level of chunkLevels(Math.min(budget.bytes, this.chunkBytes))) {
      const partBytes = Math.min(level, body.byteLength);
      // 降级后的档位仍然切出同样大小的请求体时跳过，避免重复一次注定相同的等待。
      if (partBytes === previousPartBytes) continue;
      previousPartBytes = partBytes;
      const writes = planChunkWrites(path, body, level);
      try {
        for (const write of writes)
          await this.writeChunkWithRetry(sandbox, write.path, write.body, signal);
        if (writes.length > 1) await this.mergeChunks(sandbox, path, writes, signal);
        budget.bytes = Math.min(budget.bytes, level);
        return;
      } catch (error) {
        lastError = error;
        await this.removeChunks(sandbox, writes);
      }
    }
    throw lastError ?? new Error("ResourceFS 快照写入失败");
  }

  private async mergeChunks(
    sandbox: SandboxHandle,
    path: string,
    writes: readonly ChunkWrite[],
    signal: AbortSignal,
  ): Promise<void> {
    const quoted = writes.map((write) => shellSingleQuote(write.path));
    const assembled = await resourceCommand(
      sandbox,
      `set -eu
cat ${quoted.join(" ")} > ${shellSingleQuote(path)}
rm -f ${quoted.join(" ")}`,
      { signal, timeoutMs: this.commandTimeoutMs },
    );
    if (assembled.exitCode !== 0) throw new Error("ResourceFS 分块快照合并失败");
  }

  /** 失败档位留下的分块不能进入最终资源目录；清理是尽力而为，最终仍由 staging 兜底。 */
  private async removeChunks(sandbox: SandboxHandle, writes: readonly ChunkWrite[]): Promise<void> {
    const quoted = writes.map((write) => shellSingleQuote(write.path)).join(" ");
    await resourceCommand(sandbox, `rm -f -- ${quoted}`, {
      timeoutMs: Math.min(this.commandTimeoutMs, 10_000),
    }).catch(() => undefined);
  }

  private async writeChunkWithRetry(
    sandbox: SandboxHandle,
    path: string,
    body: Uint8Array,
    signal: AbortSignal,
    attempts = this.writeAttempts,
    timeoutLimit = this.writeAttemptTimeoutMs,
  ): Promise<void> {
    const timeoutMs = Math.min(this.writeAttemptTimeoutMs, this.commandTimeoutMs, timeoutLimit);
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      assertNotAborted(signal);
      try {
        await measureResourceOperation(
          "upload",
          () => sandbox.writeFile(path, body, { signal, timeoutMs }),
          body.byteLength,
        );
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error("ResourceFS 快照写入失败");
  }

  private async buildSnapshot(
    scope: ExecutionScope,
    access: SnapshotAccess,
    signal: AbortSignal,
    mode: "bounded" | undefined,
    expected?: Snapshot,
  ): Promise<Snapshot> {
    const aliases = new Map<string, SnapshotAlias>();
    const files = new Map<string, SnapshotFile>();
    const expectedFiles = new Map(expected?.files.map((file) => [file.path, file]));
    const deferred = new Map<string, SnapshotFile>();
    let deferredBytes = 0;
    let optionalBytes = 0;
    let optionalFiles = 0;
    let omitted = 0;
    const admitOptional = (file: SnapshotFile) => {
      const exceedsCount = optionalFiles >= this.maxFiles;
      if (exceedsCount || optionalBytes + file.sizeBytes > this.maxTotalBytes) {
        if (mode === "bounded" || expected !== undefined) {
          omitted++;
          return false;
        }
        throw new Error(
          exceedsCount ? "ResourceFS 快照文件数量超过上限" : "ResourceFS 快照总字节数超过上限",
        );
      }
      optionalFiles++;
      optionalBytes += file.sizeBytes;
      return true;
    };
    const add = (file: SnapshotFile, required: boolean) => {
      assertSnapshotPath(file.path);
      if (
        !Number.isSafeInteger(file.sizeBytes) ||
        file.sizeBytes < 0 ||
        file.sizeBytes > this.maxSingleFileBytes
      ) {
        if (!required && mode === "bounded") {
          omitted++;
          return false;
        }
        if (expected !== undefined) return false;
        throw new Error("ResourceFS 快照单文件超过上限");
      }
      const existing = files.get(file.path) ?? deferred.get(file.path);
      if (existing !== undefined) {
        if (existing.digest !== file.digest || existing.sizeBytes !== file.sizeBytes) {
          throw new Error("ResourceFS 快照路径冲突");
        }
        return true;
      }
      if (!required) {
        // 复核时给仍有效的旧内容优先保留额度，新内容也只暂存一个快照预算的元数据。
        if (expected !== undefined && !sameFile(file, expectedFiles.get(file.path))) {
          if (
            deferred.size < this.maxFiles &&
            deferredBytes + file.sizeBytes <= this.maxTotalBytes
          ) {
            deferred.set(file.path, file);
            deferredBytes += file.sizeBytes;
          } else {
            omitted++;
          }
          return true;
        }
        if (!admitOptional(file)) return false;
      }
      files.set(file.path, Object.freeze(file));
      return true;
    };
    const resourceFile = (file: ResourceFilesystemFile, path = file.path): SnapshotFile => ({
      path,
      resource: file,
      digest: file.object.sha256,
      sizeBytes: file.sizeBytes,
      load: () => this.dependencies.blobs.getBytes({ tenantId: scope.tenantId }, stableBlob(file)),
    });

    const currentFiles = await measureResourceOperation("directory", () =>
      this.dependencies.currentFiles.listCurrentThreadFiles({
        tenantId: scope.tenantId,
        threadId: scope.threadId,
      }),
    );
    const currentNames = new Set(
      currentFiles.flatMap((file) =>
        file.historyEntryName === undefined ? [] : [file.historyEntryName],
      ),
    );
    for (const file of currentFiles) {
      assertNotAborted(signal);
      let name = file.historyEntryName;
      if (name === undefined) {
        const base = historyFilesystemEntryName(file);
        let collision = 1;
        name = base;
        while (currentNames.has(name))
          name = historyFilesystemEntryCollisionName(base, ++collision);
        currentNames.add(name);
      }
      if (!add(resourceFile(file), true)) continue;
      const alias = `${RESOURCE_ROOT}/.thread-files/${scope.threadId}/files/${name}`;
      assertSnapshotPath(alias);
      if (aliases.has(alias) || files.has(alias))
        throw new Error("ResourceFS 当前对话文件路径冲突");
      aliases.set(alias, { path: alias, target: file.path });
    }
    if (mode !== undefined || !access.skillCenter) {
      const packages = await measureResourceOperation("directory", () =>
        this.dependencies.listAgentSkillPackages(scope),
      );
      if (packages.length > 0)
        await this.collectSkillFiles(
          { tenantId: scope.tenantId, packages },
          (file) => add(file, true),
          signal,
        );
    }

    if (access.cloudDrive) {
      const candidates: { file: SnapshotFile; timestamp: number }[] = [];
      const select = (file: SnapshotFile, timestamp: number) => {
        assertNotAborted(signal);
        if (mode === "bounded") candidates.push({ file, timestamp });
        else add(file, false);
      };
      for (const file of await measureResourceOperation("directory", () =>
        this.dependencies.resources.list({ tenantId: scope.tenantId }),
      )) {
        select(resourceFile(file), file.versionCreatedAtEpochSeconds);
      }
      assertNotAborted(signal);
      const selectHistory = async (threadIds?: readonly string[]) => {
        assertNotAborted(signal);
        const historyFiles = await measureResourceOperation("directory", () =>
          this.dependencies.history.listRecentFiles({
            tenantId: scope.tenantId,
            ...(threadIds === undefined ? {} : { threadIds }),
          }),
        );
        assertNotAborted(signal);
        for (const file of historyFiles ?? []) {
          select(
            resourceFile(file, `${RESOURCE_ROOT}/history/${file.directoryName}/${file.entryName}`),
            file.lastAttachedAtEpochSeconds,
          );
        }
      };
      if (mode === "bounded") {
        await selectHistory();
      } else {
        // 严格模式首轮超限即失败，按原目录顺序逐批消费。复查仍遍历所有批次以保留旧文件。
        const directories = await measureResourceOperation("directory", () =>
          this.dependencies.history.listRecentDirectories({ tenantId: scope.tenantId }),
        );
        assertNotAborted(signal);
        if (directories) {
          for (let start = 0; start < directories.length; start += HISTORY_DIRECTORY_BATCH) {
            await selectHistory(
              directories
                .slice(start, start + HISTORY_DIRECTORY_BATCH)
                .map((directory) => directory.threadId),
            );
          }
        }
      }
      candidates.sort((left, right) => {
        if (left.timestamp !== right.timestamp) return right.timestamp - left.timestamp;
        if (left.file.path < right.file.path) return -1;
        return left.file.path === right.file.path ? 0 : 1;
      });
      for (const { file } of candidates) {
        assertNotAborted(signal);
        add(file, false);
      }
    }

    if (access.skillCenter) {
      const hiddenKeys = await measureResourceOperation("directory", () =>
        this.dependencies.listHiddenSkillKeys(scope),
      );
      await this.collectSkillFiles(
        { tenantId: scope.tenantId, hiddenKeys },
        (file) => add(file, false),
        signal,
      );
    }
    for (const file of deferred.values()) {
      if (admitOptional(file)) files.set(file.path, file);
    }
    if (mode === "bounded" && omitted > 0) {
      const contents = new TextEncoder().encode(
        "部分已授权文件未放入有容量上限的 ResourceFS 快照，其中可选文件先按云盘版本创建时间与历史文件最近附加时间合并从新到旧选取（时间相同按路径排序），再选公开 Skill 文件。\n",
      );
      if (files.has(SNAPSHOT_NOTICE)) throw new Error("ResourceFS 快照路径冲突");
      files.set(SNAPSHOT_NOTICE, {
        path: SNAPSHOT_NOTICE,
        sizeBytes: contents.byteLength,
        digest: sha256(contents),
        load: async () => contents,
      });
    }
    return Object.freeze({
      aliases: Object.freeze([...aliases.values()]),
      files: Object.freeze(
        [...files.values()].sort((left, right) => left.path.localeCompare(right.path)),
      ),
    });
  }

  private async collectSkillFiles(
    input: Parameters<SkillFilesystemSnapshotCatalog["listSnapshotFiles"]>[0],
    add: (file: SnapshotFile) => void,
    signal: AbortSignal,
  ) {
    assertNotAborted(signal);
    const files = await measureResourceOperation("directory", () =>
      this.dependencies.skills.listSnapshotFiles({ ...input, signal }),
    );
    assertNotAborted(signal);
    for (const { segments, file } of files) {
      assertNotAborted(signal);
      const { source, contentDigest, sizeBytes } = file;
      add({
        path: `${RESOURCE_ROOT}/skills/${segments.join("/")}`,
        digest: contentDigest,
        sizeBytes,
        load: async () =>
          source.kind === "inline"
            ? new Uint8Array(source.body)
            : this.dependencies.skillContents.read({
                blobRef: source.blobRef,
                expectedDigest: contentDigest,
                expectedSizeBytes: sizeBytes,
              }),
      });
    }
  }
}

function resourceCommand(sandbox: SandboxHandle, ...args: Parameters<SandboxHandle["command"]>) {
  return measureResourceOperation("command", () => sandbox.command(...args));
}

function sameFile(file: SnapshotFile, other: SnapshotFile | undefined): boolean {
  return file.digest === other?.digest && file.sizeBytes === other.sizeBytes;
}

function retainSnapshot(previous: Snapshot, latest: Snapshot): Snapshot {
  const authorized = new Map(latest.files.map((file) => [file.path, file]));
  const aliases = new Map(latest.aliases.map(({ path, target }) => [path, target]));
  const files = previous.files.filter((file) => sameFile(file, authorized.get(file.path)));
  const targets = new Set(files.map(({ path }) => path));
  return {
    files,
    aliases: previous.aliases.filter(
      ({ path, target }) => aliases.get(path) === target && targets.has(target),
    ),
  };
}

function sameView(snapshot: Snapshot, retained: Snapshot) {
  return (
    snapshot.files.length === retained.files.length &&
    snapshot.aliases.length === retained.aliases.length
  );
}

function stableBlob(file: ResourceFilesystemFile): StableBlobRef {
  return Object.freeze({ kind: "stable" as const, ...file.object });
}

function snapshotView(snapshot: Snapshot, thread: string): SnapshotView {
  const paths = [...snapshot.files, ...snapshot.aliases].map(({ path }) => path);
  const fileSet = new Set(paths);
  const directories = snapshotDirectories(paths, thread).filter((path) => path !== RESOURCE_ROOT);
  if (fileSet.size !== paths.length || directories.some((path) => fileSet.has(path))) {
    throw new Error("ResourceFS 快照路径冲突");
  }
  for (const path of directories) assertSnapshotPath(path);
  const indices = new Map(snapshot.files.map((file, index) => [file.path, index]));
  const relative = (path: string) => path.slice(RESOURCE_ROOT.length + 1);
  return {
    files: snapshot.files.map(({ path, sizeBytes, digest }) => [relative(path), sizeBytes, digest]),
    aliases: snapshot.aliases.map(({ path, target }) => {
      const index = indices.get(target);
      if (index === undefined) throw new Error("ResourceFS 快照别名缺少目标");
      return [relative(path), index];
    }),
    dirs: directories.map(relative),
    thread,
  };
}

function parseProbe(stdout: string, count: number) {
  const result = /^view:([01]):([01]*)\n?$/u.exec(stdout);
  if (result === null) return undefined;
  const [, state, bits] = result;
  if (bits === undefined || bits.length !== count || (state === "1" && bits.includes("0"))) {
    return undefined;
  }
  const keep: number[] = [];
  for (let index = 0; index < count; index++) if (bits[index] === "1") keep.push(index);
  return { current: state === "1", keep };
}

function planBatches(
  files: readonly SnapshotFile[],
  keep: ReadonlySet<number>,
  smallFileBytes: number,
  packBytes: number,
): readonly (readonly number[])[] {
  const batches: number[][] = [];
  let small: number[] = [];
  let bytes = 0;
  for (const [index, file] of files.entries()) {
    if (keep.has(index)) continue;
    if (file.sizeBytes > smallFileBytes || file.sizeBytes > packBytes) {
      batches.push([index]);
      continue;
    }
    if (bytes + file.sizeBytes > packBytes || small.length === DEFAULT_MAX_FILES) {
      batches.push(small);
      small = [];
      bytes = 0;
    }
    small.push(index);
    bytes += file.sizeBytes;
  }
  if (small.length > 0) batches.push(small);
  return batches;
}

async function loadCheckedFile(file: SnapshotFile, signal: AbortSignal): Promise<Uint8Array> {
  assertNotAborted(signal);
  const bytes = await measureResourceOperation("read", () => file.load());
  if (bytes.byteLength !== file.sizeBytes || sha256(bytes) !== file.digest) {
    throw new Error("ResourceFS 快照摘要或大小不匹配");
  }
  return bytes;
}

async function loadBatch(files: readonly SnapshotFile[], signal: AbortSignal): Promise<Uint8Array> {
  const first = files[0];
  if (first === undefined) throw new Error("ResourceFS 快照分组为空");
  if (files.length === 1) return await loadCheckedFile(first, signal);
  const output = Buffer.allocUnsafe(files.reduce((total, file) => total + file.sizeBytes, 0));
  let index = 0;
  // 云盘和历史路径可指向同一稳定对象。只在本包内共享已校验正文，每个路径仍独立展开。
  const reads = new Map<string, Promise<Uint8Array>>();
  let offset = 0;
  let failure: { readonly error: unknown } | undefined;
  const load = async () => {
    for (
      let file = files[index++];
      file !== undefined && failure === undefined;
      file = files[index++]
    ) {
      const start = offset;
      offset += file.sizeBytes;
      try {
        assertNotAborted(signal);
        const key =
          file.resource &&
          canonicalJson([file.resource.path, file.sizeBytes, file.resource.object]);
        let bytes = key === undefined ? undefined : reads.get(key);
        if (!bytes) {
          bytes = loadCheckedFile(file, signal);
          if (key !== undefined) reads.set(key, bytes);
        }
        output.set(await bytes, start);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  // 每个 2 MiB 包最多并行读取 8 个对象。所有活跃包和大文件共享 Worker 写入额度。
  await Promise.all(Array.from({ length: Math.min(files.length, 8) }, () => load()));
  if (failure !== undefined) throw failure.error;
  return output;
}

function snapshotDirectories(paths: readonly string[], threadId: string): readonly string[] {
  if (threadId.length === 0 || threadId.includes("/") || CONTROL_CHARACTER.test(threadId)) {
    throw new Error("ResourceFS Thread ID 无效");
  }
  const directories = new Set<string>([
    RESOURCE_ROOT,
    `${RESOURCE_ROOT}/history`,
    `${RESOURCE_ROOT}/.thread-files`,
    `${RESOURCE_ROOT}/.thread-files/${threadId}`,
    `${RESOURCE_ROOT}/.thread-files/${threadId}/files`,
    `${RESOURCE_ROOT}/skills`,
  ]);
  for (const path of paths) {
    const segments = path.split("/").slice(1, -1);
    let current = "";
    for (const segment of segments) {
      current += `/${segment}`;
      directories.add(current);
    }
  }
  return Object.freeze(
    [...directories].sort((left, right) => left.length - right.length || left.localeCompare(right)),
  );
}

interface ChunkWrite {
  readonly path: string;
  readonly body: Uint8Array;
}

/** 返回逐级缩小的候选分块大小；档位数量固定，保证单个文件最坏等待时间有上界。 */
function chunkLevels(start: number): readonly number[] {
  const levels: number[] = [];
  for (
    let size = Math.floor(start);
    size >= 1 && levels.length < CHUNK_LEVEL_COUNT;
    size = Math.floor(size / CHUNK_LEVEL_DIVISOR)
  )
    levels.push(size);
  return levels;
}

function planChunkWrites(
  path: string,
  body: Uint8Array,
  chunkBytes: number,
): readonly ChunkWrite[] {
  if (chunkBytes >= body.byteLength) return [{ path, body }];
  const writes: ChunkWrite[] = [];
  for (let offset = 0, index = 0; offset < body.byteLength; offset += chunkBytes, index += 1) {
    writes.push({
      path: `${path}.hooxpart-${index}`,
      body: body.subarray(offset, Math.min(offset + chunkBytes, body.byteLength)),
    });
  }
  return writes;
}

function assertSnapshotPath(path: string): void {
  if (
    !path.startsWith(`${RESOURCE_ROOT}/`) ||
    path.length > 4_096 ||
    Buffer.byteLength(path, "utf8") > 4_096 ||
    CONTROL_CHARACTER.test(path)
  ) {
    throw new Error("ResourceFS 快照路径无效");
  }
  const segments = path.slice(1).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error("ResourceFS 快照路径无效");
  }
}

function positiveLimit(value: number | undefined, fallback: number, name: string): number {
  const actual = value ?? fallback;
  if (!Number.isSafeInteger(actual) || actual < 1) throw new TypeError(`ResourceFS ${name}无效`);
  return actual;
}

function sha256(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new Error("ResourceFS 快照已取消");
}
