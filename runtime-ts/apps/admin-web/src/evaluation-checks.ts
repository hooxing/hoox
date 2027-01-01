// 题目检查项：表单行与协议结构互转。后台和 CLI 写的是同一份结构。
import type { EvaluationRedesignAssertion } from "@hoox/protocol";
import type { AdminTranslate } from "./i18n/copy.js";

/** 下拉框里的检查方式；取反的规则单列，协议里仍是同一 kind 加 `negate`。 */
export const checkKindGroups = [
  { label: "checkGroupJudge", kinds: ["model_check", "model_score"] },
  {
    label: "checkGroupRule",
    kinds: [
      "text_contains",
      "text_not_contains",
      "text_regex",
      "text_not_regex",
      "tool_called",
      "tool_not_called",
      "tool_called_args",
      "artifact_exists",
    ],
  },
  { label: "checkGroupScript", kinds: ["local_grader"] },
] as const;

export type CheckKind = (typeof checkKindGroups)[number]["kinds"][number];

const kindLabelKeys = {
  model_check: "assertionJudgeCheck",
  model_score: "assertionJudgeScore",
  text_contains: "assertionReplyContains",
  text_not_contains: "assertionReplyNotContains",
  text_regex: "assertionReplyMatches",
  text_not_regex: "assertionReplyNotMatches",
  tool_called: "assertionToolCalled",
  tool_not_called: "assertionToolNotCalled",
  tool_called_args: "assertionToolArgs",
  artifact_exists: "assertionArtifact",
  local_grader: "assertionScriptGrader",
} as const;

export function checkKindLabel(kind: CheckKind, t: AdminTranslate): string {
  return t(kindLabelKeys[kind]);
}

export function checkKindOf(assertion: EvaluationRedesignAssertion): CheckKind {
  if ("negate" in assertion && assertion.negate) {
    if (assertion.kind === "text_contains") return "text_not_contains";
    if (assertion.kind === "text_regex") return "text_not_regex";
    if (assertion.kind === "tool_called") return "tool_not_called";
  }
  return assertion.kind;
}

export interface CheckRow {
  readonly id: string;
  readonly kind: CheckKind | "";
  /** 判断的句子、分级标准、回复文本、正则、工具名或文件名。 */
  readonly content: string;
  /** 工具参数匹配的期望参数（JSON 原文）。 */
  readonly args: string;
  readonly requireSuccess: boolean;
  readonly minimumScore: number | null;
  readonly weight: number | null;
  readonly required: boolean;
  /** 载入时的原值，保留表单不展示的字段。 */
  readonly source?: EvaluationRedesignAssertion;
}

export function emptyCheckRow(): CheckRow {
  return {
    id: crypto.randomUUID(),
    kind: "",
    content: "",
    args: "",
    requireSuccess: false,
    minimumScore: null,
    weight: 1,
    required: true,
  };
}

export function toCheckRow(assertion: EvaluationRedesignAssertion): CheckRow {
  const base = {
    ...emptyCheckRow(),
    kind: checkKindOf(assertion),
    weight: assertion.weight ?? 1,
    required: assertion.required ?? true,
    source: assertion,
  };
  switch (assertion.kind) {
    case "model_check":
      return { ...base, content: assertion.statement };
    case "model_score":
      return {
        ...base,
        content: assertion.rubric ?? "",
        minimumScore: assertion.minimumScore,
      };
    case "text_contains":
      return { ...base, content: assertion.value };
    case "text_regex":
      return { ...base, content: assertion.pattern };
    case "tool_called":
      return {
        ...base,
        content: assertion.toolName,
        requireSuccess: assertion.requireSuccess ?? false,
      };
    case "tool_called_args":
      return {
        ...base,
        content: assertion.toolName,
        args: JSON.stringify(assertion.expectedArgs),
      };
    case "artifact_exists":
      return { ...base, content: assertion.name ?? "" };
    case "local_grader":
      return base;
  }
}

const FORBIDDEN_ARG_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function parseExpectedArgs(
  raw: string,
  t: AdminTranslate,
): { readonly value: Record<string, unknown> } | { readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: t("expectedArgsInvalidJson") };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { error: t("expectedArgsNotEmpty") };
  }
  const keys = Object.keys(parsed);
  if (keys.length === 0) return { error: t("expectedArgsNeedsKey") };
  if (keys.length > 32) return { error: t("expectedArgsTooManyKeys") };
  const reserved = keys.find((key) => FORBIDDEN_ARG_KEYS.has(key));
  if (reserved !== undefined) return { error: t("expectedArgsReservedKey", reserved) };
  return { value: parsed as Record<string, unknown> };
}

export function fromCheckRow(
  row: CheckRow,
  /** 评测集写了裁判说明时，原本没有单独标准的打分项可以照旧沿用它。 */
  suiteHasRubric: boolean,
  t: AdminTranslate,
): { readonly assertion: EvaluationRedesignAssertion } | { readonly error: string } {
  const { kind, weight, required, source } = row;
  if (kind === "") return { error: t("checkKindMissing") };
  if (weight === null || weight < 0 || weight > 100) return { error: t("checkWeightRange") };
  const grading = { weight, required };
  if (kind === "local_grader") return { assertion: { kind, ...grading } };
  const content = row.content.trim();
  if (kind === "artifact_exists") {
    const type = source?.kind === "artifact_exists" ? source.type : undefined;
    return {
      assertion: {
        kind,
        ...(content ? { name: content } : {}),
        ...(type ? { type } : {}),
        ...grading,
      },
    };
  }
  if (kind === "model_score") {
    const inherited = source?.kind === "model_score" && source.rubric === undefined;
    if (!content && !(inherited && suiteHasRubric)) return { error: t("checkRubricMissing") };
    if (row.minimumScore === null) return { error: t("checkMinimumMissing") };
    return {
      assertion: {
        kind,
        minimumScore: row.minimumScore,
        ...(content ? { rubric: content } : {}),
        ...grading,
      },
    };
  }
  if (!content) return { error: t("checkContentMissing") };
  switch (kind) {
    case "model_check":
      return { assertion: { kind, statement: content, ...grading } };
    case "text_contains":
    case "text_not_contains":
      // 文本和正则按原样比较，不裁掉首尾空格。
      return {
        assertion: {
          kind: "text_contains",
          value: row.content,
          ...(kind === "text_not_contains" ? { negate: true } : {}),
          ...grading,
        },
      };
    case "text_regex":
    case "text_not_regex":
      return {
        assertion: {
          kind: "text_regex",
          pattern: row.content,
          ...(kind === "text_not_regex" ? { negate: true } : {}),
          ...grading,
        },
      };
    case "tool_called":
    case "tool_not_called":
      return {
        assertion: {
          kind: "tool_called",
          toolName: content,
          ...(kind === "tool_not_called" ? { negate: true } : {}),
          ...(row.requireSuccess ? { requireSuccess: true } : {}),
          ...grading,
        },
      };
    case "tool_called_args": {
      const args = parseExpectedArgs(row.args, t);
      if ("error" in args) return args;
      return {
        assertion: { kind, toolName: content, expectedArgs: args.value, ...grading },
      };
    }
  }
}
