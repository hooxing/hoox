import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type BlobCommitSnapshot, transitionBlobCommit } from "./blob-commit-protocol.js";
import {
  BlobStoreError,
  type BlobStore,
  type PromotionAuthorizationRef,
  type PromotionExecutionClaim,
  type StableBlobGcPort,
  type StableBlobLifecycleAllocation,
  type StableBlobPromotionAuthorization,
  type StableBlobPromotionAuthorizationPort,
  type StableBlobRef,
  type StagedBlobRef,
} from "./blob-store.js";
import {
  DurableResourceBlobWriter,
  type PersistResourceBlobResult,
  type ResourceBlobCommitRepository,
  resourceBlobOperationId,
} from "./resource-blob-persistence-adapter.js";
import { S3BlobStore, type S3ObjectClient, type S3ObjectMetadata } from "./s3-blob-store.js";

const persisted: PersistResourceBlobResult = {
  referenceId: "reference-delivery-cleanup",
  blob: {
    kind: "stable",
    tenantId: "tenant-delivery-cleanup",
    purpose: "resource",
    sha256: "a".repeat(64),
    size: 3,
    mediaType: "application/pdf",
    incarnationId: "00000000-0000-4000-8000-000000000088",
    physicalObjectKey: "agent-runtime/stable/resource/delivery-cleanup",
  },
};

describe("DurableResourceBlobWriter abandon", () => {
  it("先持久化 released，再以同一物理身份触发 stable GC", async () => {
    const events: string[] = [];
    const writer = createWriter(
      {
        releaseUnattachedResourceReference: async (input) => {
          events.push(`release:${input.referenceId}:${input.blob.physicalObjectKey}`);
          return "released";
        },
      },
      {
        collectIfUnreachable: async (_scope, blob) => {
          events.push(`gc:${blob.physicalObjectKey}`);
          return "deleted";
        },
      },
    );

    await expect(writer.abandon({ tenantId: persisted.blob.tenantId, persisted })).resolves.toBe(
      "released",
    );
    expect(events).toEqual([
      `release:${persisted.referenceId}:${persisted.blob.physicalObjectKey}`,
      `gc:${persisted.blob.physicalObjectKey}`,
    ]);
  });

  it("COMMIT 实际成功、规范引用已存在时不触发 GC", async () => {
    let gcCalls = 0;
    const writer = createWriter(
      { releaseUnattachedResourceReference: async () => "still_referenced" },
      {
        collectIfUnreachable: async () => {
          gcCalls += 1;
          return "deleted";
        },
      },
    );

    await expect(writer.abandon({ tenantId: persisted.blob.tenantId, persisted })).resolves.toBe(
      "still_referenced",
    );
    expect(gcCalls).toBe(0);
  });

  it("远端 GC 失败时 release 已先成为可恢复的持久事实", async () => {
    let released = false;
    const writer = createWriter(
      {
        releaseUnattachedResourceReference: async () => {
          released = true;
          return "released";
        },
      },
      { collectIfUnreachable: async () => Promise.reject(new Error("S3_UNAVAILABLE")) },
    );

    await expect(writer.abandon({ tenantId: persisted.blob.tenantId, persisted })).rejects.toThrow(
      "S3_UNAVAILABLE",
    );
    expect(released).toBe(true);
  });

  it("周期恢复会重新领取 released anchor，并在后续 GC 可用时收敛", async () => {
    let gcCalls = 0;
    const writer = createWriter(
      {
        releaseUnattachedResourceReference: async () => "released",
        claimPendingResourceBlobCleanup: async () => [persisted],
      },
      {
        collectIfUnreachable: async () => {
          gcCalls += 1;
          if (gcCalls === 1) throw new Error("S3_UNAVAILABLE");
          return "deleted";
        },
      },
    );

    await expect(writer.abandon({ tenantId: persisted.blob.tenantId, persisted })).rejects.toThrow(
      "S3_UNAVAILABLE",
    );
    await expect(writer.recoverPending({ tenantId: persisted.blob.tenantId })).resolves.toEqual({
      claimed: 1,
      converged: 1,
    });
    expect(gcCalls).toBe(2);
  });
});

