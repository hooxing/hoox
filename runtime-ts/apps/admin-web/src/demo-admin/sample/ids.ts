import { agentApi, agentId, evaluationApi } from "../../landing-preview/admin-data.js";

// 现成示例数据用展示名称当标识；后台要求 ASCII 标识，且地址里也不该出现按语言变化的串。
const history = (await agentApi.listAgentRevisions(agentId)) as {
  items: readonly { id: string; revision: number }[];
};
const suite = (await evaluationApi.listSuites({})).items[0]!;
const batches = (await evaluationApi.listBatches(suite.suiteId, {})).items;
const matrix = await evaluationApi.getMatrix(suite.suiteId, {});

const published = new Map<string, string>([
  [agentId, "operations-review"],
  ...history.items.map((item) => [item.id, `operations-review-r${item.revision}`] as const),
  [suite.suiteId, "report-checks"],
  ...batches.map(
    (batch, index) => [batch.batchId, `report-run-${batches.length - index}`] as const,
  ),
  ...matrix.rows.map(
    (row, index) =>
      [row.caseId, ["annual-growth", "member-share", "word-delivery"][index]!] as const,
  ),
]);
const original = new Map([...published].map(([source, id]) => [id, source]));
const identifierKey = /^id$|Id$/u;

/** 把应答里的标识字段换成对外标识；同值的名称、正文保持原样。 */
export function publishIds(data: unknown): string {
  return JSON.stringify(data, (key, value: unknown) => {
    if (typeof value === "string" && identifierKey.test(key)) return published.get(value) ?? value;
    if (Array.isArray(value) && key.endsWith("Ids")) {
      return value.map((item: string) => published.get(item) ?? item);
    }
    return value;
  });
}

export const sourceId = (value: string): string => original.get(value) ?? value;
