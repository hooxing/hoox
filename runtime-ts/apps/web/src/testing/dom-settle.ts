import { act } from "react";
import { vi } from "vitest";

// 等待 React 渲染与其 effect 产生的异步更新稳定下来，以「页面 DOM 连续若干轮没有变化」为就绪信号。
// 这些用例的数据来自返回已解析 Promise 的模拟 API，没有可观察的 Query 状态，因此以渲染结果的稳定性替代固定轮数。
// 超时预算只累计等待轮询的时间，轮次上限保证循环必然终止。预算耗尽后会静默返回、不抛错，
// 且页面在加载占位期间保持不变也会提前满足连续稳定条件，因此负向断言不能单独作为就绪证据——
// 必须在负向断言前通过 waitForAssertion 等待明确的正向可见状态或请求完成信号。
// 有意挂起的请求应由用例用 deferred 显式控制，而不是依赖这里的超时。
// 假时钟下 Date.now() 不会前进，超时预算失效并由 MAX_ROUNDS 轮次上限兜底终止；
// 同时每轮只推进 0ms（刷新微任务与已到期定时器），不会触发晚于 0ms 的定时器，需由用例显式 advanceTimersByTimeAsync。
const SETTLE_TIMEOUT_MS = 1_000;
const POLL_INTERVAL_MS = 5;
const QUIET_TICKS = 8;
const MAX_ROUNDS = 1_000;
const ASSERTION_TIMEOUT_MS = 3_000;

export async function waitForAssertion(
  assertion: () => void,
  timeoutMs = ASSERTION_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let round = 0; ; round++) {
    try {
      assertion();
      return;
    } catch (error) {
      if (vi.isFakeTimers()) {
        if (round >= MAX_ROUNDS) throw error;
      } else if (Date.now() >= deadline) {
        throw error;
      }
    }
    await act(async () => {
      if (vi.isFakeTimers()) {
        await vi.advanceTimersByTimeAsync(0);
      } else {
        await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 2));
      }
    });
  }
}

export async function settle(timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
  let quiet = 0;
  let waitedMs = 0;
  let previous = document.body.innerHTML;
  for (let round = 0; quiet < QUIET_TICKS && waitedMs < timeoutMs && round < MAX_ROUNDS; round++) {
    const startedAt = Date.now();
    await act(async () => {
      if (vi.isFakeTimers()) {
        await vi.advanceTimersByTimeAsync(0);
      } else {
        await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      }
    });
    waitedMs += Date.now() - startedAt;
    const current = document.body.innerHTML;
    if (current === previous) {
      quiet += 1;
    } else {
      quiet = 0;
      previous = current;
    }
  }
}
