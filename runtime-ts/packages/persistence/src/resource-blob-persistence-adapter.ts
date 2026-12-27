import { createHash } from "node:crypto";
import { evaluationUploadBlobKeyPrefix } from "@hoox/resource";
import {
  type BlobCommitSnapshot,
  type BlobCommitStatePort,
  type BlobReferenceCommitPort,
  transitionBlobCommit,
} from "./blob-commit-protocol.js";
import type {
  BlobStore,
  StableBlobGcClaimPort,
  StableBlobGcPort,
  StableBlobLifecycleAllocationPort,
  StableBlobRef,
  StagedBlobRef,
  TenantBlobScope,
  PutStagingBlobInput,
} from "./blob-store.js";
import { isHeadVerifiedPromotedStable } from "./s3-blob-store.js";

export type ResourceBlobCommitRepository = BlobCommitStatePort &
  BlobReferenceCommitPort &
  StableBlobLifecycleAllocationPort &
  Pick<StableBlobGcClaimPort, "resolveLifecycle"> & {
    claimEvaluationStagingUpload?(scope: TenantBlobScope, operationId: string): Promise<boolean>;
    markEvaluationStagingRejected?(scope: TenantBlobScope, operationId: string): Promise<void>;
    abandonEvaluationStagingUpload?(
      snapshot: BlobCommitSnapshot,
      uploadState: EvaluationStagingPendingUploadState,
    ): Promise<void>;
    releaseUnattachedResourceReference(input: {
      readonly scope: { readonly tenantId: string };
      readonly referenceId: string;
      readonly blob: StableBlobRef & { readonly purpose: "resource" };
    }): Promise<"released" | "still_referenced">;
    claimPendingResourceBlobCleanup(input: {
      readonly scope: { readonly tenantId: string };
      readonly limit: number;
      readonly orphanGraceSeconds: number;
    }): Promise<readonly PersistResourceBlobResult[]>;
  };

export type EvaluationStagingPendingUploadState = "not_admitted" | "admitted" | "rejected";
export type EvaluationStagingUploadState =
  | EvaluationStagingPendingUploadState
  | "confirmed"
  | "fenced";

export interface EvaluationStagingObjectStore {
  putEvaluationStaging(input: PutStagingBlobInput): Promise<StagedBlobRef | "rejected">;
  fenceEvaluationStaging(scope: TenantBlobScope, staged: StagedBlobRef): Promise<void>;
}

export interface PersistResourceBlobResult {
  readonly referenceId: string;
  readonly blob: StableBlobRef & { readonly purpose: "resource" };
}

export const evaluationBlobOperationPrefix = "deliver-eval-";

export function resourceBlobOperationId(tenantId: string, idempotencyKey: string): string {
  const prefix = idempotencyKey.startsWith(evaluationUploadBlobKeyPrefix)
    ? evaluationBlobOperationPrefix
    : "deliver-";
  return `${prefix}${createHash("sha256").update(`${tenantId}\0${idempotencyKey}`, "utf8").digest("hex")}`;
}

