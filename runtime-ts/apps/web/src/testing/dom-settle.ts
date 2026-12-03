import { act } from "react";
import { vi } from "vitest";

// 等待 React 渲染与其 effect 产生的异步更新稳定下来，以「页面 DOM 连续若干轮没有变化」为就绪信号。
// 这些用例的数据来自返回已解析 Promise 的模拟 API，没有可观察的 Query 状态，因此以渲染结果的稳定性替代固定轮数。
// 超时预算只累计等待轮询的时间，轮次上限保证循环必然终止；预算耗尽后即返回，由用例断言决定结果，不抛错。
// 有意挂起的请求应由用例用 deferred 显式控制，而不是依赖这里的超时。
// 假时钟下不能用真实定时器等待，此时只推进 0ms：刷新微任务与已到期的定时器，但不改变用例的时间语义。
const SETTLE_TIMEOUT_MS = 1_000;
const POLL_INTERVAL_MS = 5;
const QUIET_TICKS = 8;
const MAX_ROUNDS = 1_000;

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
