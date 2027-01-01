// @vitest-environment jsdom
// 加权检查项：编辑时不预填标准，结果页按后端记录展示得分，历史结果不补数据。
import type { EvaluationRedesignAssertion } from "@hoox/protocol";
import { evaluationRedesignFixtures } from "@hoox/protocol/testing";
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { EvaluationCaseDrawer, type VisibleCaseItem } from "./evaluation-case-drawer.js";
import { fromCheckRow, toCheckRow } from "./evaluation-checks.js";
import { EvaluationComparePage } from "./evaluation-compare-page.js";
import { EvaluationResultDrawer } from "./evaluation-result-drawer.js";
import { OutcomeTag } from "./evaluation-view-shared.js";
import { zh } from "./i18n/copy.js";
import { button, enter, field, render, settle } from "./testing/admin-component.js";
import { createRedesignApiFixture } from "./testing/evaluation-fixtures.js";
import { EvaluationRunHarness } from "./testing/evaluation-run.js";

const [fixtureCase] = evaluationRedesignFixtures.casesVisible.data.items;
if (!fixtureCase || !("content" in fixtureCase)) throw new Error("缺少题目夹具");
const visibleCase = fixtureCase as VisibleCaseItem;

function renderEditor(item: VisibleCaseItem | undefined, suiteHasRubric = false) {
  const onSave = vi.fn();
  render(
    <EvaluationCaseDrawer
      item={item}
      readOnly={false}
      suiteHasRubric={suiteHasRubric}
      saving={false}
      notices={null}
      onSave={onSave}
      onRetire={vi.fn()}
      onClose={vi.fn()}
      onDownload={vi.fn()}
    />,
  );
  const drawer = document.body.querySelector<HTMLElement>(".eval-case-drawer");
  if (!drawer) throw new Error("题目抽屉没有打开");
  return { drawer, onSave };
}

const withAssertions = (assertions: EvaluationRedesignAssertion[]): VisibleCaseItem => ({
  ...visibleCase,
  content: { ...visibleCase.content, assertions },
});

describe("检查项编辑", () => {
  it("新题目不带任何检查项，新加的检查项只默认权重 1 和必须满足", () => {
    const { drawer, onSave } = renderEditor(undefined);
    expect(drawer.querySelectorAll(".eval-check-row")).toHaveLength(0);
    for (const input of drawer.querySelectorAll<HTMLInputElement>("input, textarea")) {
      expect(input.value).toBe("");
    }
    act(() => button(drawer, "添加检查").click());
    expect(drawer.textContent).toContain("先选检查方式");
    expect(field(drawer, "检查项 1 的权重").value).toBe("1");
    expect(field<HTMLInputElement>(drawer, "检查项 1 必须满足").checked).toBe(true);

    enter(field(drawer, "题目名称"), "没选检查方式");
    act(() => button(drawer, "保存").click());
    expect(drawer.textContent).toContain("检查项 1：请选择检查方式");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("按保存的权重和必须项汇总，没有必须项时说明只给得分", () => {
    const { drawer, onSave } = renderEditor(
      withAssertions([
        { kind: "model_check", statement: "说明了到账时间", weight: 3 },
        { kind: "text_contains", value: "订单", weight: 2, required: false },
      ]),
    );
    expect(drawer.textContent).toContain("必须满足 1 项　权重合计 5");
    act(() => field<HTMLInputElement>(drawer, "检查项 1 必须满足").click());
    expect(drawer.textContent).toContain("没有必须项：只给得分，不判通过");

    enter(field(drawer, "检查项 1 的要判断的事"), "说明了几个工作日到账");
    act(() => button(drawer, "保存").click());
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        assertions: [
          { kind: "model_check", statement: "说明了几个工作日到账", weight: 3, required: false },
          { kind: "text_contains", value: "订单", weight: 2, required: false },
        ],
      }),
      ["assertions"],
    );
  });

  it("换检查方式保留已填内容，切回来还在；保存只交当前方式的字段", async () => {
    const { drawer, onSave } = renderEditor(
      withAssertions([{ kind: "tool_called", toolName: "lookup", requireSuccess: true }]),
    );
    const pick = async (kind: string) => {
      act(() => {
        field(drawer, "检查项 1 的检查方式").dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true }),
        );
      });
      await settle();
      const options = document.body.querySelectorAll<HTMLElement>(".ant-select-item-option");
      act(() => [...options].find((item) => item.textContent === kind)?.click());
    };
    const submitted = () => {
      act(() => button(drawer, "保存").click());
      return onSave.mock.lastCall?.[0].assertions[0];
    };

    await pick("不调用指定工具");
    expect(submitted()).toMatchObject({ toolName: "lookup", negate: true, requireSuccess: true });

    await pick("裁判判断");
    expect(submitted()).toEqual({
      kind: "model_check",
      statement: "lookup",
      weight: 1,
      required: true,
    });

    await pick("调用指定工具");
    expect(submitted()).toEqual({
      kind: "tool_called",
      toolName: "lookup",
      requireSuccess: true,
      weight: 1,
      required: true,
    });
    // 改回打开时的样子就没有要提交的字段。
    expect(onSave.mock.lastCall?.[1]).toEqual([]);
  });

  it("有裁判说明时打分标准可留空；trim 只判空，原文照样提交", () => {
    const blank = {
      ...toCheckRow({ kind: "model_score", minimumScore: 0.5, rubric: "写过标准" }),
      content: "  ",
    };
    expect(fromCheckRow(blank, true, zh)).toEqual({
      assertion: { kind: "model_score", minimumScore: 0.5, weight: 1, required: true },
    });
    expect(fromCheckRow(blank, false, zh)).toHaveProperty("error");
    for (const assertion of [
      { kind: "model_check", statement: " 说明到账时间\n" },
      { kind: "model_score", minimumScore: 0.5, rubric: "  1 分：清楚\n" },
      { kind: "tool_called", toolName: " lookup " },
      { kind: "artifact_exists", name: " a.csv " },
    ] as const) {
      expect(fromCheckRow(toCheckRow(assertion), false, zh)).toMatchObject({ assertion });
    }
    expect(fromCheckRow({ ...blank, weight: 101 }, true, zh)).toHaveProperty("error");
  });
});

