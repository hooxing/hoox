import { type Query, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";

const roots: Root[] = [];
const clients = new Set<QueryClient>();
export function render(element: ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.add(client);
  act(() => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>));
  return container;
}

// 等待本组件树中正在拉取的 Query 结束，并让 React 提交由它们产生的更新。
// 结算以「连续 QUIET_TICKS 个调度轮次没有进行中的 Query」为就绪信号，而不是固定轮数；
// 页面存在长期轮询（refetchInterval），因此不能等「全部空闲」，只等待本次调用开始时可见的请求。
// 超时预算只累计「等待请求结束」所花的时间，不计入 jsdom 渲染耗时，避免负载下渲染慢而提前结束；
// 轮次上限保证循环必然终止。预算耗尽后即返回，不抛错：仍在等待的请求由用例断言决定结果。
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

// 用例自建的 QueryClient（例如需要直接检查缓存）也应纳入 settle 的结算范围。
export function trackQueryClient(client: QueryClient): QueryClient {
  clients.add(client);
  return client;
}

export function button(root: ParentNode, name: string) {
  const result = Array.from(root.querySelectorAll("button")).find(
    (item) => item.textContent?.replace(/\s+/gu, "") === name.replace(/\s+/gu, ""),
  );
  if (!result) throw new Error(`未找到按钮：${name}`);
  return result;
}

export function field<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
  root: ParentNode,
  name: string,
) {
  const result = Array.from(root.querySelectorAll("label"))
    .find((item) => item.textContent?.startsWith(name))
    ?.querySelector<T>("input, textarea, select");
  if (!result) throw new Error(`未找到字段：${name}`);
  return result;
}

export function enter(input: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export function select(input: HTMLSelectElement, value: string) {
  act(() => {
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const computedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => computedStyle(element));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addListener() {}, removeListener() {} })),
  );
});
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  for (const client of clients) client.clear();
  clients.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
