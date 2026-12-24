// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import type { IntegrationTenantDto } from "./integration-api.js";
import type { RunExplorerApiContract, RunListFilters, RunSummaryDto } from "./run-explorer-api.js";
import { readRunFilterParams, writeRunFilterParams } from "./run-explorer-url.js";
import { settle } from "./testing/query-client-registry.js";

const roots: Root[] = [];

// 页面缺省只查正式运行，并排除已归档对话。
const defaults = { origin: "formal", excludeArchived: true } as const;

const run: RunSummaryDto = {
  tenantId: "tenant_lin",
  runId: "run_1",
  threadId: "thread_1",
  threadTitle: "会议纪要",
  status: "succeeded",
  createdAt: "2026-11-19T00:00:00.000Z",
  updatedAt: "2026-11-19T00:00:12.000Z",
  agentDefinitionId: "agent_a",
  agentRevisionId: null,
  origin: "normal",
  attemptCount: 1,
  modelCalls: 1,
  toolCalls: 0,
  failedToolCalls: 0,
  errorCount: 0,
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, generationDurationMs: 1 },
};

const tenant = (tenantId: string, displayName: string) =>
  ({ tenantId, displayName, kind: "team", isDefault: false }) as IntegrationTenantDto;

function renderApp(initialPath: string, item: RunSummaryDto = run, archivedHidden = false) {
  const runApi = {
    listRuns: vi.fn(async (filters: RunListFilters) => ({
      items: [item],
      contentAccess: false,
      ...(archivedHidden && filters.excludeArchived ? { archivedHidden: true } : {}),
    })),
    getRun: vi.fn(async () => ({
      run: { ...item, attempts: [] },
      contentAccess: false,
      timeline: {
        records: [],
        stats: {
          eventCount: 0,
          recordCount: 0,
          modelSteps: 0,
          toolCalls: 0,
          failedToolCalls: 0,
          errors: 0,
          durationMs: 0,
        },
      },
    })),
    readRunContent: vi.fn(async () => {
      throw new Error("unused");
    }),
  } satisfies RunExplorerApiContract;
  const tenantApi = {
    listTenants: vi.fn(async () => [
      tenant("tenant_lin", "林知远"),
      tenant("tenant_zhou_1", "周宁一组"),
      tenant("tenant_zhou_2", "周宁二组"),
    ]),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() =>
    root.render(
      <App
        apiClient={{} as SkillAdminApiContract}
        controlApi={
          { getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract
        }
        runApi={runApi}
        tenantApi={tenantApi as never}
        initialPath={initialPath}
      />,
    ),
  );
  return { container, runApi };
}

function click(container: HTMLElement, text: string) {
  const match = [...container.querySelectorAll<HTMLElement>("button, a")].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!match) throw new Error(`未找到：${text}`);
  act(() => match.click());
}

