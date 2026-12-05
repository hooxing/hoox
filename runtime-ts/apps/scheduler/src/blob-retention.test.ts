import { createServer } from "node:http";
import { createS3RetiredBlobTombstoneScrubber } from "@hoox/persistence/blob";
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
    const recordSuccess = vi.fn(async (_job: string) => undefined);
    const loop = new BlobRetentionPollingLoop(
      listTenants,
      { scrubNext },
      { resumePending, hasExpired, cleanupExpired },
      recordSuccess,
      onFailure,
    );
    try {
      loop.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(scrubNext).toHaveBeenCalledTimes(3);
      expect(recordSuccess).not.toHaveBeenCalled();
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
      expect(recordSuccess.mock.calls).toEqual(expect.arrayContaining([["tombstone"], ["wire"]]));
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
      async () => undefined,
      vi.fn(),
    );
    loop.start();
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

  it("目录查询失败不视为空队列成功，且两个任务下轮仍可运行", async () => {
    vi.useFakeTimers();
    const recordSuccess = vi.fn(async (_job: string) => undefined);
    const listTenants = vi.fn(async () => []).mockRejectedValueOnce(new Error("数据库超时"));
    const onFailure = vi.fn();
    const loop = new BlobRetentionPollingLoop(
      listTenants,
      { scrubNext: async () => "none" },
      {
        resumePending: async () => 0,
        hasExpired: async () => false,
        cleanupExpired: async () => ({ outcome: "completed", deletedCount: 0 }),
      },
      recordSuccess,
      onFailure,
    );
    try {
      loop.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(onFailure).toHaveBeenCalledExactlyOnceWith("directory");
      expect(recordSuccess).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(recordSuccess.mock.calls).toEqual([["tombstone"], ["wire"]]);
    } finally {
      await loop.close();
    }
  });

  it("S3 DELETE 无响应时中止连接、释放 inFlight 并在下轮重试", async () => {
    // 用真实 SDK 和本地 HTTP 套接字，只快进调度间隔，不更改网络超时。
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let disconnected = false;
    let deletes = 0;
    const server = createServer((request, response) => {
      if (request.method !== "DELETE") {
        response.writeHead(500).end();
      } else if (++deletes === 1) {
        response.once("close", () => {
          disconnected = true;
        });
      } else {
        response.writeHead(204).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("测试 S3 监听失败");
    const incarnationId = "47a436c5-92b5-460d-882b-e4c52d6215fb";
    const sha256 = "a".repeat(64);
    const completeScrub = vi.fn(async () => undefined);
    let claims = 0;
    const scrubber = createS3RetiredBlobTombstoneScrubber(
      {
        endpoint: `http://127.0.0.1:${address.port}`,
        bucket: "retention-fixture",
        region: "us-east-1",
        forcePathStyle: true,
        accessKeyId: "placeholder",
        secretAccessKey: "placeholder",
        maxBlobSizeBytes: 1024,
        retentionRequestTimeoutMs: 1_000,
      },
      {
        completeScrub,
        claimForScrub: async () => {
          if (completeScrub.mock.calls.length > 0) return { status: "none" };
          if (++claims === 2) return { status: "in_progress" };
          return {
            status: "claimed",
            tombstone: {
              tombstoneId: "retired-1",
              generation: 1,
              tenantId: "tenant-a",
              incarnationId,
              sha256,
              size: 1,
              purpose: "trace",
              physicalObjectKey: `agent-runtime/stable/tenant-a/trace/sha256/${sha256}/incarnations/${incarnationId}`,
            },
          };
        },
      },
    );
    const recordSuccess = vi.fn(async (_job: string) => undefined);
    const onFailure = vi.fn();
    const loop = new BlobRetentionPollingLoop(
      async () => ["tenant-a"],
      scrubber,
      {
        resumePending: async () => 0,
        hasExpired: async () => false,
        cleanupExpired: async () => ({ outcome: "completed", deletedCount: 0 }),
      },
      recordSuccess,
      onFailure,
    );
    try {
      loop.start();
      await expect.poll(() => disconnected, { timeout: 3_000 }).toBe(true);
      expect(onFailure).toHaveBeenCalledWith("tombstone");
      expect(recordSuccess).not.toHaveBeenCalledWith("tombstone");
      expect(completeScrub).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      await expect.poll(() => deletes).toBe(2);
      await expect.poll(() => recordSuccess.mock.calls).toContainEqual(["tombstone"]);
      expect(completeScrub).toHaveBeenCalledOnce();
    } finally {
      await loop.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
