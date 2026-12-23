import { EvaluationUsageAppendError } from "@hoox/persistence/admin";
import { describe, expect, it, vi } from "vitest";
import { evaluationCommandClient, startEvaluationLoop } from "./evaluation-loop.js";

describe("评测循环", () => {
  it("评审在途时继续处理其他用例，停机等待全部在途用例", async () => {
    vi.useFakeTimers();
    try {
      const finishes: Array<() => void> = [];
      const tick = vi.fn(
        () => new Promise<boolean>((resolve) => finishes.push(() => resolve(false))),
      );
      const stop = startEvaluationLoop({ tick }, 50, 2);
      await vi.advanceTimersByTimeAsync(100);
      expect(tick).toHaveBeenCalledTimes(2);
      finishes[0]?.();
      await vi.advanceTimersByTimeAsync(50);
      expect(tick).toHaveBeenCalledTimes(3);
      const stopped = vi.fn();
      const closing = stop().then(stopped);
      finishes[1]?.();
      await vi.advanceTimersByTimeAsync(100);
      expect(stopped).not.toHaveBeenCalled();
      finishes[2]?.();
      await closing;
      expect(tick).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it("停机等候在途 tick，不重叠轮询或重新启动定时器", async () => {
    vi.useFakeTimers();
    try {
      let finish!: () => void;
      const tick = vi.fn(
        () =>
          new Promise<boolean>((r) => {
            finish = () => r(true);
          }),
      );
      const stop = startEvaluationLoop({ tick }, 50);
      await vi.advanceTimersByTimeAsync(200);
      expect(tick).toHaveBeenCalledTimes(1);
      const closed = stop();
      finish();
      await closed;
      await vi.advanceTimersByTimeAsync(200);
      expect(tick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("单独报告未确认的用量与原尝试索引，不建议重发", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failures = [{ assertionIndex: 1, outcome: "commit_unknown" as const }];
    const stop = startEvaluationLoop(
      {
        tick: async () => {
          throw new EvaluationUsageAppendError("batch", "case", "2", failures, "write_failed");
        },
      },
      50,
    );
    try {
      await vi.advanceTimersByTimeAsync(50);
      expect(log).toHaveBeenCalledWith("评审用量写入未获确认，请按原尝试对账，不要重发评审", {
        batchId: "batch",
        caseId: "case",
        generation: "2",
        failures,
        settlementFailure: "write_failed",
      });
    } finally {
      await stop();
      log.mockRestore();
      vi.useRealTimers();
    }
  });
  it("租约只放认证头，禁止重定向；不可确认的响应不当作 Run 失败", async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ status: "active" }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ status: "maybe" }));
    vi.stubGlobal("fetch", transport);
    try {
      const execute = evaluationCommandClient("https://internal.example.invalid");
      const input = {
        batchId: crypto.randomUUID(),
        token: crypto.randomUUID(),
        tenantId: "tenant",
        userId: "user",
        generation: "2",
        plannedRunId: crypto.randomUUID(),
      };
      expect(await execute(input)).toBe("active");
      const options = transport.mock.calls[0]?.[1];
      expect(options?.redirect).toBe("error");
      expect(options?.body.includes(input.token)).toBe(false);
      await expect(execute(input)).rejects.toThrow("响应未知");
      await expect(execute(input)).rejects.toThrow("响应无效");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
