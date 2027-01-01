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
    );
  });

  it("打分项没写分级标准时，只有原本就沿用裁判说明的才放行", () => {
    const inherited = toCheckRow({ kind: "model_score", minimumScore: 0.5 });
    expect(fromCheckRow(inherited, true, zh)).toEqual({
      assertion: { kind: "model_score", minimumScore: 0.5, weight: 1, required: true },
    });
    expect(fromCheckRow(inherited, false, zh)).toHaveProperty("error");
    const { source: _source, ...added } = inherited;
    expect(fromCheckRow(added, true, zh)).toHaveProperty("error");
    expect(fromCheckRow({ ...inherited, weight: 101 }, true, zh)).toHaveProperty("error");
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

  it("对比页列出两边得分和相差，可只看得分有变的题", async () => {
    const matrix = evaluationRedesignFixtures.matrix.data;
    const [row] = matrix.rows;
    const [left, right] = matrix.columns;
    if (!row || !left || !right) throw new Error("缺少对比夹具");
    const api = createRedesignApiFixture({
      getMatrix: vi.fn(async () => ({
        ...matrix,
        columns: [
          { ...left, averageScore: 0.94 },
          { ...right, averageScore: 0.77 },
        ],
        rows: [
          row,
          {
            ...row,
            caseId: "case_same",
            name: "得分没变的题",
            cells: row.cells.map((cell) => ({ ...cell, score: 0.5 })),
          },
        ],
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

    expect(root.textContent).toContain("降低 1 题");
    const deltas = () => [...root.querySelectorAll(".ev-delta")].map((cell) => cell.textContent);
    expect(deltas()).toEqual(["−0.17", "0"]);
    const filter = [...root.querySelectorAll<HTMLElement>(".ant-segmented-item-label")].find(
      (item) => item.textContent === "得分有变",
    );
    act(() => filter?.click());
    expect(deltas()).toEqual(["−0.17"]);
  });
});
