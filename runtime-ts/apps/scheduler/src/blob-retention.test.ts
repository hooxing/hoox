import { afterEach, describe, expect, it, vi } from "vitest";
import { BlobRetentionPollingLoop } from "./blob-retention.js";

describe("Scheduler Blob 保留轮询", () => {
  afterEach(() => vi.useRealTimers());

  it("继续处理其它键和到期记录，下轮重新领取失败项并恢复待完成命令", async () => {
    vi.useFakeTimers();
    const listTenants = vi.fn(async () => ["tenant-a"]);
    const scrubNext = vi
      .fn<() => Promise<"scrubbed" | "none">>()
      .mockRejectedValueOnce(new Error("S3 unavailable"))
      .mockResolvedValueOnce("scrubbed")
      .mockResolvedValueOnce("none")
      .mockResolvedValueOnce("scrubbed")
      .mockResolvedValue("none");
    const resumePending = vi.fn(async () => 1).mockRejectedValueOnce(new Error("GC unavailable"));
    const hasExpired = vi.fn(async () => false).mockResolvedValueOnce(true);
    const cleanupExpired = vi.fn(async () => ({ outcome: "completed" as const, deletedCount: 1 }));
    const onFailure = vi.fn();
    const loop = new BlobRetentionPollingLoop(
      listTenants,
      { scrubNext },
      { resumePending, hasExpired, cleanupExpired },
      onFailure,
    );
    try {
      await loop.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(scrubNext).toHaveBeenCalledTimes(3);
      expect(onFailure.mock.calls.map(([task]) => task)).toEqual(
        expect.arrayContaining(["tombstone", "wire-resume"]),
      );
      expect(cleanupExpired).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "tenant-a",
          expiresBefore: expect.any(Date),
          batchSize: 100,
        }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(scrubNext).toHaveBeenCalledTimes(5);
      expect(resumePending).toHaveBeenCalledTimes(2);
      expect(cleanupExpired).toHaveBeenCalledOnce();
    } finally {
      await loop.close();
    }
  });

  it("两项任务独立轮询且各自不重叠；关闭等待已领取的清扫", async () => {
    vi.useFakeTimers();
    const listTenants = vi.fn(async () => ["tenant-a", "tenant-b"]);
    const scrub = Promise.withResolvers<"scrubbed">();
    const scrubNext = vi.fn(() => scrub.promise);
    const loop = new BlobRetentionPollingLoop(
      listTenants,
      { scrubNext },
      {
        resumePending: async () => 0,
        hasExpired: async () => false,
        cleanupExpired: async () => ({ outcome: "completed", deletedCount: 0 }),
      },
      vi.fn(),
    );
    await loop.start();
    let closed = false;
    try {
      await vi.advanceTimersByTimeAsync(120_000);
      expect(listTenants).toHaveBeenCalledTimes(3);
      expect(scrubNext).toHaveBeenCalledOnce();
      const close = loop.close().then(() => {
        closed = true;
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(closed).toBe(false);
      scrub.resolve("scrubbed");
      await close;
      expect(scrubNext).toHaveBeenCalledOnce();
    } finally {
      scrub.resolve("scrubbed");
      await loop.close();
    }
  });
});