/** 只输入文字、不点建议，然后让下拉框失焦收起。 */
async function typeWorkspace(container: HTMLElement, text: string) {
  const input = container.querySelector<HTMLInputElement>(".run-filter-workspace input");
  if (!input) throw new Error("未找到空间输入框");
  act(() => {
    input.focus();
    input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  act(() => {
    input.blur();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  });
  await settle();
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
  vi.unstubAllGlobals();
});

describe("运行记录筛选条件", () => {
  it("只输入空间文字且唯一匹配时按该空间查询", async () => {
    const { container, runApi } = renderApp("/runs");
    await settle();
    click(container, "更多筛选 ▾");
    await typeWorkspace(container, "林知");
    click(container, "查询");
    await settle();

    expect(runApi.listRuns).toHaveBeenLastCalledWith({ ...defaults, tenantId: "tenant_lin" });
  });

  it.each([
    ["周宁", "匹配到多个空间，尚未查询"],
    ["王五", "没有匹配的空间，尚未查询"],
  ])("空间文字「%s」无法确定唯一空间时说明原因且不查询", async (text, message) => {
    const { container, runApi } = renderApp("/runs");
    await settle();
    click(container, "更多筛选 ▾");
    await typeWorkspace(container, text);
    const calls = runApi.listRuns.mock.calls.length;
    click(container, "查询");
    await settle();

    expect(runApi.listRuns).toHaveBeenCalledTimes(calls);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(container.querySelector<HTMLInputElement>(".run-filter-workspace input")?.value).toBe(
      text,
    );
  });

  it("从网址恢复条件，进入详情再返回仍保留", async () => {
    const { container, runApi } = renderApp(
      "/runs?tenantId=tenant_lin&agentDefinitionId=agent_a&status=succeeded&range=24h",
    );
    await settle();
    const expected = {
      ...defaults,
      tenantId: "tenant_lin",
      agentDefinitionId: "agent_a",
      status: "succeeded",
      createdFrom: expect.any(String),
    };
    expect(runApi.listRuns).toHaveBeenLastCalledWith(expected);

    act(() => container.querySelector<HTMLElement>("tbody tr.run-row-clickable")?.click());
    await settle();
    click(container, "运行记录");
    await settle();
    const back = container.querySelector<HTMLSelectElement>('select[aria-label="时间范围"]');
    expect(back?.value).toBe("24h");
    expect(runApi.listRuns).toHaveBeenLastCalledWith(expected);
  });

  it("查询后的条件经详情返回保留，搜索原文不保留", async () => {
    const { container, runApi } = renderApp("/runs");
    await settle();
    const change = (selector: string, value: string) => {
      const field = container.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
      if (!field) throw new Error(selector);
      act(() => {
        const prototype = Object.getPrototypeOf(field) as object;
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
        field.dispatchEvent(
          new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
        );
      });
    };
    change('select[aria-label="状态"]', "failed");
    change("input.run-filter-search", "张三的报销");
    click(container, "查询");
    await settle();
    expect(runApi.listRuns).toHaveBeenLastCalledWith({
      ...defaults,
      status: "failed",
      search: "张三的报销",
    });

    act(() => container.querySelector<HTMLElement>("tbody tr.run-row-clickable")?.click());
    await settle();
    click(container, "运行记录");
    await settle();
    expect(runApi.listRuns).toHaveBeenLastCalledWith({ ...defaults, status: "failed" });
  });

  it("点侧栏回到列表时表单与网址一起清空", async () => {
    const { container, runApi } = renderApp("/runs?status=failed");
    await settle();
    act(() => container.querySelector<HTMLElement>(".ant-menu-item-selected")?.click());
    await settle();

    expect(runApi.listRuns).toHaveBeenLastCalledWith(defaults);
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="状态"]')?.value).toBe("");
  });

  it("缺省只查正式运行并说明有归档记录未显示，勾选后经详情返回仍保留", async () => {
    const { container, runApi } = renderApp("/runs", run, true);
    await settle();
    const hint = () => container.querySelector(".run-scope-hint")?.textContent ?? "";
    const archivedToggle = () =>
      [...container.querySelectorAll<HTMLLabelElement>("label.ant-checkbox-wrapper")]
        .find((label) => label.textContent === "显示已归档")
        ?.querySelector("input");

    expect(runApi.listRuns).toHaveBeenLastCalledWith(defaults);
    expect(hint()).toContain("当前只列出正式运行");
    expect(hint()).toContain("有已归档对话的运行记录未显示");
    expect(archivedToggle()?.checked).toBe(false);

    act(() => archivedToggle()?.click());
    await settle();
    expect(runApi.listRuns).toHaveBeenLastCalledWith({ origin: "formal" });
    expect(hint()).not.toContain("已归档");

    act(() => container.querySelector<HTMLElement>("tbody tr.run-row-clickable")?.click());
    await settle();
    click(container, "运行记录");
    await settle();
    expect(archivedToggle()?.checked).toBe(true);
    expect(runApi.listRuns).toHaveBeenLastCalledWith({ origin: "formal" });
  });

  it("网址选择全部来源时不带来源条件，也不再提示只列正式运行", async () => {
    const { container, runApi } = renderApp("/runs?origin=all&showArchived=true");
    await settle();

    expect(runApi.listRuns).toHaveBeenLastCalledWith({});
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="运行来源"]')?.value).toBe(
      "all",
    );
    expect(container.querySelector(".run-scope-hint")).toBeNull();
    expect(writeRunFilterParams("", { origin: "all", showArchived: true }, "all")).toBe(
      "?origin=all&showArchived=true",
    );
  });

  it("团队运行在列表和详情首屏都按姓名、邮箱显示发起人与对话创建者", async () => {
    const { container } = renderApp("/runs", {
      ...run,
      userDisplayName: "陈明远",
      userEmail: "chen@example.invalid",
      conversationCreatorDisplayName: "林知远",
      conversationCreatorEmail: "lin@example.invalid",
    });
    await settle();
    const names = (scope: string) =>
      [...container.querySelectorAll(`${scope} .run-person`)].map((item) => [
        item.firstElementChild?.textContent,
        item.lastElementChild?.textContent,
      ]);
    const expected = [
      ["陈明远", "chen@example.invalid"],
      ["林知远", "lin@example.invalid"],
    ];
    expect(names(".run-primary-cell")).toEqual(expected);

    act(() => container.querySelector<HTMLElement>("tbody tr.run-row-clickable")?.click());
    await settle();
    expect(names(".run-people")).toEqual(expected);
    expect(container.querySelector(".run-people")?.closest("details")).toBeNull();
  });

  it("网址参数忽略非法值，也不写入邮箱、姓名和搜索原文", () => {
    expect(
      readRunFilterParams(
        "?tenantId=a@example.invalid&agentDefinitionId=%E5%91%A8%E5%AE%81&status=x&range=1y&createdFrom=bad&screeningLabel=nope&search=secret",
      ),
    ).toEqual({ filters: {}, range: "all" });
    expect(
      writeRunFilterParams(
        "?lang=en&status=failed",
        { tenantId: "a@example.invalid", search: "secret", screeningCategory: "has_issue" },
        "all",
      ),
    ).toBe("?lang=en&screeningCategory=has_issue");
    expect(
      writeRunFilterParams("", { createdFrom: "2026-11-19T00:00:00.000Z", limit: 10 }, "7d"),
    ).toBe("?range=7d");
  });
});
