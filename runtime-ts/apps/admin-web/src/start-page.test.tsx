// @vitest-environment jsdom

import type {
  AdminAgentDefinitionList,
  AdminControlOverviewDto,
  EvaluationSuiteSummary,
} from "@hoox/protocol";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminControlApiContract, AgentDefinitionApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { AdminStartPage } from "./start-page.js";
import { waitForAssertion } from "./testing/wait-for-assertion.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<ReturnType<typeof createRoot>> = [];

afterEach(() => {
  while (mounted.length > 0) {
    const root = mounted.pop();
    act(() => root?.unmount());
  }
  document.body.innerHTML = "";
});

function makeOverview(withModel: boolean): AdminControlOverviewDto {
  return {
    generation: 4,
    ...(withModel
      ? {
          activeModel: {
            revision: 2,
            versionToken: 2,
            status: "active" as const,
            probeStatus: "healthy" as const,
            createdAt: "2026-11-30T08:00:00.000Z",
            updatedAt: "2026-11-30T08:00:00.000Z",
            createdBy: "usr_admin",
            configuration: {
              providerKey: "openai",
              displayName: "OpenAI 主路由",
              protocol: "openai-completions" as const,
              baseUrl: "https://api.openai.com/v1",
              credentialConfigured: true,
              defaultModelId: "gpt-4.1",
              models: [
                {
                  id: "gpt-4.1",
                  name: "GPT-4.1",
                  enabled: true,
                  reasoning: true,
                  input: ["text", "image"] as ("text" | "image")[],
                  contextWindow: 128_000,
                  maxTokens: 16_384,
                },
              ],
            },
          },
        }
      : {}),
    statistics: {
      generatedAt: "2026-12-01T00:00:00.000Z",
      users: { total: 12, registered24h: 1, active7d: 8, disabled: 0 },
      conversations: { total: 45, created24h: 6, active24h: 11, archived: 2 },
      runs: { total: 120, queued: 0, running: 1, succeeded24h: 24, failed24h: 0, cancelled24h: 0 },
      dispatch: { pending: 0, claimed: 1 },
      sandboxes: { active: 3, paused: 1, cleanupPending: 0 },
      memory: { pending: 0, failed: 0 },
      automations: { active: 2, failedOccurrences24h: 0 },
      skills: { published: 4, installed: 9 },
      modelUsage24h: {
        inputTokens: 12_000,
        outputTokens: 3_000,
        outputTokensPerSecond: 58,
        cacheHitRate: 0.72,
      },
    },
    deploymentSettings: [],
  };
}

function makeAgentList(status: "draft" | "published"): AdminAgentDefinitionList {
  return {
    canManage: true,
    defaultHarnessPrompt: "平台默认规则",
    builtinToolLimit: ["read", "write"],
    pinnedModelOptions: [],
    externalToolOptions: [],
    skillOptions: [],
    items: [
      {
        definition: {
          id: "agent_ops_helper",
          status,

          ...(status === "published" ? { currentRevisionId: "arev_1" } : {}),
          generation: 1,
          createdAt: "2026-11-30T09:00:00.000Z",
          updatedAt: "2026-12-01T01:00:00.000Z",
        },
        revision: {
          id: "arev_1",
          definitionId: "agent_ops_helper",
          revision: 1,
          status,
          displayName: "法务合同助手",
          digest: "a".repeat(64),
          createdAt: "2026-11-30T09:00:00.000Z",
          createdBy: "usr_admin",
        },
      },
    ],
  };
}

function makeSuite(completed: boolean): EvaluationSuiteSummary {
  return {
    suiteId: "suite_contract",
    name: "合同核心场景",
    description: "合同条款提取与风险核对",
    contentVersion: 1,
    status: "active",
    caseCount: 5,
    usedDefinitionIds: ["agent_ops_helper"],
    updatedAt: "2026-11-30T10:00:00.000Z",
    ...(completed
      ? {
          recentBatch: {
            batchId: "batch_1",
            status: "completed" as const,
            target: {
              definitionId: "agent_ops_helper",
              revisionId: "arev_1",
              revisionStatus: "published" as const,
            },
            passRate: 1,
            createdAt: "2026-11-30T11:00:00.000Z",
          },
        }
      : {}),
  };
}

