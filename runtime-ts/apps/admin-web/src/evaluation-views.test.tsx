// @vitest-environment jsdom

import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { storeAdminSession } from "./admin-session.js";
import { AdminApiError, type SkillAdminApiContract } from "./api.js";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import { computeComparisonVerdict, type HistoryBatch } from "./evaluation-agent-history.js";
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
  caseSetDigest: "digest_refund",
  ...extra,
});

const older = run("batch_published", "2026-11-28T10:00:00.000Z", 1);
const newer = run("batch_current", "2026-11-29T10:00:00.000Z", 2, {
  status: "running",
  canCancel: true,
});

function historyApi(overrides: Partial<EvaluationRedesignApiContract> = {}) {
  const defaultItems = [newer, older];
  return createRedesignApiFixture({
    listAgentBatches: vi.fn(async (query) => {
      const filtered = defaultItems.filter(
        (item) =>
          (!query.suiteId || item.suiteId === query.suiteId) &&
          (!query.revisionId || item.target.revisionId === query.revisionId),
      );
      if (!query.latestPerSuite) return { items: filtered };
      const seen = new Set<string>();
      return {
        items: filtered.filter((item) => {
          if (seen.has(item.suiteId)) return false;
          seen.add(item.suiteId);
          return true;
        }),
      };
    }),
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

const compareRows = (root: HTMLElement) => [
  ...root.querySelectorAll(".ev-compare-section tbody tr"),
];
const historyToggle = (root: HTMLElement) =>
  root.querySelector<HTMLButtonElement>(".ev-history-toggle");
const historyRows = (root: HTMLElement) => [...root.querySelectorAll(".ev-history-table tbody tr")];

describe("Agent「评测」页签", () => {
  it("展示线上与草稿对比表，可取消进行中的一次；历史记录默认收起，点对比两次才显勾选框", async () => {
    const api = historyApi();
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    expect(root.querySelector(".ev-card-head h2")?.textContent).toBe("线上与草稿对比");
    expect(root.querySelector(".ev-card-head")?.textContent).not.toContain("第 1 版");
    expect(root.querySelector(".ev-compare-section thead")?.textContent).toContain(
      "线上 · 第 1 版",
    );
    expect(root.querySelector(".ev-compare-section thead")?.textContent).toContain(
      "草稿 · 第 2 版",
    );
    expect(compareRows(root)).toHaveLength(1);
    expect(compareRows(root)[0]?.textContent).toContain("评测中");

    // 历史记录默认收起，平时不露勾选框。
    expect(historyToggle(root)?.getAttribute("aria-expanded")).toBe("false");
    expect(root.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);

    // 取消正在进行的草稿评测。
    act(() =>
      root.querySelector<HTMLButtonElement>('button[aria-label="取消运行：退款回归"]')?.click(),
    );
    await settle();
    expect(api.cancelBatch).toHaveBeenCalledWith("suite_refund", "batch_current");

    // 展开历史记录，点「对比两次」才出现勾选框。
    act(() => historyToggle(root)?.click());
    await settle();
    expect(historyRows(root)).toHaveLength(2);
    expect(root.querySelectorAll('.ev-history-table input[type="checkbox"]')).toHaveLength(0);

    act(() => button(root, "对比两次").click());
    await settle();
    expect(button(root, "开始对比").disabled).toBe(true);
    for (const box of root.querySelectorAll<HTMLInputElement>(
      '.ev-history-table input[type="checkbox"]',
    )) {
      act(() => box.click());
    }
    act(() => button(root, "开始对比").click());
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

  it("点对比表里的结果格进那一次评测，顶栏返回回到评测页签", async () => {
    const api = historyApi();
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    act(() => root.querySelectorAll<HTMLButtonElement>(".ev-result-btn")[0]?.click());
    await settle();
    expect(api.getBatch).toHaveBeenCalledWith("suite_refund", "batch_published");
    expect(root.querySelector(".ev-summary")).not.toBeNull();

    act(() => root.querySelector<HTMLButtonElement>(".agent-ebar-back")?.click());
    await settle();
    expect(compareRows(root)).toHaveLength(1);
  });

  it("线上与草稿按 latestPerSuite 读取，点「再测一次」「测一下」直接用草稿发起（无草稿时用线上版）", async () => {
    const completedDraft = run("batch_draft_done", "2026-11-29T10:00:00.000Z", 2, {
      passedCases: 4,
      failedCases: 0,
      passRate: 1,
    });
    const onlineOnlySuite = run("batch_other_online", "2026-11-27T10:00:00.000Z", 1, {
      suiteId: "suite_promo",
      suiteName: "大促降级",
      passedCases: 10,
      failedCases: 0,
      totalCases: 10,
      passRate: 1,
      caseSetDigest: "digest_promo",
    });
    const allItems = [completedDraft, older, onlineOnlySuite];
    const api = createRedesignApiFixture({
      listAgentBatches: vi.fn(async (query) => ({
        items: allItems.filter(
          (item) =>
            (!query.suiteId || item.suiteId === query.suiteId) &&
            (!query.revisionId || item.target.revisionId === query.revisionId),
        ),
      })),
    });
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    // 分别按 online 与 draft 携带 latestPerSuite: true 请求，避免翻页漏掉较早线上记录。
    expect(api.listAgentBatches).toHaveBeenCalledWith(
      expect.objectContaining({
        definitionId: "agent_refund",
        revisionId: "rev_published",
        latestPerSuite: true,
      }),
    );
    expect(api.listAgentBatches).toHaveBeenCalledWith(
      expect.objectContaining({
        definitionId: "agent_refund",
        revisionId: "rev_draft",
        latestPerSuite: true,
      }),
    );

    const rows = compareRows(root);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("变好");
    expect(rows[1]?.textContent).toContain("没测过");
    expect(rows[1]?.textContent).toContain("—");

    // 有草稿时点「再测一次」直接用草稿发起该评测集。
    await click(root.querySelector<HTMLButtonElement>('button[aria-label="再测一次：退款回归"]'));
    expect(api.launchBatches).toHaveBeenCalledWith(
      "suite_refund",
      expect.objectContaining({
        targets: [{ definitionId: "agent_refund", revisionId: "rev_draft" }],
      }),
    );

    // 点「测一下」同样用草稿发起未测的评测集。
    await click(root.querySelector<HTMLButtonElement>('button[aria-label="测一下：大促降级"]'));
    expect(api.launchBatches).toHaveBeenLastCalledWith(
      "suite_promo",
      expect.objectContaining({
        targets: [{ definitionId: "agent_refund", revisionId: "rev_draft" }],
      }),
    );

    // 无草稿时只显示线上列，点「再测一次」直接测线上版。
    const baseAgent = createAgentFixture();
    const revisions = await baseAgent.listAgentRevisions("agent_refund");
    const onlineOnlyAgent = {
      ...baseAgent,
      listAgentRevisions: vi.fn(async () => ({
        ...revisions,
        items: revisions.items.filter((item) => item.status === "published"),
      })),
    };
    const onlineRoot = await open(
      api,
      "/agent-definitions/agent_refund?tab=verify",
      onlineOnlyAgent,
    );
    expect(onlineRoot.querySelector(".ev-card-head h2")?.textContent).toBe("线上评测结果");
    expect(onlineRoot.querySelector(".ev-card-head-hint")?.textContent).toBe("当前没有草稿");
    await click(
      onlineRoot.querySelector<HTMLButtonElement>('button[aria-label="再测一次：退款回归"]'),
    );
    expect(api.launchBatches).toHaveBeenLastCalledWith(
      "suite_refund",
      expect.objectContaining({
        targets: [{ definitionId: "agent_refund", revisionId: "rev_published" }],
      }),
    );
  });

  it("一次都没测过时只显示一句话和「发起评测」按钮，历史超 4 条时先露 4 条并可展开全部", async () => {
    const emptyApi = createRedesignApiFixture({
      listAgentBatches: vi.fn(async () => ({ items: [] })),
      listSuites: vi.fn(async () => ({ canCreate: true, items: [] })),
    });
    const emptyRoot = await open(emptyApi, "/agent-definitions/agent_refund?tab=verify");
    expect(emptyRoot.querySelector(".ev-empty-card")).not.toBeNull();
    expect(emptyRoot.querySelector(".ev-compare-section")).toBeNull();
    expect(emptyRoot.querySelector(".ev-history-card")).toBeNull();
    expect(emptyRoot.textContent).toContain("还没有评测记录");
    expect(button(emptyRoot, "发起评测")).not.toBeNull();

    const sixRuns = Array.from({ length: 6 }, (_, index) =>
      run(`batch_${index + 1}`, `2026-11-2${6 - index}T10:00:00.000Z`, index < 3 ? 2 : 1),
    );
    const manyApi = createRedesignApiFixture({
      listAgentBatches: vi.fn(async (query) => ({
        items: query.revisionId
          ? sixRuns.filter((item) => item.target.revisionId === query.revisionId)
          : sixRuns,
      })),
    });
    const manyRoot = await open(manyApi, "/agent-definitions/agent_refund?tab=verify");
    expect(historyToggle(manyRoot)?.textContent).toContain("6");
    await click(historyToggle(manyRoot));
    expect(historyRows(manyRoot)).toHaveLength(4);
    await click(button(manyRoot, "展开全部 6 条"));
    expect(historyRows(manyRoot)).toHaveLength(6);
    await click(button(manyRoot, "收起"));
    expect(historyRows(manyRoot)).toHaveLength(4);

    // 仍有下一页时不能虚报总数，按钮只写「展开更多」。
    const pagedApi = createRedesignApiFixture({
      listAgentBatches: vi.fn(async (query) =>
        query.latestPerSuite
          ? { items: [older] }
          : { items: sixRuns.slice(0, 5), nextCursor: "cursor_next" },
      ),
    });
    const pagedRoot = await open(pagedApi, "/agent-definitions/agent_refund?tab=verify");
    await click(historyToggle(pagedRoot));
    expect(button(pagedRoot, "展开更多")).not.toBeNull();
    expect(pagedRoot.textContent).not.toContain("展开全部 5+");
  });

  it("快捷发起复用会话守卫：延迟读套件后换会话、撤权或套件不可运行时都不发 POST", async () => {
    const completedDraft = run("batch_draft_done", "2026-11-29T10:00:00.000Z", 2, {
      passedCases: 4,
      failedCases: 0,
      passRate: 1,
    });
    const baseItems = [completedDraft, older];
    const baseList = vi.fn(async (query) => ({
      items: baseItems.filter(
        (item) => !query.revisionId || item.target.revisionId === query.revisionId,
      ),
    }));

    // 1. 延迟 getSuite 返回前切换会话令牌 -> 不发 launchBatches。
    storeAdminSession({
      accessToken: "hoox_session_before_switch",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    type SuiteDetailResult = Awaited<ReturnType<EvaluationRedesignApiContract["getSuite"]>>;
    let resolveSuite: ((value: SuiteDetailResult) => void) | undefined;
    const sessionApi = createRedesignApiFixture({
      listAgentBatches: baseList,
      getSuite: vi.fn(
        () =>
          new Promise<SuiteDetailResult>((resolve) => {
            resolveSuite = resolve;
          }),
      ),
    });
    const sessionRoot = await open(sessionApi, "/agent-definitions/agent_refund?tab=verify");
    act(() => {
      sessionRoot
        .querySelector<HTMLButtonElement>('button[aria-label="再测一次：退款回归"]')
        ?.click();
    });
    await settle();
    act(() => {
      storeAdminSession({
        accessToken: "hoox_session_after_switch",
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    });
    resolveSuite?.(evaluationRedesignFixtures.suiteVisible.data);
    await settle();
    expect(sessionApi.launchBatches).not.toHaveBeenCalled();
    storeAdminSession();

    // 2. getSuite 返回 403 -> 失权且不发 launchBatches。
    const deniedApi = createRedesignApiFixture({
      listAgentBatches: baseList,
      getSuite: vi.fn(async () => {
        throw new AdminApiError("无权限", 403, false, "FORBIDDEN");
      }),
    });
    const deniedRoot = await open(deniedApi, "/agent-definitions/agent_refund?tab=verify");
    await click(
      deniedRoot.querySelector<HTMLButtonElement>('button[aria-label="再测一次：退款回归"]'),
    );
    expect(deniedApi.launchBatches).not.toHaveBeenCalled();
    expect(deniedRoot.textContent).toContain("会话失效或权限已变化");

    // 3. 套件不可运行（无发起权限或空题）-> 不发 launchBatches。
    const blockedApi = createRedesignApiFixture({
      listAgentBatches: baseList,
      getSuite: vi.fn(async () => ({
        ...evaluationRedesignFixtures.suiteVisible.data,
        permissions: { canWrite: true, canExport: true, canLaunch: false },
      })),
    });
    const blockedRoot = await open(blockedApi, "/agent-definitions/agent_refund?tab=verify");
    await click(
      blockedRoot.querySelector<HTMLButtonElement>('button[aria-label="再测一次：退款回归"]'),
    );
    expect(blockedApi.launchBatches).not.toHaveBeenCalled();
  });

  it("单列读取失败时写「读取失败」并支持重试，不误写为「没测过」", async () => {
    const completedDraft = run("batch_draft_done", "2026-11-29T10:00:00.000Z", 2, {
      passedCases: 4,
      failedCases: 0,
      passRate: 1,
    });
    let draftShouldFail = true;
    const api = createRedesignApiFixture({
      listAgentBatches: vi.fn(async (query) => {
        if (query.latestPerSuite && query.revisionId === "rev_draft") {
          if (draftShouldFail) throw new AdminApiError("服务暂不可用", 503, true);
          return { items: [completedDraft] };
        }
        if (query.latestPerSuite && query.revisionId === "rev_published") {
          return { items: [older] };
        }
        return { items: [older] };
      }),
    });
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    const row = compareRows(root)[0];
    expect(row?.textContent).toContain("读取失败");
    expect(row?.textContent).not.toContain("没测过");
    expect(row?.textContent).not.toContain("测一下");

    draftShouldFail = false;
    await click(row?.querySelector<HTMLButtonElement>(".ev-cell-error button"));
    expect(compareRows(root)[0]?.textContent).toContain("通过 4/4");
    expect(compareRows(root)[0]?.textContent).toContain("变好");
  });

  it("历史行可取消任意进行中批次且不打开详情，取消后刷新列表", async () => {
    const onlineRunning = run("batch_online_run", "2026-11-28T10:00:00.000Z", 1, {
      status: "running",
      canCancel: true,
    });
    const draftRunning = run("batch_draft_run", "2026-11-29T10:00:00.000Z", 2, {
      status: "running",
      canCancel: true,
    });
    let onlineCancelled = false;
    const currentItems = () => [
      draftRunning,
      onlineCancelled
        ? { ...onlineRunning, status: "cancelled" as const, canCancel: false }
        : onlineRunning,
    ];
    const api = createRedesignApiFixture({
      listAgentBatches: vi.fn(async (query) => ({
        items: currentItems().filter(
          (item) => !query.revisionId || item.target.revisionId === query.revisionId,
        ),
      })),
      cancelBatch: vi.fn(async (_suiteId, batchId) => {
        if (batchId === "batch_online_run") onlineCancelled = true;
        return { batchId, cancellation: "requested" as const };
      }),
    });
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    await click(historyToggle(root));
    const cancelBtns = root.querySelectorAll<HTMLButtonElement>(".ev-history-cancel");
    expect(cancelBtns).toHaveLength(2);
    // 点历史里线上那一条的取消钮，不应跳转到单次评测详情。
    await click(cancelBtns[1]);
    expect(api.cancelBatch).toHaveBeenCalledWith("suite_refund", "batch_online_run");
    expect(root.querySelector(".ev-summary")).toBeNull();
    expect(root.querySelectorAll(".ev-history-cancel")).toHaveLength(1);
  });

  it("快捷发起后等待对比表刷新完成再恢复按钮，避免重复发起", async () => {
    const completedDraft = run("batch_draft_done", "2026-11-29T10:00:00.000Z", 2, {
      passedCases: 4,
      failedCases: 0,
      passRate: 1,
    });
    const launchedRun = run("batch_launched_new", "2026-11-30T10:00:00.000Z", 2, {
      status: "queued",
      passedCases: 0,
      failedCases: 0,
      canCancel: true,
    });
    let launched = false;
    let releaseRefetch: (() => void) | undefined;
    const api = createRedesignApiFixture({
      listAgentBatches: vi.fn(async (query) => {
        if (launched && query.latestPerSuite && query.revisionId === "rev_draft") {
          await new Promise<void>((resolve) => {
            releaseRefetch = resolve;
          });
          return { items: [launchedRun] };
        }
        const items = launched ? [launchedRun, completedDraft, older] : [completedDraft, older];
        return {
          items: items.filter(
            (item) => !query.revisionId || item.target.revisionId === query.revisionId,
          ),
        };
      }),
      launchBatches: vi.fn(async () => {
        launched = true;
        return {
          batchId: launchedRun.batchId,
          batchIds: [launchedRun.batchId],
          batches: [evaluationRedesignFixtures.batch.data],
          missingTools: [],
        };
      }),
    });
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");
    const rerunBtn = () =>
      root.querySelector<HTMLButtonElement>('button[aria-label="再测一次：退款回归"]');

    act(() => rerunBtn()?.click());
    await settle();
    expect(api.launchBatches).toHaveBeenCalledTimes(1);
    // 刷新尚未完成，按钮仍处于加载态，再次点击不会发出第二次 POST。
    expect(rerunBtn()?.className).toContain("ant-btn-loading");
    act(() => rerunBtn()?.click());
    await settle();
    expect(api.launchBatches).toHaveBeenCalledTimes(1);

    releaseRefetch?.();
    await settle();
    expect(compareRows(root)[0]?.textContent).toContain("排队中");
  });

  it("从历史进详情再返回时保持历史展开；无线上版时只显示草稿列", async () => {
    const api = historyApi();
    const root = await open(api, "/agent-definitions/agent_refund?tab=verify");

    await click(historyToggle(root));
    expect(historyToggle(root)?.getAttribute("aria-expanded")).toBe("true");
    await click(root.querySelector(".ev-history-open-btn"));
    expect(root.querySelector(".ev-summary")).not.toBeNull();

    await click(backButton(root));
    expect(historyToggle(root)?.getAttribute("aria-expanded")).toBe("true");
    expect(historyRows(root)).toHaveLength(2);

    // 只有草稿、尚未发布线上版。
    const baseAgent = createAgentFixture();
    const revisions = await baseAgent.listAgentRevisions("agent_refund");
    const { currentRevisionId: _removed, ...draftDefinition } = revisions.definition;
    const draftOnlyAgent = {
      ...baseAgent,
      listAgentRevisions: vi.fn(async () => ({
        ...revisions,
        definition: { ...draftDefinition, status: "draft" as const },
        items: revisions.items.filter((item) => item.status === "draft"),
      })),
    };
    const draftRoot = await open(api, "/agent-definitions/agent_refund?tab=verify", draftOnlyAgent);
    expect(draftRoot.querySelector(".ev-card-head h2")?.textContent).toBe("草稿评测结果");
    expect(draftRoot.querySelector(".ev-card-head-hint")?.textContent).toBe("尚未发布线上版");
  });
});

describe("变化判定规则（computeComparisonVerdict）", () => {
  const baseBatch = (overrides: Partial<HistoryBatch> = {}): HistoryBatch => ({
    ...older,
    suiteVersion: 3,
    totalCases: 6,
    passedCases: 5,
    failedCases: 1,
    unknownCases: 0,
    caseSetDigest: "digest_same",
    ...overrides,
  });

  it("仅在两边都跑完且题目集合完全一致时给出变好/变差/持平，否则不误判", () => {
    const online = baseBatch();
    expect(computeComparisonVerdict(online, baseBatch({ passedCases: 6, failedCases: 0 }))).toBe(
      "better",
    );
    expect(computeComparisonVerdict(online, baseBatch({ passedCases: 4, failedCases: 2 }))).toBe(
      "worse",
    );
    expect(computeComparisonVerdict(online, baseBatch())).toBe("same");
    expect(computeComparisonVerdict(online, undefined)).toBe("none");
    expect(computeComparisonVerdict(online, baseBatch({ status: "running" }))).toBe("running");
    expect(computeComparisonVerdict(online, baseBatch({ status: "queued" }))).toBe("queued");
    expect(computeComparisonVerdict(online, baseBatch({ status: "cancelled" }))).toBe("incomplete");
    expect(computeComparisonVerdict(online, baseBatch({ unknownCases: 1, failedCases: 0 }))).toBe(
      "incomparable",
    );
    // 评测集版本、题数、抽跑题目集合不同或缺少题目摘要时一律不给变好/变差/持平，界面写「—」。
    expect(
      computeComparisonVerdict(
        online,
        baseBatch({ suiteVersion: 4, passedCases: 6, failedCases: 0 }),
      ),
    ).toBe("none");
    expect(
      computeComparisonVerdict(
        online,
        baseBatch({ totalCases: 8, passedCases: 8, failedCases: 0 }),
      ),
    ).toBe("none");
    expect(
      computeComparisonVerdict(
        online,
        baseBatch({ caseSetDigest: "digest_other", passedCases: 6, failedCases: 0 }),
      ),
    ).toBe("none");
    const { caseSetDigest: _omitOnline, ...onlineWithoutDigest } = online;
    const { caseSetDigest: _omitDraft, ...draftWithoutDigest } = baseBatch({
      passedCases: 6,
      failedCases: 0,
    });
    expect(computeComparisonVerdict(online, draftWithoutDigest)).toBe("none");
    expect(computeComparisonVerdict(onlineWithoutDigest, draftWithoutDigest)).toBe("none");
    expect(computeComparisonVerdict(online, baseBatch({ status: "failed" }))).toBe("none");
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
    [
      "三个批次进评测记录并标出",
      "batch_current,batch_published,c",
      ".ev-history-row.is-highlighted",
    ],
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
    expect(compareRows(root)).toHaveLength(1);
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
    await click(root.querySelector(".ev-history-open-btn"));
    await click(backButton(root));
    expect(api.listAgentBatches).toHaveBeenCalledWith({
      definitionId: "agent_refund",
      revisionId: "rev_published",
    });
  });

  it.each([
    ["别的 Agent 也在内时落到评测集记录", ["agent_refund", "agent_other"], ".ev-toolbar"],
    ["只跑了别的一个 Agent 时落到它的记录", ["agent_other"], ".ev-history-row"],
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
    await click(historyToggle(root));
    await click(button(root, "对比两次"));
    for (const box of root.querySelectorAll<HTMLInputElement>(
      '.ev-history-table input[type="checkbox"]',
    )) {
      act(() => box.click());
    }
    await click(button(root, "开始对比"));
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
