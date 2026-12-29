// @vitest-environment jsdom

import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import type { EvaluationRedesignApiContract } from "./evaluation-redesign-api.js";
import type { RunExplorerApiContract } from "./run-explorer-api.js";
import { button, render, settle } from "./testing/admin-component.js";
import { createAgentFixture, createRedesignApiFixture } from "./testing/evaluation-fixtures.js";
import { firstCaseButton } from "./testing/evaluation-run.js";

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

async function open(
  api: EvaluationRedesignApiContract,
  path: string,
  agentApi = createAgentFixture(),
) {
  const root = render(
    <App
      apiClient={{} as SkillAdminApiContract}
      controlApi={{ getControlAccess: async () => ({ allowed: true }) } as AdminControlApiContract}
      agentApi={agentApi}
      runApi={
        {
          listRuns: async () => ({ items: [], contentAccess: true }),
          getRun: async () => {
            throw new Error("未提供运行详情");
          },
        } as unknown as RunExplorerApiContract
      }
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
    ["一个批次进那次评测", "batch_current", ".ev-summary"],
    ["两个批次进对比", "batch_current,batch_published", ".ev-compare"],
    ["三个批次进评测记录并标出", "batch_current,batch_published,c", ".ev-row.is-highlighted"],
  ] as const)("旧矩阵网址：%s", async (_name, batchIds, landing) => {
    const detail = createRedesignApiFixture();
    const api = historyApi({
      getBatch: vi.fn(async (suiteId: string, batchId: string) => ({
        ...(await detail.getBatch(suiteId, batchId)),
        batchId,
      })),
    });
    const root = await open(api, `/evaluations/suite_refund?batchIds=${batchIds}`);
    await settle();
    expect(root.querySelector(landing)).not.toBeNull();
  });

  it("带 Agent 的旧评测集列表网址跳到它的评测页签", async () => {
    const api = historyApi();
    const root = await open(api, "/evaluations?definitionId=agent_refund");
    expect(groups(root)).toHaveLength(2);
  });
});

const click = async (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) throw new Error("没有可点的元素");
  act(() => element.click());
  await settle();
};
const backButton = (root: HTMLElement) => root.querySelector<HTMLButtonElement>(".agent-ebar-back");

// 版本号大的反而先跑：第 7 版是在第 8 版之后补跑的。
const laterRunOfOlderVersion = run("batch_published", "2026-11-29T10:00:00.000Z", 1);
const earlierRunOfNewerVersion = run("batch_current", "2026-11-28T10:00:00.000Z", 2);

describe("返回原处与落点", () => {
  it("从运行详情返回时回到那道题的抽屉", async () => {
    const api = historyApi();
    const root = await open(
      api,
      "/agent-definitions/agent_refund?tab=verify&suite=suite_refund&run=batch_current",
    );
    await click(firstCaseButton(root));
    await click(button(document.body, "看执行过程"));
    expect(root.querySelector(".ev-summary")).toBeNull();

    expect(backButton(root)?.getAttribute("aria-label")).toBe("返回这道题");
    await click(backButton(root));
    await settle();
    expect(document.body.querySelector(".ant-drawer-open")).not.toBeNull();
  });

  it("在运行详情里点页签回到运行列表", async () => {
    const root = await open(
      historyApi(),
      "/agent-definitions/agent_refund?tab=runs&trace=run_a&traceSpace=tenant_a",
    );
    expect(root.querySelector(".run-trace")).not.toBeNull();

    act(() => button(root, "运行记录").click());
    await settle();
    expect(root.querySelector(".run-trace")).toBeNull();
    expect(root.querySelector(".runs-section")).not.toBeNull();
  });

  it("从一次评测返回时保留版本筛选", async () => {
    const api = historyApi();
    const root = await open(
      api,
      "/agent-definitions/agent_refund?tab=verify&version=rev_published",
    );
    await click(root.querySelector(".ev-row-main"));
    await click(backButton(root));
    expect(api.listAgentBatches).toHaveBeenLastCalledWith({
      definitionId: "agent_refund",
      revisionId: "rev_published",
    });
  });

  it.each([
    ["别的 Agent 也在内时落到评测集记录", ["agent_refund", "agent_other"], ".ev-toolbar"],
    ["只跑了别的一个 Agent 时落到它的记录", ["agent_other"], ".ev-row"],
  ])("从 Agent 发起：%s", async (_name, definitionIds, landing) => {
    const batch = evaluationRedesignFixtures.batch.data;
    const api = historyApi({
      launchBatches: vi.fn(async () => ({
        batchId: batch.batchId,
        batchIds: definitionIds.map((id) => `batch_${id}`),
        batches: definitionIds.map((definitionId) => ({
          ...batch,
          batchId: `batch_${definitionId}`,
          target: { ...batch.target, definitionId },
        })),
        missingTools: [],
      })),
    });
    const root = await open(
      api,
      "/agent-definitions/agent_refund?tab=verify&suite=suite_refund&launch=1",
    );
    await click(button(root, "开始运行"));
    await settle();
    expect(root.querySelector(landing)).not.toBeNull();
    if (definitionIds.length > 1) {
      expect(api.listSuiteAgents).toHaveBeenCalledWith("suite_refund", {});
    } else {
      expect(api.listAgentBatches).toHaveBeenLastCalledWith(
        expect.objectContaining({ definitionId: "agent_other" }),
      );
    }
  });
});

