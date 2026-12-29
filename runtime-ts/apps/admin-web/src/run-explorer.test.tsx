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
import {
  DeepSeekTrajectoryDebugger,
  loadTrajectoryPages,
  RunExplorerDetail,
  RunExplorerList,
} from "./run-explorer.js";
import {
  type RunDetailDto,
  RunExplorerApi,
  type RunExplorerApiContract,
  type RunSummaryDto,
  type RunTrajectoryPageDto,
} from "./run-explorer-api.js";
import { settle } from "./testing/query-client-registry.js";

const roots: Root[] = [];
const secret = "SECRET-模型正文";

const summary: RunSummaryDto = {
  tenantId: "tenant_a",
  runId: "run_1",
  threadId: "thread_1",
  threadTitle: "无法导出报告",
  userInput: "运行后无法导出报告",
  userEmail: "operator@example.invalid",
  agentDisplayName: "报表助手",
  status: "failed",
  createdAt: "2026-11-19T00:00:00.000Z",
  updatedAt: "2026-11-19T00:00:12.000Z",
  agentDefinitionId: "agent_reporter",
  agentRevisionId: null,
  origin: null,
  attemptCount: 1,
  latestAttemptId: "attempt_1",
  finishedAt: "2026-11-19T00:00:12.000Z",
  durationMs: 12_000,
  modelCalls: 3,
  toolCalls: 2,
  failedToolCalls: 1,
  errorCount: 1,
  usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 800, generationDurationMs: 900 },
};

