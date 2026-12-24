// @vitest-environment jsdom

import type { ThreadSearchResponse } from "@hoox/protocol";
import { splitThreadSearchTerms } from "@hoox/protocol/thread-search-terms";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, RuntimeApi } from "./api.js";
import {
  clipToHighlight,
  formatSearchTime,
  isSearchShortcut,
  locateSearchMessage,
  searchDebounceMs,
  ThreadSearchDialog,
  type ThreadSearchItem,
} from "./thread-search.js";

const item = (threadId: string, title: string): ThreadSearchItem => ({
  threadId,
  title,
  space: { kind: "personal" },
  updatedAt: "2026-12-23T02:00:00.000Z",
  hasActiveRun: false,
});
const page = (...items: ThreadSearchItem[]): ThreadSearchResponse => ({
  items: [...items],
  hasMore: false,
});

describe("历史对话搜索的定位与高亮", () => {
  const context = [
    { sequence: 1, runId: "run_a", role: "user" as const, text: "起草窗口作风通知", createdAt: "" },
    { sequence: 2, runId: "run_a", role: "assistant" as const, text: "窗口作风", createdAt: "" },
    { sequence: 3, runId: "run_a", role: "user" as const, text: "补充整改时限", createdAt: "" },
  ];

  it("优先按序号定位，没有序号时只在同一轮按正文匹配", () => {
    expect(locateSearchMessage(context, { runId: "run_a", sequence: 3 }, "窗口")).toBe(3);
    expect(locateSearchMessage(context, { runId: "run_a", receiptId: "r" }, "窗口作风")).toBe(1);
    expect(locateSearchMessage(context, { runId: "run_a", sequence: 2 }, "不存在")).toBeUndefined();
    expect(locateSearchMessage(context, { runId: "run_b" }, "窗口")).toBeUndefined();
  });

  it("多词定位要求标题里没有的词都在同一条消息里", () => {
    const anchor = { runId: "run_a", receiptId: "r" };
    expect(locateSearchMessage(context, anchor, "通知　窗口")).toBe(1);
    expect(locateSearchMessage(context, anchor, "窗口 整改")).toBeUndefined();
    expect(locateSearchMessage(context, anchor, "窗口 整改", "窗口整治")).toBe(3);
  });

  it("切词按空白分开、忽略大小写去重并最多取 5 个", () => {
    expect(splitThreadSearchTerms(" Ab　ab  c d e f g ")).toEqual(["Ab", "c", "d", "e", "f"]);
  });

  it("按 UTF-16 偏移切片，裁掉前文时不拆开代理对", () => {
    const text = `${"😀".repeat(30)}关键词<b>结尾`;
    const start = text.indexOf("关键词");
    const clipped = clipToHighlight(text, { start, end: start + 3 }, 19);
    expect(clipped.hit).toBe("关键词");
    expect(clipped.after).toBe("<b>结尾");
    expect(clipped.before).toBe(`…${"😀".repeat(10)}`);
    expect(clipToHighlight("标题", undefined, 10)).toEqual({ before: "标题", hit: "", after: "" });
  });

  it("苹果设备只认 ⌘K，其他设备只认 Ctrl+K", () => {
    const key = { key: "k", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    const meta = { ...key, metaKey: true, isComposing: false };
    const ctrl = { ...key, ctrlKey: true, isComposing: false };
    expect(isSearchShortcut(meta, true)).toBe(true);
    expect(isSearchShortcut(ctrl, true)).toBe(false);
    expect(isSearchShortcut(ctrl, false)).toBe(true);
    expect(isSearchShortcut({ ...ctrl, shiftKey: true }, false)).toBe(false);
    expect(isSearchShortcut({ ...ctrl, isComposing: true }, false)).toBe(false);
  });

  it("时间按今天、昨天和日期显示", () => {
    const now = new Date(2026, 11, 23, 12, 0);
    expect(formatSearchTime(new Date(2026, 11, 23, 9, 5).toISOString(), "zh-CN", now)).toBe(
      "今天 09:05",
    );
    expect(formatSearchTime(new Date(2026, 11, 22, 17, 0).toISOString(), "en", now)).toBe(
      "Yesterday 17:00",
    );
    expect(formatSearchTime(new Date(2025, 0, 2).toISOString(), "zh-CN", now)).toBe("2025年1月2日");
  });

  it("搜索请求把词放在正文里，并且不带团队标识", async () => {
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ data: page() })),
    );
    const api = new RuntimeApi(fetcher);
    api.setTenantId("tenant_team");
    await api.searchThreads("通知");
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe("/api/v1/user-app/threads/search");
    expect(JSON.parse(String(init?.body))).toEqual({ q: "通知", limit: 20 });
    expect(new Headers(init?.headers).has("X-Tenant-ID")).toBe(false);
  });
});

