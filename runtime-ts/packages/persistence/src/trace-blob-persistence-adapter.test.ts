import { describe, expect, it, vi } from "vitest";
import type { BlobCommitSnapshot } from "./blob-commit-protocol.js";
import { mapPersistenceError } from "./errors.js";
import { TransactionCommitUnknownError } from "./postgres.js";
import { DurableTraceBlobPersistenceAdapter } from "./trace-blob-persistence-adapter.js";

const input = {
  tenantId: "tenant_trace",
  idempotencyKey: "trace-1",
  body: new Uint8Array([1]),
  sha256: "a".repeat(64),
};

describe("轨迹对象登记", () => {
  it("正文超过对象存储上限时在登记 commit 和上传前直接返回不可重试", async () => {
    const createTraceCommit = vi.fn();
    const putStaging = vi.fn();
    const adapter = new DurableTraceBlobPersistenceAdapter(
      { createTraceCommit } as never,
      { maxBlobSizeBytes: input.body.byteLength - 1, putStaging } as never,
    );
    await expect(adapter.persistTrace(input)).resolves.toEqual({
      outcome: "unavailable",
      retryable: false,
    });
    expect(createTraceCommit).not.toHaveBeenCalled();
    expect(putStaging).not.toHaveBeenCalled();
  });

  it.each(["40P01", "40001", "OUTCOME_UNKNOWN"])(
    "引用提交 %s 时仅明确回滚允许按原键重试，结果未知先查证",
    async (code) => {
      const unknown = code === "OUTCOME_UNKNOWN";
      const error = mapPersistenceError(
        unknown ? new TransactionCommitUnknownError() : { code },
        "提交 staging 引用",
      );
      const commitStagedReference = vi
        .fn()
        .mockRejectedValueOnce(error)
        .mockResolvedValue({ referenceId: "ref" });
      const resolveReferenceCommit = vi
        .fn()
        .mockResolvedValue(
          unknown ? { status: "committed", referenceId: "ref" } : { status: "absent" },
        );
      let snapshot: BlobCommitSnapshot | undefined;
      const repository = {
        async createTraceCommit(initial: BlobCommitSnapshot) {
          if (snapshot) return undefined;
          snapshot = initial;
          return snapshot;
        },
        load: async () => snapshot,
        async compareAndSet({ next }: { next: BlobCommitSnapshot }) {
          snapshot = next;
          return true;
        },
        commitStagedReference,
        resolveReferenceCommit,
        reserve: vi.fn().mockRejectedValue(new Error("停止在引用提交之后")),
      };
      const putStaging = vi.fn().mockResolvedValue({
        kind: "staging",
        tenantId: input.tenantId,
        purpose: "trace",
        uploadId: "upload-1",
        sha256: input.sha256,
        size: input.body.byteLength,
        mediaType: "text/plain",
      });
      const deleteStaging = vi.fn();
      const adapter = new DurableTraceBlobPersistenceAdapter(
        repository as never,
        { putStaging, deleteStaging } as never,
      );
      expect(await adapter.persistTrace(input)).toEqual({ outcome: "unavailable" });
      if (!unknown) {
        expect(snapshot?.status).toBe("reference_commit_pending");
        await adapter.persistTrace(input);
        expect(commitStagedReference.mock.calls[1]).toEqual(commitStagedReference.mock.calls[0]);
      }
      expect(snapshot).toMatchObject({ status: "reference_committed", referenceId: "ref" });
      expect(commitStagedReference).toHaveBeenCalledTimes(unknown ? 1 : 2);
      expect(resolveReferenceCommit).toHaveBeenCalledTimes(unknown ? 1 : 0);
      expect(putStaging).toHaveBeenCalledOnce();
      expect(deleteStaging).not.toHaveBeenCalled();
    },
  );

  it.each([
    { code: "42501" },
    { cause: { code: "28000" } },
    { cause: { $metadata: { httpStatusCode: 403 } } },
  ])("登记遭拒后不再重试或读回", async (reason) => {
    const createTraceCommit = vi.fn().mockRejectedValue(reason);
    const load = vi.fn();
    const adapter = new DurableTraceBlobPersistenceAdapter(
      { createTraceCommit, load } as never,
      {} as never,
    );
    expect(await adapter.persistTrace(input)).toEqual({ outcome: "unavailable", retryable: false });
    expect(load).not.toHaveBeenCalled();
  });

  it("登记成功直接使用数据库返回的快照，上传前不再单独读取", async () => {
    const load = vi.fn();
    const createTraceCommit = vi.fn(async (initial: BlobCommitSnapshot) => initial);
    const putStaging = vi.fn().mockRejectedValue(new Error("停止上传"));
    const adapter = new DurableTraceBlobPersistenceAdapter(
      { createTraceCommit, load } as never,
      { putStaging } as never,
    );
    expect(await adapter.persistTrace(input)).toEqual({ outcome: "unavailable" });
    expect(createTraceCommit).toHaveBeenCalledOnce();
    expect(load).not.toHaveBeenCalled();
    expect(putStaging).toHaveBeenCalledOnce();
  });

  it.each(["conflict", "unknown"])(
    "登记结果为 %s 时按原键读回，摘要冲突不能上传",
    async (outcome) => {
      const createTraceCommit = vi.fn(async (_initial: BlobCommitSnapshot) => {
        if (outcome === "unknown") throw new Error("提交响应丢失");
        return undefined;
      });
      const load = vi.fn(async () => ({
        ...createTraceCommit.mock.calls[0]?.[0],
        expectedSha256: "b".repeat(64),
      }));
      const putStaging = vi.fn();
      const adapter = new DurableTraceBlobPersistenceAdapter(
        { createTraceCommit, load } as never,
        { putStaging } as never,
      );
      expect(await adapter.persistTrace(input)).toEqual({ outcome: "conflict" });
      const initial = createTraceCommit.mock.calls[0]?.[0];
      expect(load).toHaveBeenCalledExactlyOnceWith(
        { tenantId: input.tenantId },
        initial?.operationId,
      );
      expect(putStaging).not.toHaveBeenCalled();
    },
  );
});
