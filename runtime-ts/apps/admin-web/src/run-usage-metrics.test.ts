import { describe, expect, it } from "vitest";
import { computeRunUsageMetrics } from "./run-explorer.js";

describe("Run 用量口径", () => {
  it("命中率分母为未缓存输入 + 缓存读取 + 缓存写入", () => {
    const metrics = computeRunUsageMetrics({
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 600,
      cacheWriteTokens: 300,
      generationDurationMs: 1_000,
    });
    expect(metrics.totalInputTokens).toBe(1_000);
    expect(metrics.cacheHitRate).toBe(0.6);
  });

  it("缓存写入未上报时按 0 计入，且与上报 0 结果一致", () => {
    const base = {
      inputTokens: 200,
      outputTokens: 10,
      cacheReadTokens: 800,
      generationDurationMs: 0,
    };
    expect(computeRunUsageMetrics(base).cacheHitRate).toBe(0.8);
    expect(computeRunUsageMetrics({ ...base, cacheWriteTokens: 0 }).cacheHitRate).toBe(0.8);
  });
});
