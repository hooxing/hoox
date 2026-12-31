// @vitest-environment jsdom
import "./testing/track-query-clients.js";
import "./testing/admin-component.js";

import type { AdminControlOverviewDto, AgentMetricsRowDto } from "@hoox/protocol";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentMetricsDashboard,
  OperationsDashboard,
  UserManagementWorkspace,
} from "./operations-console.js";
import { settle } from "./testing/query-client-registry.js";

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

function overviewWith(
  modelUsage24h: AdminControlOverviewDto["statistics"]["modelUsage24h"],
): AdminControlOverviewDto {
  return {
    generation: 1,
    statistics: {
      generatedAt: "2026-12-15T00:00:00.000Z",
      users: { total: 1, registered24h: 0, active7d: 1, disabled: 0 },
      conversations: { total: 1, created24h: 0, active24h: 1, archived: 0 },
      runs: { total: 1, queued: 0, running: 0, succeeded24h: 1, failed24h: 0, cancelled24h: 0 },
      dispatch: { pending: 0, claimed: 0 },
      sandboxes: { active: 0, paused: 0, cleanupPending: 0 },
      memory: { pending: 0, failed: 0 },
      automations: { active: 0, failedOccurrences24h: 0 },
      skills: { published: 0, installed: 0 },
      modelUsage24h,
    },
    deploymentSettings: [],
  } as AdminControlOverviewDto;
}

describe("模型用量概览", () => {
  it("展示缓存读写 Token，命中率分母包含缓存写入", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <OperationsDashboard
          value={overviewWith({
            inputTokens: 1_000,
            outputTokens: 100,
            cacheReadTokens: 600,
            cacheWriteTokens: 150,
            outputTokensPerSecond: 20,
            cacheHitRate: 0.6,
            models: ["model-a", "model-b"],
          })}
          api={{ modelUsage: vi.fn() }}
        />,
      ),
    );
    const text = container.textContent ?? "";
    expect(text).toContain("60%");
    expect(text).toContain("600");
    expect(text).toContain("150");
    // 提供模型清单时出现筛选器。
    expect(container.querySelector("#model-usage-filter")).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  });

  it("没有模型用量时不显示筛选器", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <OperationsDashboard
          value={overviewWith({
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            outputTokensPerSecond: null,
            cacheHitRate: null,
            models: [],
          })}
          api={{ modelUsage: vi.fn() }}
        />,
      ),
    );
    expect(container.querySelector("#model-usage-filter")).toBeNull();
    act(() => root.unmount());
    container.remove();
  });
});