describe("DurableResourceBlobWriter persist 协议级请求次数与顺序", () => {
  it("常规交付跳过重复 stable HEAD 与冗余 load，并保持并行 promote HEAD 与完整摘要校验", async () => {
    const harness = createProtocolPersistHarness();
    const body = new TextEncoder().encode("deliverable-body");
    const sha256 = createHash("sha256").update(body).digest("hex");

    const result = await harness.writer.persist({
      tenantId: "tenant_deliver",
      idempotencyKey: "call-1",
      body,
      sha256,
      mediaType: "text/plain; charset=utf-8",
    });

    expect(result.blob.sha256).toBe(sha256);
    expect(result.blob.size).toBe(body.byteLength);
    expect(harness.maxConcurrentHeads).toBe(2);
    // 1. HEAD staging -> 2. PUT staging -> 3. HEAD staging (assertWritten)
    // -> 4+5. 并行 HEAD staging + HEAD stable (promote) -> 6. COPY -> 7. HEAD stable (assertWritten)
    // -> (跳过 stable_object_ready 重复 HEAD) -> 8. DELETE staging
    expect(harness.s3Events).toEqual([
      "head:staging",
      "put:staging",
      "head:staging",
      "head:staging",
      "head:stable",
      "copy:staging->stable",
      "head:stable",
      "delete:staging",
    ]);
    // 首次 persist 只在开头 load 一次；create 与 startPromotion 成功后不再冗余 load。
    expect(harness.repoEvents.filter((event) => event === "load")).toHaveLength(1);
    expect(harness.repoEvents).toEqual([
      "load",
      "create",
      "cas:staged",
      "cas:reference_commit_pending",
      "commitStagedReference",
      "cas:reference_committed",
      "reserve",
      "cas:allocation_reserved",
      "startPromotion",
      "claimPromotionExecution",
      "resolveAuthorizedForCopy",
      "markPromotionCopyIssued",
      "completePromotionExecution",
      "cas:stable_object_ready",
      "markReferenceStable",
      "cas:stable",
      "cas:cleanup_pending",
      "cas:completed",
    ]);
  });

  it("崩溃恢复进入 stable_object_ready 时仍执行显式 HEAD 校验", async () => {
    const harness = createProtocolPersistHarness();
    const body = new TextEncoder().encode("recovered-body");
    const sha256 = createHash("sha256").update(body).digest("hex");
    const operationId = resourceBlobOperationId("tenant_deliver", "call-recover");
    const staged: StagedBlobRef = {
      kind: "staging",
      tenantId: "tenant_deliver",
      purpose: "resource",
      uploadId: operationId,
      sha256,
      size: body.byteLength,
      mediaType: "text/plain; charset=utf-8",
    };
    const incarnationId = "00000000-0000-4000-8000-000000000001";
    const physicalObjectKey = `test/stable/tenant_deliver/resource/sha256/${sha256}/incarnations/${incarnationId}`;
    const stable: StableBlobRef = {
      kind: "stable",
      tenantId: "tenant_deliver",
      purpose: "resource",
      sha256,
      size: body.byteLength,
      mediaType: "text/plain; charset=utf-8",
      incarnationId,
      physicalObjectKey,
    };
    harness.seedObject(physicalObjectKey, body, "text/plain; charset=utf-8", sha256);
    harness.seedObject(
      `test/tenants/tenant_deliver/staging/resource/${operationId}`,
      body,
      "text/plain; charset=utf-8",
      sha256,
    );
    harness.seedSnapshot({
      operationId,
      scope: { tenantId: "tenant_deliver" },
      status: "stable_object_ready",
      version: 6,
      staged,
      stable,
      referenceId: "ref-recover",
      allocation: {
        tenantId: "tenant_deliver",
        purpose: "resource",
        sha256,
        size: body.byteLength,
        incarnationId,
        physicalObjectKey,
        lifecycleId: "10000000-0000-4000-8000-000000000001",
        allocationId: "20000000-0000-4000-8000-000000000001",
        generation: 1,
        mode: "active_reuse",
      },
      expectedPurpose: "resource",
      expectedSha256: sha256,
      expectedSize: body.byteLength,
    });

    await harness.writer.persist({
      tenantId: "tenant_deliver",
      idempotencyKey: "call-recover",
      body,
      sha256,
      mediaType: "text/plain; charset=utf-8",
    });

    expect(harness.s3Events).toEqual(["head:stable", "delete:staging"]);
  });

  it("非 S3BlobStore 返回的普通 StableBlobRef 不跳过 stable_object_ready 的显式 HEAD 校验", async () => {
    const harness = createProtocolPersistHarness();
    const body = new TextEncoder().encode("custom-store");
    const sha256 = createHash("sha256").update(body).digest("hex");
    let customHeadCalls = 0;
    const customStore: BlobStore = {
      putStaging: async (input) => ({
        kind: "staging",
        tenantId: input.scope.tenantId,
        purpose: input.purpose,
        uploadId: input.uploadId,
        sha256,
        size: input.body.byteLength,
        mediaType: input.mediaType,
      }),
      promote: async (_scope, staged) => ({
        kind: "stable",
        tenantId: staged.tenantId,
        purpose: staged.purpose,
        sha256: staged.sha256,
        size: staged.size,
        mediaType: staged.mediaType,
        incarnationId: "00000000-0000-4000-8000-000000000001",
        physicalObjectKey: `test/stable/${staged.tenantId}/resource/sha256/${staged.sha256}/incarnations/00000000-0000-4000-8000-000000000001`,
      }),
      head: async (_scope, blob) => {
        customHeadCalls += 1;
        return { blob };
      },
      read: async function* () {},
      getBytes: async () => body,
      deleteStaging: async () => undefined,
      presignDownload: async () => "https://example.invalid/download",
    };
    const writer = new DurableResourceBlobWriter(harness.repository, customStore, 1024);

    await writer.persist({
      tenantId: "tenant_deliver",
      idempotencyKey: "call-custom",
      body,
      sha256,
      mediaType: "text/plain; charset=utf-8",
    });

    expect(customHeadCalls).toBe(1);
  });
});

