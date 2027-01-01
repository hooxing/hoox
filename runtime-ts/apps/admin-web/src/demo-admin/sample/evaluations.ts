import { input } from "@hoox/landing-demo/story";
import { evaluationApi, exampleCases } from "../../landing-preview/admin-data.js";
import { sourceId } from "./ids.js";

const suites = (await evaluationApi.listSuites({})).items;
const primary = suites[0]!;
export const suite = {
  ...primary,
  recentBatch: undefined as unknown,
  permissions: { canWrite: true, canExport: true, canLaunch: true },
};
export const suiteId = primary.suiteId;
const [latest, previous] = (await evaluationApi.listBatches(suiteId, {})).items;
// 上一版按每题 3 次运行，用来展示重复采样与逐题结果。
const sampleGroupId = "report-samples";
const sampled = { ...previous!, sampleGroupId };
const repeatTimes = ["2026-12-09T08:15:00Z", "2026-12-09T08:30:00Z"] as const;
const repeats = [2, 3].map((run, index) => ({
  ...sampled,
  batchId: `report-repeat-${run}`,
  createdAt: repeatTimes[index]!,
  finishedAt: repeatTimes[index]!,
}));
// 第三次运行三题全过，其余两次的结果与原批次一致。
const allPassed = repeats[1]!.batchId;
Object.assign(repeats[1]!, {
  passRate: 1,
  averageScore: latest!.averageScore,
  passedCases: 3,
  failedCases: 0,
});
const sampleGroup = {
  repeatCount: 3,
  requiredCases: 3,
  passedAtLeastOnceCases: 3,
  passedEveryTimeCases: 2,
};
for (const batch of [sampled, ...repeats]) Object.assign(batch, { sampleGroup });
export const batches = [latest!, ...[...repeats].reverse(), sampled];
const samples = [sampled, ...repeats].map(({ batchId, passedCases, totalCases, status }) => ({
  batchId,
  passedCases,
  totalCases,
  status,
}));
export const sampleCaseSetDigest = "sample_report_checks_v2";
export const agentBatches = batches.map((batch) =>
  "sampleGroupId" in batch ? { ...batch, samples } : batch,
);
const [suiteAgent] = (await evaluationApi.listSuiteAgents(suiteId)).items;
export const suiteAgents = [
  { ...suiteAgent!, batchCount: batches.length, latestCompletedBatch: agentBatches[0]! },
];
suite.recentBatch = (({ batchId, target, createdAt, status, passRate, averageScore }) => ({
  batchId,
  target,
  createdAt,
  status,
  passRate,
  averageScore,
}))(batches[0]!);

const matrix = await evaluationApi.getMatrix(suiteId, {});

/** 重复运行的用例详情沿用结果相同的原批次。 */
export const detailBatchId = (batchId: string): string =>
  batchId === allPassed
    ? latest!.batchId
    : repeats.some((batch) => batch.batchId === batchId)
      ? sampled.batchId
      : batchId;

export function matrixFor(query: URLSearchParams) {
  const selected = query.has("sampleGroupId")
    ? [sampled.batchId, ...repeats.map((batch) => batch.batchId)]
    : (query.get("batchIds")?.split(",").map(sourceId) ?? [latest!.batchId, sampled.batchId]);
  const selectedBatches = batches.filter((batch) => selected.includes(batch.batchId));
  const baseline =
    selectedBatches.find(
      ({ batchId }) => batchId === sourceId(query.get("baselineBatchId") ?? ""),
    ) ??
    selectedBatches.find(({ batchId }) => batchId === matrix.baselineBatchId) ??
    selectedBatches[0];
  const columns = selectedBatches.map((batch) => ({
    ...batch,
    comparedCases: batch === baseline ? null : matrix.rows.length,
    passRateDelta:
      baseline && batch !== baseline
        ? (batch.passedCases - baseline.passedCases) / matrix.rows.length
        : null,
    // 演示批次题目相同，分差直接用两边平均分。
    averageScoreDelta:
      baseline && batch !== baseline
        ? (batch.averageScore ?? 0) - (baseline.averageScore ?? 0)
        : null,
    passedToUnknownCases: 0,
    suiteVersionDiffers: false,
    reviewerConfigDiffers: false,
  }));
  const rows = matrix.rows.map((row) => {
    const cellFor = (batchId: string) => ({
      ...row.cells.find((cell) => cell.batchId === detailBatchId(batchId))!,
      batchId,
    });
    const passed = [sampled, ...repeats].filter(
      (batch) => cellFor(batch.batchId).outcome === "passed",
    ).length;
    return {
      ...row,
      cells: columns.map(({ batchId }) => {
        const cell = cellFor(batchId);
        const changed = baseline && cell.outcome !== cellFor(baseline.batchId).outcome;
        return {
          ...cell,
          change: changed ? (cell.outcome === "passed" ? "improved" : "regressed") : "unchanged",
          ...(changed ? { changeReason: "status_change" } : {}),
        };
      }),
      sampleRates: columns.some((column) => "sampleGroupId" in column)
        ? [
            {
              sampleGroupId,
              selected: 3,
              passed,
              failed: 3 - passed,
              unknown: 0,
              cancelled: 0,
              pending: 0,
              passRate: passed / 3,
            },
          ]
        : [],
    };
  });
  return { ...matrix, baselineBatchId: baseline?.batchId ?? null, columns, rows };
}
export const cases = exampleCases.map((item) => ({
  ...item,
  content: { ...item.content, inputText: input },
}));

const { permissions: _permissions, ...listed } = suite;
export const listSummary = listed;

const detail = await evaluationApi.getSuite(suiteId);
export const reviewerModels = {
  contentAccess: true,
  models: detail.contentAccess && detail.reviewer ? [detail.reviewer.model] : [],
};
export { evaluationApi };
