// @vitest-environment jsdom
import "./testing/track-query-clients.js";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AgentRunsTab, useRunsBack } from "./agent-runs-tab.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import type { IntegrationTenantDto } from "./integration-api.js";
import type { RunExplorerApiContract, RunListFilters, RunSummaryDto } from "./run-explorer-api.js";
import { readRunFilterParams, writeRunFilterParams } from "./run-explorer-url.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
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

function Shell(props: Omit<Parameters<typeof AgentRunsTab>[0], "revisions" | "agentName">) {
  const back = useRunsBack();
  return (
    <>
      {back && (
        <button type="button" onClick={back.onClick}>
          {back.label}
        </button>
      )}
      <AgentRunsTab {...props} agentName="出行助手" revisions={[]} />
    </>
  );
}

/** Agent 页的「运行记录」页签；页签以外的页面与本组用例无关。 */
function renderTab(query = "", item: RunSummaryDto = run) {
  const runApi = {
    listRuns: vi.fn(async (_filters: RunListFilters) => ({
      items: [item],
      contentAccess: false,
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
  const tenantApi = { listTenants: vi.fn(async () => [tenant("tenant_lin", "林知远")]) };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[`/agent-definitions/agent_a?tab=runs${query}`]}>
        <Shell
          api={runApi}
          agentApi={{ listAgentDefinitions: async () => ({ items: [] }) } as never}
          screeningApi={{} as RunScreeningApiContract}
          evaluationApi={{} as EvaluationRedesignApiContract}
          tenantApi={tenantApi as never}
          definitionId="agent_a"
          onlineRevisionId={undefined}
          canPublishSkills={false}
        />
      </MemoryRouter>,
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

const openFirstRow = (container: HTMLElement) =>
  act(() => container.querySelector<HTMLElement>("tbody tr.runs-row")?.click());

const dropdown = (container: HTMLElement, label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.textContent?.trim();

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
  it("从网址恢复条件，进入详情再返回仍保留", async () => {
    const { container, runApi } = renderTab("&tenantId=tenant_lin&status=succeeded&range=24h");
    await settle();
    const expected = {
      ...defaults,
      tenantId: "tenant_lin",
      agentDefinitionId: "agent_a",
      status: "succeeded",
      createdFrom: expect.any(String),
    };
    expect(runApi.listRuns).toHaveBeenLastCalledWith(expected);

    openFirstRow(container);
    await settle();
    expect(container.querySelector(".run-trace")).not.toBeNull();
    click(container, "返回运行记录");
    await settle();
    expect(dropdown(container, "时间范围")).toBe("最近 24 小时");
    expect(runApi.listRuns).toHaveBeenLastCalledWith(expected);
  });

  it("搜索原文不进网址，经详情返回仍保留", async () => {
    const { container, runApi } = renderTab();
    await settle();
    const search = container.querySelector<HTMLInputElement>(".runs-search input");
    if (!search) throw new Error("缺少搜索框");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "张三的报销",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="搜索"]')?.click());
    await settle();

    openFirstRow(container);
    await settle();
    click(container, "返回运行记录");
    await settle();
    expect(runApi.listRuns).toHaveBeenLastCalledWith({
      ...defaults,
      agentDefinitionId: "agent_a",
      search: "张三的报销",
    });
  });

  it("缺省只查正式运行，勾选显示已归档后经详情返回仍保留", async () => {
    const { container, runApi } = renderTab();
    await settle();
    expect(runApi.listRuns).toHaveBeenLastCalledWith({
      ...defaults,
      agentDefinitionId: "agent_a",
    });
    const archivedToggle = () =>
      [...container.querySelectorAll<HTMLLabelElement>("label.ant-checkbox-wrapper")]
        .find((label) => label.textContent === "显示已归档")
        ?.querySelector("input");
    click(container, "更多筛选 ▾");
    act(() => archivedToggle()?.click());
    await settle();
    const shown = { origin: "formal", agentDefinitionId: "agent_a" };
    expect(runApi.listRuns).toHaveBeenLastCalledWith(shown);

    openFirstRow(container);
    await settle();
    click(container, "返回运行记录");
    await settle();
    expect(archivedToggle()?.checked).toBe(true);
    expect(runApi.listRuns).toHaveBeenLastCalledWith(shown);
  });

  it("网址选择全部来源时不带来源条件", async () => {
    const { container, runApi } = renderTab("&origin=all&showArchived=true");
    await settle();

    expect(runApi.listRuns).toHaveBeenLastCalledWith({ agentDefinitionId: "agent_a" });
    expect(dropdown(container, "运行来源")).toBe("全部来源");
    expect(writeRunFilterParams("", { origin: "all", showArchived: true }, "all")).toBe(
      "?origin=all&showArchived=true",
    );
  });

  it("团队运行在列表和详情首屏都显示发起人与对话创建者", async () => {
    const { container } = renderTab("", {
      ...run,
      userDisplayName: "陈明远",
      userEmail: "chen@example.invalid",
      conversationCreatorDisplayName: "林知远",
      conversationCreatorEmail: "lin@example.invalid",
    });
    await settle();
    const row = container.querySelector("tbody tr")?.textContent;
    expect(row).toContain("陈明远");
    expect(row).toContain("对话创建者 林知远");

    openFirstRow(container);
    await settle();
    const people = container.querySelector(".trace-head .trace-people")?.textContent;
    for (const part of ["陈明远", "chen@example.invalid", "林知远", "lin@example.invalid"])
      expect(people).toContain(part);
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