describe("历史对话搜索面板", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onOpen = vi.fn(async () => "opened" as const);
  const onClose = vi.fn();

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.useFakeTimers();
    onOpen.mockClear();
    onClose.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  const mount = async (
    search: (query: string, signal: AbortSignal) => Promise<ThreadSearchResponse>,
  ) => {
    await act(async () => {
      root.render(
        <ThreadSearchDialog
          search={search}
          loadRecent={async () => [item("recent", "最近那条")]}
          onOpen={onOpen}
          onClose={onClose}
        />,
      );
    });
    await tick(0);
  };
  const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const input = () => container.querySelector("input") as HTMLInputElement;
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input(),
        value,
      );
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const press = (key: string) =>
    act(async () => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  const titles = () =>
    [...container.querySelectorAll('[role="option"] strong')].map((node) => node.textContent);

  it("打开即聚焦并显示最近对话，输入经防抖后才搜索", async () => {
    const search = vi.fn(async () => page(item("a", "结果")));
    await mount(search);
    expect(document.activeElement).toBe(input());
    expect(titles()).toEqual(["最近那条"]);
    await type("通");
    await type("通知");
    await tick(searchDebounceMs - 1);
    expect(search).not.toHaveBeenCalled();
    await tick(1);
    expect(search).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(["结果"]);
  });

  it("较早请求的迟到结果不能覆盖新结果", async () => {
    let finishFirst: (value: ThreadSearchResponse) => void = () => undefined;
    const signals: AbortSignal[] = [];
    await mount((query, signal) => {
      signals.push(signal);
      return query === "旧"
        ? new Promise((resolve) => {
            finishFirst = resolve;
          })
        : Promise.resolve(page(item("new", "新结果")));
    });
    await type("旧");
    await tick(searchDebounceMs);
    await type("新词");
    await tick(searchDebounceMs);
    await act(async () => finishFirst(page(item("old", "旧结果"))));
    expect(signals[0]?.aborted).toBe(true);
    expect(titles()).toEqual(["新结果"]);
  });

  it("中文输入法组字期间不发请求", async () => {
    const search = vi.fn(async () => page());
    await mount(search);
    await act(async () => {
      input().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    });
    await type("tongzhi");
    await tick(searchDebounceMs * 2);
    expect(search).not.toHaveBeenCalled();
    await type("通知");
    await act(async () => {
      input().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    });
    await tick(searchDebounceMs);
    expect(search.mock.calls.map((call: unknown[]) => call[0])).toEqual(["通知"]);
    expect(container.textContent).toContain("没有找到相关对话");
  });

  it("多个命中词都高亮", async () => {
    const hit = {
      ...item("a", "窗口服务作风"),
      titleHighlight: { start: 0, end: 2 },
      titleHighlights: [
        { start: 0, end: 2 },
        { start: 4, end: 6 },
      ],
    };
    await mount(async () => page(hit));
    await type("窗口 作风");
    await tick(searchDebounceMs);
    const title = container.querySelector('[role="option"] strong');
    expect(title?.textContent).toBe("窗口服务作风");
    expect([...(title?.querySelectorAll("mark") ?? [])].map((node) => node.textContent)).toEqual([
      "窗口",
      "作风",
    ]);
  });

  it("上下键循环选择，回车打开，Esc 关闭", async () => {
    await mount(async () => page(item("a", "第一条"), item("b", "第二条")));
    await type("条");
    await tick(searchDebounceMs);
    await press("ArrowUp");
    expect(container.querySelector('[aria-selected="true"]')?.textContent).toContain("第二条");
    expect(input().getAttribute("aria-activedescendant")).toBe(
      container.querySelector('[aria-selected="true"]')?.id,
    );
    await press("Enter");
    expect(onOpen).toHaveBeenCalledWith(item("b", "第二条"), "条", expect.any(Function));
    await press("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("出错可重试，太频繁时给出单独说明，打不开时说清楚", async () => {
    let failure: ApiError | undefined = new ApiError("boom", 500, true);
    await mount(async () => {
      if (failure) throw failure;
      return page(item("a", "恢复了"));
    });
    await type("通知");
    await tick(searchDebounceMs);
    expect(container.textContent).toContain("这次没搜成功");
    failure = new ApiError("slow down", 429, true, "RATE_LIMITED");
    const retry = () =>
      act(async () => {
        [...container.querySelectorAll("button")]
          .find((button) => button.textContent === "重试")
          ?.click();
      });
    await retry();
    await tick(searchDebounceMs);
    expect(container.textContent).toContain("搜得太频繁了");
    failure = undefined;
    await retry();
    await tick(searchDebounceMs);
    expect(titles()).toEqual(["恢复了"]);
    onOpen.mockResolvedValueOnce("gone" as never);
    await press("Enter");
    expect(container.textContent).toContain("这个对话打不开了");
  });
});
