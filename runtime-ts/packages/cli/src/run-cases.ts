import {
  adminCliInputErrors,
  type EvaluationCaseDraft,
  type EvaluationRedesignRequest,
  type EvaluationRedesignResponse,
  evaluationImportBatchLimit,
} from "@hoox/protocol";
import type { HooxAdminClient } from "@hoox/sdk/admin";
import { CliError } from "./errors.js";
import { messages } from "./i18n/index.js";
import { caseBatchLimits } from "./local-inputs.js";

type DraftRequest = EvaluationRedesignRequest<"draftImportCases">["body"];
type DraftResult = EvaluationRedesignResponse<"draftImportCases">["data"];
type ImportRequest = EvaluationRedesignRequest<"importSourceCases">["body"];
type ImportResult = EvaluationRedesignResponse<"importSourceCases">["data"];
type RunCaseOperation = "draftEvaluationImportCases" | "importEvaluationRunCases";

const maximumRunCases = 50;
export const runCaseFileMaxBytes = 32 * 1024 * 1024;

function invalid(message: string): never {
  throw new CliError("usage", "INVALID_INPUT_FILE", message);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseItems(text: string) {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return invalid(messages().inputNotJsonObject);
  }
  const input = object(value);
  if (!input || !Array.isArray(input.items) || input.items.length === 0)
    return invalid(messages().runCasesFormat);
  if (input.items.length > maximumRunCases)
    return invalid(messages().runCasesTooMany(maximumRunCases));
  return { input, items: input.items as unknown[] };
}

/** 按条数和请求体上限分批；单条超限交给服务端拒绝。start 用于把字段路径换算回输入文件。 */
function chunks<T>(items: readonly T[]): { start: number; items: T[] }[] {
  const result: { start: number; items: T[] }[] = [];
  let size = 0;
  for (const [index, item] of items.entries()) {
    const bytes = Buffer.byteLength(JSON.stringify(item) ?? "", "utf8") + 1;
    const current = result.at(-1);
    if (
      !current ||
      current.items.length === evaluationImportBatchLimit ||
      size + bytes > caseBatchLimits.bytes
    ) {
      result.push({ start: index, items: [item] });
      size = bytes;
    } else {
      current.items.push(item);
      size += bytes;
    }
  }
  return result;
}

/** 全部分批先在本地校验，避免前几批已提交后才发现后面的文件内容无效。 */
function validate<Body extends object>(
  operation: RunCaseOperation,
  input: Readonly<Record<string, unknown>>,
  items: readonly unknown[],
): Body[] {
  const groups = chunks(items).map(({ start, items: group }) => ({
    start,
    body: { ...input, items: group } as unknown as Body,
  }));
  const fields = groups.flatMap(({ start, body }) =>
    adminCliInputErrors(operation, body, messages().fieldWording).map((field) => ({
      ...field,
      path: field.path.replace(
        /^\/items\/(\d+)/u,
        (_match, index: string) => `/items/${Number(index) + start}`,
      ),
    })),
  );
  if (fields.length)
    throw new CliError(
      "validation",
      "INVALID_CONFIGURATION",
      messages().inputInvalidFields,
      fields.slice(0, 30),
    );
  return groups.map(({ body }) => body);
}

const placeholder = /〔待补充|\[To fill in/u;

function needsInput(draft: EvaluationCaseDraft) {
  return draft.assertions.some(
    (assertion) => assertion.kind === "model_score" && placeholder.test(assertion.rubric ?? ""),
  );
}

/** 草稿文件可以直接交给 import-runs；reference 只供编辑时对照，导入前会去掉。 */
function editable(draft: EvaluationCaseDraft) {
  const { tenantId, runId, name, assertions, priorTurns, status: _status, ...reference } = draft;
  return {
    tenantId,
    runId,
    name,
    assertions,
    priorTurnCount: priorTurns.length,
    reference: { ...reference, priorTurns },
  };
}

export async function draftRunCases(client: HooxAdminClient, text: string) {
  const { input, items } = parseItems(text);
  // 名称里的运行时间按本机时区显示，与用户在后台看到的一致。
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  const bodies = validate<DraftRequest>(
    "draftEvaluationImportCases",
    { timeZone, ...input },
    items,
  );
  const results: DraftResult["items"] = [];
  let reviewerConfigured: boolean | undefined;
  for (const body of bodies) {
    const { data } = await client.request("draftEvaluationImportCases", {
      body,
      signal: AbortSignal.timeout(120_000),
    });
    results.push(...data.items);
    reviewerConfigured = data.reviewerConfigured;
  }
  const textOnly = new Set(
    bodies.flatMap((body) =>
      body.items.flatMap((item) => (item.textOnly ? [`${item.tenantId}/${item.runId}`] : [])),
    ),
  );
  const drafts = results.flatMap((item) => (item.status === "ready" ? [item] : []));
  const failed = results.filter((item) => item.status === "failed");
  const incomplete = drafts.filter(needsInput).map((item) => item.runId);
  const hints = [
    ...(incomplete.length ? [messages().draftsNeedInput] : []),
    ...(drafts.some((item) => item.limitations.includes("prior_turns_may_be_elsewhere"))
      ? [messages().priorTurnsMayBeElsewhere]
      : []),
  ];
  return {
    data: {
      items: drafts.map((draft) => ({
        ...editable(draft),
        ...(textOnly.has(`${draft.tenantId}/${draft.runId}`) ? { textOnly: true } : {}),
      })),
    },
    summary: {
      drafted: drafts.length,
      failed,
      needsInput: incomplete,
      existing: drafts.flatMap(({ tenantId, runId, existingCaseId }) =>
        existingCaseId === undefined ? [] : [{ tenantId, runId, caseId: existingCaseId }],
      ),
      ...(reviewerConfigured === undefined ? {} : { reviewerConfigured }),
      ...(hints.length ? { hint: hints.join(messages().hintSeparator) } : {}),
    },
  };
}

export async function importRunCases(client: HooxAdminClient, suiteId: string, text: string) {
  const { input, items } = parseItems(text);
  const cases = items.map((item) => {
    const value = object(item);
    if (value === undefined) return item;
    const { reference: _reference, ...rest } = value;
    return rest;
  });
  const bodies = validate<ImportRequest>("importEvaluationRunCases", input, cases);
  const results: ImportResult["items"] = [];
  let latest: ImportResult | undefined;
  for (const body of bodies) {
    const { data } = await client.request("importEvaluationRunCases", {
      path: { suiteId },
      body,
      signal: AbortSignal.timeout(300_000),
      // 生成类型把任意 JSON 对象收窄成空记录；请求体已按协议 Schema 校验。
    } as never);
    latest = data;
    results.push(...data.items);
  }
  const count = (status: ImportResult["items"][number]["status"]) =>
    results.filter((item) => item.status === status).length;
  const failed = count("failed");
  const hints = [
    ...(failed ? [messages().runCasesFailed] : []),
    ...(latest?.reviewerConfigured === false ? [messages().suiteReviewerMissing] : []),
  ];
  return {
    suiteId,
    contentVersion: latest?.contentVersion,
    added: count("added"),
    existing: count("existing"),
    failed,
    caseIds: results.flatMap((item) => (item.status === "failed" ? [] : [item.caseId])),
    items: results,
    ...(hints.length ? { hint: hints.join(messages().hintSeparator) } : {}),
  };
}
