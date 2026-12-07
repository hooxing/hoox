import type { Query, QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach } from "vitest";

// 登记本用例创建的 QueryClient，供 settle 判断是否仍有进行中的请求。
// 本模块不得在运行时导入 @tanstack/react-query，否则会与 vi.mock 工厂形成循环。
const clients = new Set<QueryClient>();

export function trackQueryClient<T extends QueryClient>(client: T): T {
  clients.add(client);
  return client;
}

/**
 * 供 `vi.mock("@tanstack/react-query", ...)` 使用：让应用内部自建的 QueryClient（例如 App）
 * 也被登记，从而 settle 能等待它们的请求结束。
 */
export function trackQueryClients<T extends { QueryClient: typeof QueryClient }>(actual: T): T {
  class TrackedQueryClient extends actual.QueryClient {
    constructor(...args: ConstructorParameters<typeof QueryClient>) {
      super(...args);
      clients.add(this);
    }
  }
  return { ...actual, QueryClient: TrackedQueryClient };
}

// 等待本用例登记的 Query 结束，并让 React 提交由它们产生的更新。
// 结算以「连续 QUIET_TICKS 个调度轮次没有进行中的 Query」为就绪信号，而不是固定轮数；
// 页面存在长期轮询（refetchInterval），因此不能等「全部空闲」，只等待本次调用开始时可见的请求。
// 超时预算只累计「等待请求结束」所花的时间，不计入 jsdom 渲染耗时，避免负载下渲染慢而提前结束；
// 轮次上限保证循环必然终止。预算耗尽后会静默返回、不抛错，因此紧跟其后的负向断言不能单独作为
// 就绪证据——必须在负向断言前用 waitForAssertion 等到明确的正向可见状态或请求完成信号。
// 有意挂起的请求应在用例中用 deferred 显式控制，而不是依赖这里的超时。
const SETTLE_TIMEOUT_MS = 1_000;
const POLL_INTERVAL_MS = 5;
const QUIET_TICKS = 8;
const MAX_ROUNDS = 1_000;

export async function settle(timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
  let quiet = 0;
  let waitedMs = 0;
  for (let round = 0; quiet < QUIET_TICKS && waitedMs < timeoutMs && round < MAX_ROUNDS; round++) {
    // 让刚提交的渲染与其 effect 有机会发起新的 Query。
    await macrotask();
    const fetching = findFetchingQueries();
    if (fetching.length === 0) {
      quiet += 1;
      continue;
    }
    quiet = 0;
    const startedAt = Date.now();
    await waitUntilFinished(fetching, timeoutMs - waitedMs);
    waitedMs += Date.now() - startedAt;
    // Query 结束后，结果通知经 notifyManager 的定时器批量派发到组件；在此之前 React 尚未提交。
    await macrotask();
    await macrotask();
  }
}

function findFetchingQueries(): Query[] {
  return [...clients].flatMap((client) =>
    client.getQueryCache().findAll({ fetchStatus: "fetching" }),
  );
}

function macrotask(): Promise<void> {
  return act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

async function waitUntilFinished(queries: Query[], budgetMs: number): Promise<void> {
  const deadline = Date.now() + budgetMs;
  const waiting = new Set(queries);
  while (waiting.size > 0 && Date.now() < deadline) {
    for (const query of waiting) {
      if (query.state.fetchStatus !== "fetching") waiting.delete(query);
    }
    if (waiting.size === 0) return;
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS)));
  }
}

afterEach(() => {
  for (const client of clients) client.clear();
  clients.clear();
});
