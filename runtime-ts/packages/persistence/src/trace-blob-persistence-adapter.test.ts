import { describe, expect, it, vi } from "vitest";
import type { BlobCommitSnapshot } from "./blob-commit-protocol.js";
import { DurableTraceBlobPersistenceAdapter } from "./trace-blob-persistence-adapter.js";

const input = {
  tenantId: "tenant_trace",
  idempotencyKey: "trace-1",
  body: new Uint8Array([1]),
  sha256: "a".repeat(64),
};

describe("轨迹对象登记", () => {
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
