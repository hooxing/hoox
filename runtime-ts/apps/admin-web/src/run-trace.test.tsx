// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import { UNTRUSTED_TOOL_RESULT_NOTICE } from "@hoox/protocol";
import type { InternalTrajectoryEventV1 } from "@hoox/trajectory";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminApiError, type SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import type {
  RunDetailDto,
  RunExplorerApiContract,
  RunTrajectoryPageDto,
} from "./run-explorer-api.js";
import { RunTrace } from "./run-trace.js";
import { loadTraceEvents, projectTrace, stepsFromTrajectory } from "./run-trace-data.js";
import { settle } from "./testing/query-client-registry.js";

const roots: Root[] = [];
const secret = "SECRET-模型正文";
type TraceEvent = RunTrajectoryPageDto["events"][number];

function detail(contentAccess: boolean, run: Partial<RunDetailDto["run"]> = {}): RunDetailDto {
  return {
    run: {
      tenantId: "tenant_a",
      runId: "run_1",
      threadId: "thread_1",
      threadTitle: "无法导出报告",
      userInput: "运行后无法导出报告",
      userEmail: "operator@example.invalid",
      status: "succeeded",
      createdAt: "2026-11-19T00:00:00.000Z",
      updatedAt: "2026-11-19T00:00:12.000Z",
      agentDefinitionId: "agent_reporter",
      agentDisplayName: "报表助手",
      agentRevisionId: "rev_4",
      agentRevisionNumber: 4,
      agentRevisionStatus: "published",
      origin: "normal",
      finishedAt: "2026-11-19T00:00:12.000Z",
      durationMs: 12_000,
      modelCalls: 3,
      toolCalls: 2,
      attemptCount: 1,
      latestAttemptId: "attempt_1",
      failedToolCalls: 0,
      errorCount: 0,
      usage: {
        inputTokens: 1200,
        outputTokens: 300,
        cacheReadTokens: 800,
        generationDurationMs: 900,
      },
      attempts: [
        {
          attemptId: "attempt_1",
          status: "succeeded",
          stage: "finished",
          createdAt: "2026-11-19T00:00:01.000Z",
        },
      ],
      ...run,
    },
    attemptId: "attempt_1",
    contentAccess,
    timeline: {
      records: [
        {
          id: "assistant-0",
          sequence: 0,
          endSequence: 1,
          step: 1,
          kind: "assistant",
          event: "message",
          summary: "模型回复",
          status: "completed",
          startedAt: "2026-11-19T00:00:02.000Z",
          durationMs: 1000,
          detail: contentAccess ? { text: "时间线回复" } : {},
        },
      ],
      stats: {
        eventCount: 2,
        recordCount: 1,
        modelSteps: 1,
        toolCalls: 0,
        failedToolCalls: 0,
        errors: 0,
        durationMs: 1000,
      },
    },
  };
}

function ev(
  sequence: number,
  body: { readonly type: string } & Record<string, unknown>,
  thread = "main",
): TraceEvent {
  return {
    schemaVersion: 1,
    sequence,
    occurredAt: new Date(Date.parse("2026-11-19T00:00:01.000Z") + sequence * 100).toISOString(),
    monotonicOffsetMs: sequence * 100,
    source: body.type === "prompt" ? "runtime" : "pi",
    type: body.type,
    event: body as InternalTrajectoryEventV1["event"],
    agentThreadId: thread,
    agentTurnId: "turn_1",
  };
}

const assistant = (content: unknown[]) => ({
  type: "message_end",
  message: { role: "assistant", stopReason: "stop", content },
});

function sampleEvents(isError = false): TraceEvent[] {
  return [
    ev(1, { type: "prompt", text: "生成月报" }),
    ev(2, assistant([{ type: "toolCall", id: "call_1", name: "bash", arguments: { cmd: "pwd" } }])),
    ev(3, {
      type: "tool_execution_start",
      toolName: "bash",
      toolCallId: "call_1",
      args: { cmd: "pwd" },
    }),
    ev(4, {
      type: "tool_execution_end",
      toolName: "bash",
      toolCallId: "call_1",
      isError,
      result: { content: [{ type: "text", text: isError ? "权限不足" : secret }] },
    }),
    ev(5, assistant([{ type: "text", text: "|项目|数量|\n|---|---|\n|订单|23|" }])),
  ];
}

