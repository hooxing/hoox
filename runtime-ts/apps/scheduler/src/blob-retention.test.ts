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
    const cleanupNextExpired = vi.fn(async () => undefined);
    const onFailure = vi.fn();
    const recordSuccess = vi.fn(async (_job: string) => undefined);
    const loop = new BlobRetentionPollingLoop(
      listTenants,
      { scrubNext },
      { resumePending, cleanupNextExpired },
      recordSuccess,
      onFailure,
    );
    try {
      loop.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(scrubNext).toHaveBeenCalledTimes(3);
      expect(recordSuccess).toHaveBeenCalledExactlyOnceWith("tombstone");
      expect(onFailure).toHaveBeenCalledWith("tombstone", "tenant-a");
      expect(onFailure).toHaveBeenCalledWith("wire-resume", "tenant-a");
      expect(cleanupNextExpired).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "tenant-a",
          expiresBefore: expect.any(Date),
          batchSize: 100,
        }),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(scrubNext).toHaveBeenCalledTimes(5);
      expect(recordSuccess).toHaveBeenCalledWith("wire");
      expect(resumePending).toHaveBeenCalledTimes(2);
      expect(cleanupNextExpired).toHaveBeenCalledTimes(2);
    } finally {
      await loop.close();
    }
  });

  it("单轮积压处理超过五分钟时，两项任务均会在轮内按成功进度续约", async () => {
    vi.useFakeTimers();
    const period = 45_000;
    const listTenants = vi.fn(async () => ["tenant-a"]);
    const scrubNext = vi.fn(async (): Promise<"scrubbed"> => {
      await new Promise<void>((resolve) => setTimeout(resolve, period));
      return "scrubbed";
    });
    const blocked = Promise.withResolvers<void>();
    const cleanupNextExpired = vi.fn(
      async ({ onProgress }: { onProgress?: () => Promise<void> }) => {
        for (let item = 0; item < 8; item += 1) {
          await new Promise<void>((resolve) => setTimeout(resolve, period));
          await onProgress?.();
        }
        await blocked.promise;
      },
    );
    const heartbeats: { job: string; time: number }[] = [];
    const loop = new BlobRetentionPollingLoop(
      listTenants,
      { scrubNext },
      { resumePending: async () => 0, cleanupNextExpired },
      async (job) => {
        heartbeats.push({ job, time: performance.now() });
      },
      vi.fn(),
    );
    try {
      loop.start();
      await vi.advanceTimersByTimeAsync(8 * period);
      expect(listTenants).toHaveBeenCalledOnce();
      expect(cleanupNextExpired).toHaveBeenCalledOnce();
      expect(scrubNext).toHaveBeenCalledTimes(9);
      for (const job of ["tombstone", "wire"]) {
        expect(heartbeats.filter((entry) => entry.job === job).map((entry) => entry.time)).toEqual([
          period,
          3 * period,
          5 * period,
          7 * period,
        ]);
      }
    } finally {
      const closing = loop.close();
      blocked.resolve();
      await vi.advanceTimersByTimeAsync(9 * period);
      await closing;
    }
  });

  it("一个租户持续失败不阻止其它租户续约，日志包含失败租户", async () => {
    vi.useFakeTimers();
    const failingTenant = "tenant-stuck";
    const failure = new Error("不应记录底层错误");
    const recordSuccess = vi.fn(async (_job: string) => undefined);
    const onFailure = vi.fn();
    const loop = new BlobRetentionPollingLoop(
      async () => [failingTenant, "tenant-healthy"],
      {
        scrubNext: async ({ tenantId }) => {
          if (tenantId === failingTenant) throw failure;
          return "none";
        },
      },
      {
        resumePending: async ({ tenantId }) => {
          if (tenantId === failingTenant) throw failure;
          return 0;
        },
        cleanupNextExpired: async ({ tenantId }) => {
          if (tenantId === failingTenant) throw failure;
        },
      },
      recordSuccess,
      onFailure,
    );
    try {
      loop.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(recordSuccess.mock.calls).toEqual(expect.arrayContaining([["tombstone"], ["wire"]]));
      expect(onFailure.mock.calls).toEqual([
        ["tombstone", failingTenant],
        ["wire-resume", failingTenant],
        ["wire-expiry", failingTenant],
      ]);
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      for (const job of ["tombstone", "wire"]) {
        expect(recordSuccess.mock.calls.filter(([recorded]) => recorded === job)).toHaveLength(7);
      }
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
        cleanupNextExpired: async () => undefined,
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
        cleanupNextExpired: async () => undefined,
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
        cleanupNextExpired: async () => undefined,
      },
      recordSuccess,
      onFailure,
    );
    try {
      loop.start();
      await expect.poll(() => disconnected, { timeout: 3_000 }).toBe(true);
      expect(onFailure).toHaveBeenCalledWith("tombstone", "tenant-a");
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
