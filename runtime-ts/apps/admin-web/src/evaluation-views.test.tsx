// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import { button, render, settle } from "./testing/admin-component.js";
import { createAgentFixture, createRedesignApiFixture } from "./testing/evaluation-fixtures.js";

const run = (
  batchId: string,
  createdAt: string,
  revision: number,
  extra: Record<string, unknown> = {},
) => ({
  batchId,
  suiteId: "suite_refund",
  suiteName: "退款回归",
  suiteVersion: 7,
  target: {
    definitionId: "agent_refund",
    revisionId: revision === 2 ? "rev_draft" : "rev_published",
    revisionStatus: revision === 2 ? ("draft" as const) : ("published" as const),
  },
  revision,
  createdAt,
  status: "completed" as const,
  totalCases: 4,
  passedCases: 3,
  failedCases: 1,
  unknownCases: 0,
  passRate: 0.75,
  canCancel: false,
  ...extra,
});

const older = run("batch_published", "2026-11-28T10:00:00.000Z", 1);
const newer = run("batch_current", "2026-11-29T10:00:00.000Z", 2, {
  status: "running",
  canCancel: true,
});

function historyApi(overrides: Partial<EvaluationRedesignApiContract> = {}) {
  return createRedesignApiFixture({
    listAgentBatches: vi.fn(async () => ({ items: [newer, older] })),
    ...overrides,
  });
}

async function open(api: EvaluationRedesignApiContract, path: string) {
  const root = render(
    <App
      apiClient={{} as SkillAdminApiContract}
      controlApi={{ getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract}
      agentApi={createAgentFixture()}
      evaluationRedesignApi={api}
      initialPath={path}
    />,
  );
  await settle();
  return root;
}

const groups = (root: HTMLElement) =>
  [...root.querySelectorAll(".ev-group-head")].map((head) => head.textContent);

describe("Agent「评测」页签", () => {
  it("按版本分组列出各次评测，可取消进行中的一次，勾两次进对比", async () => {
    const api = historyApi();
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    expect(groups(root)).toHaveLength(2);
    expect(groups(root)[0]).toContain("第 2 版");
    expect(button(root, "对比").disabled).toBe(true);

    act(() =>
      root.querySelector<HTMLButtonElement>('button[aria-label="取消运行：退款回归"]')?.click(),
    );
    await settle();
    expect(api.cancelBatch).toHaveBeenCalledWith("suite_refund", "batch_current");

    for (const box of root.querySelectorAll<HTMLInputElement>(".ev-row input[type=checkbox]")) {
      act(() => box.click());
    }
    act(() => button(root, "对比").click());
    await settle();
    // 较早的一次作基线。
    expect(api.getMatrix).toHaveBeenLastCalledWith(
      "suite_refund",
      expect.objectContaining({
        batchIds: "batch_published,batch_current",
        baselineBatchId: "batch_published",
      }),
    );
    expect(root.textContent).toContain("返回评测");
  });

  it("点一行进这次评测，顶栏返回回到记录列表", async () => {
    const api = historyApi();
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    act(() => root.querySelectorAll<HTMLButtonElement>(".ev-row-main")[1]?.click());
    await settle();
    expect(api.getBatch).toHaveBeenCalledWith("suite_refund", "batch_published");
    expect(root.querySelector(".ev-summary")).not.toBeNull();

    act(() => root.querySelector<HTMLButtonElement>(".agent-ebar-back")?.click());
    await settle();
    expect(groups(root)).toHaveLength(2);
  });
});

describe("评测集的评测记录与旧网址", () => {
  it("评测记录列出跑过的 Agent，点进去按这套题筛好，返回回到记录", async () => {
    const api = historyApi({
      listSuiteAgents: vi.fn(async () => ({
        items: [
          {
            definitionId: "agent_refund",
            displayName: "退款助手",
            batchCount: 2,
            latestCompletedBatch: older,
          },
        ],
      })),
    });
    const root = await open(api, "/evaluations/suite_refund/records");

    act(() => root.querySelector<HTMLButtonElement>(".ev-table tbody th button")?.click());
    await settle();
    expect(api.listAgentBatches).toHaveBeenLastCalledWith(
      expect.objectContaining({ definitionId: "agent_refund", suiteId: "suite_refund" }),
    );
    const back = root.querySelector<HTMLButtonElement>(".agent-ebar-back");
    expect(back?.getAttribute("aria-label")).toBe("返回评测记录");

    act(() => back?.click());
    await settle();
    expect(root.textContent).toContain("跑过");
  });

  it.each([
    ["一个批次进那次评测", "batch_current", "getBatch"],
    ["两个批次进对比", "batch_current,batch_published", "getMatrix"],
    ["三个批次进评测记录并标出", "a,b,c", "listAgentBatches"],
  ] as const)("旧矩阵网址：%s", async (_name, batchIds, read) => {
    const detail = createRedesignApiFixture();
    const api = historyApi({
      getBatch: vi.fn(async (suiteId: string, batchId: string) => ({
        ...(await detail.getBatch(suiteId, batchId)),
        batchId,
      })),
    });
    await open(api, `/evaluations/suite_refund?batchIds=${batchIds}`);
    await settle();
    expect(api[read]).toHaveBeenCalled();
  });

  it("带 Agent 的旧评测集列表网址跳到它的评测页签", async () => {
    const api = historyApi();
    const root = await open(api, "/evaluations?definitionId=agent_refund");
    expect(groups(root)).toHaveLength(2);
  });
});
