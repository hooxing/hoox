// @vitest-environment jsdom
import "./testing/track-query-clients.js";
import "./testing/admin-component.js";

import type { AdminControlOverviewDto, AgentMetricsRowDto } from "@hoox/protocol";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentMetricsDashboard, OperationsDashboard } from "./operations-console.js";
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
    const spaces = [...container.querySelectorAll(".metric-row-agent")].map((cell) =>
      cell.querySelectorAll("small")[1]?.textContent?.trim(),
    );
    expect(spaces).toEqual(expected);
    act(() => root.unmount());
    container.remove();
  });
});