const assertions: EvaluationRedesignAssertion[] = [
  { kind: "tool_called", toolName: "verify_identity", requireSuccess: true },
  { kind: "model_score", minimumScore: 0.5, rubric: "退款规则讲得是否清楚" },
  { kind: "model_check", statement: "退款去向与支付方式一致" },
];

function renderResult(
  results: ReadonlyArray<Record<string, unknown>>,
  overrides: Record<string, unknown>,
) {
  const base = evaluationRedesignFixtures.detailVisible.data;
  const api = createRedesignApiFixture({
    getBatchCase: vi.fn(async () => ({
      ...base,
      ...overrides,
      assertions: results,
      content: { ...base.content, assertions, explanations: [] },
    })) as never,
  });
  const onEditChecks = vi.fn();
  render(
    <EvaluationResultDrawer
      open
      api={api}
      session="weighted"
      sessionToken={undefined}
      suiteId="suite_refund"
      batchId="batch_current"
      caseId="case_refund"
      hadContentAccess
      canPrev={false}
      canNext={false}
      onPrev={vi.fn()}
      onNext={vi.fn()}
      onClose={vi.fn()}
      onAccessRevoked={vi.fn()}
      onEditChecks={onEditChecks}
    />,
  );
  return { onEditChecks };
}

const resultRows = () =>
  [...document.body.querySelectorAll(".eval-result-checks tbody tr")].map((row) =>
    [...row.querySelectorAll("td")].map((cell) => cell.textContent?.trim()),
  );

describe("单题结果", () => {
  it("列出判断、权重和计分，信息不足不计入得分", async () => {
    const { onEditChecks } = renderResult(
      [
        { assertionIndex: 0, outcome: "failed", score: 0, weight: 2, required: true },
        { assertionIndex: 1, outcome: "passed", score: 0.75, weight: 1, required: false },
        { assertionIndex: 2, outcome: "unknown", weight: 1, required: false },
      ],
      { outcome: "failed", score: 0.25 },
    );
    await settle();

    const text = document.body.textContent;
    expect(text).toContain("1 项必须，1 项不满足");
    expect(text).toContain("0.75 ÷ 权重 3，1 项信息不足未计入");
    expect(resultRows().map(([judgment, , ...numbers]) => [judgment, ...numbers])).toEqual([
      ["不满足", "是", "2", "0"],
      ["打分 0.75", "—", "1", "0.75"],
      ["信息不足", "—", "1", "未计入"],
    ]);
    expect(document.body.querySelector(".eval-result-checks tfoot")?.textContent).toBe("合计30.75");
    act(() => button(document.body, "改这题的检查项").click());
    expect(onEditChecks).toHaveBeenCalled();
  });

  it("结算时没记权重的检查项显示空缺，算式保留足够位数", async () => {
    renderResult(
      [
        { assertionIndex: 0, outcome: "passed", score: 1, required: true },
        { assertionIndex: 1, outcome: "passed", score: 0.333, weight: 0.5, required: false },
        { assertionIndex: 2, outcome: "failed", score: 0, weight: 1, required: false },
      ],
      { outcome: "passed", score: 0.111 },
    );
    await settle();

    expect(resultRows().map(([, , ...numbers]) => numbers)).toEqual([
      ["是", "—", "—"],
      ["—", "0.5", "0.1665"],
      ["—", "1", "0"],
    ]);
    expect(document.body.textContent).toContain("0.1665 ÷ 权重 1.5");
  });

  it("历史结果没有权重和必须项时不补编", async () => {
    renderResult([{ assertionIndex: 0, outcome: "passed" }], { outcome: "passed" });
    await settle();

    const table = document.body.querySelector(".eval-result-checks");
    expect(table?.querySelectorAll("thead th")).toHaveLength(2);
    expect(table?.querySelector("tfoot")).toBeNull();
    expect(document.body.textContent).not.toContain("项必须");
    expect(document.body.textContent).not.toContain("得分");
  });
});

