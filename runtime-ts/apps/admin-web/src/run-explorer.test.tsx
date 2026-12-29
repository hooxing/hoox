// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentRunList } from "./run-explorer.js";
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

const list = (api: RunExplorerApiContract, onOpen = vi.fn()) => (
  <AgentRunList
    api={api}
    definitionId="agent_reporter"
    revisions={[]}
    initialSearch=""
    onOpen={onOpen}
  />
);

/** 打开自绘下拉框并点选一项。 */
function choose(container: HTMLElement, label: string, option: string) {
  const trigger = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!trigger) throw new Error(`缺少下拉框：${label}`);
  act(() => trigger.click());
  const match = [...document.querySelectorAll<HTMLElement>(".admin-dropdown-option")].find(
    (item) => item.textContent?.trim() === option,
  );
  if (!match) throw new Error(`缺少选项：${option}`);
  act(() => match.click());
}

const base = { origin: "formal", excludeArchived: true, agentDefinitionId: "agent_reporter" };

describe("Agent 运行记录列表", () => {
  it.each([
    ["zh-CN", "接入用户 crm:42"],
    ["en", "API user crm:42"],
  ] as const)("%s：终端用户显示接入方标识", async (locale, user) => {
    const api = apiFixture(false);
    const { userEmail: _email, ...run } = summary;
    api.listRuns.mockResolvedValue({
      items: [{ ...run, userDisplayName: "crm:42", userSource: "api_mapping" }],
      contentAccess: false,
    });
    const container = render(
      <UiLocaleProvider initialLocale={locale}>{list(api)}</UiLocaleProvider>,
    );
    await settle();
    expect(container.querySelector("tbody tr")?.textContent).toContain(user);
  });

  it("最新 Attempt 被弃用时，列表仍按 Run 状态显示", async () => {
    const api = apiFixture(false);
    api.listRuns.mockResolvedValue({
      items: [{ ...summary, status: "running", latestAttemptStatus: "abandoned" }],
      contentAccess: false,
    });
    const container = render(list(api));
    await settle();
    const row = container.querySelector("tbody tr");
    expect(row?.textContent).toContain("运行中");
    expect(row?.textContent).not.toContain("需要恢复");
  });

  it("只查本 Agent，搜索、结果筛选、翻页和打开运行", async () => {
    const api = apiFixture(false);
    const onOpen = vi.fn();
    const container = render(list(api, onOpen));
    await settle();
    expect(api.listRuns).toHaveBeenLastCalledWith(base);

    const row = container.querySelector("tbody tr");
    expect(row?.querySelector("time")?.title).toContain(":");
    for (const part of ["失败", "12.0 s", "运行后无法导出报告", "2 个工具", "工具报错 1 次"])
      expect(row?.textContent).toContain(part);

    const search = container.querySelector<HTMLInputElement>('[aria-label="搜索用户问题"]');
    if (!search) throw new Error("缺少用户问题搜索字段");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "导出报告",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="搜索"]')?.click(),
    );
    await settle();
    expect(api.listRuns).toHaveBeenLastCalledWith({ ...base, search: "导出报告" });

    choose(container, "结果", "失败");
    await settle();
    expect(api.listRuns).toHaveBeenLastCalledWith({
      ...base,
      status: "failed",
      search: "导出报告",
    });

    await act(async () => button(container, "加载更多").click());
    await settle();
    expect(api.listRuns).toHaveBeenLastCalledWith({
      ...base,
      status: "failed",
      search: "导出报告",
      cursor: "cursor-1",
    });
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);

    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="查看运行：运行后无法导出报告"]')
        ?.click(),
    );
    act(() => container.querySelector<HTMLTableRowElement>("tbody tr")?.click());
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant_a", runId: "run_1" }),
    );
  });

  it("加载中显示加载状态，不显示空状态", async () => {
    let resolveRuns!: (value: Awaited<ReturnType<RunExplorerApiContract["listRuns"]>>) => void;
    const pendingRuns = new Promise<Awaited<ReturnType<RunExplorerApiContract["listRuns"]>>>(
      (resolve) => {
        resolveRuns = resolve;
      },
    );
    const api = { ...apiFixture(false), listRuns: vi.fn(() => pendingRuns) };
    const container = render(list(api));
    await settle();

    expect(container.textContent).toContain("正在读取运行记录…");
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
