// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import type { InternalTrajectoryEventV1 } from "@hoox/trajectory";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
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
    const view = trace(apiFor(detail(true)), { embedded: true });
    await settle();
    expect(view.querySelector("h1")).toBeNull();
    expect(view.querySelector('button[aria-label="更多"]')).toBeNull();
    expect(view.querySelector("a")?.getAttribute("href")).toContain("runs/tenant_a/run_1");
    expect(rows(view).length).toBeGreaterThan(0);
  });

  it("管理台路由挂载运行详情", async () => {
    const api = apiFor(detail(false));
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
    expect(view.querySelector(".ant-menu-item-selected")?.textContent).toContain("运行记录");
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
    expect(steps.map((step) => step.sessionLabel)).toContain("子任务：child-a");
    const main = steps.filter((step) => step.sessionLabel === "").map((step) => step.reply);
    expect(main).toEqual(["主回复", "第二条"]);
  });
});
