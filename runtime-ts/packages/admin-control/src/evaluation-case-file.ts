import {
  type ErrorEnvelope,
  type EvaluationPortableCase,
  EvaluationPortableCaseSchema,
  type EvaluationRedesignErrorEnvelope,
  type EvaluationRedesignRequest,
  evaluationCaseFileLimits,
  evaluationToolResponsesMaxBytes,
} from "@hoox/protocol";
import { Value } from "@sinclair/typebox/value";
import { compileEvaluationPattern, EvaluationPatternError } from "./evaluation-regex.js";

type Details = Extract<EvaluationRedesignErrorEnvelope, { details: unknown }>["details"];
type FileReport = Extract<Details, { kind: "invalid_case_file" }>["report"];
type FileIssue = FileReport["issues"][number];
export type EvaluationCaseFileFormat =
  EvaluationRedesignRequest<"importCaseFile">["query"]["format"];
type FailureCode = Extract<
  EvaluationRedesignErrorEnvelope["error"]["code"],
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_REQUEST"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
>;

export class EvaluationRedesignError extends Error {
  constructor(
    readonly code: FailureCode,
    readonly details?: Details,
    readonly validationErrors?: ErrorEnvelope["validationErrors"],
  ) {
    super(code);
  }
}

export function evaluationFieldError(path: string, code: string, message: string) {
  return new EvaluationRedesignError("INVALID_REQUEST", undefined, [{ path, code, message }]);
}

export function validateEvaluationAssertions(
  assertions: EvaluationPortableCase["assertions"],
  prefix: string,
): void {
  let hasLocalGrader = false;
  for (const [index, assertion] of assertions.entries()) {
    if (assertion.kind === "local_grader") {
      if (hasLocalGrader)
        throw evaluationFieldError(
          `${prefix}/${index}/kind`,
          "INVALID_VALUE",
          "每题最多一条脚本评分断言",
        );
      hasLocalGrader = true;
    }
    if (assertion.kind !== "text_regex") continue;
    try {
      compileEvaluationPattern(assertion.pattern);
    } catch (error) {
      if (!(error instanceof EvaluationPatternError)) throw error;
      throw evaluationFieldError(`${prefix}/${index}/pattern`, "REGEX_INVALID", error.message);
    }
  }
}

export function validateEvaluationScoreRubrics(
  assertions: Readonly<EvaluationPortableCase["assertions"]>,
  prefix: string,
  reviewerRubric?: string,
) {
  for (const [index, assertion] of assertions.entries()) {
    if (assertion.kind === "model_score" && !(assertion.rubric ?? reviewerRubric)?.trim())
      throw evaluationFieldError(
        `${prefix}/${index}/rubric`,
        "REQUIRED",
        "请填写评分标准或配置评测集的裁判说明",
      );
  }
}

const csvHeader = ["name_json", "input_text_json", "assertions_json"] as const;
const csvToolResponsesHeader = "tool_responses_json";

export function validateEvaluationToolResponses(
  responses: EvaluationPortableCase["toolResponses"],
  prefix: string,
): void {
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const [index, { toolName, body }] of (responses ?? []).entries()) {
    if (seen.has(toolName) || !toolName.isWellFormed() || toolName.includes("\0"))
      throw evaluationFieldError(
        `${prefix}/${index}/toolName`,
        "INVALID_VALUE",
        "工具名称必须有效，同一题不能重复指定同一个工具",
      );
    seen.add(toolName);
    if (!body.isWellFormed() || body.includes("\0"))
      throw evaluationFieldError(`${prefix}/${index}/body`, "INVALID_VALUE", "正文须为有效文本");
    totalBytes += Buffer.byteLength(body);
    if (totalBytes > evaluationToolResponsesMaxBytes)
      throw evaluationFieldError(prefix, "INVALID_VALUE", "每题指定返回的正文合计不能超过 64 KiB");
  }
}
const forbiddenKeys = new Set(["constructor", "prototype", "__proto__"]);
const numericJson = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;

function decimalIdentity(parts: RegExpExecArray): string {
  const fraction = parts[3] ?? "";
  const digits = `${parts[2]}${fraction}`.replace(/^0+/, "");
  if (!digits) return "0";
  let end = digits.length;
  while (digits[end - 1] === "0") end--;
  return `${parts[1]}${digits.slice(0, end)}e${Number(parts[4] ?? 0) - fraction.length + digits.length - end}`;
}