function apiFor(value: RunDetailDto, events: readonly TraceEvent[] = sampleEvents()) {
  return {
    listRuns: vi.fn(async () => ({ items: [], contentAccess: value.contentAccess })),
    getRun: vi.fn(async () => value),
    readRunContent: vi.fn(async () => ({ ...value, auditId: "audit_1" })),
    readTrajectory: vi.fn(
      async (): Promise<RunTrajectoryPageDto> => ({
        events: [...events],
        bytes: 100,
        hasMore: false,
      }),
    ),
  } satisfies RunExplorerApiContract;
}

function render(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(element));
  return container;
}

const trace = (api: RunExplorerApiContract, props: Partial<Parameters<typeof RunTrace>[0]> = {}) =>
  render(<RunTrace api={api} tenantId="tenant_a" runId="run_1" {...props} />);

const rows = (view: ParentNode) => [...view.querySelectorAll<HTMLElement>('[role="option"]')];
const selectedRow = (view: ParentNode) =>
  view.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');

function button(text: string): HTMLButtonElement {
  const match = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!match) throw new Error(`未找到按钮：${text}`);
  return match;
}

function key(view: ParentNode, name: string) {
  act(() => {
    view
      .querySelector('[role="listbox"]')
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("运行轨迹", () => {
  it("没有内容权限时只显示结构和一行说明，不读轨迹", async () => {
    const api = apiFor(detail(false));
    const view = trace(api);
    await settle();
    expect(view.textContent).toContain("模型回复");
    expect(view.textContent).toContain("没有查看正文的权限");
    expect(view.textContent).not.toContain(secret);
    expect(api.readTrajectory).not.toHaveBeenCalled();
    expect(api.readRunContent).not.toHaveBeenCalled();
  });

  it("默认选中最后的回复并渲染 Markdown，键盘走到工具步骤看参数和结果", async () => {
    const view = trace(apiFor(detail(true)));
    await settle();
    expect(view.querySelector(".trace-reply table td")?.textContent).toBe("订单");
    expect(view.textContent).toContain("bash");
    key(view, "ArrowUp");
    expect(selectedRow(view)?.textContent).toContain("bash");
    expect(view.querySelector(".trace-side")?.textContent).toContain('"pwd"');
    act(() => button("结果").click());
    expect(view.querySelector(".trace-side")?.textContent).toContain(secret);
  });

  it("工具结果行跳过给模型看的不可信提示，直接显示结果", async () => {
    const events = sampleEvents().map((event) =>
      event.type === "tool_execution_end"
        ? ev(4, {
            type: "tool_execution_end",
            toolName: "bash",
            toolCallId: "call_1",
            isError: false,
            result: {
              content: [{ type: "text", text: `${UNTRUSTED_TOOL_RESULT_NOTICE}\n库存 12 件` }],
            },
          })
        : event,
    );
    const view = trace(apiFor(detail(true), events));
    await settle();
    const text = rows(view).map((item) => item.textContent ?? "");
    expect(text.some((row) => row.includes("库存 12 件"))).toBe(true);
    expect(text.some((row) => row.includes("不可信"))).toBe(false);
  });

  it("失败运行默认停在出错步骤，可只看出错", async () => {
    const view = trace(
      apiFor(detail(true, { status: "failed", failedToolCalls: 1 }), sampleEvents(true)),
    );
    await settle();
    expect(selectedRow(view)?.textContent).toContain("权限不足");
    const count = rows(view).length;
    act(() => view.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click());
    expect(rows(view).length).toBeLessThan(count);
    expect(rows(view)).toHaveLength(1);
  });

  it("停止的运行用中性说明，中英文一致", async () => {
    const api = apiFor(detail(true, { status: "cancelled" }));
    const view = trace(api);
    const en = render(
      <UiLocaleProvider initialLocale="en">
        <RunTrace api={api} tenantId="tenant_a" runId="run_1" />
      </UiLocaleProvider>,
    );
    await settle();
    expect(view.textContent).toContain("这次运行已停止");
    expect(view.querySelector('[role="alert"]')).toBeNull();
    expect(en.textContent).toContain("This run was stopped.");
  });

  it("菜单里有用量、归属和 Agent 版本回链", async () => {
    const onOpenAgent = vi.fn();
    const view = trace(apiFor(detail(true)), { onOpenAgent });
    await settle();
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="更多"]')?.click());
    await settle();
    const menu = document.querySelector(".trace-menu")?.textContent ?? "";
    expect(menu).toContain("2,300");
    expect(menu).toContain("40%");
    expect(menu).toContain("operator@example.invalid");
    act(() => button("报表助手 ↗").click());
    expect(onOpenAgent).toHaveBeenCalledWith("agent_reporter");
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="更多"]')?.click());
    await settle();
    act(() => button("第 4 版").click());
    expect(onOpenAgent).toHaveBeenCalledWith("agent_reporter", "rev_4");
  });

  it("轨迹接口故障时明确提示，并用时间线兜底", async () => {
    const api = apiFor(detail(true));
    api.readTrajectory.mockRejectedValue(new Error("unavailable"));
    const view = trace(api);
    await settle();
    expect(view.textContent).toContain("完整轨迹读取失败");
    expect(view.textContent).toContain("时间线回复");
    expect(view.textContent).not.toContain("早于完整轨迹记录");
  });

  it("超大事件和丢失事件各有一行提示", async () => {
    const events = sampleEvents().filter((event) => event.sequence !== 3);
    const first = events[0] as TraceEvent;
    const view = trace(apiFor(detail(true), [{ ...first, truncated: true }, ...events.slice(1)]));
    await settle();
    const notes = [...view.querySelectorAll(".trace-note")].map((note) => note.textContent);
    expect(notes).toHaveLength(2);
  });

  it("运行中跟随最新一步；用户选中别的步骤后刷新不抢走", async () => {
    vi.useFakeTimers();
    const running = detail(true, { status: "running" });
    const events = sampleEvents();
    const api = apiFor(running);
    api.readTrajectory
      .mockResolvedValueOnce({ events: events.slice(0, 2), bytes: 10, hasMore: false })
      .mockResolvedValueOnce({ events: events.slice(0, 4), bytes: 20, hasMore: false })
      .mockResolvedValue({ events, bytes: 30, hasMore: false });
    const view = trace(api);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const before = rows(view).length;
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(rows(view).length).toBeGreaterThan(before);
    expect(selectedRow(view)?.textContent).toContain("bash");
    act(() => rows(view)[0]?.click());
    const chosen = selectedRow(view)?.textContent;
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(view.textContent).toContain("订单");
    expect(selectedRow(view)?.textContent).toBe(chosen);
  });

  it("刷新发现失去正文权限后丢掉已读正文", async () => {
    vi.useFakeTimers();
    const api = apiFor(detail(true));
    api.getRun
      .mockResolvedValueOnce(detail(true, { status: "running" }))
      .mockResolvedValueOnce(detail(false));
    const view = trace(api);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(view.textContent).toContain(secret);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(view.textContent).not.toContain(secret);
    expect(view.textContent).toContain("模型回复");
  });

  it("慢请求不重叠，卸载后不再刷新", async () => {
    vi.useFakeTimers();
    const api = apiFor(detail(false));
    const pending = Promise.withResolvers<RunDetailDto>();
    api.getRun.mockReturnValueOnce(pending.promise);
    trace(api);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(api.getRun).toHaveBeenCalledTimes(1);
    act(() => roots.pop()?.unmount());
    await act(async () => pending.resolve(detail(false, { status: "running" })));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(api.getRun).toHaveBeenCalledTimes(1);
  });

  it("上千步只挂载视口附近的行，时间轨合并后数量有上限", async () => {
    const events = Array.from({ length: 1500 }, (_, index) =>
      ev(index + 1, assistant([{ type: "text", text: `第 ${index} 步` }])),
    );
    const view = trace(apiFor(detail(true), events));
    await settle();
    expect(view.textContent).toContain("1,500");
    expect(rows(view).length).toBeLessThan(100);
    expect(view.querySelectorAll(".trace-bar").length).toBeLessThanOrEqual(240);
    key(view, "Home");
    expect(view.querySelector(".trace-side")?.textContent).toContain("第 0 步");
  });

  it("嵌入试跑侧栏时只留状态、轨迹和完整记录链接", async () => {
    const onOpenFullRun = vi.fn();
    const view = trace(apiFor(detail(true)), { embedded: true, onOpenFullRun });
    await settle();
    expect(view.querySelector("h1")).toBeNull();
    expect(view.querySelector('button[aria-label="更多"]')).toBeNull();
    await act(async () =>
      [...view.querySelectorAll("button")]
        .find((item) => item.textContent === "完整运行记录")
        ?.click(),
    );
    expect(onOpenFullRun).toHaveBeenCalledOnce();
    expect(rows(view).length).toBeGreaterThan(0);
  });

  it("没有所属 Agent 的运行，旧直达网址原地打开详情，左侧高亮 Agent", async () => {
    const api = apiFor(detail(false, { agentDefinitionId: null }));
    const view = render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        runApi={api}
        initialPath="/runs/tenant_a/run_1"
      />,
    );
    await settle();
    expect(api.getRun).toHaveBeenCalledWith("tenant_a", "run_1", undefined);
    expect(view.querySelector(".run-trace")).not.toBeNull();
    expect(view.querySelector(".ant-menu-item-selected")?.textContent).toContain("Agent");
    expect(view.textContent).toContain("返回 Agent 列表");
  });
});

