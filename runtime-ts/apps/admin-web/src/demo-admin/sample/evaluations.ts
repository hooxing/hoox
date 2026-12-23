import { docxName, docxType, input } from "@hoox/landing-demo/story";
import { evaluationApi } from "../../landing-preview/admin-data.js";
import { tr } from "../text.js";

const suites = (await evaluationApi.listSuites({})).items;
const primary = suites[0]!;
export const suite = {
  ...primary,
  recentBatch: undefined as unknown,
  permissions: { canWrite: true, canExport: true, canLaunch: true },
};
export const suiteId = primary.suiteId;
export const batches = (await evaluationApi.listBatches(suiteId, {})).items;
suite.recentBatch = (({ batchId, target, createdAt, status, passRate }) => ({
  batchId,
  target,
  createdAt,
  status,
  passRate,
}))(batches[0]!);

const matrix = await evaluationApi.getMatrix(suiteId, {});
const assertions = [
  [{ kind: "text_contains", value: "64.9%" }],
  [{ kind: "text_contains", value: tr("84 次来自注册用户", "84 out of every 100") }],
  [{ kind: "artifact_exists", name: docxName, type: docxType }],
];
export const cases = matrix.rows.map((row, index) => ({
  caseId: row.caseId,
  name: row.name,
  imported: false,
  content: { inputText: input, assertions: assertions[index], attachments: [] },
}));

const { permissions: _permissions, ...listed } = suite;
export const listSummary = listed;

export const reviewerModels = { contentAccess: true, models: [] };
export { evaluationApi };