// JSON.parse 单独使用会覆盖重复键；先检查原始键及数值，再把值交给冻结 Schema。
function parseJson(input: string): unknown {
  let i = 0;
  function ws() {
    while (i < input.length && /[\t\n\r ]/.test(input.charAt(i))) i++;
  }
  function invalid(): never {
    throw new SyntaxError();
  }
  function quoted(): string {
    const start = i++;
    while (i < input.length) {
      const c = input[i++];
      if (c === '"') {
        const decoded = JSON.parse(input.slice(start, i)) as string;
        if (!decoded.isWellFormed() || decoded.includes("\0")) invalid();
        return decoded;
      }
      if (c === "\\") i++;
    }
    return invalid();
  }
  function scan(depth: number): void {
    if (depth > 24) invalid();
    ws();
    const c = input[i];
    if (c === "{" || c === "[") {
      i++;
      const keys = c === "{" ? new Set<string>() : undefined;
      const end = keys ? "}" : "]";
      ws();
      if (input[i] === end) {
        i++;
        return;
      }
      while (i < input.length) {
        if (keys) {
          if (input[i] !== '"') invalid();
          const key = quoted();
          if (keys.has(key) || forbiddenKeys.has(key)) invalid();
          keys.add(key);
          ws();
          if (input[i++] !== ":") invalid();
        }
        scan(depth + 1);
        ws();
        const next = input[i++];
        if (next === end) return;
        if (next !== ",") invalid();
        ws();
      }
      invalid();
    }
    if (c === '"') {
      quoted();
      return;
    }
    const start = i;
    while (i < input.length && !/[\t\r\n ,}\]]/.test(input.charAt(i))) i++;
    const token = input.slice(start, i);
    if (token === "true" || token === "false" || token === "null") return;
    const original = numericJson.exec(token);
    if (!original) invalid();
    const number = Number(token);
    if (!Number.isFinite(number) || (Number.isInteger(number) && !Number.isSafeInteger(number)))
      invalid();
    const serialized = numericJson.exec(JSON.stringify(number));
    if (!serialized || decimalIdentity(original) !== decimalIdentity(serialized)) invalid();
  }
  scan(0);
  ws();
  if (i !== input.length) invalid();
  return JSON.parse(input) as unknown;
}

export function parseEvaluationRedesignJson(bytes: Uint8Array): unknown {
  try {
    return parseJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw evaluationFieldError("", "INVALID_JSON", "请求体须为有效且无重复键的 JSON");
  }
}

function* csvRows(text: string): Generator<string[] | undefined> {
  let start = 0;
  let row: string[] = [];
  let value = "";
  let state: "start" | "plain" | "quoted" | "closed" = "start";
  let malformed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (state === "quoted") {
      if (ch === '"') {
        value += text.slice(start, i);
        if (text[i + 1] === '"') {
          value += '"';
          start = i + 2;
          i++;
        } else state = "closed";
      }
      continue;
    }
    if (ch === "," || ch === "\n" || ch === "\r") {
      if (row.length < 4) row.push(state === "closed" ? value : text.slice(start, i));
      if (ch !== ",") {
        yield malformed ? undefined : row;
        row = [];
        malformed = false;
        if (ch === "\r" && text[i + 1] === "\n") i++;
      }
      state = "start";
      value = "";
      start = i + 1;
    } else if (ch === '"' && state === "start") {
      state = "quoted";
      start = i + 1;
    } else {
      if (ch === '"' || state === "closed") malformed = true;
      state = "plain";
    }
  }
  if (start < text.length || row.length || state !== "start") {
    if (row.length < 4) row.push(state === "closed" ? value : text.slice(start));
    yield malformed || state === "quoted" ? undefined : row;
  }
}

function* jsonLines(text: string) {
  for (let start = 0; start < text.length; ) {
    const end = text.indexOf("\n", start);
    if (end === -1) {
      yield text.slice(start);
      return;
    }
    yield text.slice(start, text[end - 1] === "\r" ? end - 1 : end);
    start = end + 1;
  }
}

export function assertEvaluationArguments(
  testCase: Pick<EvaluationPortableCase, "assertions">,
): void {
  function checkShape(value: unknown, depth: number): void {
    if (depth > 8) throw new EvaluationRedesignError("INVALID_REQUEST");
    if (typeof value === "object" && value !== null) {
      const children: unknown[] = Array.isArray(value) ? value : Object.values(value);
      if (children.length > 32) throw new EvaluationRedesignError("INVALID_REQUEST");
      for (const item of children) checkShape(item, depth + 1);
    }
  }
  for (const assertion of testCase.assertions) {
    if (assertion.kind !== "tool_called_args") continue;
    checkShape(assertion.expectedArgs, 0);
    const json = JSON.stringify(assertion.expectedArgs);
    if (Buffer.byteLength(json) > 4096) throw new EvaluationRedesignError("INVALID_REQUEST");
    try {
      parseJson(json);
    } catch {
      throw new EvaluationRedesignError("INVALID_REQUEST");
    }
  }
}