function createProtocolPersistHarness() {
  const s3Events: string[] = [];
  const repoEvents: string[] = [];
  const objects = new Map<
    string,
    { readonly body: Uint8Array; readonly metadata: S3ObjectMetadata }
  >();
  const snapshots = new Map<string, BlobCommitSnapshot>();
  let inFlightHeads = 0;
  let maxConcurrentHeads = 0;
  let releaseBarrier: (() => void) | undefined;
  let barrierPromise: Promise<void> | undefined;
  let promotePhase = false;
  let currentAuthorization: StableBlobPromotionAuthorization | undefined;
  let currentExecution: PromotionExecutionClaim | undefined;

  const classifyKey = (key: string) => (key.includes("/staging/") ? "staging" : "stable");

  const client: S3ObjectClient = {
    put: async (input) => {
      s3Events.push(`put:${classifyKey(input.key)}`);
      if (objects.has(input.key)) {
        throw new BlobStoreError("BLOB_PRECONDITION_FAILED", "exists");
      }
      objects.set(input.key, {
        body: input.body.slice(),
        metadata: {
          size: input.descriptor.size,
          mediaType: input.descriptor.mediaType,
          sha256: input.descriptor.sha256,
          etag: "etag-1",
        },
      });
    },
    head: async (key) => {
      s3Events.push(`head:${classifyKey(key)}`);
      if (promotePhase) {
        inFlightHeads += 1;
        maxConcurrentHeads = Math.max(maxConcurrentHeads, inFlightHeads);
        if (inFlightHeads === 2) releaseBarrier?.();
        try {
          if (inFlightHeads === 1) {
            barrierPromise = new Promise<void>((resolve) => {
              releaseBarrier = resolve;
            });
            await Promise.race([
              barrierPromise,
              new Promise<void>((resolve) => setTimeout(resolve, 25)),
            ]);
          }
          return objects.get(key)?.metadata;
        } finally {
          inFlightHeads -= 1;
        }
      }
      return objects.get(key)?.metadata;
    },
    get: async () => undefined,
    copy: async (input) => {
      promotePhase = false;
      s3Events.push(`copy:${classifyKey(input.sourceKey)}->${classifyKey(input.destinationKey)}`);
      const source = objects.get(input.sourceKey);
      if (source === undefined) throw new BlobStoreError("BLOB_NOT_FOUND", "missing source");
      objects.set(input.destinationKey, source);
    },
    delete: async (key) => {
      s3Events.push(`delete:${classifyKey(key)}`);
      objects.delete(key);
    },
    presignGet: async () => "https://example.invalid/download",
  };

  const authorizations: StableBlobPromotionAuthorizationPort = {
    claimPromotionExecution: async (input) => {
      repoEvents.push("claimPromotionExecution");
      if (currentAuthorization === undefined) return { status: "not_found" };
      promotePhase = true;
      currentExecution = {
        tenantId: input.scope.tenantId,
        operationId: input.authorization.operationId,
        authorizationId: input.authorization.authorizationId,
        executionId: "40000000-0000-4000-8000-000000000001",
        attemptId: input.attemptId,
        generation: 1,
        phase: "claimed",
        incarnationId: currentAuthorization.incarnationId,
        physicalObjectKey: currentAuthorization.physicalObjectKey,
      };
      return { status: "copy_allowed", execution: currentExecution };
    },
    resolveAuthorizedForCopy: async () => {
      repoEvents.push("resolveAuthorizedForCopy");
      if (currentAuthorization === undefined) return { status: "not_found" };
      return { status: "authorized", authorization: currentAuthorization };
    },
    markPromotionCopyIssued: async () => {
      repoEvents.push("markPromotionCopyIssued");
      if (currentExecution === undefined) return { status: "claim_lost" };
      currentExecution = { ...currentExecution, phase: "executing" };
      return { status: "marked", execution: currentExecution };
    },
    completePromotionExecution: async () => {
      repoEvents.push("completePromotionExecution");
      promotePhase = false;
    },
  };

  const store = new S3BlobStore(client, authorizations, {
    bucket: "test-bucket",
    prefix: "test",
    maxBlobSizeBytes: 1024,
  });

  const repository: ResourceBlobCommitRepository = {
    load: async (scope, operationId) => {
      repoEvents.push("load");
      return snapshots.get(`${scope.tenantId}/${operationId}`);
    },
    create: async (snapshot) => {
      repoEvents.push("create");
      const key = `${snapshot.scope.tenantId}/${snapshot.operationId}`;
      if (snapshots.has(key)) throw new Error("DUPLICATE");
      snapshots.set(key, snapshot);
    },
    compareAndSet: async (input) => {
      repoEvents.push(`cas:${input.next.status}`);
      const key = `${input.scope.tenantId}/${input.operationId}`;
      const current = snapshots.get(key);
      if (current === undefined || current.version !== input.expectedVersion) return false;
      snapshots.set(key, input.next);
      return true;
    },
    commitStagedReference: async () => {
      repoEvents.push("commitStagedReference");
      return { referenceId: "ref-1" };
    },
    resolveReferenceCommit: async () => ({ status: "committed", referenceId: "ref-1" }),
    reserve: async (input) => {
      repoEvents.push("reserve");
      const incarnationId = "00000000-0000-4000-8000-000000000001";
      const allocation: StableBlobLifecycleAllocation = {
        tenantId: input.scope.tenantId,
        purpose: input.staged.purpose,
        sha256: input.staged.sha256,
        size: input.staged.size,
        incarnationId,
        physicalObjectKey: `test/stable/${input.scope.tenantId}/${input.staged.purpose}/sha256/${input.staged.sha256}/incarnations/${incarnationId}`,
        lifecycleId: "10000000-0000-4000-8000-000000000001",
        allocationId: "20000000-0000-4000-8000-000000000001",
        generation: 1,
        mode: "active_reuse",
      };
      return allocation;
    },
    startPromotion: async (input) => {
      repoEvents.push("startPromotion");
      const key = `${input.scope.tenantId}/${input.operationId}`;
      const current = snapshots.get(key);
      if (
        current?.status !== "allocation_reserved" ||
        current.version !== input.expectedSnapshotVersion ||
        current.allocation === undefined ||
        current.staged === undefined ||
        current.referenceId === undefined
      ) {
        return { status: "version_conflict" };
      }
      const authorizationId = "30000000-0000-4000-8000-000000000001";
      const ref: PromotionAuthorizationRef = {
        tenantId: input.scope.tenantId,
        operationId: input.operationId,
        authorizationId,
      };
      currentAuthorization = {
        ...current.allocation,
        authorizationId,
        operationId: input.operationId,
        referenceId: current.referenceId,
        stagingUploadId: current.staged.uploadId,
        stagingObjectKey: `test/tenants/${input.scope.tenantId}/staging/${current.staged.purpose}/${current.staged.uploadId}`,
      };
      const next = transitionBlobCommit(current, { type: "promotion_started", authorization: ref });
      snapshots.set(key, next);
      return { status: "started", authorization: ref, snapshotVersion: next.version };
    },
    provePromotionNotCopied: async () => ({ status: "invalid_state" }),
    markReferenceStable: async () => {
      repoEvents.push("markReferenceStable");
      return "marked";
    },
    resolveStableMark: async () => "marked",
    resolveLifecycle: async () => ({ status: "active" }),
    releaseUnattachedResourceReference: async () => "released",
    claimPendingResourceBlobCleanup: async () => [],
  };

  const writer = new DurableResourceBlobWriter(repository, store, 1024);
  return {
    writer,
    repository,
    s3Events,
    repoEvents,
    get maxConcurrentHeads() {
      return maxConcurrentHeads;
    },
    seedSnapshot: (snapshot: BlobCommitSnapshot) => {
      snapshots.set(`${snapshot.scope.tenantId}/${snapshot.operationId}`, snapshot);
    },
    seedObject: (key: string, body: Uint8Array, mediaType: string, sha256: string) => {
      objects.set(key, {
        body: body.slice(),
        metadata: { size: body.byteLength, mediaType, sha256, etag: "etag-seed" },
      });
    },
  };
}

function createWriter(
  repository: Pick<ResourceBlobCommitRepository, "releaseUnattachedResourceReference"> &
    Partial<Pick<ResourceBlobCommitRepository, "claimPendingResourceBlobCleanup">>,
  gc: StableBlobGcPort,
): DurableResourceBlobWriter {
  return new DurableResourceBlobWriter(
    {
      claimPendingResourceBlobCleanup: async () => [],
      ...repository,
    } as ResourceBlobCommitRepository,
    {} as BlobStore,
    1024,
    gc,
  );
}