const twoAttempts = ["attempt_1", "attempt_2"].map((attemptId, index) => ({
  attemptId,
  status: index === 0 ? ("failed" as const) : ("succeeded" as const),
  stage: "finished" as const,
  createdAt: "2026-11-19T00:00:01.000Z",
}));

const say = (sequence: number, text: string, thread?: string) =>
  ev(sequence, assistant([{ type: "text", text }]), thread);

const page = (events: TraceEvent[], nextCursor?: string): RunTrajectoryPageDto => ({
  events,
  bytes: 10,
  hasMore: nextCursor !== undefined,
  ...(nextCursor === undefined ? {} : { nextCursor }),
});

function type(input: HTMLInputElement | null, value: string) {
  if (!input) throw new Error("未找到输入框");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const search = (view: ParentNode, value: string) =>
  type(view.querySelector<HTMLInputElement>(".trace-search input, input.trace-search"), value);

describe("合并前评审问题", () => {
  it("自动重试换了尝试后清空重读，不接着用旧事件和游标", async () => {
    vi.useFakeTimers();
    const api = apiFor(detail(true));
    api.getRun
      .mockResolvedValueOnce(detail(true, { status: "running" }))
      .mockResolvedValue({ ...detail(true, { status: "running" }), attemptId: "attempt_2" });
    api.readTrajectory
      .mockResolvedValueOnce(page([say(1, "旧尝试第一页")], "c1"))
      .mockResolvedValueOnce(page([say(2, "旧尝试第二页")]))
      .mockResolvedValue(page([say(1, "新尝试回复")]));
    const view = trace(api);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(view.textContent).toContain("新尝试回复");
    expect(view.textContent).not.toContain("旧尝试");
    expect(api.readTrajectory.mock.calls.at(-1)).toEqual([
      "tenant_a",
      "run_1",
      "attempt_2",
      undefined,
    ]);
  });

  it("步骤完成后仍选中同一步，页签不复位", async () => {
    vi.useFakeTimers();
    const api = apiFor(detail(true, { status: "running" }));
    const events = sampleEvents();
    api.readTrajectory
      .mockResolvedValueOnce(page(events.slice(0, 3)))
      .mockResolvedValue(page(events));
    const view = trace(api);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    act(() => rows(view).at(-1)?.click());
    act(() => button("原始内容").click());
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(selectedRow(view)?.textContent).toContain("bash");
    expect(view.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("原始内容");
  });

  it("离开详情后不再继续翻页读正文", async () => {
    const api = apiFor(detail(true));
    const first = Promise.withResolvers<RunTrajectoryPageDto>();
    api.readTrajectory.mockReturnValueOnce(first.promise);
    trace(api);
    await settle();
    act(() => roots.pop()?.unmount());
    await act(async () => first.resolve(page([say(1, "第一页")], "c1")));
    await settle();
    expect(api.readTrajectory).toHaveBeenCalledTimes(1);
  });

  it("运行中一次详情请求失败后下一轮照常再取；权限收回则停下", async () => {
    vi.useFakeTimers();
    const running = detail(true, { status: "running" });
    const api = apiFor(running);
    api.getRun
      .mockResolvedValueOnce(running)
      .mockRejectedValueOnce(new AdminApiError("暂时不可用", 503, true))
      .mockResolvedValueOnce(running)
      .mockRejectedValueOnce(new AdminApiError("没有权限", 403, false));
    const view = trace(api);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(view.textContent).toContain(secret);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(api.getRun).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(api.getRun).toHaveBeenCalledTimes(4);
    expect(view.textContent).not.toContain(secret);
  });

  it("证据在另一次尝试里或被搜索挡住时，点一次就定位到", async () => {
    const screening = {
      status: "completed",
      category: "tool",
      evidence: { attemptId: "attempt_1", sequence: 1 },
    } as unknown as NonNullable<RunDetailDto["run"]["screening"]>;
    const value = detail(true, { screening, attempts: twoAttempts });
    const api = apiFor(value);
    api.getRun.mockImplementation((async (_t: string, _r: string, attemptId?: string) => ({
      ...value,
      attemptId: attemptId ?? "attempt_2",
    })) as never);
    api.readTrajectory.mockImplementation((async (_t: string, _r: string, attemptId: string) =>
      page(
        attemptId === "attempt_1"
          ? [say(1, "证据所在回复"), say(2, "旧尝试末尾回复")]
          : [say(1, "新尝试回复")],
      )) as never);
    const view = trace(api);
    await settle();
    const jumpToEvidence = async () => {
      act(() => view.querySelector<HTMLButtonElement>('button[aria-label="更多"]')?.click());
      await settle();
      act(() => button("定位出错事件 (#1)").click());
      await settle();
    };
    await jumpToEvidence();
    expect(selectedRow(view)?.textContent).toContain("证据所在回复");
    search(view, "末尾");
    expect(rows(view)).toHaveLength(1);
    await jumpToEvidence();
    expect(selectedRow(view)?.textContent).toContain("证据所在回复");
  });

  it("提前停止的运行在没有步骤和搜索时都说明已停止", async () => {
    const cancelled = detail(true, { status: "cancelled" });
    const empty = trace(
      apiFor({ ...cancelled, timeline: { ...cancelled.timeline, records: [] } }, []),
    );
    const searched = trace(apiFor(cancelled));
    await settle();
    expect(empty.textContent).toContain("这次运行已停止");
    search(searched, "bash");
    expect(searched.textContent).toContain("这次运行已停止");
  });

  it("英文界面的子任务标签和结构摘要不出现中文", async () => {
    const english = (api: RunExplorerApiContract) =>
      render(
        <UiLocaleProvider initialLocale="en">
          <RunTrace api={api} tenantId="tenant_a" runId="run_1" />
        </UiLocaleProvider>,
      );
    const full = english(apiFor(detail(true), [say(1, "main"), say(1, "child", "child-a")]));
    const outline = english(apiFor(detail(false)));
    await settle();
    expect(full.textContent).toContain("Subtask: child-a");
    expect(full.textContent).not.toContain("子任务");
    expect(rows(outline)[0]?.textContent).not.toContain("模型回复");
  });

  it("最后的回复和复制只取主 Agent 的", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const view = trace(apiFor(detail(true), [say(1, "主回复"), say(9, "子任务回复", "child-a")]));
    await settle();
    expect(selectedRow(view)?.textContent).toContain("主回复");
    act(() => view.querySelector<HTMLButtonElement>('button[aria-label="更多"]')?.click());
    await settle();
    act(() => button("复制问题和回复").click());
    expect(writeText).toHaveBeenCalledWith("运行后无法导出报告\n\n主回复");
  });

  it("找到出错步骤时不再另起失败行，找不到时才用它说明原因", async () => {
    const attempts = [
      {
        attemptId: "attempt_1",
        status: "failed" as const,
        stage: "finished" as const,
        createdAt: "2026-11-19T00:00:01.000Z",
        modelFailure: { category: "quota_exhausted" as const, httpStatus: 429 },
      },
    ];
    const failed = detail(true, { status: "failed", attempts });
    const found = trace(apiFor(failed, sampleEvents(true)));
    const missing = trace(apiFor(failed));
    await settle();
    expect(found.querySelector('[role="alert"]')).toBeNull();
    expect(found.querySelector(".trace-failure")?.textContent).toContain("HTTP 429");
    expect(missing.querySelector('[role="alert"]')?.textContent).toContain("HTTP 429");
  });
});

describe("轨迹数据", () => {
  it("刷新从最后一页游标续读，达到上限时停下", async () => {
    const events = sampleEvents();
    const read = vi.fn(async (_t: string, _r: string, _a: string, cursor?: string) =>
      cursor === undefined
        ? { events: events.slice(0, 2), bytes: 10, hasMore: true, nextCursor: "c1" }
        : { events: events.slice(2), bytes: 10, hasMore: false },
    );
    const first = await loadTraceEvents(read, "tenant_a", "run_1", "attempt_1");
    const second = await loadTraceEvents(read, "tenant_a", "run_1", "attempt_1", {
      previous: first,
    });
    expect(second.events).toHaveLength(events.length);
    expect(read.mock.calls.map((call) => call[3])).toEqual([undefined, "c1", "c1"]);
    const capped = await loadTraceEvents(read, "tenant_a", "run_1", "attempt_1", {
      limits: { events: 3, bytes: 1_000 },
    });
    expect(capped.limited).toBe(true);
    expect(capped.events).toHaveLength(2);
  });

  it("输入行只显示用户原话，运行时前置块不挤掉它，原始内容保留全文", () => {
    const block = (name: string, body: string) => `[${name} schema=1]\n${body}\n[/${name}]\n`;
    const full = `${block("RUNTIME_REQUEST_TIME", "{}")}以下是记忆\n生成月报`;
    const records = projectTrace([ev(1, { type: "prompt", text: full })]).records;
    const [step] = stepsFromTrajectory(records, false, "生成月报");
    expect(step?.kind === "input" && step.text).toBe("生成月报");
    expect(JSON.stringify(step?.raw)).toContain("RUNTIME_REQUEST_TIME");
    // 不知道用户原话时只去掉运行时块。
    const [unknown] = stepsFromTrajectory(records, false);
    expect(unknown?.kind === "input" && unknown.text).toBe("以下是记忆\n生成月报");
  });

  it("中途插话恰好以首轮原话结尾时保留整句", () => {
    const records = projectTrace([
      ev(1, { type: "prompt", text: "继续" }),
      ev(2, { type: "steer", text: "按昨天口径继续" }),
    ]).records;
    const steps = stepsFromTrajectory(records, false, "继续");
    expect(steps.map((step) => step.kind === "input" && step.text)).toEqual([
      "继续",
      "按昨天口径继续",
    ]);
  });

  it("主、子 Agent 分 Session 投影并按时间排序，同毫秒保持原顺序", () => {
    const events = [
      ev(1, assistant([{ type: "text", text: "主回复" }])),
      ev(1, assistant([{ type: "text", text: "子回复" }]), "child-a"),
      ev(2, assistant([{ type: "text", text: "第二条" }])),
    ].map((event, index) =>
      index === 2
        ? { ...event, monotonicOffsetMs: 100, occurredAt: "2026-11-19T00:00:01.100Z" }
        : event,
    );
    const steps = stepsFromTrajectory(projectTrace(events).records, false);
    expect(new Set(steps.map((step) => step.id)).size).toBe(3);
    expect(steps.map((step) => step.sessionLabel)).toContain("child-a");
    const main = steps.filter((step) => step.sessionLabel === "").map((step) => step.reply);
    expect(main).toEqual(["主回复", "第二条"]);
  });

  it("第一步系统步骤显示模型供应商名称，不再暴露自定义 providerKey", async () => {
    const events = [
      ev(1, {
        type: "session_created",
        model: { provider: "custom-0aa1014a-add", id: "hy4-flash" },
      }),
      ...sampleEvents().map((item, idx) => ({ ...item, sequence: idx + 2 })),
    ];
    const view = trace(apiFor(detail(true), events), {
      modelProviderApi: {
        listModelProviders: vi.fn(async () => [
          {
            revision: 1,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
            createdBy: "admin",
            status: "active" as const,
            versionToken: 1,
            probeStatus: "healthy" as const,
            configuration: {
              providerKey: "custom-0aa1014a-add",
              displayName: "腾讯混元",
              protocol: "openai-completions" as const,
              baseUrl: "https://api.example.test/v1",
              credentialConfigured: true,
              defaultModelId: "hy4-flash",
              models: [],
            },
          },
        ]),
      },
    });
    await settle();
    const firstRow = rows(view)[0]?.textContent ?? "";
    expect(firstRow).toContain("会话开始 · 腾讯混元 / hy4-flash");
    expect(firstRow).not.toContain("custom-0aa1014a-add");
  });

  it("供应商目录读取失败时第一步只显示模型名", async () => {
    const events = [
      ev(1, {
        type: "session_created",
        model: { provider: "custom-0aa1014a-add", id: "hy4-flash" },
      }),
      ...sampleEvents().map((item, idx) => ({ ...item, sequence: idx + 2 })),
    ];
    const view = trace(apiFor(detail(true), events), {
      modelProviderApi: {
        listModelProviders: vi.fn(async () => Promise.reject(new Error("unavailable"))),
      },
    });
    await settle();
    const firstRow = rows(view)[0]?.textContent ?? "";
    expect(firstRow).toContain("会话开始 · hy4-flash");
    expect(firstRow).not.toContain("custom-0aa1014a-add");
  });
});
