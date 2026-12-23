import { Value } from "@sinclair/typebox/value";
import {
  EvaluationCasesUpdateSchema,
  EvaluationRedesignAssertionSchema,
} from "./admin-evaluation-redesign.js";
import { declaredFields, unknownFieldMessage } from "./validation-hints.js";

type FieldIssue = { path: string; code: string; message: string };

// 联合类型直接校验会把每个分支的错误混在一起，这里按 op 只检查它自己的字段。
const operationFields: Readonly<Record<string, readonly string[]>> = {
  add: ["value"],
  update: ["caseId", "changes"],
  retire: ["caseId"],
};
const operationAliases: Readonly<Record<string, string>> = {
  create: "add",
  delete: "retire",
  remove: "retire",
};

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function assertionIssues(assertions: unknown[], base: string): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const branches = EvaluationRedesignAssertionSchema.anyOf;
  for (const [index, value] of assertions.entries()) {
    if (issues.length >= 30) break;
    const path = `${base}/${index}`;
    const assertion = object(value);
    if (!assertion) {
      issues.push({ path, code: "INVALID_VALUE", message: "断言须为 JSON 对象" });
      continue;
    }
    const branch = branches.find((item) => item.properties.kind.const === assertion.kind);
    if (!branch) {
      issues.push({
        path: `${path}/kind`,
        code: "INVALID_VALUE",
        message: `可用断言类型：${branches.map((item) => item.properties.kind.const).join("、")}`,
      });
      continue;
    }
    const fields = new Set<string>();
    for (const error of Value.Errors(branch, assertion)) {
      if (fields.has(error.path)) continue;
      fields.add(error.path);
      const required = error.message === "Expected required property";
      const unknown = error.message === "Unexpected property";
      issues.push({
        path: path + error.path,
        code: required ? "REQUIRED" : unknown ? "UNKNOWN_FIELD" : "INVALID_VALUE",
        message: unknown
          ? unknownFieldMessage(error.path.slice(1), Object.keys(branch.properties))
          : error.path === "/minimumScore"
            ? "model_score 的 minimumScore 须为 0–1 的数字"
            : required
              ? "缺少必填项"
              : "字段值无效",
      });
      if (issues.length >= 30) break;
    }
  }
  return issues;
}

export function evaluationCaseInputErrors(input: unknown): FieldIssue[] {
  const operations = object(input)?.operations;
  if (!Array.isArray(operations)) return [];
  const issues: FieldIssue[] = [];
  for (const [index, item] of operations.entries()) {
    const operation = object(item);
    if (!operation || issues.length >= 30) continue;
    const base = `/operations/${index}`;
    const op = typeof operation.op === "string" ? operation.op : "";
    const expected = Object.hasOwn(operationFields, op) ? operationFields[op] : undefined;
    if (!expected) {
      const alias = Object.hasOwn(operationAliases, op) ? operationAliases[op] : undefined;
      issues.push({
        path: `${base}/op`,
        code: "INVALID_VALUE",
        message: `字段值无效，${alias ? `是否想用 ${alias}；` : ""}可用取值：add、update、retire`,
      });
      continue;
    }
    const unknown = Object.keys(operation).filter((key) => key !== "op" && !expected.includes(key));
    for (const key of unknown)
      issues.push({
        path: `${base}/${key}`,
        code: "UNKNOWN_FIELD",
        message:
          op === "update" && !("changes" in operation)
            ? "包含未声明的字段，update 要改的字段放在 changes 里"
            : unknownFieldMessage(key, ["op", ...expected]),
      });
    for (const key of expected)
      if (!(key in operation))
        issues.push({ path: `${base}/${key}`, code: "REQUIRED", message: "缺少必填项" });
    const nestedKey = op === "add" ? "value" : "changes";
    const nested = object(operation[nestedKey]);
    if (!expected.includes(nestedKey) || !nested) continue;
    const known = declaredFields(EvaluationCasesUpdateSchema, `/operations/0/${nestedKey}`);
    for (const key of Object.keys(nested))
      if (!known.includes(key))
        issues.push({
          path: `${base}/${nestedKey}/${key}`,
          code: "UNKNOWN_FIELD",
          message: unknownFieldMessage(key, known),
        });
    if (Array.isArray(nested.assertions))
      issues.push(...assertionIssues(nested.assertions, `${base}/${nestedKey}/assertions`));
  }
  return issues.slice(0, 30);
}
