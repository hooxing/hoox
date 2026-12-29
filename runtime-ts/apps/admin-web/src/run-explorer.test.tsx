// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunExplorerList } from "./run-explorer.js";
import {
  type RunDetailDto,
  RunExplorerApi,
  type RunExplorerApiContract,
  type RunSummaryDto,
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
