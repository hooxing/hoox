import {
  RunScreeningCategorySchema,
  RunScreeningLabelSchema,
  RunScreeningStatusSchema,
} from "@hoox/protocol";
import {
  type RunListFilters,
  type RunOrigin,
  runOrigins,
  runStatuses,
} from "./run-explorer-api.js";

export const timePresets = ["all", "24h", "7d", "30d", "custom"] as const;
export type TimePreset = (typeof timePresets)[number];

/** 列表页的条件：来源缺省只看正式运行，`all` 为全部来源；已归档对话的运行缺省不显示。 */
export type RunViewFilters = Omit<RunListFilters, "origin" | "excludeArchived"> & {
  readonly origin?: RunOrigin | "all";
  readonly showArchived?: boolean;
};

/** 把页面条件换成接口条件；接口缺省值是全部来源、包含归档。 */
export function toRunListFilters({
  origin,
  showArchived,
  ...filters
}: RunViewFilters): RunListFilters {
  return {
    ...filters,
    ...(origin === "all" ? {} : { origin: origin ?? "formal" }),
    ...(showArchived ? {} : { excludeArchived: true }),
  };
}

// 与服务端的 ID 约束一致：邮箱、姓名、空格都不匹配，不会留在网址里。
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
const screeningMetrics = [
  "incomplete",
  "constraint_violation",
  "fact_conflict",
  "better_path",
] as const;
const screeningCategories = [
  ...RunScreeningCategorySchema.anyOf.map((item) => item.const),
  "has_issue" as const,
];
const screeningLabels = RunScreeningLabelSchema.anyOf.map((item) => item.const);
const screeningStatuses = RunScreeningStatusSchema.anyOf.map((item) => item.const);

/** 允许写进网址的条件；搜索原文可能含个人信息，不在其中。 */
const urlKeys = [
  "tenantId",
  "agentDefinitionId",
  "agentRevisionId",
  "origin",
  "showArchived",
  "status",
  "range",
  "createdFrom",
  "createdTo",
  "screeningCategory",
  "screeningLabel",
  "screeningStatus",
  "screeningMetric",
] as const;

/** 读取网址中的筛选条件，不认识或不合法的值直接忽略。 */
export function readRunFilterParams(search: string) {
  const params = new URLSearchParams(search);
  const id = (key: string) => {
    const value = params.get(key);
    return value !== null && ID_PATTERN.test(value) ? value : undefined;
  };
  const oneOf = <T extends string>(key: string, values: readonly T[]) =>
    values.find((value) => value === params.get(key));
  const time = (key: string) => {
    const parsed = Date.parse(params.get(key) ?? "");
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
  };
  const createdFrom = time("createdFrom");
  const createdTo = time("createdTo");
  const range: TimePreset =
    oneOf("range", ["24h", "7d", "30d"] as const) ?? (createdFrom || createdTo ? "custom" : "all");
  const values = {
    tenantId: id("tenantId"),
    agentDefinitionId: id("agentDefinitionId"),
    agentRevisionId: id("agentRevisionId"),
    origin: oneOf("origin", [...runOrigins, "all" as const]),
    showArchived: params.get("showArchived") === "true" ? true : undefined,
    status: oneOf("status", runStatuses),
    ...(range === "custom" ? { createdFrom, createdTo } : {}),
    screeningCategory: oneOf("screeningCategory", screeningCategories),
    screeningLabel: oneOf("screeningLabel", screeningLabels),
    screeningStatus: oneOf("screeningStatus", screeningStatuses),
    screeningMetric: oneOf("screeningMetric", screeningMetrics),
  };
  const filters = Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as RunViewFilters;
  return { filters, range };
}

/** 按已查询的条件改写网址参数，保留与筛选无关的参数。 */
export function writeRunFilterParams(
  current: string,
  filters: RunViewFilters,
  range: TimePreset,
): string {
  const params = new URLSearchParams(current);
  for (const key of urlKeys) params.delete(key);
  const relative = range !== "all" && range !== "custom";
  for (const key of urlKeys) {
    // 相对时间只记预设名，刷新后仍按当前时刻计算。
    if (key === "range" || (relative && (key === "createdFrom" || key === "createdTo"))) continue;
    const value = filters[key];
    if (value !== undefined) params.set(key, String(value));
  }
  if (relative) params.set("range", range);
  // 手工输入框里的值同样要过一遍读取校验，才能进网址。
  const { filters: valid } = readRunFilterParams(`?${params.toString()}`);
  for (const key of urlKeys) {
    if (key !== "range" && params.has(key) && valid[key] === undefined) params.delete(key);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}