describe("Agent 运营指标明细", () => {
  it.each([
    ["zh-CN", ["市直机关工作组 · 用户端", "接入用户 crm:42 · API"]],
    ["en", ["市直机关工作组 · User app", "API user crm:42 · API"]],
  ] as const)("%s：同一版本同一小时的行显示各自的空间和来源", async (locale, expected) => {
    const row = {
      windowStart: "2026-12-17T02:00:00.000Z",
      agentName: "默认助手",
      revisionLabel: "第 4 版",
      agentDefinitionId: "agent_a",
      agentRevisionId: "revision_a",
      currency: null,
      runCount: 1,
      successRate: 1,
      latencyP50Ms: 1000,
      cost: null,
    };
    const rows = [
      { ...row, tenantId: "tenant_team", tenantKind: "team", tenantName: "市直机关工作组" },
      {
        ...row,
        tenantId: "tenant_api",
        tenantKind: "api_user",
        tenantOwner: "crm:42",
        tenantName: "crm:42的个人空间",
        origin: "api",
      },
    ].map((item) => ({ origin: "normal", ...item })) as unknown as AgentMetricsRowDto[];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <UiLocaleProvider initialLocale={locale}>
          <AgentMetricsDashboard api={{ agentMetrics: vi.fn(async () => rows) } as never} />
        </UiLocaleProvider>,
      ),
    );
    await settle();
    const groupBtn = container.querySelector<HTMLButtonElement>(".metric-group-trigger");
    if (!groupBtn) throw new Error("缺少 Agent 汇总行");
    act(() => groupBtn.click());
    act(() =>
      container
        .querySelector<HTMLButtonElement>(".metric-version-row .metric-group-trigger")
        ?.click(),
    );
    const spaces = [...container.querySelectorAll(".metric-row-agent")].map((cell) =>
      cell.querySelectorAll("small")[1]?.textContent?.trim(),
    );
    expect(spaces).toEqual(expected);
    expect(container.querySelectorAll('a[href$="/models"]')).toHaveLength(1);
    act(() => root.unmount());
    container.remove();
  });

  it("展开 Agent 先按版本汇总，成功率以已结束次数为分母，再展开才是各时段明细", async () => {
    const row = {
      windowStart: "2026-12-17T02:00:00.000Z",
      agentName: "默认助手",
      revisionNumber: 1,
      agentDefinitionId: "agent_a",
      agentRevisionId: "rev_a",
      tenantId: "tenant_a",
      origin: "normal",
      latencyP50Ms: 1000,
    };
    // 第二个时段只有 1 次取消：分母仍要算上它。
    const rows = [
      { ...row, runCount: 100, succeededCount: 1, resolvedCount: 1, currency: null, cost: 0 },
      {
        ...row,
        windowStart: "2026-12-17T03:00:00.000Z",
        runCount: 1,
        succeededCount: 0,
        resolvedCount: 1,
        currency: "USD",
        cost: 1.5,
      },
    ] as unknown as AgentMetricsRowDto[];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <AgentMetricsDashboard api={{ agentMetrics: vi.fn(async () => rows) } as never} />,
      ),
    );
    await settle();
    const open = (selector: string) =>
      act(() =>
        container.querySelector<HTMLButtonElement>(`${selector} .metric-group-trigger`)?.click(),
      );
    const cells = (selector: string) =>
      [...container.querySelectorAll(`${selector} td`)].slice(1).map((cell) => cell.textContent);
    const summary = ["101", "50%", "—", "USD 1.500000"];
    expect(cells(".metric-group-row")).toEqual(summary);
    open(".metric-group-row");
    expect(container.querySelectorAll(".metric-version-row")).toHaveLength(1);
    expect(cells(".metric-version-row")).toEqual(summary);
    expect(container.querySelectorAll(".metric-detail-row")).toHaveLength(0);
    open(".metric-version-row");
    expect(container.querySelectorAll(".metric-detail-row")).toHaveLength(2);
    act(() => root.unmount());
    container.remove();
  });

  it("Agent 改名后标题与搜索用最新版本的名称，版本标签按界面语言显示", async () => {
    const row = {
      windowStart: "2026-12-17T02:00:00.000Z",
      agentDefinitionId: "agent_a",
      tenantId: "tenant_a",
      origin: "normal",
      runCount: 1,
      succeededCount: 1,
      resolvedCount: 1,
      currency: null,
      cost: null,
    };
    // 接口按时间排序，旧版本的旧名称排在前面。
    const rows = [
      {
        ...row,
        agentName: "旧名称",
        agentRevisionId: "r1",
        revisionNumber: 1,
        revisionLabel: "第 1 版",
      },
      {
        ...row,
        windowStart: "2026-12-17T03:00:00.000Z",
        agentName: "New name",
        agentRevisionId: "r2",
        revisionNumber: 2,
        revisionLabel: "第 2 版 · notes",
        versionNotes: "notes",
      },
    ] as unknown as AgentMetricsRowDto[];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <UiLocaleProvider initialLocale="en">
          <AgentMetricsDashboard api={{ agentMetrics: vi.fn(async () => rows) } as never} />
        </UiLocaleProvider>,
      ),
    );
    await settle();
    const title = () => container.querySelector(".metric-group-row strong")?.textContent;
    expect(title()).toBe("New name");
    const search = container.querySelector<HTMLInputElement>(".metric-agent-search");
    if (!search) throw new Error("缺少搜索框");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "new name",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(title()).toBe("New name");
    act(() => container.querySelector<HTMLButtonElement>(".metric-group-trigger")?.click());
    expect(
      [...container.querySelectorAll(".metric-version-row strong")].map((el) => el.textContent),
    ).toEqual(["Version 2 · notes", "Version 1"]);
    act(() => root.unmount());
    container.remove();
  });

  it("按 Agent 汇总支持搜索与翻页，并只保留一处模型单价设置入口", async () => {
    const rows = Array.from({ length: 6 }, (_, index) => ({
      windowStart: "2026-12-17T02:00:00.000Z",
      agentName: `助手 ${index + 1}`,
      revisionLabel: "第 1 版",
      agentDefinitionId: `agent_${index + 1}`,
      agentRevisionId: `rev_${index + 1}`,
      tenantId: "tenant_a",
      origin: "normal",
      currency: null,
      runCount: 100 - index * 10,
      successRate: 1,
      latencyP50Ms: 1200,
      cost: null,
    })) as unknown as AgentMetricsRowDto[];
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <AgentMetricsDashboard api={{ agentMetrics: vi.fn(async () => rows) } as never} />,
      ),
    );
    await settle();
    expect(container.querySelectorAll(".metric-group-row")).toHaveLength(5);
    expect(container.querySelectorAll('a[href$="/models"]')).toHaveLength(1);
    const nextBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "下一页",
    );
    if (!nextBtn) throw new Error("缺少下一页按钮");
    act(() => nextBtn.click());
    expect(container.querySelectorAll(".metric-group-row")).toHaveLength(1);
    expect(container.textContent).toContain("助手 6");
    const search = container.querySelector<HTMLInputElement>(".metric-agent-search");
    if (!search) throw new Error("缺少搜索框");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "助手 2",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelectorAll(".metric-group-row")).toHaveLength(1);
    expect(container.textContent).toContain("助手 2");
    act(() => root.unmount());
    container.remove();
  });
});

describe("用户目录分页", () => {
  it("超过 20 位用户时按每页 20 条分页展示", () => {
    const items = Array.from({ length: 25 }, (_, index) => ({
      userId: `user_${index + 1}`,
      displayName: `成员 ${index + 1}`,
      email: `member${index + 1}@example.com`,
      status: "active" as const,
      conversationCount: 1,
      runCount: 2,
      activeSessions: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      lastActiveAt: "2026-12-20T00:00:00.000Z",
    }));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() =>
      root.render(
        <UserManagementWorkspace
          value={{ total: 25, items }}
          loading={false}
          query=""
          busy={false}
          onSearch={vi.fn()}
          onStatusChange={vi.fn(async () => true)}
        />,
      ),
    );
    expect(container.querySelectorAll("tbody tr")).toHaveLength(20);
    const nextBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === "下一页",
    );
    if (!nextBtn) throw new Error("缺少用户分页下一页按钮");
    act(() => nextBtn.click());
    expect(container.querySelectorAll("tbody tr")).toHaveLength(5);
    expect(container.textContent).toContain("成员 25");
    act(() => root.unmount());
    container.remove();
  });
});
