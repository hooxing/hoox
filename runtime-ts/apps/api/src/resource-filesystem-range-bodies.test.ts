import { describe, expect, it, vi } from "vitest";
import { ResourceFilesystemRangeBodies } from "./resource-filesystem-range-bodies.js";

const MiB = 1024 * 1024;

describe("ResourceFS Range 正文复用", () => {
  it("下载中预占额度，释放后转交预算且不淘汰在途对象", async () => {
    const bodies = new ResourceFilesystemRangeBodies();
    const large = Promise.withResolvers<Uint8Array>();
    const bytes = new Uint8Array(32 * MiB);
    const download = vi.fn(() => large.promise);
    const next = vi.fn(async () => bytes);
    const first = bodies.read("left", bytes.length, download);
    const second = bodies.read("right", bytes.length, download);
    const joined = bodies.read("left", bytes.length, download);
    const waiting = bodies.read("next", bytes.length, next);
    await Promise.resolve();
    expect(download).toHaveBeenCalledTimes(2);
    expect(next).not.toHaveBeenCalled();
    large.resolve(bytes);
    await expect(Promise.all([first, second, joined, waiting])).resolves.toHaveLength(4);
    expect(next).toHaveBeenCalledOnce();
  });

  it("不保留失败结果，且到期释放正文", async () => {
    vi.useFakeTimers();
    try {
      const bodies = new ResourceFilesystemRangeBodies();
      const bytes = new Uint8Array(MiB);
      const load = vi.fn(async () => bytes).mockRejectedValueOnce(new Error("完整性校验失败"));
      await expect(bodies.read("file", bytes.length, load)).rejects.toThrow("完整性校验失败");
      await bodies.read("file", bytes.length, load);
      await bodies.read("file", bytes.length, load);
      expect(load).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10_000);
      await bodies.read("file", bytes.length, load);
      expect(load).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
