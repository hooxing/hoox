import {
  type EvaluationCaseJudgement,
  EvaluationImportCasesSchema,
  RunScreeningLabelSchema,
} from "@hoox/protocol";
import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";
import {
  draftEvaluationCase,
  evaluationCaseJudgement,
  evaluationDraftName,
  evaluationReplayLimitations,
  hasUnfilledPlaceholder,
  judgementHasIssue,
} from "./evaluation-case-draft.js";

const issue = (fields: Partial<EvaluationCaseJudgement> = {}): EvaluationCaseJudgement => ({
  category: "model",
  ...fields,
});
const rubricOf = (draft: ReturnType<typeof draftEvaluationCase>) => {
  const [assertion] = draft.assertions;
  if (assertion?.kind !== "model_score" || !assertion.rubric) throw new Error("草稿缺少评分标准");
  return assertion.rubric;
};

describe("按筛查判断起草评测用例", () => {
  it("每个细分标签在两种语言下都有可提交的草稿", () => {
    for (const { const: label } of RunScreeningLabelSchema.anyOf)
      for (const locale of ["zh", "en"] as const) {
        const { title, assertions } = draftEvaluationCase(issue({ label }), locale);
        expect(title.length).toBeGreaterThan(0);
        expect(
          Value.Check(EvaluationImportCasesSchema, {
            items: [{ tenantId: "tenant_1", runId: "run_1", name: title, assertions }],
          }),
          `${label}/${locale}`,
        ).toBe(true);
      }
  });

  it.each([
    [issue({ label: "constraint_ignored", facts: "conflict" }), "未遵守限制"],
    [issue({ constraints: "history", facts: "conflict" }), "未遵守限制"],
    [issue({ constraints: "followed", facts: "unsupported" }), "数据或事实有误"],
    [issue({ completed: false }), "任务没做完"],
    [issue({ category: "context_memory" }), "丢失前文"],
    [issue({ category: "sandbox" }), "外部或沙箱故障"],
    [issue({ category: "user_input" }), "用户信息不足"],
    [issue({ category: "no_issue", label: "wrong_tool" }), "真实对话"],
    [issue({ category: "insufficient_evidence", completed: false }), "真实对话"],
    [undefined, "真实对话"],
  ])("%j 使用「%s」模板", (judgement, name) => {
    expect(draftEvaluationCase(judgement).title).toBe(name);
  });

  it("名称用问题类型、Agent 名和指定时区的运行时间区分，不超过名称上限", () => {
    const createdAt = new Date("2026-12-10T19:30:00.000Z");
    const run = { agentName: " 运营复盘助理 ", createdAt };
    const zh = { locale: "zh", timeZone: "Asia/Shanghai" } as const;
    expect(evaluationDraftName("未遵守限制", run, zh)).toBe(
      "未遵守限制 · 运营复盘助理 · 12/11 03:30",
    );
    expect(
      evaluationDraftName("Constraint not followed", run, { locale: "en", timeZone: "UTC" }),
    ).toBe("Constraint not followed · 运营复盘助理 · Dec 10 19:30");
    expect(evaluationDraftName("未遵守限制", { createdAt }, zh)).toBe("未遵守限制 · 12/11 03:30");
    const long = evaluationDraftName("未遵守限制", { agentName: "🚲".repeat(300), createdAt }, zh);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long).toMatch(/🚲 · 12\/11 03:30$/u);
  });

  it("只有问题与前文有关时才建议带前文", () => {
    expect(draftEvaluationCase(issue({ constraints: "history" })).suggestedPriorTurns).toBe(3);
    expect(draftEvaluationCase(issue({ category: "context_memory" })).suggestedPriorTurns).toBe(3);
    expect(draftEvaluationCase(issue({ label: "data_misread" })).suggestedPriorTurns).toBe(0);
    expect(
      draftEvaluationCase(issue({ category: "no_issue", constraints: "history" }))
        .suggestedPriorTurns,
    ).toBe(0);
  });

  it("需要开发者补充的事实留下占位，补完后才算可用", () => {
    for (const [locale, marker] of [
      ["zh", /〔待补充[^〕]*〕/u],
      ["en", /\[To fill in[^\]]*\]/u],
    ] as const) {
      const draft = draftEvaluationCase(issue({ label: "data_misread" }), locale);
      expect(hasUnfilledPlaceholder(draft.assertions)).toBe(true);
      const rubric = rubricOf(draft).replace(marker, "42");
      expect(hasUnfilledPlaceholder([{ kind: "model_score", minimumScore: 0.7, rubric }])).toBe(
        false,
      );
    }
    expect(
      hasUnfilledPlaceholder(draftEvaluationCase(issue({ label: "incomplete_task" })).assertions),
    ).toBe(false);
  });

  it("判断只保留分类、指标和证据位置", () => {
    expect(
      evaluationCaseJudgement({
        status: "completed",
        category: "model",
        label: "data_misread",
        source: "llm",
        reason: "llm_decision",
        reasonText: "可能复述正文的说明",
        metrics: {
          completed: true,
          completeness: { value: 3, evidence: [] },
          constraints: "followed",
          facts: "conflict",
          betterPath: true,
          improvement: { kind: "verify_source", evidence: [] },
        },
        evidence: { attemptId: "attempt_1", sequence: 7, excerpt: "原文" },
      } as never),
    ).toEqual({
      category: "model",
      label: "data_misread",
      source: "llm",
      completed: true,
      completeness: 3,
      constraints: "followed",
      facts: "conflict",
      betterPath: "verify_source",
      evidence: { attemptId: "attempt_1", sequence: 7 },
    });
    expect(evaluationCaseJudgement(undefined)).toBeUndefined();
    expect(evaluationCaseJudgement({ status: "queued" })).toBeUndefined();
    expect(judgementHasIssue(undefined)).toBe(false);
  });

  it("如实列出不能重现的条件", () => {
    const always = ["personal_context", "steering_inputs", "external_data"];
    expect(evaluationReplayLimitations({ priorTurns: [] })).toEqual(always);
    expect(
      evaluationReplayLimitations({
        judgement: issue({ category: "external" }),
        priorTurns: [{ toolCalls: 1, assistantText: "已查询" }, { toolCalls: 0 }],
      }),
    ).toEqual([
      "prior_tool_calls",
      "prior_workspace",
      "prior_reply_missing",
      ...always,
      "environment_failure",
    ]);
  });
});
