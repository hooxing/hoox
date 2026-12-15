import type { RunDto } from "@hoox/protocol";
import { describe, expect, it, vi } from "vitest";
import { openRunEventStream, type RunEventStreamRead } from "./run-event-stream.js";

function readValue(
  sequences: number[],
  status = "running",
  attemptId = "attempt_1",
  hasMore = false,
): RunEventStreamRead {
  return {
    run: { id: "run_1", threadId: "thread_1", status } as RunDto,
    page: {
      outcome: "found",
      attemptId,
      hasMore,
      events: sequences.map((sequence) => ({
        sequence,
        kind: "agent_event",
        payload: { type: "message.delta", delta: "文字" },
        occurredAt: "2026-09-04T00:00:00.000Z",
      })),
    },
  };
}
function frames(text: string) {
  return text
    .trim()
    .split("\n\n")
    .map((frame) => JSON.parse(frame.split("\ndata: ")[1] ?? "null"));
}
describe("Run SSE 生命周期", () => {
  it("分页全部排空后才完成，带公共类型且释放订阅", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(readValue([0], "succeeded", "attempt_1", true))
      .mockResolvedValueOnce(readValue([1], "succeeded"));
    const unwatch = vi.fn();
    const stream = await openRunEventStream({
      cursor: { after: -1 },
      signal: new AbortController().signal,
      read,
      watch: () => unwatch,
      publicType: (_kind, payload) => String(payload.type),
    });
    let text = "";
    for await (const chunk of stream) text += chunk;
    expect(text).toContain("id: attempt_1-0\nevent: run-events");
    expect(text).toContain("id: attempt_1-1\nevent: run-events");
    expect(frames(text)).toMatchObject([
      { page: { items: [{ sequence: 0, type: "message.delta" }] } },
      { page: { items: [{ sequence: 1 }] } },
      { reason: "settled" },
    ]);
    expect(read.mock.calls.map(([after]) => after)).toEqual([-1, 0]);
    expect(unwatch).toHaveBeenCalledOnce();
  });

  it("读取过程中到达的唤醒不会丢失，切换 Attempt 时重新读取零号事件", async () => {
    let wake!: () => void;
    const interrupted = readValue([4]);
    const read = vi
      .fn()
      .mockImplementationOnce(async () => {
        wake();
        return {
          ...interrupted,
          page: {
            ...interrupted.page,
            events: interrupted.page.events.map((event) => ({
              ...event,
              kind: "attempt_state_changed",
              payload: { status: "abandoned", stage: "model_execution_started" },
            })),
          },
        };
      })
      .mockResolvedValueOnce(readValue([], "succeeded", "attempt_2"))
      .mockResolvedValueOnce(readValue([0], "succeeded", "attempt_2"));
    const stream = await openRunEventStream({
      cursor: { after: 3, attemptId: "attempt_1" },
      signal: new AbortController().signal,
      read,
      watch: (callback) => {
        wake = callback;
        return vi.fn();
      },
      publicType: (kind) => kind,
      retryMs: 60_000,
    });
    let text = "";
    for await (const chunk of stream) text += chunk;
    expect(read.mock.calls.map(([after]) => after)).toEqual([3, 4, -1]);
    expect(frames(text)[0]).toMatchObject({
      run: { status: "running" },
      page: { items: [{ type: "attempt_state_changed", payload: { status: "abandoned" } }] },
    });
    expect(frames(text)[1]).toMatchObject({
      page: { attemptId: "attempt_2", items: [{ sequence: 0 }] },
    });
  });

  it("通知缺失也会定时补读，定期续连保留已发送游标", async () => {
    // 假时钟：补读由 retryMs 驱动，续连由 lifetimeMs 驱动，不依赖真实墙钟的快慢。
    vi.useFakeTimers();
    try {
      const events = [0];
      const read = vi.fn(async (after: number) =>
        readValue(
          events.filter((sequence) => sequence > after),
          "running",
        ),
      );
      const unwatch = vi.fn();
      const stream = await openRunEventStream({
        cursor: { after: -1 },
        signal: new AbortController().signal,
        read,
        watch: () => unwatch,
        publicType: (kind) => kind,
        retryMs: 5,
        lifetimeMs: 50,
      });
      let text = "";
      const consumed = (async () => {
        for await (const chunk of stream) text += chunk;
      })();
      // 没有任何唤醒，仅靠定时器补读：读取游标应从 -1 前进到 0，并看到新事件 1。
      await vi.advanceTimersByTimeAsync(5);
      expect(read.mock.calls.map(([after]) => after)).toEqual([-1, 0]);
      events.push(1);
      await vi.advanceTimersByTimeAsync(5);
      expect(read.mock.calls.at(-1)?.[0]).toBe(0);
      await vi.advanceTimersByTimeAsync(50);
      await consumed;

      expect(frames(text).at(-1)).toEqual({ reason: "renew" });
      expect(text).toContain("id: attempt_1-0\nevent: run-events");
      expect(text).toContain("id: attempt_1-1\nevent: run-events");
      // 续连结束前最后一次补读使用的游标必须是已发送的最后序号 1，不回退到 -1 或 0。
      expect(read.mock.calls.at(-1)?.[0]).toBe(1);
      expect(unwatch).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("无事件时只发送初始与变更快照，空闲发送不占游标的心跳", async () => {
    vi.useFakeTimers();
    try {
      const pending = {
        ...readValue([], "queued"),
        page: { outcome: "found" as const, hasMore: false, events: [] },
      };
      let value: RunEventStreamRead = pending;
      const read = vi.fn(async () => value);
      const stream = await openRunEventStream({
        cursor: {},
        signal: new AbortController().signal,
        read,
        watch: () => vi.fn(),
        publicType: (kind) => kind,
        retryMs: 10,
        heartbeatMs: 40,
      });
      let text = "";
      const actual = () => text.trimEnd().split("\n\n");
      const consumed = (async () => {
        for await (const chunk of stream) text += chunk;
      })();
      await vi.advanceTimersByTimeAsync(39);
      expect(actual()).toHaveLength(1);
      expect(actual()[0]).toContain("id: pending-start\nevent: run-events");
      await vi.advanceTimersByTimeAsync(1);
      expect(actual()[1]).toBe(": heartbeat");
      value = readValue([], "running", "attempt_1");
      await vi.advanceTimersByTimeAsync(10);
      expect(actual()[2]).toContain("id: attempt_1-start\nevent: run-events");
      value = readValue([0], "succeeded", "attempt_1");
      await vi.advanceTimersByTimeAsync(10);
      await consumed;
      expect(actual()[3]).toContain("id: attempt_1-0\nevent: run-events");
      expect(actual()[4]).toContain('event: end\ndata: {"reason":"settled"}');
      expect(actual()).toHaveLength(5);
      expect(read.mock.calls.length).toBeGreaterThan(actual().length);
    } finally {
      vi.useRealTimers();
    }
  });

  it("初次鉴权读取失败和浏览器断开都会释放订阅", async () => {
    const unwatch = vi.fn();
    const controller = new AbortController();
    const options = {
      cursor: { after: -1 },
      signal: controller.signal,
      watch: () => unwatch,
      publicType: (kind: string) => kind,
    };
    await expect(
      openRunEventStream({
        ...options,
        read: async () => {
          throw new Error("denied");
        },
      }),
    ).rejects.toThrow("denied");
    const stream = await openRunEventStream({ ...options, read: async () => readValue([]) });
    const closed = new Promise<void>((resolve) => stream.once("close", resolve));
    controller.abort();
    await closed;
    expect(unwatch).toHaveBeenCalledTimes(2);
  });

  it("空闲流由通知驱动，心跳不触发读库，兜底与续连按有界抖动执行", async () => {
    vi.useFakeTimers();
    try {
      let wake!: () => void;
      let current = readValue([], "running", "attempt_1");
      const read = vi.fn(async () => current);
      const stream = await openRunEventStream({
        cursor: { after: -1 },
        signal: new AbortController().signal,
        read,
        watch: (callback) => {
          wake = callback;
          return vi.fn();
        },
        publicType: (kind) => kind,
        retryMs: 15_000,
        retryJitterRatio: 0.2,
        heartbeatMs: 10_000,
        lifetimeMs: 30_000,
        lifetimeJitterRatio: 0.15,
        // 固定随机数 0.75：fallback = 15_000 * 1.1 = 16_500 ms；lifetime = 30_000 * (1 - 0.1125) = 26_625 ms。
        random: () => 0.75,
      });
      let text = "";
      const consumed = (async () => {
        for await (const chunk of stream) text += chunk;
      })();
      expect(read).toHaveBeenCalledTimes(1);
      // 10 s 发出空闲心跳，但未到 16.5 s 兜底时不触发额外数据库读取。
      await vi.advanceTimersByTimeAsync(10_000);
      expect(text).toContain(": heartbeat\n\n");
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_499);
      expect(read).toHaveBeenCalledTimes(1);
      // 16.5 s 到达有界抖动兜底时执行一次补读。
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);
      // 通知唤醒立即触发补读，无需等待下一次兜底。
      current = readValue([0], "running", "attempt_1");
      wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(3);
      expect(text).toContain("id: attempt_1-0\nevent: run-events");
      // 到达抖动后的续连寿命 26_625 ms 时直接发送 renew，不再多做一次空读。
      await vi.advanceTimersByTimeAsync(10_125);
      await consumed;
      expect(read).toHaveBeenCalledTimes(3);
      expect(frames(text.replaceAll(": heartbeat\n\n", "")).at(-1)).toEqual({ reason: "renew" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("兜底或通知补读遇撤销错误时立即关闭流且不投递新事件", async () => {
    vi.useFakeTimers();
    try {
      const unwatch = vi.fn();
      const read = vi
        .fn()
        .mockResolvedValueOnce(readValue([0], "running", "attempt_1"))
        .mockRejectedValueOnce(new Error("revoked"));
      const stream = await openRunEventStream({
        cursor: { after: -1 },
        signal: new AbortController().signal,
        read,
        watch: () => unwatch,
        publicType: (kind) => kind,
        retryMs: 15_000,
        retryJitterRatio: 0.2,
        heartbeatMs: 10_000,
        random: () => 0,
      });
      const chunks: string[] = [];
      const failed = (async () => {
        for await (const chunk of stream) chunks.push(String(chunk));
      })();
      failed.catch(() => undefined);
      // random()=0 → fallback = 15_000 * 0.8 = 12_000 ms。
      await vi.advanceTimersByTimeAsync(11_999);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(failed).rejects.toThrow("revoked");
      expect(chunks.join("")).toContain("id: attempt_1-0\nevent: run-events");
      expect(unwatch).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