describe("结果与对比", () => {
  it("连跑卡片只把未通过的题画成红色", async () => {
    const samples = [
      { batchId: "batch_current", passedCases: 4, totalCases: 4, status: "completed" },
      { batchId: "batch_next", passedCases: 0, totalCases: 4, status: "running" },
    ];
    const item = (batchId: string, extra: Record<string, unknown>) =>
      run(batchId, "2026-11-29T10:00:00.000Z", 2, { samples, sampleGroupId: "g", ...extra });
    const api = historyApi({
      getBatch: vi.fn(async () => ({
        ...evaluationRedesignFixtures.batch.data,
        sampleGroupId: "g",
      })),
      listAgentBatches: vi.fn(async () => ({
        items: [
          item("batch_current", { passedCases: 4, failedCases: 0 }),
          item("batch_next", { passedCases: 0, failedCases: 0, status: "running" }),
        ],
      })),
    });
    const root = await open(
      api,
      "/agent-definitions/agent_refund?tab=verify&suite=suite_refund&run=batch_current",
    );
    const bars = [...root.querySelectorAll<HTMLElement>(".ev-samples .is-failed")];
    expect(bars.map((bar) => bar.style.width)).toEqual(["0%", "0%"]);
  });

  const reversed = () =>
    historyApi({
      listAgentBatches: vi.fn(async () => ({
        items: [laterRunOfOlderVersion, earlierRunOfNewerVersion],
      })),
      getBatch: vi.fn(async (_suiteId: string, batchId: string) => {
        const source =
          batchId === "batch_published" ? laterRunOfOlderVersion : earlierRunOfNewerVersion;
        return {
          ...evaluationRedesignFixtures.batch.data,
          batchId,
          createdAt: source.createdAt,
          target: source.target,
        };
      }),
    });
  const olderVersionFirst = expect.objectContaining({
    batchIds: "batch_published,batch_current",
    baselineBatchId: "batch_published",
  });

  it("勾两次对比时版本号小的作基线", async () => {
    const api = reversed();
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");
    for (const box of root.querySelectorAll<HTMLInputElement>(".ev-row input[type=checkbox]")) {
      act(() => box.click());
    }
    await click(button(root, "对比"));
    expect(api.getMatrix).toHaveBeenLastCalledWith("suite_refund", olderVersionFirst);
  });

  it("旧的两批次网址同样按版本定基线", async () => {
    const api = reversed();
    await open(api, "/evaluations/suite_refund?batchIds=batch_current,batch_published");
    await settle();
    expect(api.getMatrix).toHaveBeenLastCalledWith("suite_refund", olderVersionFirst);
  });

  it("对比页未纳入的题只显示标签，抽屉翻题时跳过", async () => {
    const matrix = evaluationRedesignFixtures.matrix.data;
    const [row] = matrix.rows;
    const api = historyApi({
      getMatrix: (async () => ({
        ...matrix,
        columns: matrix.columns.map((column, index) => ({
          ...column,
          batchId: index === 0 ? "batch_published" : "batch_current",
        })),
        rows: [
          ["case_both", true],
          ["case_added", false],
        ].map(([caseId, both]) => ({
          ...row!,
          caseId: caseId as string,
          name: caseId as string,
          cells: [
            both
              ? {
                  batchId: "batch_published",
                  outcome: "passed" as const,
                  change: "unchanged" as const,
                  canOpenDetail: true,
                }
              : {
                  batchId: "batch_published",
                  outcome: "not_in_batch" as const,
                  change: "changed" as const,
                  canOpenDetail: false,
                },
            {
              batchId: "batch_current",
              outcome: "passed" as const,
              change: "unchanged" as const,
              canOpenDetail: true,
            },
          ],
        })),
      })) as unknown as EvaluationRedesignApiContract["getMatrix"],
    });
    const root = await open(
      api,
      "/agent-definitions/agent_refund?tab=verify&suite=suite_refund&compare=batch_published,batch_current",
    );
    const cells = [...root.querySelectorAll(".ev-table tbody tr")].map(
      (tr) => tr.querySelectorAll("td")[0]!,
    );
    expect(cells[1]?.querySelector("button")).toBeNull();
    expect(cells[1]?.textContent).toContain("未纳入");

    await click(cells[0]?.querySelector("button"));
    expect(button(document.body, "下一题").disabled).toBe(true);
  });

  it("评测记录里线上版本按线上样式显示", async () => {
    const api = historyApi({
      listSuiteAgents: vi.fn(async () => ({
        items: [
          {
            definitionId: "agent_refund",
            displayName: "退款助手",
            batchCount: 1,
            latestCompletedBatch: older,
          },
        ],
      })),
    });
    const root = await open(api, "/evaluations/suite_refund/records");
    expect(
      root.querySelector(".ev-table .agent-vbadge.is-live, .ev-table .is-live"),
    ).not.toBeNull();
  });
});