function renderStart(options: {
  overview: AdminControlOverviewDto;
  readOverview?: () => Promise<AdminControlOverviewDto>;
  agents: AdminAgentDefinitionList;
  suites: readonly EvaluationSuiteSummary[];
  onNavigate?: (path: string) => void;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push(root);
  const controlApi = {
    overview: options.readOverview ?? vi.fn(async () => options.overview),
  } as unknown as AdminControlApiContract;
  const agentApi = {
    listAgentDefinitions: vi.fn(async () => options.agents),
  } as unknown as AgentDefinitionApiContract;
  const evaluationApi = {
    listSuites: vi.fn(async () => ({ items: [...options.suites] })),
  } as unknown as EvaluationRedesignApiContract;
  const onNavigate = options.onNavigate ?? vi.fn();

  act(() => {
    root.render(
      <AdminStartPage
        controlApi={controlApi}
        agentApi={agentApi}
        evaluationApi={evaluationApi}
        publicationAccess={true}
        onNavigate={onNavigate}
      />,
    );
  });
  return { container, onNavigate };
}

describe("AdminStartPage 开始使用引导页", () => {
  it("概览读取失败时可重新读取，其余入口仍可用", async () => {
    const overview = makeOverview(true);
    const readOverview = vi
      .fn(async () => overview)
      .mockRejectedValueOnce(new Error("暂时无法读取"));
    const { container } = renderStart({
      overview,
      readOverview,
      agents: makeAgentList("published"),
      suites: [],
    });
    await waitForAssertion(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "部分上线状态暂时无法读取",
      ),
    );
    expect(container.querySelector('a[href="/app"]')).not.toBeNull();
    const retry = container.querySelector<HTMLButtonElement>('[role="alert"] button');
    await act(async () => retry?.click());
    await waitForAssertion(() => expect(container.textContent).toContain("核心步骤 3 / 3"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("第三步「验证与评测」标为推荐且可跳过，跳过后不阻断第四步直接发布", async () => {
    const onNavigate = vi.fn();
    const { container } = renderStart({
      overview: makeOverview(true),
      agents: makeAgentList("draft"),
      suites: [],
      onNavigate,
    });
    await waitForAssertion(() => expect(container.textContent).toContain("核心步骤 2 / 3"));

    expect(container.textContent).toContain("核心步骤 2 / 3");
    expect(container.textContent).toContain("3. 验证与评测");
    expect(container.textContent).toContain("推荐");
    expect(container.textContent).toContain("可跳过");
    expect(container.textContent).toContain("跳过本步不影响直接发布");
    expect(container.textContent).toContain("在 Playground 试聊");

    const publishButton = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("前往发布"),
    );
    expect(publishButton).toBeDefined();
    act(() => publishButton?.click());
    expect(onNavigate).toHaveBeenCalledWith("/agent-definitions/agent_ops_helper");
  });

  it("即使跳过第三步评测，发布 Agent 后核心进度仍达成 3 / 3 并引导配置用户端或 API", async () => {
    const onNavigate = vi.fn();
    const { container } = renderStart({
      overview: makeOverview(true),
      agents: makeAgentList("published"),
      suites: [],
      onNavigate,
    });
    await waitForAssertion(() => expect(container.textContent).toContain("核心步骤 3 / 3"));

    expect(container.textContent).toContain("核心步骤 3 / 3");
    expect(container.textContent).toContain("已上线（评测可选）");
    expect(container.textContent).toContain("4. 发布并配置用户端或 API");
    expect(container.querySelector('a[href*="?agent="]')).toBeNull();

    const openUserAppLink = container.querySelector('a[href="/app"]') as HTMLAnchorElement | null;
    expect(container.querySelector('header a[href="/app"]')).toBeNull();
    expect(openUserAppLink).not.toBeNull();
    expect(openUserAppLink?.textContent).toContain("打开用户端");

    const userAppSettingsBtn = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("前往用户端设置"),
    );
    expect(userAppSettingsBtn).toBeDefined();
    act(() => userAppSettingsBtn?.click());
    expect(onNavigate).toHaveBeenCalledWith("/user-app");

    const overviewBtn = [...container.querySelectorAll("button")].find((node) =>
      node.textContent?.includes("概览驾驶舱"),
    );
    act(() => overviewBtn?.click());
    expect(onNavigate).toHaveBeenCalledWith("/overview");
  });

  it("完成评测运行后，进度胶囊与第三步同步展示已完成验证状态", async () => {
    const { container } = renderStart({
      overview: makeOverview(true),
      agents: makeAgentList("published"),
      suites: [makeSuite(true)],
    });
    await waitForAssertion(() => expect(container.textContent).toContain("核心步骤 3 / 3"));

    expect(container.textContent).toContain("核心步骤 3 / 3");
    expect(container.textContent).toContain("已完成推荐评测");
    expect(container.textContent).toContain("已完成验证");
  });
});