function detail(contentAccess: boolean): RunDetailDto {
  return {
    run: {
      ...summary,
      attempts: [
        {
          attemptId: "attempt_1",
          status: "failed",
          stage: "finished",
          createdAt: "2026-11-19T00:00:01.000Z",
        },
      ],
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
          detail: { stopReason: "stop" },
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

function apiFixture(contentAccess: boolean) {
  return {
    listRuns: vi.fn(async (filters: Parameters<RunExplorerApiContract["listRuns"]>[0]) => ({
      items: [{ ...summary, runId: filters.cursor === undefined ? "run_1" : "run_2" }],
      ...(filters.cursor === undefined ? { nextCursor: "cursor-1" } : {}),
      contentAccess,
    })),
    getRun: vi.fn(async () => {
      const base = detail(contentAccess);
      return contentAccess
        ? {
            ...base,
            auditId: "run_content_audit_1",
            timeline: {
              ...base.timeline,
              records: base.timeline.records.map((record) => ({
                ...record,
                summary: secret,
                detail: { text: secret },
              })),
            },
          }
        : base;
    }),
    readRunContent: vi.fn(async () => {
      const base = detail(true);
      return {
        ...base,
        auditId: "run_content_audit_1",
        timeline: {
          ...base.timeline,
          records: base.timeline.records.map((record) => ({
            ...record,
            summary: secret,
            detail: { text: secret },
          })),
        },
      };
    }),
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

function button(container: HTMLElement, text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (match === undefined) throw new Error(`未找到按钮：${text}`);
  return match;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("运行记录列表", () => {
  it.each([
    ["zh-CN", "接入用户 crm:42", "旧助手（已停用）"],
    ["en", "API user crm:42", "旧助手 (Disabled)"],
  ] as const)(
    "%s：终端用户显示接入方标识，已停用 Agent 仍可筛选并标注",
    async (locale, user, old) => {
      const api = apiFixture(false);
      const { userEmail: _email, ...run } = summary;
      api.listRuns.mockResolvedValue({
        items: [{ ...run, userDisplayName: "crm:42", userSource: "api_mapping" }],
        contentAccess: false,
      });
      const agent = (id: string, status: string, displayName: string) => ({
        definition: { id, status },
        revision: { displayName },
      });
      const agentApi = {
        listAgentDefinitions: async () => ({
          canManage: true,
          items: [
            agent("agent_old", "disabled", "旧助手"),
            agent("agent_reporter", "published", "报表助手"),
          ],
        }),
      } as never;
      const container = render(
        <UiLocaleProvider initialLocale={locale}>
          <RunExplorerList api={api} agentApi={agentApi} onOpen={vi.fn()} />
        </UiLocaleProvider>,
      );
      await settle();
      expect(container.querySelector("tbody tr")?.textContent).toContain(user);
      const options = [...container.querySelectorAll("option")].map((option) => option.textContent);
      expect(options.indexOf(old)).toBeGreaterThan(options.indexOf("报表助手"));
    },
  );

  it("最新 Attempt 被弃用时，列表仍按 Run 状态显示", async () => {
    const api = apiFixture(false);
    api.listRuns.mockResolvedValue({
      items: [{ ...summary, status: "running", latestAttemptStatus: "abandoned" }],
      contentAccess: false,
    });
    const container = render(<RunExplorerList api={api} onOpen={vi.fn()} />);
    await settle();
    const row = container.querySelector("tbody tr");
    expect(row?.textContent).toContain("运行中");
    expect(row?.textContent).not.toContain("需要恢复");
  });

  it("展示结构化指标、提交筛选并按游标加载下一页", async () => {
    const api = apiFixture(false);
    const onOpen = vi.fn();
    const container = render(<RunExplorerList api={api} onOpen={onOpen} />);
    await settle();

    const row = container.querySelector("tbody tr");
    expect(row?.querySelector('[aria-label="复制运行 ID"]')?.getAttribute("title")).toBe("run_1");
    expect(row?.querySelector("time")?.textContent).not.toContain(":");
    expect(row?.querySelector("time")?.title).toContain(":");
    expect(row?.textContent).toContain("失败");
    expect(row?.textContent).toContain("12.0 s");
    expect(row?.textContent).toContain("2,000 / 300");
    expect(row?.textContent).toContain("运行后无法导出报告");
    expect(row?.textContent).toContain("报表助手");
    expect(row?.querySelector('[title="agent_reporter"]')).not.toBeNull();
    expect(container.querySelectorAll("thead th")).toHaveLength(6);

    const search = container.querySelector<HTMLInputElement>('[aria-label="搜索用户问题"]');
    if (!search) throw new Error("缺少用户问题搜索字段");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "导出报告",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button(container, "查询").click());
    await settle();
    expect(api.listRuns).toHaveBeenLastCalledWith({
      origin: "formal",
      excludeArchived: true,
      search: "导出报告",
    });

    const status = container.querySelector<HTMLSelectElement>('select[aria-label="状态"]');
    if (status === null) throw new Error("缺少状态筛选");
    act(() => {
      status.value = "failed";
      status.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button(container, "查询").click());
    await settle();
    expect(api.listRuns).toHaveBeenLastCalledWith({
      origin: "formal",
      excludeArchived: true,
      status: "failed",
      search: "导出报告",
    });

    await act(async () => button(container, "加载更多").click());
    await settle();
    expect(api.listRuns).toHaveBeenLastCalledWith({
      origin: "formal",
      excludeArchived: true,
      status: "failed",
      search: "导出报告",
      cursor: "cursor-1",
    });
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);

    act(() => button(container, "查看").click());
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ runId: "run_1" }));
  });
});

describe("运行详情", () => {
  it("详情不把中断的 Attempt 误显示为 Run 失败或停摆", async () => {
    const api = apiFixture(false);
    api.getRun.mockResolvedValue({
      ...detail(false),
      run: { ...detail(false).run, status: "running", latestAttemptStatus: "abandoned" },
    });
    const container = render(<RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" />);
    await settle();
    expect(container.querySelector(".workspace-page-meta")?.textContent).toContain("运行中");
    expect(container.querySelector(".run-detail-metrics")?.textContent).toContain(
      "调用次数（模型 / 工具）",
    );
    expect(container.querySelector(".run-detail-metrics")?.textContent).not.toContain("等待恢复");
    expect(container.textContent).toContain("运行中，数值为打开时的快照。");
  });

  it("非管理员详情只展示结构且不含正文", async () => {
    const api = apiFixture(false);
    const container = render(
      <RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" onBack={vi.fn()} />,
    );
    await settle();

    expect(container.textContent).toContain("模型回复");
    expect(container.textContent).not.toContain(secret);
    expect(container.textContent).not.toContain("查看正文");
    expect(api.readRunContent).not.toHaveBeenCalled();
  });

  it("管理员打开详情即展示正文，后台静默记录审计", async () => {
    const api = apiFixture(true);
    const container = render(
      <RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" onBack={vi.fn()} />,
    );
    await settle();
    expect(container.textContent).toContain(secret);
    expect(container.querySelector(".run-reply")?.textContent).toBe(secret);
    expect(container.textContent).not.toContain("查看正文");
  });

  it("回复直接渲染 Markdown 表格与代码块", async () => {
    const api = apiFixture(true);
    const base = detail(true);
    api.getRun.mockResolvedValue({
      ...base,
      timeline: {
        ...base.timeline,
        records: base.timeline.records.map((record) => ({
          ...record,
          detail: { text: "## 核对结果\n\n|项目|数量|\n|---|---|\n|订单|23|\n\n```json\n{}\n```" },
        })),
      },
    });
    const view = render(<RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" />);
    await settle();
    expect(view.querySelector(".run-reply table td")?.textContent).toBe("订单");
    expect(view.querySelector(".run-reply pre code")?.textContent?.trim()).toBe("{}");
  });
  it("显示按轮分组的轨迹并联动搜索、展开、复制与汇总", async () => {
    const rawEvents = [
      {
        schemaVersion: 1 as const,
        sequence: 1,
        occurredAt: "2026-11-19T00:00:01.000Z",
        monotonicOffsetMs: 0,
        source: "runtime" as const,
        type: "prompt",
        event: { type: "prompt", text: "生成月报" },
      },
      {
        schemaVersion: 1 as const,
        sequence: 2,
        occurredAt: "2026-11-19T00:00:01.100Z",
        monotonicOffsetMs: 100,
        source: "pi" as const,
        type: "turn_start",
        event: { type: "turn_start" },
      },
      {
        schemaVersion: 1 as const,
        sequence: 3,
        occurredAt: "2026-11-19T00:00:01.200Z",
        monotonicOffsetMs: 200,
        source: "pi" as const,
        type: "message_start",
        event: { type: "message_start", message: { role: "assistant" } },
      },
      {
        schemaVersion: 1 as const,
        sequence: 4,
        occurredAt: "2026-11-19T00:00:03.200Z",
        monotonicOffsetMs: 2200,
        source: "pi" as const,
        type: "message_end",
        event: {
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "已完成" }],
            usage: { input: 120, output: 60, cacheRead: 30, cacheWrite: 0 },
          },
        },
      },
      {
        schemaVersion: 1 as const,
        sequence: 5,
        occurredAt: "2026-11-19T00:00:03.300Z",
        monotonicOffsetMs: 2300,
        source: "pi" as const,
        type: "tool_execution_start",
        event: { type: "tool_execution_start", toolName: "bash", toolCallId: "call-1" },
      },
      {
        schemaVersion: 1 as const,
        sequence: 6,
        occurredAt: "2026-11-19T00:00:03.325Z",
        monotonicOffsetMs: 2325,
        source: "pi" as const,
        type: "tool_execution_end",
        event: {
          type: "tool_execution_end",
          toolName: "bash",
          toolCallId: "call-1",
          args: { command: "pwd" },
          result: "/workspace",
        },
      },
    ].map((event) => ({
      ...event,
      agentThreadId: "agent-a",
      agentTurnId: "turn-a",
    })) as unknown as RunTrajectoryPageDto["events"];
    const api = {
      ...apiFixture(true),
      readTrajectory: vi.fn(async (_tenantId, _runId, _attemptId, cursor) =>
        cursor === undefined
          ? {
              events: rawEvents.slice(0, 3),
              bytes: 100,
              hasMore: true,
              nextCursor: "cursor-1",
            }
          : { events: rawEvents.slice(3), bytes: 100, hasMore: false },
      ),
    } satisfies RunExplorerApiContract;
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const container = render(<RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" />);
    await settle();

    expect(api.readTrajectory).toHaveBeenNthCalledWith(
      1,
      "tenant_a",
      "run_1",
      "attempt_1",
      undefined,
    );
    expect(api.readTrajectory).toHaveBeenNthCalledWith(
      2,
      "tenant_a",
      "run_1",
      "attempt_1",
      "cursor-1",
    );
    expect(api.readTrajectory).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("第 1 轮");
    expect(container.textContent).toContain("333.3 tok/s");
    expect(container.textContent).toContain("40%");
    const bar = container.querySelector<HTMLButtonElement>('[aria-label*="bash"]');
    if (bar === null) throw new Error("缺少轨迹泳道记录");
    act(() => bar.click());
    expect(container.querySelector(".trajectory-entry.selected")?.textContent).toContain(
      "执行命令",
    );

    const toggle = [
      ...container.querySelectorAll<HTMLButtonElement>(".trajectory-entry-toggle"),
    ].find((candidate) => candidate.textContent?.includes("执行命令"));
    if (toggle === undefined) throw new Error("缺少轨迹账本行");
    act(() => toggle.click());
    expect(container.textContent).toContain('"command": "pwd"');
    await act(async () => button(container, "复制 JSON").click());
    expect(writeText).toHaveBeenCalledWith(
      JSON.stringify(
        {
          type: "tool_execution",
          sequenceStart: 5,
          sequenceEnd: 6,
          rawEventCount: 2,
          callId: "call-1",
          name: "bash",
          start: {
            type: "tool_execution_start",
            toolName: "bash",
            toolCallId: "call-1",
          },
          updates: [],
          end: {
            type: "tool_execution_end",
            toolName: "bash",
            toolCallId: "call-1",
            args: { command: "pwd" },
            result: "/workspace",
          },
        },
        null,
        2,
      ),
    );

    const search = container.querySelector<HTMLInputElement>('[aria-label="搜索轨迹"]');
    if (search === null) throw new Error("缺少轨迹搜索框");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "bash",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelectorAll(".trajectory-entry-toggle")).toHaveLength(1);
  });

  it("跨页聚合完整记录并在读取上限处标记部分汇总", async () => {
    const event = (sequence: number, type: string, body: Record<string, unknown>) => ({
      schemaVersion: 1 as const,
      sequence,
      occurredAt: "2026-11-19T00:00:01.000Z",
      monotonicOffsetMs: sequence * 10,
      source: "pi" as const,
      type,
      event: body as InternalTrajectoryEventV1["event"],
      agentThreadId: "agent-a",
      agentTurnId: "turn-a",
    });
    const pages = [
      {
        events: [
          event(1, "message_start", { type: "message_start", message: { role: "assistant" } }),
        ],
        bytes: 50,
        hasMore: true,
        nextCursor: "cursor-1",
      },
      {
        events: [
          event(2, "message_update", {
            type: "message_update",
            assistantMessageEvent: {
              type: "text_delta",
              delta: "跨页",
              partial: { role: "assistant" },
            },
          }),
          event(3, "message_end", {
            type: "message_end",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "跨页完成" }],
              usage: { input: 2, output: 4 },
            },
          }),
        ],
        bytes: 80,
        hasMore: false,
      },
    ];
    const firstPage = pages[0];
    const secondPage = pages[1];
    if (firstPage === undefined || secondPage === undefined) {
      throw new Error("轨迹分页夹具不完整");
    }
    const readPage = vi.fn(
      async (_tenantId: string, _runId: string, _attemptId: string, cursor?: string) =>
        cursor === undefined ? firstPage : secondPage,
    );
    const progress: { events: number; bytes: number }[] = [];
    const complete = await loadTrajectoryPages(
      readPage,
      "tenant_a",
      "run_a",
      "attempt_a",
      (value) => progress.push(value),
    );
    expect(readPage).toHaveBeenCalledTimes(2);
    expect(complete.partial).toBe(false);
    expect(complete.stats.events).toBe(3);
    expect(complete.records).toHaveLength(1);
    expect(complete.stats.outputTokens).toBe(4);
    expect(progress.at(-1)?.events).toBe(3);

    const capped = await loadTrajectoryPages(
      readPage,
      "tenant_a",
      "run_a",
      "attempt_a",
      () => undefined,
      {
        events: 2,
        bytes: 60,
      },
    );
    expect(capped.partial).toBe(true);
    expect(capped.loadedEvents).toBe(1);
    expect(capped.stats.events).toBe(1);
    const partialView = render(
      <DeepSeekTrajectoryDebugger trajectory={capped} usage={summary.usage} />,
    );
    expect(partialView.textContent).toContain("汇总仅覆盖已加载部分");
    expect(partialView.textContent).toContain("更多");
    expect(partialView.textContent).not.toContain("缓存命中率");
  });

  it("主 Agent 与子 Agent 按独立 Session 投影并以统一时间排序", async () => {
    const makeEvent = (
      sequence: number,
      agentThreadId: string,
      agentTurnId: string,
      occurredAt: string,
      type: string,
      body: unknown,
    ) => ({
      schemaVersion: 1 as const,
      sequence,
      occurredAt,
      monotonicOffsetMs: sequence,
      source: "pi" as const,
      type,
      event: body as InternalTrajectoryEventV1["event"],
      agentThreadId,
      agentTurnId,
    });
    const events = [
      makeEvent(1, "", "", "2026-11-19T00:00:01.000Z", "message_start", {
        type: "message_start",
        message: { role: "assistant" },
      }),
      makeEvent(2, "", "", "2026-11-19T00:00:02.000Z", "message_end", {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "主回复" }] },
      }),
      makeEvent(1, "child-a", "turn-a", "2026-11-19T00:00:03.000Z", "message_start", {
        type: "message_start",
        message: { role: "assistant" },
      }),
      makeEvent(2, "child-a", "turn-a", "2026-11-19T00:00:04.000Z", "message_end", {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "子回复" }] },
      }),
    ];
    const trajectory = await loadTrajectoryPages(
      async () => ({ events, bytes: 100, hasMore: false }),
      "tenant_a",
      "run_a",
      "attempt_a",
      () => undefined,
    );
    expect(new Set(trajectory.records.map((record) => record.id)).size).toBe(
      trajectory.records.length,
    );
    expect(trajectory.records.map((record) => record.sessionLabel)).toContain("子任务：child-a");
    expect(trajectory.records.map((record) => record.monotonicOffsetMs)).toEqual(
      [...trajectory.records.map((record) => record.monotonicOffsetMs)].sort((a, b) => a - b),
    );
    const view = render(
      <DeepSeekTrajectoryDebugger trajectory={trajectory} usage={summary.usage} />,
    );
    const entries = [...view.querySelectorAll<HTMLElement>(".trajectory-entry")];
    expect(entries).toHaveLength(2);
    const toggles = [...view.querySelectorAll<HTMLButtonElement>(".trajectory-entry-toggle")];
    act(() => toggles[0]?.click());
    expect(toggles[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(toggles[1]?.getAttribute("aria-expanded")).toBe("false");
    act(() => toggles[1]?.click());
    expect(toggles.every((toggle) => toggle.getAttribute("aria-expanded") === "true")).toBe(true);
    expect(view.querySelectorAll(".trajectory-entry.selected")).toHaveLength(1);
    expect(view.querySelectorAll(".trajectory-entry.selected")[0]).toBe(entries[1]);
  });

  it("同一 Session 内同毫秒事件保持原有先后顺序", async () => {
    const occurredAt = "2026-11-19T00:00:01.000Z";
    const events = Array.from({ length: 12 }, (_, index) => index + 1).flatMap((n) => [
      {
        schemaVersion: 1 as const,
        sequence: n * 2 - 1,
        occurredAt,
        monotonicOffsetMs: n * 2 - 1,
        source: "pi" as const,
        type: "message_start",
        event: {
          type: "message_start",
          message: { role: "assistant" },
        } as InternalTrajectoryEventV1["event"],
        agentThreadId: "",
        agentTurnId: "",
      },
      {
        schemaVersion: 1 as const,
        sequence: n * 2,
        occurredAt,
        monotonicOffsetMs: n * 2,
        source: "pi" as const,
        type: "message_end",
        event: {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: `回复${n}号` }] },
        } as InternalTrajectoryEventV1["event"],
        agentThreadId: "",
        agentTurnId: "",
      },
    ]);
    const trajectory = await loadTrajectoryPages(
      async () => ({ events, bytes: 100, hasMore: false }),
      "tenant_a",
      "run_a",
      "attempt_a",
      () => undefined,
    );
    const view = render(
      <DeepSeekTrajectoryDebugger trajectory={trajectory} usage={summary.usage} />,
    );
    const text = view.textContent ?? "";
    const positions = Array.from({ length: 12 }, (_, index) => text.indexOf(`回复${index + 1}号`));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("长轨迹仅挂载当前窗口，未展开的详情不会被序列化", async () => {
    const base = await loadTrajectoryPages(
      async () => ({ events: [], bytes: 0, hasMore: false }),
      "tenant_a",
      "run_a",
      "attempt_a",
      () => undefined,
    );
    const toJSON = vi.fn(() => "详情");
    const records = Array.from({ length: 25_000 }, (_, n) => ({
      id: String(n),
      sessionId: "main/",
      sessionLabel: "主 Agent",
      turn: 1,
      lane: "tools" as const,
      kind: "tool",
      label: "调用",
      summary: `记录-${n}`,
      startedAt: "",
      monotonicOffsetMs: n,
      durationMs: 1,
      isError: false,
      detail: { toJSON },
    }));
    const container = render(
      <DeepSeekTrajectoryDebugger trajectory={{ ...base, records }} usage={summary.usage} />,
    );
    const rows = () => container.querySelectorAll<HTMLButtonElement>(".trajectory-entry-toggle");
    const mounted = rows().length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(50);
    expect(container.querySelectorAll(".trajectory-bar")).toHaveLength(mounted);
    act(() => button(container, "下一组").click());
    expect(rows()[0]?.textContent).toContain(`记录-${mounted}`);
    expect(toJSON).not.toHaveBeenCalled();
    act(() => rows()[0]?.click());
    expect(toJSON).toHaveBeenCalledTimes(1);
  });

  it("超大事件占位明确标记部分汇总", async () => {
    const oversized = {
      schemaVersion: 1 as const,
      sequence: 1,
      occurredAt: "2026-11-22T00:00:00.000Z",
      monotonicOffsetMs: 1,
      source: "pi" as const,
      type: "large_event",
      event: { $cubeInternalType: "truncated", originalSize: 3_000_000 },
      agentThreadId: "agent-a",
      agentTurnId: "turn-a",
      truncated: true,
    };
    const trajectory = await loadTrajectoryPages(
      // 序号 3 之前的两条没有读到。
      async () => ({ events: [{ ...oversized, sequence: 3 }], bytes: 0, hasMore: false }),
      "tenant_a",
      "run_a",
      "attempt_a",
      () => undefined,
    );
    expect(trajectory.partial).toBe(true);
    expect(trajectory.truncatedEvents).toBe(1);
    expect(trajectory.missingEvents).toBe(2);
    const partialView = render(
      <DeepSeekTrajectoryDebugger trajectory={trajectory} usage={summary.usage} />,
    );
    expect(partialView.textContent).toContain("1 条超大事件已省略内容");
    expect(partialView.textContent).toContain("轨迹缺少 2 条事件");
    expect(partialView.textContent).toContain("汇总仅覆盖已加载部分");
  });

  it("真实 RunExplorerApi 读取完整轨迹时保留实例上下文", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/trajectory?")) {
        return Response.json({ data: { events: [], bytes: 0, hasMore: false } });
      }
      return Response.json({ data: detail(true) });
    });
    const api = Object.assign(
      new RunExplorerApi(fetcher, "/v1/admin/control", () => "Bearer placeholder"),
      {
        getRun: async () => detail(true),
        readRunContent: async () => ({ ...detail(true), auditId: "audit_placeholder" }),
      },
    ) satisfies RunExplorerApiContract;
    const container = render(<RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" />);
    await settle();
    expect(fetcher.mock.calls.map(([input]) => String(input))).toContain(
      "/v1/admin/control/runs/tenant_a/run_1/trajectory?attemptId=attempt_1",
    );
    expect(container.textContent).not.toContain("完整轨迹读取失败");
  });

  it("轨迹接口故障明确提示，不伪装成旧 Run", async () => {
    const api = {
      ...apiFixture(true),
      readTrajectory: vi.fn(async () => {
        throw new Error("unavailable");
      }),
    } satisfies RunExplorerApiContract;
    const container = render(<RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" />);
    await settle();
    expect(container.textContent).toContain("完整轨迹读取失败");
    expect(container.textContent).not.toContain("早于完整轨迹记录");
    expect(container.querySelector(".run-timeline")).not.toBeNull();
  });

  it("实时侧栏从排队串行刷新到终态", async () => {
    vi.useFakeTimers();
    const api = apiFixture(true);
    const base = detail(true);
    api.getRun
      .mockResolvedValueOnce({ ...base, run: { ...base.run, status: "queued" } })
      .mockResolvedValueOnce({ ...base, run: { ...base.run, status: "waiting" } })
      .mockResolvedValueOnce({ ...base, run: { ...base.run, status: "succeeded", modelCalls: 5 } });
    const container = render(
      <RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" live />,
    );
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(container.textContent).toContain("排队中");
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(container.textContent).toContain("等待回答");
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(api.getRun).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain("成功");
    expect(api.readRunContent).not.toHaveBeenCalled();
    expect(container.textContent).toContain("模型回复");
  });

  it("刷新发现操作者失去正文权限后只显示结构", async () => {
    vi.useFakeTimers();
    const api = apiFixture(true);
    const base = detail(true);
    api.getRun
      .mockResolvedValueOnce({ ...base, run: { ...base.run, status: "running" } })
      .mockResolvedValueOnce(detail(false));
    const container = render(
      <RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" live />,
    );
    await act(async () => vi.advanceTimersByTimeAsync(0));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(container.textContent).toContain("模型回复");
    expect(container.textContent).not.toContain(secret);
    expect(container.textContent).not.toContain("run_content_audit_1");
    expect(api.readRunContent).not.toHaveBeenCalled();
  });

  it("慢请求不重叠；离开侧栏后迟到的结构响应不再排队刷新", async () => {
    vi.useFakeTimers();
    const api = apiFixture(false);
    const pending = Promise.withResolvers<RunDetailDto>();
    api.getRun.mockReturnValueOnce(pending.promise);
    render(<RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" live />);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(api.getRun).toHaveBeenCalledTimes(1);
    act(() => roots.pop()?.unmount());
    const base = detail(false);
    await act(async () => pending.resolve({ ...base, run: { ...base.run, status: "running" } }));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(api.getRun).toHaveBeenCalledTimes(1);
    expect(api.readRunContent).not.toHaveBeenCalled();
  });

  it("管理台路由在运营分组下挂载运行记录详情", async () => {
    const api = apiFixture(false);
    const container = render(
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
    expect(container.querySelector(".platform-page-context")?.textContent).toContain("运行记录");
    expect(container.querySelector(".ant-menu-item-selected")?.textContent).toContain("运行记录");
  });

  it("列表只支持 Run 状态筛选，点击整行可进入详情", async () => {
    const api = apiFixture(false);
    const onOpen = vi.fn();
    const container = render(<RunExplorerList api={api} onOpen={onOpen} />);
    await settle();

    const statusSelect = container.querySelector<HTMLSelectElement>('select[aria-label="状态"]');
    if (!statusSelect) throw new Error("未找到状态筛选下拉框");
    expect([...statusSelect.options].map((option) => option.value)).toEqual([
      "",
      "queued",
      "running",
      "waiting",
      "succeeded",
      "failed",
      "cancelled",
    ]);
    act(() => {
      statusSelect.value = "running";
      statusSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    act(() => button(container, "查询").click());
    await settle();

    expect(api.listRuns).toHaveBeenLastCalledWith(expect.objectContaining({ status: "running" }));

    const row = container.querySelector<HTMLTableRowElement>("tbody tr.run-row-clickable");
    if (!row) throw new Error("未找到运行记录列表行");
    act(() => row.click());
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant_a", runId: "run_1" }),
    );
  });

  it("运行详情展示 Agent 与版本回链、顶部红色错误摘要卡片（仅使用现有 code/message）、自动展开轨迹错误行并保持上下 Token 与缓存命中率一致", async () => {
    const onOpenAgent = vi.fn();
    const failedDetail: RunDetailDto = {
      ...detail(true),
      run: {
        ...summary,
        status: "failed",
        agentDefinitionId: "agent_refund",
        agentDisplayName: "退款处理助手",
        agentRevisionId: "rev_refund_4",
        agentRevisionNumber: 4,
        agentRevisionStatus: "published",
        usage: {
          inputTokens: 1200,
          cacheReadTokens: 800,
          outputTokens: 300,
          generationDurationMs: 1200,
        },
        attempts: [
          {
            attemptId: "attempt_1",
            status: "failed",
            stage: "finished",
            createdAt: "2026-11-29T18:00:01.000Z",
            finishedAt: "2026-11-29T18:00:05.000Z",
            modelFailure: {
              category: "quota_exhausted",
              httpStatus: 429,
              providerCode: "1113",
              providerMessage: "Insufficient balance",
            },
          },
        ],
      },
      attemptId: "attempt_1",
      timeline: {
        records: [
          {
            id: "tool-1",
            sequence: 1,
            endSequence: 2,
            step: 1,
            kind: "error",
            event: "tool.failed",
            summary: "调用超时",
            status: "failed",
            startedAt: "2026-11-29T18:00:04.000Z",
            durationMs: 1000,
            detail: {
              errorCode: "TOOL_EXECUTION_TIMEOUT",
              errorMessage: "外部退款接口在 30 秒内未返回响应",
            },
          },
        ],
        stats: {
          eventCount: 2,
          recordCount: 1,
          modelSteps: 1,
          toolCalls: 1,
          failedToolCalls: 1,
          errors: 1,
          durationMs: 4000,
        },
      },
    };
    const trajectoryEvents: RunTrajectoryPageDto["events"] = [
      {
        schemaVersion: 1,
        sequence: 1,
        occurredAt: "2026-11-29T18:00:02.000Z",
        monotonicOffsetMs: 1000,
        source: "pi",
        type: "message_end",
        event: {
          type: "message_end",
          message: { role: "assistant", content: [{ type: "text", text: "准备调用退款接口" }] },
        } as InternalTrajectoryEventV1["event"],
        agentThreadId: "thread_1",
        agentTurnId: "turn_1",
      },
      {
        schemaVersion: 1,
        sequence: 2,
        occurredAt: "2026-11-29T18:00:05.000Z",
        monotonicOffsetMs: 4000,
        source: "pi",
        type: "tool_execution_end",
        event: {
          type: "tool_execution_end",
          toolCallId: "call_refund_1",
          toolName: "issue_refund",
          isError: true,
          result: {
            content: [{ type: "text", text: "外部退款接口在 30 秒内未返回响应" }],
          },
        } as InternalTrajectoryEventV1["event"],
        agentThreadId: "thread_1",
        agentTurnId: "turn_1",
      },
    ];
    const baseApi = apiFixture(true);
    baseApi.getRun.mockResolvedValue(failedDetail);
    const api: RunExplorerApiContract = {
      ...baseApi,
      readTrajectory: vi.fn(
        async (): Promise<RunTrajectoryPageDto> => ({
          events: trajectoryEvents,
          bytes: 420,
          hasMore: false,
        }),
      ),
    };

    const container = render(
      <RunExplorerDetail
        api={api}
        tenantId="tenant_a"
        runId="run_1"
        onBack={vi.fn()}
        onOpenAgent={onOpenAgent}
      />,
    );
    await settle();

    // 顶部红色错误摘要仅展示现有 errorCode / errorMessage，且支持定位
    const errorCard = container.querySelector<HTMLElement>(".run-error-summary-card");
    expect(errorCard?.textContent).toContain("TOOL_EXECUTION_TIMEOUT");
    expect(errorCard?.textContent).toContain("外部退款接口在 30 秒内未返回响应");
    expect(errorCard?.textContent).toContain("定位到轨迹错误行");
    expect(errorCard?.textContent).toContain(
      "模型调用失败：余额或额度不足 · HTTP 429 · 1113 · Insufficient balance",
    );

    // 轨迹错误行默认高亮并自动展开
    const errorRow = container.querySelector<HTMLElement>(".trajectory-entry.is-error");
    expect(errorRow).not.toBeNull();
    expect(errorRow?.textContent).toContain("外部退款接口在 30 秒内未返回响应");

    // 上方 KPI 与下方轨迹汇总 Token / 缓存命中率口径一致（800 / 2000 = 40%）
    const kpiSection = container.querySelector<HTMLElement>(".run-detail-metrics");
    const trajSummary = container.querySelector<HTMLElement>(".trajectory-summary-stats");
    expect(kpiSection?.textContent).toContain("40%");
    expect(kpiSection?.textContent).toContain("2,300");
    expect(kpiSection?.querySelectorAll(".run-kpi-card")).toHaveLength(4);
    expect(trajSummary?.textContent).not.toContain("2,300");

    // 点击 Agent 名称与执行版本均能回链到 Agent 详情页（版本按钮携带 revisionId）
    act(() => button(container, "退款处理助手 ↗").click());
    expect(onOpenAgent).toHaveBeenCalledWith("agent_refund");
    act(() => button(container, "第 4 版").click());
    expect(onOpenAgent).toHaveBeenCalledWith("agent_refund", "rev_refund_4");

    // 历史运行没有这份记录：错误卡片照常显示，不多出失败原因一行。
    const legacy = render(
      <RunExplorerDetail
        api={{
          ...api,
          getRun: vi.fn(async () => ({
            ...failedDetail,
            run: {
              ...failedDetail.run,
              attempts: failedDetail.run.attempts.map(
                ({ modelFailure: _omitted, ...attempt }) => attempt,
              ),
            },
          })),
        }}
        tenantId="tenant_a"
        runId="run_1"
        onBack={vi.fn()}
      />,
    );
    await settle();
    expect(legacy.querySelector(".run-error-summary-card")).not.toBeNull();
    expect(legacy.textContent).not.toContain("模型调用失败");
  });

  it("已停止运行用中性提示替代红色错误卡片且保留原始轨迹，真实故障保持红色错误卡片", async () => {
    const cancelledDetail: RunDetailDto = {
      ...detail(true),
      run: {
        ...detail(true).run,
        status: "cancelled",
        attempts: detail(true).run.attempts.map((attempt) => ({
          ...attempt,
          status: "cancelled",
        })),
      },
    };
    const api = apiFixture(true);
    api.getRun.mockResolvedValue(cancelledDetail);

    const zhHost = render(
      <RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" onBack={vi.fn()} />,
    );
    await settle();
    expect(zhHost.querySelector(".run-error-summary-card")).toBeNull();
    expect(zhHost.textContent).toContain("这次运行已停止");

    const enHost = render(
      <UiLocaleProvider initialLocale="en">
        <RunExplorerDetail api={api} tenantId="tenant_a" runId="run_1" onBack={vi.fn()} />
      </UiLocaleProvider>,
    );
    await settle();
    expect(enHost.querySelector(".run-error-summary-card")).toBeNull();
    expect(enHost.textContent).toContain("This run was stopped.");
  });

  it("运行记录列表加载中显示加载状态，不显示「已显示 0 条记录」或空状态", async () => {
    let resolveRuns!: (value: Awaited<ReturnType<RunExplorerApiContract["listRuns"]>>) => void;
    const pendingRuns = new Promise<Awaited<ReturnType<RunExplorerApiContract["listRuns"]>>>(
      (resolve) => {
        resolveRuns = resolve;
      },
    );
    const api: RunExplorerApiContract = {
      listRuns: vi.fn(() => pendingRuns),
      getRun: vi.fn(async () => {
        throw new Error("unused");
      }),
      readRunContent: vi.fn(async () => {
        throw new Error("unused");
      }),
    };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    act(() => {
      root.render(<RunExplorerList api={api} onOpen={vi.fn()} />);
    });
    await settle();

    expect(container.textContent).toContain("正在读取运行记录…");
    expect(container.textContent).not.toContain("已显示 0 条记录");
    expect(container.textContent).not.toContain("暂无数据");

    await act(async () => {
      resolveRuns({ items: [summary], contentAccess: false });
    });
    await settle();

    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  });
});

describe("运行记录 API 客户端", () => {
  it("筛选放在 POST 请求体且不进入 URL，并对路径参数编码且禁用缓存", async () => {
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ data: { items: [], contentAccess: false } }), {
          status: 200,
        }),
    );
    const api = new RunExplorerApi(fetcher, "/v1/admin/control", () => "Bearer token");

    await api.listRuns({
      tenantId: "tenant_a",
      status: "failed",
      search: "PRIVATE SEARCH",
      createdFrom: "",
    });
    await api.readRunContent("tenant/a", "run 1", "attempt_1");

    expect(fetcher.mock.calls[0]?.[0]).toBe("/v1/admin/control/runs");
    expect(fetcher.mock.calls[0]?.[0]).not.toContain("PRIVATE SEARCH");
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: "POST", cache: "no-store" });
    expect(fetcher.mock.calls[0]?.[1]?.body).toContain("PRIVATE SEARCH");
    expect(fetcher.mock.calls[1]?.[0]).toBe(
      "/v1/admin/control/runs/tenant%2Fa/run%201/content?attemptId=attempt_1",
    );
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: "GET", cache: "no-store" });
  });

  it("把 401 映射为无权限提示", async () => {
    const api = new RunExplorerApi(
      async () => new Response("{}", { status: 401 }),
      "/v1/admin/control",
      () => undefined,
    );
    await expect(api.readRunContent("tenant_a", "run_1")).rejects.toMatchObject({
      status: 401,
      message: "当前账号没有执行该操作的权限。",
    });
  });
});