/** 为 deliver_file 持久化 resource-purpose 字节；每一步都可从 PG snapshot 幂等恢复。 */
export class DurableResourceBlobWriter {
  constructor(
    private readonly repository: ResourceBlobCommitRepository,
    private readonly blobs: BlobStore,
    private readonly maxBytes: number,
    private readonly gc?: StableBlobGcPort,
    private readonly evaluationStaging?: EvaluationStagingObjectStore,
  ) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
      throw new TypeError("Resource Blob 配额无效");
  }

  async abandon(input: {
    readonly tenantId: string;
    readonly persisted: PersistResourceBlobResult;
  }): Promise<"released" | "still_referenced"> {
    const scope = { tenantId: input.tenantId };
    const released = await this.repository.releaseUnattachedResourceReference({
      scope,
      referenceId: input.persisted.referenceId,
      blob: input.persisted.blob,
    });
    if (released === "released" && this.gc !== undefined) {
      // reference 已持久化为 released；远端 DELETE 即使失败，也可由同一物理身份安全重试。
      await this.gc.collectIfUnreachable(scope, input.persisted.blob);
    }
    return released;
  }

  /**
   * Worker 周期恢复：released 引用会持续重试 GC；超过 grace 且始终未形成规范绑定的
   * deliver-* stable 引用也会先原子转为 released，覆盖进程在 abandon 前退出的窗口。
   */
  async recoverPending(input: {
    readonly tenantId: string;
    readonly limit?: number;
    readonly orphanGraceSeconds?: number;
  }): Promise<{ readonly claimed: number; readonly converged: number }> {
    if (this.gc === undefined) throw new Error("RESOURCE_BLOB_GC_UNAVAILABLE");
    const limit = input.limit ?? 16;
    const orphanGraceSeconds = input.orphanGraceSeconds ?? 300;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) {
      throw new TypeError("Resource Blob cleanup limit 无效");
    }
    if (
      !Number.isSafeInteger(orphanGraceSeconds) ||
      orphanGraceSeconds < 1 ||
      orphanGraceSeconds > 86_400
    ) {
      throw new TypeError("Resource Blob cleanup grace 无效");
    }
    const scope = { tenantId: input.tenantId };
    const pending = await this.repository.claimPendingResourceBlobCleanup({
      scope,
      limit,
      orphanGraceSeconds,
    });
    let converged = 0;
    for (const item of pending) {
      try {
        const outcome = await this.gc.collectIfUnreachable(scope, item.blob);
        if (outcome === "deleted" || outcome === "still_referenced") converged += 1;
      } catch {
        // exact reference 已是 released；保留 durable anchor，下一次 poll 继续同一物理身份。
      }
    }
    return { claimed: pending.length, converged };
  }

  async persist(input: {
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly body: Uint8Array;
    readonly sha256: string;
    readonly mediaType: string;
  }): Promise<PersistResourceBlobResult> {
    if (!(input.body instanceof Uint8Array) || input.body.byteLength > this.maxBytes) {
      throw new Error("RESOURCE_BLOB_LIMIT_EXCEEDED");
    }
    const actual = createHash("sha256").update(input.body).digest("hex");
    if (actual !== input.sha256) throw new Error("RESOURCE_BLOB_INTEGRITY_MISMATCH");
    const operationId = resourceBlobOperationId(input.tenantId, input.idempotencyKey);
    const scope = { tenantId: input.tenantId };
    let snapshot = await this.repository.load(scope, operationId);
    if (snapshot === undefined) {
      const initial: BlobCommitSnapshot = {
        operationId,
        scope,
        status: "upload_pending",
        version: 0,
        expectedPurpose: "resource",
        expectedSha256: input.sha256,
        expectedSize: input.body.byteLength,
      };
      try {
        await this.repository.create(initial);
        snapshot = initial;
      } catch {
        snapshot = await this.repository.load(scope, operationId);
      }
    }
    if (snapshot === undefined) throw new Error("RESOURCE_BLOB_STATE_UNAVAILABLE");
    let verifiedPromotedStable: StableBlobRef | undefined;
    for (let step = 0; step < 32; step += 1) {
      if (!matches(snapshot, input)) throw new Error("RESOURCE_BLOB_IDEMPOTENCY_CONFLICT");
      const result = await this.advance(snapshot, input, verifiedPromotedStable);
      if ("result" in result) return result.result;
      snapshot = result.snapshot;
      verifiedPromotedStable = result.verifiedPromotedStable;
    }
    throw new Error("RESOURCE_BLOB_STATE_STALLED");
  }

  async reconcileReleasedEvaluationBlob(
    scope: TenantBlobScope,
    operationId: string,
    uploadState: EvaluationStagingUploadState,
  ): Promise<void> {
    if (!operationId.startsWith(evaluationBlobOperationPrefix)) {
      throw new Error("RESOURCE_BLOB_EVALUATION_OPERATION_REQUIRED");
    }
    let snapshot = await this.repository.load(scope, operationId);
    for (let step = 0; step < 32 && snapshot !== undefined; step += 1) {
      if (snapshot.status === "completed" || snapshot.status === "abandoned") return;
      if (snapshot.status === "upload_pending") {
        if (
          this.repository.abandonEvaluationStagingUpload === undefined ||
          uploadState === "confirmed" ||
          uploadState === "fenced"
        )
          return;
        if (uploadState === "admitted") {
          if (
            this.evaluationStaging === undefined ||
            snapshot.expectedPurpose !== "resource" ||
            snapshot.expectedSha256 === undefined ||
            snapshot.expectedSize === undefined
          )
            return;
          // 可能已发出的条件 PUT 不靠 HEAD 推断静默；围栏写成功后必须保留该键。
          await this.evaluationStaging.fenceEvaluationStaging(scope, {
            kind: "staging",
            tenantId: scope.tenantId,
            purpose: "resource",
            uploadId: operationId,
            sha256: snapshot.expectedSha256,
            size: snapshot.expectedSize,
            mediaType: "application/octet-stream",
          });
        }
        await this.repository.abandonEvaluationStagingUpload(snapshot, uploadState);
        return;
      }
      const result = await this.advance(snapshot);
      if ("result" in result) return;
      snapshot = result.snapshot;
    }
  }

  private async putEvaluationStaging(input: PutStagingBlobInput): Promise<StagedBlobRef> {
    if (
      this.evaluationStaging === undefined ||
      !(await this.repository.claimEvaluationStagingUpload?.(input.scope, input.uploadId))
    )
      throw new Error("RESOURCE_BLOB_EVALUATION_UPLOAD_CLOSED");
    const staged = await this.evaluationStaging.putEvaluationStaging(input);
    if (staged === "rejected") {
      await this.repository.markEvaluationStagingRejected?.(input.scope, input.uploadId);
      throw new Error("RESOURCE_BLOB_EVALUATION_UPLOAD_REJECTED");
    }
    return staged;
  }

  private async advance(
    snapshot: BlobCommitSnapshot,
    upload?: { readonly body: Uint8Array; readonly mediaType: string },
    verifiedPromotedStable?: StableBlobRef,
  ): Promise<
    | {
        readonly snapshot: BlobCommitSnapshot;
        readonly verifiedPromotedStable?: StableBlobRef;
      }
    | { readonly result: PersistResourceBlobResult }
  > {
    const scope = snapshot.scope;
    switch (snapshot.status) {
      case "upload_pending": {
        if (upload === undefined) throw new Error("RESOURCE_BLOB_UPLOAD_UNAVAILABLE");
        const input: PutStagingBlobInput = {
          scope,
          purpose: "resource",
          uploadId: snapshot.operationId,
          body: upload.body,
          mediaType: upload.mediaType,
          ...(snapshot.expectedSha256 === undefined
            ? {}
            : { expectedSha256: snapshot.expectedSha256 }),
          ...(snapshot.expectedSize === undefined ? {} : { expectedSize: snapshot.expectedSize }),
        };
        const staged = snapshot.operationId.startsWith(evaluationBlobOperationPrefix)
          ? await this.putEvaluationStaging(input)
          : await this.blobs.putStaging(input);
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, { type: "stage_verified", staged }),
        );
      }
      case "staged":
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, { type: "reference_commit_started" }),
        );
      case "reference_commit_pending": {
        if (snapshot.staged === undefined) throw new Error("RESOURCE_BLOB_STATE_INVALID");
        try {
          const reference = await this.repository.commitStagedReference({
            operationId: snapshot.operationId,
            scope,
            staged: snapshot.staged,
          });
          return this.next(
            snapshot,
            transitionBlobCommit(snapshot, {
              type: "reference_commit_succeeded",
              referenceId: reference.referenceId,
            }),
          );
        } catch {
          return this.next(
            snapshot,
            transitionBlobCommit(snapshot, { type: "reference_commit_result_unknown" }),
          );
        }
      }
      case "reference_commit_unknown": {
        const resolved = await this.repository.resolveReferenceCommit(scope, snapshot.operationId);
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, {
            type: "reference_commit_resolved",
            committed: resolved.status === "committed",
            ...(resolved.status === "committed" ? { referenceId: resolved.referenceId } : {}),
          }),
        );
      }
      case "reference_committed": {
        if (snapshot.staged === undefined || snapshot.referenceId === undefined) {
          throw new Error("RESOURCE_BLOB_STATE_INVALID");
        }
        const allocation = await this.repository.reserve({
          scope,
          staged: snapshot.staged,
          operationId: snapshot.operationId,
          referenceId: snapshot.referenceId,
        });
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, {
            type: "allocation_reserved",
            allocation,
            stable: {
              kind: "stable",
              tenantId: allocation.tenantId,
              purpose: "resource",
              sha256: allocation.sha256,
              size: allocation.size,
              mediaType: snapshot.staged.mediaType,
              incarnationId: allocation.incarnationId,
              physicalObjectKey: allocation.physicalObjectKey,
            },
          }),
        );
      }
      case "allocation_reserved": {
        if (snapshot.allocation === undefined) throw new Error("RESOURCE_BLOB_STATE_INVALID");
        const started = await this.repository.startPromotion({
          scope,
          operationId: snapshot.operationId,
          expectedSnapshotVersion: snapshot.version,
          allocationId: snapshot.allocation.allocationId,
        });
        if (started.status === "started") {
          const nextSnapshot = transitionBlobCommit(snapshot, {
            type: "promotion_started",
            authorization: started.authorization,
          });
          if (nextSnapshot.version === started.snapshotVersion) {
            return { snapshot: nextSnapshot };
          }
        }
        const reloaded = await this.repository.load(scope, snapshot.operationId);
        if (reloaded === undefined) throw new Error("RESOURCE_BLOB_STATE_UNAVAILABLE");
        return { snapshot: reloaded };
      }
      case "promotion_started": {
        if (snapshot.staged === undefined || snapshot.promotionAuthorization === undefined) {
          throw new Error("RESOURCE_BLOB_STATE_INVALID");
        }
        const stable = await this.blobs.promote(
          scope,
          snapshot.staged,
          snapshot.promotionAuthorization,
        );
        const desired = transitionBlobCommit(snapshot, { type: "promotion_succeeded", stable });
        const advanced = await this.next(snapshot, desired);
        return {
          snapshot: advanced.snapshot,
          ...(advanced.committed && isHeadVerifiedPromotedStable(stable)
            ? { verifiedPromotedStable: stable }
            : {}),
        };
      }
      case "stable_object_ready": {
        if (snapshot.stable === undefined || snapshot.referenceId === undefined) {
          throw new Error("RESOURCE_BLOB_STATE_INVALID");
        }
        // S3BlobStore.promote 在返回前已对同一物理对象完成 HEAD 大小与 SHA-256 校验；
        // 仅在同一次 persist 循环紧接其后的这一步免去重复 HEAD，恢复与 GC 阻塞重试仍显式 HEAD。
        const skipDuplicateHead =
          verifiedPromotedStable !== undefined &&
          isHeadVerifiedPromotedStable(verifiedPromotedStable) &&
          sameStableTarget(verifiedPromotedStable, snapshot.stable);
        if (!skipDuplicateHead && (await this.blobs.head(scope, snapshot.stable)) === undefined) {
          throw new Error("RESOURCE_BLOB_HEAD_UNAVAILABLE");
        }
        const marked = await this.repository.markReferenceStable({
          operationId: snapshot.operationId,
          scope,
          referenceId: snapshot.referenceId,
          stable: snapshot.stable,
        });
        return this.next(
          snapshot,
          transitionBlobCommit(
            snapshot,
            marked === "marked"
              ? { type: "stable_mark_succeeded" }
              : { type: "stable_mark_gc_blocked" },
          ),
        );
      }
      case "stable_mark_unknown": {
        const status = await this.repository.resolveStableMark(scope, snapshot.operationId);
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, { type: "stable_mark_resolved", status }),
        );
      }
      case "stable_mark_gc_blocked": {
        if (snapshot.stable === undefined) throw new Error("RESOURCE_BLOB_STATE_INVALID");
        const lifecycle = await this.repository.resolveLifecycle({ scope, blob: snapshot.stable });
        if (lifecycle.status !== "active") throw new Error("RESOURCE_BLOB_GC_IN_PROGRESS");
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, {
            type: "stable_gc_lifecycle_resolved",
            status: "active",
          }),
        );
      }
      case "stable":
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, { type: "cleanup_requested", target: "staging" }),
        );
      case "cleanup_pending": {
        if (snapshot.staged === undefined) throw new Error("RESOURCE_BLOB_STATE_INVALID");
        await this.blobs.deleteStaging(scope, snapshot.staged);
        return this.next(
          snapshot,
          transitionBlobCommit(snapshot, { type: "cleanup_succeeded", target: "staging" }),
        );
      }
      case "completed": {
        const stable = snapshot.stable;
        if (
          stable === undefined ||
          stable.purpose !== "resource" ||
          snapshot.referenceId === undefined
        ) {
          throw new Error("RESOURCE_BLOB_STATE_INVALID");
        }
        return {
          result: Object.freeze({
            referenceId: snapshot.referenceId,
            blob: Object.freeze({ ...stable, purpose: "resource" as const }),
          }),
        };
      }
      default:
        throw new Error("RESOURCE_BLOB_STATE_UNAVAILABLE");
    }
  }

  private async next(
    current: BlobCommitSnapshot,
    desired: BlobCommitSnapshot,
  ): Promise<{ readonly snapshot: BlobCommitSnapshot; readonly committed: boolean }> {
    if (
      await this.repository.compareAndSet({
        scope: current.scope,
        operationId: current.operationId,
        expectedVersion: current.version,
        next: desired,
      })
    ) {
      return { snapshot: desired, committed: true };
    }
    return {
      snapshot: (await this.repository.load(current.scope, current.operationId)) ?? current,
      committed: false,
    };
  }
}

function sameStableTarget(left: StableBlobRef, right: StableBlobRef): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.purpose === right.purpose &&
    left.sha256 === right.sha256 &&
    left.size === right.size &&
    left.mediaType === right.mediaType &&
    left.incarnationId === right.incarnationId &&
    left.physicalObjectKey === right.physicalObjectKey
  );
}

function matches(
  snapshot: BlobCommitSnapshot,
  input: { readonly tenantId: string; readonly body: Uint8Array; readonly sha256: string },
): boolean {
  return (
    snapshot.scope.tenantId === input.tenantId &&
    snapshot.expectedPurpose === "resource" &&
    snapshot.expectedSha256 === input.sha256 &&
    snapshot.expectedSize === input.body.byteLength
  );
}