export function parseEvaluationCaseFile(
  format: EvaluationCaseFileFormat,
  bytes: Uint8Array,
  reviewerRubric?: string,
) {
  if (bytes.byteLength > evaluationCaseFileLimits.maxBytes)
    throw new EvaluationRedesignError("PAYLOAD_TOO_LARGE");
  const issues: FileIssue[] = [];
  let issueCount = 0;
  function issue(
    row: number,
    field: FileIssue["field"],
    code: FileIssue["code"],
    details?: Pick<FileIssue, "path" | "message">,
  ) {
    issueCount++;
    if (issues.length < 100) issues.push({ row, field, code, ...details });
  }
  const cases: EvaluationPortableCase[] = [];
  let rowCount = 0;
  function result() {
    return {
      cases,
      report: {
        valid: issueCount === 0,
        rowCount,
        issues,
        hasMoreIssues: issueCount > issues.length,
      },
    };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    issue(1, "row", "INVALID_ROW");
    return result();
  }
  const csv = format === "csv" ? csvRows(text) : undefined;
  let hasToolResponses = false;
  if (csv) {
    const header = csv.next().value;
    hasToolResponses = Array.isArray(header) && header[3] === csvToolResponsesHeader;
    if (
      !Array.isArray(header) ||
      header.length !== csvHeader.length + Number(hasToolResponses) ||
      !csvHeader.every((item, i) => item === header[i])
    ) {
      issue(1, "row", "INVALID_HEADER");
      return result();
    }
  }
  const rows = csv ?? jsonLines(text);
  for (const row of rows) {
    if (++rowCount > evaluationCaseFileLimits.maxRows)
      throw new EvaluationRedesignError("PAYLOAD_TOO_LARGE");
    const line = rowCount + (csv ? 1 : 0);
    try {
      if (
        csv &&
        (!Array.isArray(row) || row.length !== csvHeader.length + Number(hasToolResponses))
      ) {
        issue(line, "row", "INVALID_ROW");
        continue;
      }
      const value: unknown =
        typeof row === "string"
          ? parseJson(row)
          : Array.isArray(row)
            ? {
                name: parseJson(row[0] ?? ""),
                inputText: parseJson(row[1] ?? ""),
                assertions: parseJson(row[2] ?? ""),
                ...(hasToolResponses ? { toolResponses: parseJson(row[3] ?? "") } : {}),
              }
            : undefined;
      if (!Value.Check(EvaluationPortableCaseSchema, value)) {
        issue(line, "row", "INVALID_FIELD");
        continue;
      }
      assertEvaluationArguments(value);
      validateEvaluationAssertions(value.assertions, "/assertions");
      validateEvaluationScoreRubrics(value.assertions, "/assertions", reviewerRubric);
      validateEvaluationToolResponses(value.toolResponses, "/toolResponses");
      if (Buffer.byteLength(value.name) > 200) {
        issue(line, "name", "INVALID_FIELD");
        continue;
      }
      if (Buffer.byteLength(value.inputText) > 65536) {
        issue(line, "inputText", "INVALID_FIELD");
        continue;
      }
      cases.push(value);
    } catch (e) {
      const field = e instanceof EvaluationRedesignError ? e.validationErrors?.[0] : undefined;
      if (field)
        issue(
          line,
          field.path.startsWith("/toolResponses") ? "toolResponses" : "assertions",
          field.code === "REGEX_INVALID" ? "REGEX_INVALID" : "INVALID_FIELD",
          { path: field.path, message: field.message },
        );
      else
        issue(line, "row", e instanceof EvaluationRedesignError ? "INVALID_FIELD" : "INVALID_JSON");
    }
  }
  if (rowCount === 0) issue(1, "row", "INVALID_ROW");
  return result();
}

export function renderEvaluationCaseFile(
  format: EvaluationCaseFileFormat,
  cases: EvaluationPortableCase[],
): string {
  if (format === "jsonl") return cases.map((item) => `${JSON.stringify(item)}\n`).join("");
  if (cases.some((item) => item.goal !== undefined || item.maxTurns !== undefined))
    throw evaluationFieldError("/format", "INVALID_VALUE", "CSV 不支持多轮题，请使用 JSONL 导出");
  const cell = (value: unknown) => `"${JSON.stringify(value).replaceAll('"', '""')}"`;
  const hasToolResponses = cases.some((item) => item.toolResponses !== undefined);
  const header = hasToolResponses ? [...csvHeader, csvToolResponsesHeader] : csvHeader;
  // CSV 解释完引号后仍是 JSON 字面量，不会执行以 =、+、-、@ 等开头的正文。
  return `${header.join(",")}\r\n${cases
    .map((item) => {
      const values = [cell(item.name), cell(item.inputText), cell(item.assertions)];
      if (hasToolResponses) values.push(cell(item.toolResponses ?? []));
      return `${values.join(",")}\r\n`;
    })
    .join("")}`;
}