describe("整批统计与版本对比", () => {
  it("已判定未通过的不显示等待脚本评分，只有无法判定时显示", () => {
    const root = render(
      <>
        <OutcomeTag outcome="failed" waitingForScript />
        <OutcomeTag outcome="unknown" waitingForScript />
      </>,
    );
    expect([...root.querySelectorAll(".ev-tag")].map((tag) => tag.textContent?.trim())).toEqual([
      "未通过",
      "等待脚本评分",
    ]);
  });

  it("结果页同时给通过率、平均分和重复运行的两种通过数", async () => {
    const api = createRedesignApiFixture({
      getBatch: vi.fn(async () => ({
        ...evaluationRedesignFixtures.batch.data,
        passRate: 0.5,
        averageScore: 0.774,
        totalCases: 4,
        passedCases: 1,
        failedCases: 1,
        unknownCases: 1,
        scoredCases: 1,
        sampleGroup: {
          repeatCount: 3,
          requiredCases: 3,
          passedAtLeastOnceCases: 2,
          passedEveryTimeCases: 1,
        },
      })),
    });
    const root = render(<EvaluationRunHarness api={api} />);
    await settle();

    const summary = root.querySelector(".ev-summary")?.textContent;
    expect(summary).toContain("50%");
    expect(summary).toContain("1/2 题 · 1 题无法判定 · 1 题只计分");
    expect(summary).toContain("0.77");
    expect(summary).toContain("至少一次通过2/3 题pass@3");
    expect(summary).toContain("每次都通过1/3 题pass^3");
  });

  const renderCompare = async (
    deltas: { passRateDelta: number | null; averageScoreDelta: number | null },
    scores: ReadonlyArray<readonly [number, number]>,
  ) => {
    const matrix = evaluationRedesignFixtures.matrix.data;
    const [row] = matrix.rows;
    const [left, right] = matrix.columns;
    if (!row || !left || !right) throw new Error("缺少对比夹具");
    const api = createRedesignApiFixture({
      getMatrix: vi.fn(async () => ({
        ...matrix,
        columns: [
          { ...left, averageScore: 0.94 },
          { ...right, averageScore: 0.77, ...deltas },
        ],
        rows: scores.map((pair, index) => ({
          ...row,
          caseId: `case_${index}`,
          name: `题目 ${index}`,
          cells: row.cells.map((cell, side) => ({ ...cell, score: pair[side] })),
        })),
      })) as never,
    });
    const root = render(
      <MemoryRouter>
        <EvaluationComparePage
          api={api}
          suiteId="suite_refund"
          batchIds={["batch_published", "batch_current"]}
          onlineRevisionId="rev_published"
          onSwap={vi.fn()}
          onOpenBatch={vi.fn()}
          onOpenSuite={vi.fn()}
          onOpenCase={vi.fn()}
        />
      </MemoryRouter>,
    );
    await settle();
    return root;
  };
  const rowDeltas = (root: HTMLElement) =>
    [...root.querySelectorAll(".ev-delta")].map((cell) => cell.textContent);

  it("对比页汇总差值取后端值，逐题差按原始分相减，显示为 0 的不算升降", async () => {
    const root = await renderCompare({ passRateDelta: 0.25, averageScoreDelta: -0.1 }, [
      [0.94, 0.77],
      [0.504, 0.496],
      [0.333, 0.336],
    ]);

    const summary = root.querySelector(".ev-compare")?.textContent;
    expect(summary).toContain("相差 +25%");
    expect(summary).toContain("相差 −0.10");
    expect(summary).toContain("升高 0 题降低 2 题");
    expect(rowDeltas(root)).toEqual(["−0.17", "−0.01", "0"]);
    const filter = [...root.querySelectorAll<HTMLElement>(".ant-segmented-item-label")].find(
      (item) => item.textContent === "得分有变",
    );
    act(() => filter?.click());
    expect(rowDeltas(root)).toEqual(["−0.17", "−0.01"]);
  });

  it("后端给不出差值时只显示两边原值", async () => {
    const root = await renderCompare({ passRateDelta: null, averageScoreDelta: null }, [
      [0.94, 0.77],
    ]);

    const summary = root.querySelector(".ev-compare")?.textContent;
    expect(summary).toContain("0.94→0.77");
    expect(summary).not.toMatch(/相差|转为|升高|降低/u);
    expect(rowDeltas(root)).toEqual(["—"]);
  });
});
